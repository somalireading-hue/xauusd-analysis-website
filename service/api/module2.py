"""Read-only XAU/USD 5m spot candle endpoint for the Module 2 NY-midnight engine.

GET /api/module2?symbol=XAU/USD&source=spot&interval=5m&outputsize=5000
Returns validated, fully elapsed 5m UTC spot bars and a quality report. Never
runs the SMC scanner, never writes to Supabase, and never substitutes futures.
"""

from __future__ import annotations

import datetime
import os
import sys
from http.server import BaseHTTPRequestHandler
from urllib.parse import parse_qs, urlsplit

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib import feeds, m2_feed  # noqa: E402


def _now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _query_value(query, key):
    values = query.get(key)
    if values is None:
        return None
    if len(values) != 1:
        raise ValueError(f"{key} must be provided once")
    return values[0]


def _identity_error(frame) -> str | None:
    attrs = getattr(frame, "attrs", {}) or {}
    if attrs.get("symbol") != "XAU/USD" or attrs.get("source") != "spot" or attrs.get("provider") != "twelvedata":
        return "spot feed identity/provider verification failed; no candles returned"
    return feeds.spot_frame_time_error(frame)


class handler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):  # noqa: A002 - never log headers/keys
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

    def _base_payload(self, now):
        return {
            "symbol": "XAU/USD",
            "interval": "5m",
            "intervalSeconds": m2_feed.M2_INTERVAL_SECONDS,
            "source": "spot",
            "provider": "twelvedata",
            "asOf": int(now.timestamp()),
            "fetchedAt": m2_feed.utc_iso(now),
        }

    def do_GET(self):
        now = _now()
        base = self._base_payload(now)
        try:
            query = parse_qs(urlsplit(getattr(self, "path", "") or "").query, keep_blank_values=True)
            symbol = _query_value(query, "symbol")
            source = _query_value(query, "source")
            interval = _query_value(query, "interval")
            outputsize_raw = _query_value(query, "outputsize")
            symbol = "XAU/USD" if symbol is None else symbol
            source = "spot" if source is None else source
            interval = "5m" if interval is None else interval
            if symbol != "XAU/USD" or source != "spot":
                raise ValueError("module2 candles require XAU/USD spot; futures are not supported")
            if interval != "5m":
                raise ValueError("module2 candles interval must be 5m")
            outputsize = m2_feed.M2_DEFAULT_OUTPUTSIZE
            if outputsize_raw is not None:
                try:
                    outputsize = int(outputsize_raw)
                except (TypeError, ValueError) as exc:
                    raise ValueError("outputsize must be an integer") from exc
                if str(outputsize) != outputsize_raw.strip():
                    raise ValueError("outputsize must be an integer")
                if not m2_feed.M2_MIN_OUTPUTSIZE <= outputsize <= m2_feed.M2_MAX_OUTPUTSIZE:
                    raise ValueError(
                        f"outputsize must be between {m2_feed.M2_MIN_OUTPUTSIZE} and {m2_feed.M2_MAX_OUTPUTSIZE}"
                    )
        except ValueError as exc:
            self._send_json(400, {**base, "ok": False, "error": str(exc), "candles": []})
            return

        try:
            df = feeds.fetch_spot_candles(
                symbol="XAU/USD",
                interval="5m",
                period="1mo",
                outputsize=outputsize,
                require_interval=True,
            )
        except Exception:  # network/feed boundary fails soft without leaking keys
            df = None

        if df is None or len(df) == 0:
            reason = feeds._SPOT_CANDLE_LAST_ERROR.get() or "Twelve Data spot 5m candles unavailable"
            self._send_json(200, {
                **base, "ok": False, "error": reason, "candles": [], "dataQuality": None,
            })
            return

        identity_error = _identity_error(df)
        if identity_error:
            self._send_json(200, {
                **base, "ok": False, "error": identity_error, "candles": [], "dataQuality": None,
            })
            return

        clean, report = m2_feed.select_closed_5m_bars(df, now=now)
        if m2_feed.has_hard_quality_failure(report):
            self._send_json(200, {
                **base,
                "ok": False,
                "error": "Spot 5m provider history failed duplicate/alignment/OHLC validation",
                "candles": [],
                "dataQuality": report,
            })
            return
        if len(clean) < m2_feed.M2_MIN_BARS:
            self._send_json(200, {
                **base,
                "ok": False,
                "error": f"Only {len(clean)} closed 5m spot bars available (need at least {m2_feed.M2_MIN_BARS})",
                "candles": [],
                "dataQuality": report,
            })
            return

        self._send_json(200, {
            **base,
            "ok": True,
            "error": None,
            "count": int(len(clean)),
            "candles": m2_feed.bars_to_records(clean),
            "dataQuality": report,
        })

    def do_POST(self):
        now = _now()
        self._send_json(405, {**self._base_payload(now), "ok": False, "error": "use GET /api/module2", "candles": []})
