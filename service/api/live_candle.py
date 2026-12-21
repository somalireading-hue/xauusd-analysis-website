"""Read-only, verified forming XAU/USD spot candles for the dashboard.

GET /api/live_candle?interval=1h|4h returns one provider-supplied forming
candle. It never runs analysis, writes to Supabase, or substitutes futures.
"""

import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib import feeds  # noqa: E402

ALLOWED_INTERVALS = {"1h", "4h"}


def _query_value(query, key):
    values = query.get(key)
    if values is None:
        return None
    if len(values) != 1:
        raise ValueError(f"{key} must be provided once")
    return values[0]


class handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 - do not log request headers/keys
        return

    def _send_json(self, status, payload):
        import json

        body = json.dumps(payload, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        try:
            query = parse_qs(urlsplit(getattr(self, "path", "") or "").query, keep_blank_values=True)
            symbol = _query_value(query, "symbol")
            source = _query_value(query, "source")
            interval = _query_value(query, "interval")
            symbol = "XAU/USD" if symbol is None else symbol
            source = "spot" if source is None else source
            interval = "1h" if interval is None else interval
            if symbol != "XAU/USD" or source != "spot":
                raise ValueError("live candles require XAU/USD spot; futures are not supported")
            if interval not in ALLOWED_INTERVALS:
                raise ValueError("interval must be 1h or 4h")
        except ValueError as exc:
            self._send_json(400, {"ok": False, "error": str(exc), "candle": None})
            return

        self._send_json(200, feeds.fetch_spot_live_candle(symbol="XAU/USD", interval=interval))

    def do_POST(self):
        self._send_json(405, {"ok": False, "error": "use GET /api/live_candle"})
