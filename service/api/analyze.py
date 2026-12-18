"""XAU/USD SMC analysis and authorized cached-backtest HTTP service.

Compute-only: this service never writes to Supabase. Candle timestamps are
interval opens and only fully elapsed candles are analyzed. Expensive
walk-forward backtests require the server-side STRATEGY_ADMIN_KEY header.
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
            if length > MAX_BODY_BYTES:
                self._send_json(413, {"ok": False, "error": "request body too large"})
                return
            raw = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8")) if raw else {}
            if not isinstance(body, dict):
                raise ValueError("JSON body must be an object")
        except Exception:
            self._send_json(400, {"ok": False, "error": "invalid JSON body"})
            return

        backtest_requested = body.get("backtest") is True
        if backtest_requested:
            authorized, status, message = self._authorized_backtest()
            if not authorized:
                self._send_json(status, {"ok": False, "error": message})
                return

        try:
            symbol = str(body.get("symbol", "GC=F"))
            interval = str(body.get("interval", "1h"))
            period = str(body.get("period", "1mo"))
            source = str(body.get("source", "futures"))
            swing_length = int(body.get("swing_length", 5))
            candle_limit = int(body.get("candle_limit", 200))
            swing_limit = int(body.get("swing_limit", 50))
            if interval not in feeds.INTERVAL_SECONDS:
                self._send_json(400, {"ok": False, "error": "unsupported interval"})
                return
            if not 1 <= swing_length <= 50 or not 1 <= candle_limit <= 500 or not 1 <= swing_limit <= 200:
                self._send_json(400, {"ok": False, "error": "invalid analysis limits"})
                return
            if not symbol or len(symbol) > 32 or not period or len(period) > 16:
                self._send_json(400, {"ok": False, "error": "invalid symbol or period"})
                return
        except (TypeError, ValueError):
            self._send_json(400, {"ok": False, "error": "invalid numeric analysis parameter"})
            return

        try:
            used = source
            df = None
            raw_df = None
            fallback_note = None
            cached_records = body.get("candles")

            if cached_records is not None:
                if not isinstance(cached_records, list) or not 1 <= len(cached_records) <= 500:
                    self._send_json(400, {"ok": False, "error": "candles must contain 1–500 records"})
                    return
                df = feeds.frame_from_records(cached_records)
                used = "cache"
                fallback_note = "Supabase cached candles"
            elif source == "spot":
                df = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
            else:
                df = feeds.fetch_candles(symbol=symbol, interval=interval, period=period)
                if df is None or len(df) < 30:
                    spot = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
                    if spot is not None and len(spot) >= 30:
                        df = spot
                        fallback_note = "yfinance unavailable, used twelvedata spot"
                        used = "spot"

            df, data_quality = feeds.select_closed_candles(df, interval=interval)
            if df is not None and len(df) > candle_limit:
                data_quality["payload_truncated_candles"] = int(len(df) - candle_limit)
                df = df.tail(candle_limit).reset_index(drop=True)
            else:
                data_quality["payload_truncated_candles"] = 0
            # The response candles, indicator context, setups and optional
            # backtest all use this exact same closed-candle window.
            raw_df = df
            if df is None or len(df) < 30:
                self._send_json(
                    200,
                    {
                        "ok": False,
                        "error": "at least 30 closed, valid candles are required",
                        "meta": {
                            "symbol": symbol,
                            "interval": interval,
                            "source": used,
                            "data_rows": 0,
                            "data_quality": data_quality,
                        },
                    },
                )
                return

            analysis = analyze(df, swing_length=swing_length, limit=swing_limit)
            analysis_errors = {
                key: value
                for key, value in (analysis.get("meta") or {}).items()
                if key == "error" or key.endswith("_error")
            }
            payload = {
                "ok": not analysis_errors,
                "symbol": symbol if used != "spot" else "XAU/USD",
                "interval": interval,
                "source": used,
                "fetched_at": analysis["meta"].get("fetched_at"),
                "meta": {
                    **analysis["meta"],
                    "symbol": symbol if used != "spot" else "XAU/USD",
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
                from lib.backtest import run_backtest  # noqa: E402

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
