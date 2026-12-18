"""Feed contract tests using mocked HTTP responses only."""

from __future__ import annotations

import os
import sys
from urllib.parse import parse_qs, urlsplit

import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib import feeds  # noqa: E402


class _Response:
    def __init__(self, payload):
        self.payload = payload

    def raise_for_status(self):
        return None

    def json(self):
        return self.payload


def _value(timestamp, close):
    return {
        "datetime": timestamp,
        "open": str(close - 0.5),
        "high": str(close + 1.0),
        "low": str(close - 1.0),
        "close": str(close),
        "volume": "123",
    }


def test_twelvedata_requests_and_parses_explicit_utc(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    captured = {}

    def fake_get(url, timeout):
        captured["url"] = url
        captured["timeout"] = timeout
        return _Response(
            {
                "values": [
                    _value("2026-01-01 00:00:00", 102.0),
                    _value("2026-01-01T01:00:00+02:00", 101.0),
                ]
            }
        )

    monkeypatch.setattr(requests, "get", fake_get)
    result = feeds.fetch_spot_candles()
    assert result is not None
    query = parse_qs(urlsplit(captured["url"]).query)
    assert query["symbol"] == ["XAU/USD"]
    assert query["interval"] == ["1h"]
    assert query["timezone"] == ["UTC"]
    assert query["order"] == ["asc"]
    assert captured["timeout"] == 30
    assert str(result["time"].dt.tz) == "UTC"
    assert [value.isoformat() for value in result["time"]] == [
        "2025-12-31T23:00:00+00:00",
        "2026-01-01T00:00:00+00:00",
    ]
    assert result["close"].tolist() == [101.0, 102.0]


def test_twelvedata_is_env_gated_and_fail_soft(monkeypatch):
    monkeypatch.delenv("TWELVE_DATA_API_KEY", raising=False)
    monkeypatch.setattr(requests, "get", lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("network called")))
    assert feeds.fetch_spot_candles() is None

    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    monkeypatch.setattr(requests, "get", lambda *args, **kwargs: (_ for _ in ()).throw(OSError("offline")))
    assert feeds.fetch_spot_candles() is None
