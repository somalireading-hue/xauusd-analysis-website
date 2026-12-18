"""XAU/USD SMC analysis service — Vercel Python serverless function.

Contract (POST /api/analyze):
  body: {"symbol": "GC=F", "interval": "1h", "period": "1mo",
         "swing_length": 5, "source": "futures" | "spot"}
  returns 200 JSON: full analysis payload (swings, BOS/CHOCH, order blocks,
                     FVG, liquidity, waves, signals, meta)
  failure returns 500 with {"error": "..."} — never hangs silently.

Design notes:
  * Compute-only — never writes to the database. The Next.js cron orchestrates
    persistence (Supabase), keeping the service stateless.
  * Fails soft: network/data failures return 200 with meta.error so the
    dashboard can render an honest "degraded" state instead of a crash.
"""

import sys
import os
import json
from http.server import BaseHTTPRequestHandler

# Make the project root importable regardless of CWD.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

os.environ.setdefault("SMC_CREDIT", "0")

from lib import feeds  # noqa: E402
from lib.analysis import analyze, candles_to_json  # noqa: E402


MAX_BODY_BYTES = 64 * 1024
ALLOWED_INTERVALS = {"1h", "4h", "1d", "1wk"}
ALLOWED_SOURCES = {"futures", "spot"}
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
    return {
        "symbol": symbol,
        "interval": interval,
        "period": period,
        "source": source,
        "swing_length": _bounded_int(body, "swing_length", 5, 1, 50),
        "candle_limit": _bounded_int(body, "candle_limit", 200, 1, 5000),
        "swing_limit": _bounded_int(body, "swing_limit", 50, 1, 1000),
    }


class handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 - silence per-request spam
        return

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self._send_json(
            200,
            {
                "ok": True,
                "service": "xauusd-smc-service",
                "endpoint": "POST /api/analyze",
            },
        )

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length < 0 or length > MAX_BODY_BYTES:
                raise ValueError("invalid request size")
            raw = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8")) if raw else {}
            params = _request_params(body)
        except (ValueError, TypeError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            self._send_json(400, {"ok": False, "error": f"invalid request: {exc}"})
            return

        symbol = params["symbol"]
        interval = params["interval"]
        period = params["period"]
        swing_length = params["swing_length"]
        source = params["source"]
        candle_limit = params["candle_limit"]
        swing_limit = params["swing_limit"]

        try:
            used = source
            df = None
            fallback_note = None

            if source == "spot":
                df = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
            else:
                df = feeds.fetch_candles(symbol=symbol, interval=interval, period=period)
                # Resilient dual-feed: if Yahoo Finance fails or returns too few
                # rows, fall back to the Twelve Data spot feed (if an API key is
                # configured). The payload reports which feed actually served the
                # data.
                if df is None or len(df) < 30:
                    spot = feeds.fetch_spot_candles(symbol="XAU/USD", interval=interval, period=period)
                    if spot is not None and len(spot) >= 30:
                        df = spot
                        fallback_note = "yfinance unavailable, used twelvedata spot"
                        used = "spot"

            if df is None or len(df) < 30:
                self._send_json(
                    200,
                    {
                        "ok": False,
                        "error": "candle data unavailable (yfinance/Twelve Data)",
                        "meta": {"symbol": symbol, "interval": interval, "source": source, "data_rows": 0},
                    },
                )
                return

            analysis = analyze(df, swing_length=swing_length, limit=swing_limit)
            payload = {
                "ok": True,
                "symbol": symbol if used != "spot" else "XAU/USD",
                "interval": interval,
                "source": used,
                "fetched_at": analysis["meta"].get("fetched_at"),
                "meta": {
                    **analysis["meta"],
                    "symbol": symbol if used != "spot" else "XAU/USD",
                    "interval": interval,
                    "source": used,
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
                "momentum": analysis["momentum"],
                "exhaustion": analysis["exhaustion"],
                "wave_direction": analysis["wave_direction"],
            }
            self._send_json(200, payload)
        except Exception as e:
            self._send_json(500, {"ok": False, "error": f"analysis service failure: {e}"})
