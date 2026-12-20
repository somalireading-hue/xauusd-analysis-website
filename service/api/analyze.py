"""XAU/USD SMC analysis service — Vercel Python serverless function.

Contract (POST /api/analyze):
  body: {"symbol": "XAU/USD", "interval": "1h", "period": "1mo",
         "swing_length": 5, "source": "spot"}
  returns 200 JSON: full analysis payload (swings, BOS/CHOCH, order blocks,
                     FVG, liquidity, waves, signals, meta)
  failures return ok: false with an error (400 for non-spot requests, 200 for
  unavailable data, 500 for analysis failures) — never hangs silently.

Design notes:
  * Compute-only — never writes to the database. The Next.js cron orchestrates
    persistence (Supabase), keeping the service stateless.
  * Spot only: XAU/USD from Twelve Data. Futures requests and futures
    substitution are rejected; unavailable spot data returns ok: false.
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
            raw = self.rfile.read(length) if length > 0 else b"{}"
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            self._send_json(400, {"ok": False, "error": "invalid JSON body"})
            return

        symbol = str(body.get("symbol", "XAU/USD")).upper()
        interval = body.get("interval", "1h")
        period = body.get("period", "1mo")
        swing_length = int(body.get("swing_length", 5))
        source = str(body.get("source", "spot")).lower()
        candle_limit = int(body.get("candle_limit", 200))
        swing_limit = int(body.get("swing_limit", 50))

        if symbol != "XAU/USD" or source != "spot":
            self._send_json(
                400,
                {
                    "ok": False,
                    "error": "only XAU/USD spot data is supported; futures substitution is disabled",
                    "meta": {"symbol": symbol, "interval": interval, "source": source, "data_rows": 0},
                },
            )
            return

        try:
            df = feeds.fetch_spot_candles(symbol=symbol, interval=interval, period=period)
            if df is not None and (
                df.attrs.get("symbol") != "XAU/USD" or df.attrs.get("source") != "spot"
            ):
                self._send_json(
                    200,
                    {
                        "ok": False,
                        "error": "spot feed identity verification failed; no analysis returned",
                        "meta": {"symbol": symbol, "interval": interval, "source": "spot", "data_rows": 0},
                    },
                )
                return

            time_error = feeds.spot_frame_time_error(df) if df is not None else None
            if time_error:
                self._send_json(
                    200,
                    {
                        "ok": False,
                        "error": time_error,
                        "meta": {"symbol": "XAU/USD", "interval": interval, "source": "spot", "data_rows": 0},
                    },
                )
                return

            if df is None or len(df) < 30:
                self._send_json(
                    200,
                    {
                        "ok": False,
                        "error": "spot candle data unavailable (Twelve Data); futures fallback is disabled",
                        "meta": {"symbol": symbol, "interval": interval, "source": "spot", "data_rows": 0},
                    },
                )
                return

            analysis = analyze(df, swing_length=swing_length, limit=swing_limit)
            payload = {
                "ok": True,
                "symbol": "XAU/USD",
                "interval": interval,
                "source": "spot",
                "fetched_at": analysis["meta"].get("fetched_at"),
                "meta": {
                    **analysis["meta"],
                    "symbol": "XAU/USD",
                    "interval": interval,
                    "source": "spot",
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
