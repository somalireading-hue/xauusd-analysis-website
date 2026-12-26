"""Feed contract tests using mocked HTTP responses only."""

from __future__ import annotations

import datetime
import os
import sys
from types import SimpleNamespace
from urllib.parse import parse_qs, urlencode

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

    def fake_get(url, params, timeout):
        captured["url"] = url
        captured["params"] = params
        captured["timeout"] = timeout
        return _Response(
            {
                "meta": {"symbol": "XAU/USD"},
                "values": [
                    _value("2026-01-01 00:00:00", 102.0),
                    _value("2026-01-01T01:00:00+02:00", 101.0),
                ]
            }
        )

    monkeypatch.setattr(requests, "get", fake_get)
    result = feeds.fetch_spot_candles()
    assert result is not None
    query = parse_qs(urlencode(captured["params"]))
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
            {"meta": {"symbol": "XAU/USD"}, "values": [_value("2026-12-19 04:00:00", 3656.0)]}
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
                "meta": {"symbol": "XAU/USD", "exchange_timezone": "America/New_York"},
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
            {"meta": {"symbol": "XAU/USD"}, "values": [_value("2026-01-01 00:00:00", 102.0)]}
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
            {"meta": {"symbol": "XAU/USD"}, "values": [_value("2026-12-18 17:53:00", 3656.0)]}
        ),
    )

    result = feeds.fetch_spot_candles()
    assert result is not None
    assert result["time"].iloc[0].isoformat() == "2026-12-18T17:53:00+00:00"


def test_spot_current_price_uses_quote_endpoint_with_last_trade_time(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    captured = {}
    epoch = int(datetime.datetime(2026, 12, 18, 17, 59, tzinfo=datetime.timezone.utc).timestamp())

    def fake_get(url, params, timeout):
        captured.update(url=url, params=params, timeout=timeout)
        return _Response({"symbol": "XAU/USD", "price": "3658.12", "timestamp": str(epoch)})

    monkeypatch.setattr(requests, "get", fake_get)
    result = feeds.fetch_spot_price()

    assert result["price"] == 3658.12
    assert result["kind"] == "spot" and result["symbol"] == "XAU/USD"
    assert result["quotedAt"] == "2026-12-18T17:59:00Z"
    assert captured["url"] == "https://api.twelvedata.com/quote"
    assert captured["params"] == {"symbol": "XAU/USD", "apikey": "test-key"}
    assert captured["timeout"] == 12
    assert "candles" not in result and "previousClose" not in result


def test_spot_current_price_falls_back_to_price_endpoint_without_timestamp(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    calls = []

    def fake_get(url, params, timeout):
        calls.append(url)
        if url.endswith("/quote"):
            raise requests.HTTPError("quote unavailable")
        return _Response({"symbol": "XAU/USD", "price": "3658.12"})

    monkeypatch.setattr(requests, "get", fake_get)
    result = feeds.fetch_spot_price()

    assert result["price"] == 3658.12
    assert result["quotedAt"] is None  # /price supplies no tick timestamp.
    assert calls == ["https://api.twelvedata.com/quote", "https://api.twelvedata.com/price"]


def test_spot_current_price_is_env_gated_and_never_uses_candles(monkeypatch):
    monkeypatch.delenv("TWELVE_DATA_API_KEY", raising=False)
    monkeypatch.setattr(requests, "get", lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("network called")))
    missing = feeds.fetch_spot_price()
    assert missing["price"] is None
    assert "API key" in missing["error"]

    monkeypatch.setenv("TWELVE_DATA_API_KEY", "test-key")
    monkeypatch.setattr(requests, "get", lambda *args, **kwargs: _Response({"values": [_value("2026-01-01", 100)]}))
    unavailable = feeds.fetch_spot_price()
    assert unavailable["price"] is None
    assert unavailable["symbol"] == "XAU/USD"


def test_futures_current_price_uses_one_second_metadata_window_and_ignores_history(monkeypatch):
    market_time = int(pd.Timestamp("2026-12-18T18:00:00Z").timestamp())
    now = market_time + 60
    captured = {}
    meta = {
        "symbol": "GC=F",
        "instrumentType": "FUTURE",
        "isCMEFuture": True,
        "exchangeName": "CMX",
        "fullExchangeName": "COMEX",
        "shortName": "Gold Feb 27",
        "currency": "USD",
        "regularMarketPrice": 3660.5,
        "regularMarketTime": market_time,
        "chartPreviousClose": 1.0,
        "previousClose": 1.0,
    }

    def fake_get(url, params, headers, timeout):
        captured.update(url=url, params=params, headers=headers, timeout=timeout)
        return _Response({"chart": {"result": [{
            "meta": meta,
            # Even if a provider includes arrays, none may become the quote.
            "timestamp": [market_time - 86400],
            "indicators": {"quote": [{"close": [1.0]}]},
        }], "error": None}})

    monkeypatch.setattr(feeds, "time", SimpleNamespace(time=lambda: now))
    monkeypatch.setattr(requests, "get", fake_get)
    result = feeds.fetch_futures_price()

    assert captured["url"] == "https://query1.finance.yahoo.com/v8/finance/chart/GC=F"
    assert captured["params"] == {
        "period1": now, "period2": now + 1, "interval": "1m", "includePrePost": "false",
    }
    assert "range" not in captured["params"]
    assert captured["timeout"] == 12
    assert result["price"] == 3660.5
    assert result["kind"] == "futures" and result["symbol"] == "GC=F"
    assert result["contract"] == "Gold Feb 27"
    assert result["quotedAt"] == "2026-12-18T18:00:00Z"
    assert result["marketState"] is None and result["delayMinutes"] is None
    assert "previousClose" not in result and "candles" not in result


def test_futures_current_price_rejects_wrong_identity_and_missing_quote(monkeypatch):
    base = {
        "symbol": "GC=F", "instrumentType": "FUTURE", "isCMEFuture": True,
        "exchangeName": "CMX", "fullExchangeName": "COMEX", "shortName": "Gold Feb 27",
        "currency": "USD", "regularMarketPrice": 3660.5,
        "regularMarketTime": int(pd.Timestamp("2026-12-18T18:00:00Z").timestamp()),
    }
    missing_price = {key: value for key, value in base.items() if key != "regularMarketPrice"}
    infos = [
        {**base, "instrumentType": "ETF"},
        {**base, "symbol": "XAU/USD"},
        {**base, "isCMEFuture": False},
        {**base, "shortName": "Silver"},
        {**base, "regularMarketTime": None},
        missing_price,
    ]
    for info in infos:
        monkeypatch.setattr(
            requests, "get",
            lambda *args, **kwargs: _Response({"chart": {"result": [{"meta": info}], "error": None}}),
        )
        result = feeds.fetch_futures_price()
        assert result["price"] is None
        assert result["symbol"] == "GC=F"
        assert result["provider"] == "Yahoo Finance"


def test_current_quotes_isolates_one_provider_failure(monkeypatch):
    monkeypatch.setattr(feeds, "fetch_spot_price", lambda symbol: {
        "kind": "spot", "symbol": symbol, "price": 3658.12, "provider": "Twelve Data",
    })
    monkeypatch.setattr(feeds, "fetch_futures_price", lambda symbol: {
        "kind": "futures", "symbol": symbol, "price": None, "provider": "Yahoo Finance",
        "error": "unavailable",
    })

    result = feeds.fetch_current_quotes()

    assert result["ok"] is False
    assert [(quote["kind"], quote["symbol"]) for quote in result["quotes"]] == [
        ("spot", "XAU/USD"), ("futures", "GC=F"),
    ]
    assert result["quotes"][0]["price"] == 3658.12
    assert result["quotes"][1]["price"] is None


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


def _yfinance_frame(multiindex=False):
    index = pd.date_range(
        "2026-12-18T00:00:00Z", periods=3, freq="h", tz="UTC", name="Datetime",
    )
    if multiindex:
        columns = pd.MultiIndex.from_product(
            [["Open", "High", "Low", "Close", "Volume"], ["GC=F"]],
        )
    else:
        columns = ["Open", "High", "Low", "Close", "Volume"]
    return pd.DataFrame(
        [[100.0, 101.0, 99.0, 100.5, 1000]] * 3,
        index=index,
        columns=columns,
    )


def test_yfinance_frame_normalizes_title_case_and_multiindex():
    for multiindex in (False, True):
        result = feeds._frame_from_yf(_yfinance_frame(multiindex))
        assert result is not None
        assert list(result.columns) == ["time", "open", "high", "low", "close", "volume"]
        assert result["close"].tolist() == [100.5, 100.5, 100.5]
        assert str(result["time"].dt.tz) == "UTC"


def test_yfinance_fetch_accepts_multiindex_and_preserves_identity(monkeypatch):
    frame = _yfinance_frame(multiindex=True)
    fake_yfinance = SimpleNamespace(download=lambda *args, **kwargs: frame)
    monkeypatch.setitem(sys.modules, "yfinance", fake_yfinance)
    monkeypatch.setattr(feeds, "_utc_now", lambda: pd.Timestamp("2026-12-18T05:00:00Z"))

    result = feeds.fetch_futures_candles(period="5d")

    assert result is not None
    assert result.shape == (3, 6)
    assert result.attrs == {"symbol": "GC=F", "source": "futures", "provider": "yfinance"}
