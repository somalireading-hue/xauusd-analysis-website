"""XAU/USD SMC analysis and authorized cached-backtest HTTP service.

Compute-only: this service never writes to Supabase. Live requests must identify
both the instrument and feed. ``source="cache"`` is reserved for (a) an
authorized GC=F backtest (admin key, ``backtest: true``) and (b) compute-only
spot work over cTrader database candles supplied by the authenticated
Next.js server (``symbol=XAU/USD, provider="ctrader"``; the PRIMARY spot
source — no Twelve Data fetch): scan analysis (persisted by Next.js under
claim + save_spot_scan) and an ephemeral spot backtest (``backtest: true``,
results returned to the caller and stored nowhere — never paper positions,
never futures accounts). Both use the same closed-candle window.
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
    has_symbol = "symbol" in body
    has_source = "source" in body
    if has_symbol != has_source:
        raise ValueError("symbol and source must be provided together")
    # Only a request with neither field is the original no-identity legacy
    # request. A partial identity is explicit and must never be defaulted.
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
    provider = body.get("provider")
    if provider is not None and (not isinstance(provider, str) or provider not in {"yfinance", "twelvedata", "ctrader"}):
        raise ValueError("provider must be one of yfinance, twelvedata, ctrader")
    if source == "spot" and symbol != "XAU/USD":
        raise ValueError("spot analysis requires symbol XAU/USD")
    if source == "futures" and symbol != "GC=F":
        raise ValueError("futures analysis requires symbol GC=F")
    if source == "cache" and symbol == "GC=F" and provider not in (None, "yfinance"):
        raise ValueError("futures cache analysis requires provider yfinance")
    if source == "cache" and symbol == "XAU/USD" and provider != "ctrader":
        raise ValueError("spot cache analysis requires provider ctrader")
    exit_mode = body.get("exit_mode", "fixed")
    if exit_mode not in ("fixed", "scale_out", "auto"):
        raise ValueError("exit_mode must be fixed, scale_out, or auto")
    return {
        "provider": provider,
        "symbol": symbol,
        "interval": interval,
        "period": period,
        "source": source,
        "exit_mode": exit_mode,
        "swing_length": _bounded_int(body, "swing_length", 5, 1, 50),
        "candle_limit": _bounded_int(body, "candle_limit", 200, 1, 5000),
        "swing_limit": _bounded_int(body, "swing_limit", 50, 1, 1000),
    }


def _spot_identity_error(frame):
    if frame is None:
        return None
    attrs = getattr(frame, "attrs", {}) or {}
    if (attrs.get("symbol") != "XAU/USD" or attrs.get("source") != "spot"
            or attrs.get("provider") != "twelvedata"):
        return "spot feed identity/provider verification failed; no analysis returned"
    return feeds.spot_frame_time_error(frame)


def _futures_identity_error(frame):
    if frame is None:
        return None
    attrs = getattr(frame, "attrs", {}) or {}
    if (attrs.get("symbol") != "GC=F" or attrs.get("source") != "futures"
            or attrs.get("provider") != "yfinance"):
        return "futures feed identity/provider verification failed; no analysis returned"
    return feeds.futures_frame_time_error(frame)


def _response_meta(symbol, source, interval, provider=None, **extra):
    """Build response metadata without hiding the requested/original identity."""
    meta = {
        "symbol": symbol,
        "interval": interval,
        "source": source,
        "data_rows": 0,
    }
    if provider is not None:
        meta["provider"] = provider
    meta.update(extra)
    return meta


def _identity_meta(symbol, source, explicit_market):
    return {
        "requested_symbol": symbol,
        "requested_source": source,
        "original_identity": {"symbol": symbol, "source": source},
        "legacy_default": not explicit_market,
    }


def _error_payload(symbol, source, interval, error, *, provider=None, explicit_market=True,
                   data_quality=None, **extra):
    meta = _response_meta(symbol, source, interval, provider, **_identity_meta(symbol, source, explicit_market))
    if data_quality is not None:
        meta["data_quality"] = data_quality
    meta.update(extra)
    payload = {"ok": False, "error": error, "symbol": symbol, "source": source, "meta": meta}
    if provider is not None:
        payload["provider"] = provider
    return payload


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

    def _is_module2_request(self):
        path = getattr(self, "path", "") or ""
        return path.split("?", 1)[0].rstrip("/") == "/api/module2"

    def _is_quotes_request(self):
        # Vercel's configured Python entrypoint receives every request path.
        # Delegate quote routes without changing their public contract.
        path = getattr(self, "path", "") or ""
        return path.split("?", 1)[0].rstrip("/") == "/api/quotes"

    def _is_live_candle_request(self):
        path = getattr(self, "path", "") or ""
        return path.split("?", 1)[0].rstrip("/") == "/api/live_candle"

    def do_GET(self):
        if self._is_module2_request():
            from api.module2 import handler as module2_handler

            module2_handler.do_GET(self)
            return
        if self._is_live_candle_request():
            from api.live_candle import handler as live_candle_handler

            live_candle_handler.do_GET(self)
            return
        if self._is_quotes_request():
            from api.quotes import handler as quotes_handler

            quotes_handler.do_GET(self)
            return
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
        if self._is_module2_request():
            from api.module2 import handler as module2_handler

            module2_handler.do_POST(self)
            return
        if self._is_live_candle_request():
            from api.live_candle import handler as live_candle_handler

            live_candle_handler.do_POST(self)
            return
        if self._is_quotes_request():
            from api.quotes import handler as quotes_handler

            quotes_handler.do_POST(self)
            return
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
        # Spot cTrader-cache backtests are compute-only over candles supplied
        # by the authenticated Next.js server route: strict identity below,
        # results returned to the caller and stored nowhere (never paper
        # positions, never futures accounts), so no admin key is required.
        # Every other backtest stays admin-authorized GC=F futures only.
        spot_backtest = (
            backtest_requested
            and params["source"] == "cache"
            and params["symbol"] == "XAU/USD"
            and params.get("provider") == "ctrader"
        )
        if backtest_requested and not spot_backtest:
            authorized, status, message = self._authorized_backtest()
            if not authorized:
                self._send_json(status, {"ok": False, "error": message})
                return
            if params["symbol"] != "GC=F":
                self._send_json(400, {"ok": False, "error": "backtests require GC=F futures or an authorized futures cache"})
                return
        # GC=F cache stays reserved for the authorized backtest above. The
        # spot cache is compute-only work over cTrader database candles
        # already read by the authenticated Next.js server (scan persistence
        # remains gated there by claim + save_spot_scan; backtests persist
        # nothing); it never fetches Twelve Data and never substitutes futures.
        spot_cache = (
            params["source"] == "cache"
            and params["symbol"] == "XAU/USD"
            and params.get("provider") == "ctrader"
            and not backtest_requested
        )
        spot_mode = spot_cache or spot_backtest
        if params["source"] == "cache" and not backtest_requested and not spot_cache:
            self._send_json(400, {"ok": False, "error": "source=cache requires an authorized backtest request"})
            return
        if params["source"] == "spot" and backtest_requested:
            self._send_json(400, {"ok": False, "error": "backtests require an authorized GC=F cache or a cTrader spot cache (source=cache, provider=ctrader)"})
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
            fallback_error = None
            cached_records = body.get("candles")
            response_symbol = "XAU/USD" if source == "spot" else "GC=F"
            row_symbol = response_symbol
            row_source = "futures" if source == "cache" else source
            provider = "twelvedata" if source == "spot" else "yfinance" if source in {"futures", "cache"} else None

            if source == "cache":
                expected_identity = (
                    {"symbol": "XAU/USD", "source": "ctrader", "provider": "ctrader"}
                    if spot_mode else
                    {"symbol": "GC=F", "source": "futures", "provider": "yfinance"}
                )
                # Six months of H1 is ~3,060 bars; the cap must cover the
                # longest supported backtest range while still bounding
                # request size. Runtime is bounded by the function duration
                # (service/vercel.json) and the caller's abort timeout.
                if not isinstance(cached_records, list) or not 1 <= len(cached_records) <= 3500:
                    self._send_json(400, {"ok": False, "error": "cached requests require 1–3500 candle records"})
                    return
                for record in cached_records:
                    if not isinstance(record, dict):
                        self._send_json(400, {"ok": False, "error": "cached candles must be objects"})
                        return
                    # Authorized cache consumers may still send legacy OHLCV
                    # rows with omitted identity. Explicit conflicting identity
                    # is never inherited or relabeled.
                    if (("symbol" in record and record["symbol"] != expected_identity["symbol"]) or
                            ("source" in record and record["source"] != expected_identity["source"]) or
                            ("interval" in record and record["interval"] != interval) or
                            ("provider" in record and record["provider"] != expected_identity["provider"])):
                        self._send_json(400, {"ok": False, "error": "cached backtest contains a conflicting market identity"})
                        return
                df = feeds.frame_from_records(cached_records)
                if df is not None:
                    df.attrs.update(
                        symbol=expected_identity["symbol"],
                        source="spot" if spot_mode else "futures",
                        provider=expected_identity["provider"],
                    )
                if spot_mode:
                    used = "spot"
                    response_symbol = "XAU/USD"
                    row_symbol = "XAU/USD"
                    row_source = "spot"
                    provider = "ctrader"
                    fallback_note = "cTrader database spot candles"
                else:
                    used = "cache"
                    fallback_note = "Supabase cached futures candles"
            elif source == "spot":
                df = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
                identity_error = _spot_identity_error(df)
                if identity_error:
                    self._send_json(200, _error_payload(
                        "XAU/USD", "spot", interval, identity_error,
                        provider="twelvedata", explicit_market=True,
                    ))
                    return
                if df is None or len(df) < 30:
                    self._send_json(200, _error_payload(
                        "XAU/USD", "spot", interval,
                        "spot candle data unavailable (Twelve Data); futures fallback is disabled",
                        provider="twelvedata", explicit_market=True,
                    ))
                    return
            else:
                df = feeds.fetch_candles(symbol=symbol, interval=interval, period=period)
                identity_error = _futures_identity_error(df)
                if identity_error:
                    self._send_json(200, _error_payload(
                        "GC=F", "futures", interval, identity_error,
                        provider="yfinance", explicit_market=explicit_market,
                    ))
                    return
                # Only the original no-identity request may try the verified
                # spot fallback. Explicit futures failures stay futures errors.
                if not explicit_market and (df is None or len(df) < 30):
                    spot = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
                    spot_identity_error = _spot_identity_error(spot)
                    if spot_identity_error:
                        fallback_error = spot_identity_error
                    elif spot is not None and len(spot) >= 30:
                        df = spot
                        used = "spot"
                        response_symbol = "XAU/USD"
                        row_symbol = "XAU/USD"
                        row_source = "spot"
                        provider = "twelvedata"
                        fallback_note = "yfinance unavailable, used verified twelvedata spot"
                    else:
                        fallback_error = "verified spot fallback also unavailable or too short"

            if df is None or len(df) < 30:
                if spot_mode:
                    error = "cTrader spot candle data unavailable in database cache; futures fallback is disabled"
                elif source == "spot":
                    error = "spot candle data unavailable (Twelve Data); futures fallback is disabled"
                elif source == "futures" and explicit_market:
                    error = "futures candle data unavailable (yfinance); spot fallback is disabled for explicit requests"
                elif fallback_error:
                    error = f"futures candle data unavailable (yfinance); {fallback_error}"
                else:
                    error = "at least 30 candles are required"
                self._send_json(200, _error_payload(
                    response_symbol, used, interval, error, provider=provider,
                    explicit_market=explicit_market,
                    fallback_note=fallback_note,
                    fallback_error=fallback_error,
                ))
                return

            df, data_quality = feeds.select_closed_candles(df, interval=interval)
            if df is None or len(df) < 30:
                self._send_json(200, _error_payload(
                    response_symbol, used, interval, "at least 30 closed, valid candles are required",
                    provider=provider, explicit_market=explicit_market,
                    data_quality=data_quality, fallback_note=fallback_note,
                    fallback_error=fallback_error,
                ))
                return
            # The minimum applies to the validated history, not to an optional
            # response-size limit supplied by a caller.
            if len(df) > candle_limit:
                data_quality["payload_truncated_candles"] = int(len(df) - candle_limit)
                df = df.tail(candle_limit).reset_index(drop=True)
            else:
                data_quality["payload_truncated_candles"] = 0
            raw_df = df

            analysis = analyze(
                df,
                swing_length=swing_length,
                limit=swing_limit,
                interval=interval,
                exit_mode=params.get("exit_mode", "fixed"),
            )
            analysis_errors = {
                key: value
                for key, value in (analysis.get("meta") or {}).items()
                if key == "error" or key.endswith("_error")
            }
            response_meta = {
                **analysis["meta"],
                **_response_meta(response_symbol, used, interval, provider),
                **_identity_meta(symbol, source, explicit_market),
                "data_quality": data_quality,
                "data_rows": len(df),
                **({"fallback_note": fallback_note} if fallback_note else {}),
                **({"fallback_error": fallback_error} if fallback_error else {}),
                **({"identity_basis": "authorized GC=F/futures cache"} if source == "cache" and not spot_mode else
                   {"identity_basis": "cTrader database spot cache"} if spot_mode else {}),
            }
            payload = {
                "ok": not analysis_errors,
                "symbol": response_symbol,
                "interval": interval,
                "source": used,
                "provider": provider,
                "fetched_at": analysis["meta"].get("fetched_at"),
                "meta": response_meta,
                "candles": candles_to_json(
                    df, limit=candle_limit, symbol=row_symbol, source=row_source, interval=interval,
                    provider=provider,
                ),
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
                    exit_mode=params.get("exit_mode", "fixed"),
                )
                for result in payload["backtests"]:
                    if not isinstance(result, dict):
                        raise ValueError("backtest result rows must be objects")
                    expected_identity = (
                        {"symbol": "XAU/USD", "source": "spot", "interval": interval, "provider": "ctrader"}
                        if spot_mode else
                        {"symbol": "GC=F", "source": "futures", "interval": interval, "provider": "yfinance"}
                    )
                    for key, expected in expected_identity.items():
                        if key in result and result[key] != expected:
                            raise ValueError(f"backtest result contains a conflicting {key}")
                    # The operational engine predates row identity. Label only
                    # after the authorized cache/window has been validated;
                    # never overwrite an explicitly conflicting identity.
                    result.update(expected_identity)
                    result["assumptions"]["data_quality"] = data_quality
                    result["excluded_future_candles"] = data_quality["excluded_future_candles"]
                    result["excluded_incomplete_candles"] = data_quality["excluded_incomplete_candles"]
                payload["meta"]["backtest_seconds"] = round(time.monotonic() - started, 3)
            self._send_json(200, payload)
        except Exception as exc:
            self._send_json(500, {"ok": False, "error": f"analysis service failure: {exc}"})
