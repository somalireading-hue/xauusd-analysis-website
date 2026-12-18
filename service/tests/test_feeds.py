"""Feed contract tests using mocked HTTP responses only."""

from __future__ import annotations

import os
import sys
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit

import pandas as pd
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


def test_twelvedata_rejects_future_bar_open(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    monkeypatch.setattr(feeds, "_utc_now", lambda: pd.Timestamp("2026-12-18T17:48:00Z"))
    monkeypatch.setattr(
        requests,
        "get",
        lambda *args, **kwargs: _Response(
            {"values": [_value("2026-12-19 04:00:00", 3656.0)]}
        ),
    )

    assert feeds.fetch_spot_candles() is None


def test_twelvedata_daily_and_weekly_use_documented_exchange_timezone(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    monkeypatch.setattr(feeds, "_utc_now", lambda: pd.Timestamp("2026-01-03T00:00:00Z"))
    monkeypatch.setattr(
        requests,
        "get",
        lambda *args, **kwargs: _Response(
            {
                "meta": {"exchange_timezone": "America/New_York"},
                "values": [_value("2026-01-01 00:00:00", 102.0)],
            }
        ),
    )

    for interval in ("1d", "1wk"):
        result = feeds.fetch_spot_candles(interval=interval)
        assert result is not None
        assert result["time"].iloc[0].isoformat() == "2026-01-01T05:00:00+00:00"


def test_twelvedata_daily_and_weekly_reject_missing_exchange_timezone(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    monkeypatch.setattr(
        requests,
        "get",
        lambda *args, **kwargs: _Response(
            {"meta": {}, "values": [_value("2026-01-01 00:00:00", 102.0)]}
        ),
    )

    for interval in ("1d", "1wk"):
        assert feeds.fetch_spot_candles(interval=interval) is None


def test_twelvedata_allows_current_bar_within_clock_skew(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    monkeypatch.setattr(feeds, "_utc_now", lambda: pd.Timestamp("2026-12-18T17:48:00Z"))
    monkeypatch.setattr(
        requests,
        "get",
        lambda *args, **kwargs: _Response(
            {"values": [_value("2026-12-18 17:53:00", 3656.0)]}
        ),
    )

    result = feeds.fetch_spot_candles()
    assert result is not None
    assert result["time"].iloc[0].isoformat() == "2026-12-18T17:53:00+00:00"


def test_yfinance_also_rejects_future_bar_open(monkeypatch):
    future = pd.Timestamp("2026-12-19T04:00:00Z")
    frame = pd.DataFrame(
        {"Open": [1.0], "High": [2.0], "Low": [0.5], "Close": [1.5], "Volume": [10]},
        index=pd.DatetimeIndex([future], name="Datetime"),
    )
    fake_yfinance = SimpleNamespace(download=lambda *args, **kwargs: frame)
    monkeypatch.setitem(sys.modules, "yfinance", fake_yfinance)
    monkeypatch.setattr(feeds, "_utc_now", lambda: pd.Timestamp("2026-12-18T17:48:00Z"))

    assert feeds.fetch_futures_candles() is None
