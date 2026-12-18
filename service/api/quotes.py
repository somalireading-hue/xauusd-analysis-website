"""Current-only gold spot and futures quotes — Vercel Python function.

GET /api/quotes returns exactly two fixed instruments: XAU/USD spot and GC=F
futures. It never requests a historical range, uses candle series, runs analysis,
or writes to Supabase.
Provider failures are reported per quote so one feed cannot impersonate the other.
"""

import os
import sys
import json
from http.server import BaseHTTPRequestHandler

# Make the project root importable regardless of CWD.
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib import feeds  # noqa: E402


class handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 - silence per-request spam
        return

    def _send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, max-age=0")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        try:
            self._send_json(200, feeds.fetch_current_quotes())
        except Exception as exc:  # noqa: BLE001 - HTTP boundary
            print(f"[quotes] current quote failure: {type(exc).__name__}")
            self._send_json(500, {"ok": False, "error": "quote service failure"})

    def do_POST(self):
        self._send_json(405, {"ok": False, "error": "use GET /api/quotes"})
