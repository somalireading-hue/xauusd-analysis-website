"""Current-quote HTTP boundary tests; all providers are mocked."""

from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api import quotes as api  # noqa: E402


def test_get_returns_only_the_current_quote_payload(monkeypatch):
    payload = {
        "ok": True,
        "fetchedAt": "2026-12-18T18:00:00Z",
        "quotes": [
            {"kind": "spot", "symbol": "XAU/USD", "price": 3658.12},
            {"kind": "futures", "symbol": "GC=F", "price": 3660.5},
        ],
    }
    monkeypatch.setattr(api.feeds, "fetch_current_quotes", lambda: payload)
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: (_ for _ in ()).throw(AssertionError("history requested")))
    instance = object.__new__(api.handler)
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))

    instance.do_GET()

    assert responses == [(200, payload)]


def test_post_is_not_a_quote_or_scan_endpoint():
    instance = object.__new__(api.handler)
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))

    instance.do_POST()

    assert responses[0][0] == 405
    assert responses[0][1]["ok"] is False
