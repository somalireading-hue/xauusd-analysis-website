"""XAU/USD SMC analysis and authorized cached-backtest HTTP service.

Compute-only: this service never writes to Supabase. Live requests must identify
both the instrument and feed. ``source="cache"`` is reserved for an authorized
GC=F backtest and uses the same closed-candle window for analysis and results.
"""

import hmac
import json
import os
import sys
import time
from http.server import BaseHTTPRequestHandler

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("SMC_CREDIT", "0")

from lib import feeds  # noqa: E402
from lib.analysis import analyze, candles_to_json  # noqa: E402

MAX_BODY_BYTES = 2_000_000
ALLOWED_INTERVALS = set(feeds.INTERVAL_SECONDS)
ALLOWED_SOURCES = {"futures", "spot", "cache"}
ALLOWED_SYMBOLS = {"GC=F", "XAU/USD"}


def _bounded_int(body, key, default, minimum, maximum):
    value = body.get(key, default)
    if isinstance(value, bool) or not isinstance(value, (int, str)):
        raise ValueError(f"{key} must be an integer")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"{key} must be an integer") from exc
    if parsed < minimum or parsed > maximum:
        raise ValueError(f"{key} must be between {minimum} and {maximum}")
    return parsed


def _request_params(body):
    if not isinstance(body, dict):
        raise ValueError("JSON body must be an object")
    symbol = body.get("symbol", "GC=F")
    interval = body.get("interval", "1h")
    period = body.get("period", "1mo")
    source = body.get("source", "futures")
    if not isinstance(symbol, str) or symbol not in ALLOWED_SYMBOLS:
        raise ValueError(f"symbol must be one of {sorted(ALLOWED_SYMBOLS)}")
    if not isinstance(interval, str) or interval not in ALLOWED_INTERVALS:
        raise ValueError(f"interval must be one of {sorted(ALLOWED_INTERVALS)}")
    if not isinstance(period, str) or not period.strip() or len(period) > 16:
        raise ValueError("period must be a non-empty string of at most 16 characters")
    if not isinstance(source, str) or source not in ALLOWED_SOURCES:
        raise ValueError(f"source must be one of {sorted(ALLOWED_SOURCES)}")
    if source == "spot" and symbol != "XAU/USD":
        raise ValueError("spot analysis requires symbol XAU/USD")
    if source in {"futures", "cache"} and symbol != "GC=F":
        raise ValueError(f"{source} analysis requires symbol GC=F")
    return {
        "symbol": symbol,
        "interval": interval,
        "period": period,
        "source": source,
        "swing_length": _bounded_int(body, "swing_length", 5, 1, 50),
        "candle_limit": _bounded_int(body, "candle_limit", 200, 1, 5000),
        "swing_limit": _bounded_int(body, "swing_limit", 50, 1, 1000),
    }


def _spot_identity_error(frame):
    if frame is None:
        return None
    attrs = getattr(frame, "attrs", {}) or {}
    if attrs.get("symbol") != "XAU/USD" or attrs.get("source") != "spot":
        return "spot feed identity verification failed; no analysis returned"
    return feeds.spot_frame_time_error(frame)


class handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 - do not log request headers/keys
        return

    def _send_json(self, status, payload):
        body = json.dumps(payload, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send_json(
            200,
            {"ok": True, "service": "xauusd-smc-service", "endpoint": "POST /api/analyze"},
        )

    def _authorized_backtest(self) -> tuple[bool, int, str]:
        configured = os.environ.get("STRATEGY_ADMIN_KEY", "")
        provided = self.headers.get("x-strategy-admin-key", "")
        if not configured:
            return False, 503, "STRATEGY_ADMIN_KEY is not configured on the analysis service"
        if not provided or not hmac.compare_digest(configured.encode(), provided.encode()):
            return False, 401, "unauthorized"
        return True, 200, ""

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length < 0 or length > MAX_BODY_BYTES:
                self._send_json(413 if length > MAX_BODY_BYTES else 400, {"ok": False, "error": "invalid request size"})
                return
            raw = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8")) if raw else {}
            params = _request_params(body)
        except (ValueError, TypeError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            self._send_json(400, {"ok": False, "error": f"invalid request: {exc}"})
            return

        backtest_requested = body.get("backtest") is True
        # The original no-body request defaulted to futures. A legacy caller
        # may still receive a verified spot fallback, but an explicit request
        # never changes instrument or feed behind the caller's back.
        explicit_market = "symbol" in body or "source" in body
        if backtest_requested:
            authorized, status, message = self._authorized_backtest()
            if not authorized:
                self._send_json(status, {"ok": False, "error": message})
                return
        if params["source"] == "cache" and not backtest_requested:
            self._send_json(400, {"ok": False, "error": "source=cache requires an authorized backtest request"})
            return
        if params["source"] == "spot" and backtest_requested:
            self._send_json(400, {"ok": False, "error": "backtests require GC=F futures or an authorized futures cache"})
            return

        symbol = params["symbol"]
        interval = params["interval"]
        period = params["period"]
        source = params["source"]
        swing_length = params["swing_length"]
        candle_limit = params["candle_limit"]
        swing_limit = params["swing_limit"]

        try:
            used = source
            df = None
            fallback_note = None
            cached_records = body.get("candles")

            if source == "cache":
                if not isinstance(cached_records, list) or not 1 <= len(cached_records) <= 500:
                    self._send_json(400, {"ok": False, "error": "cached backtests require 1–500 candle records"})
                    return
                for record in cached_records:
                    if not isinstance(record, dict):
                        self._send_json(400, {"ok": False, "error": "cached candles must be objects"})
                        return
                    if (record.get("symbol") is not None and record.get("symbol") != "GC=F") or (
                        record.get("source") is not None and record.get("source") != "futures"
                    ):
                        self._send_json(400, {"ok": False, "error": "cached backtest contains a non-futures row"})
                        return
                df = feeds.frame_from_records(cached_records)
                used = "cache"
                fallback_note = "Supabase cached futures candles"
            elif source == "spot":
                df = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
                identity_error = _spot_identity_error(df)
                if identity_error:
                    self._send_json(200, {
                        "ok": False,
                        "error": identity_error,
                        "meta": {"symbol": "XAU/USD", "interval": interval, "source": "spot", "data_rows": 0},
                    })
                    return
            else:
                df = feeds.fetch_candles(symbol=symbol, interval=interval, period=period)
                # Preserve the legacy resilient fallback, but report the actual
                # instrument/feed. Atomic futures scanners reject this response.
                if not explicit_market and (df is None or len(df) < 30):
                    spot = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
                    if spot is not None and len(spot) >= 30:
                        identity_error = _spot_identity_error(spot)
                        if identity_error:
                            self._send_json(200, {"ok": False, "error": identity_error})
                            return
                        df = spot
                        fallback_note = "yfinance unavailable, used verified twelvedata spot"
                        used = "spot"

            if source == "spot" and (df is None or len(df) < 30):
                self._send_json(200, {
                    "ok": False,
                    "error": "spot candle data unavailable (Twelve Data); futures fallback is disabled",
                    "meta": {"symbol": "XAU/USD", "interval": interval, "source": "spot", "data_rows": 0},
                })
                return

            df, data_quality = feeds.select_closed_candles(df, interval=interval)
            if df is None or len(df) < 30:
                self._send_json(200, {
                    "ok": False,
                    "error": "at least 30 closed, valid candles are required",
                    "meta": {
                        "symbol": "XAU/USD" if used == "spot" else symbol,
                        "interval": interval,
                        "source": used,
                        "data_rows": 0,
                        "data_quality": data_quality,
                    },
                })
                return
            # The minimum applies to the validated history, not to an optional
            # response-size limit supplied by a caller.
            if len(df) > candle_limit:
                data_quality["payload_truncated_candles"] = int(len(df) - candle_limit)
                df = df.tail(candle_limit).reset_index(drop=True)
            else:
                data_quality["payload_truncated_candles"] = 0
            raw_df = df

            analysis = analyze(df, swing_length=swing_length, limit=swing_limit)
            analysis_errors = {
                key: value
                for key, value in (analysis.get("meta") or {}).items()
                if key == "error" or key.endswith("_error")
            }
            response_symbol = "XAU/USD" if used == "spot" else symbol
            payload = {
                "ok": not analysis_errors,
                "symbol": response_symbol,
                "interval": interval,
                "source": used,
                "fetched_at": analysis["meta"].get("fetched_at"),
                "meta": {
                    **analysis["meta"],
                    "symbol": response_symbol,
                    "interval": interval,
                    "source": used,
                    "data_quality": data_quality,
                    **({"fallback_note": fallback_note} if fallback_note else {}),
                },
                "candles": candles_to_json(df, limit=candle_limit),
                "swings": analysis["swings"],
                "bos_choch": analysis["bos_choch"],
                "order_blocks": analysis["order_blocks"],
                "fvgs": analysis["fvgs"],
                "liquidity_zones": analysis["liquidity_zones"],
                "previous_high_low": analysis["previous_high_low"],
                "waves": analysis["waves"],
                "signals": analysis["signals"],
                "strategy_setups": analysis.get("strategy_setups", []),
                "momentum": analysis["momentum"],
                "exhaustion": analysis["exhaustion"],
                "wave_direction": analysis["wave_direction"],
            }
            if analysis_errors:
                payload["error"] = next(iter(analysis_errors.values()))

            if backtest_requested:
                from lib.strategy_backtest import run_backtest  # noqa: E402

                started = time.monotonic()
                payload["backtests"] = run_backtest(
                    raw_df,
                    swing_length=swing_length,
                    interval=interval,
                    now=data_quality["validated_at"],
                )
                for result in payload["backtests"]:
                    result["assumptions"]["data_quality"] = data_quality
                    result["excluded_future_candles"] = data_quality["excluded_future_candles"]
                    result["excluded_incomplete_candles"] = data_quality["excluded_incomplete_candles"]
                payload["meta"]["backtest_seconds"] = round(time.monotonic() - started, 3)
            self._send_json(200, payload)
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": f"analysis service failure: {exc}"})
