"""Tests for the separate read-only Module 2 5m spot candle endpoint."""

from __future__ import annotations

import datetime
import importlib
import json
import os
import sys
from unittest.mock import Mock, patch

import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("SMC_CREDIT", "0")

from lib import feeds, m2_feed  # noqa: E402

module2_api = importlib.import_module("api.module2")
analyze_api = importlib.import_module("api.analyze")

UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 21, 12, 17, 30, tzinfo=UTC)


def _frame(start: datetime.datetime, count: int, step_seconds=300, start_price=3600.0):
    rows = []
    for i in range(count):
        t = start + datetime.timedelta(seconds=step_seconds * i)
        base = start_price + i * 0.5
        rows.append({
            "time": pd.Timestamp(t),
            "open": base,
            "high": base + 2.0,
            "low": base - 2.0,
            "close": base + 1.0,
            "volume": 0.0,
        })
    frame = pd.DataFrame(rows)
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    return frame


def _get(path="/api/module2", now=NOW, df=None, spot_return_set=True):
    handler = module2_api.handler.__new__(module2_api.handler)
    handler.path = path
    sent = {}
    handler._send_json = lambda status, payload: sent.update(status=status, payload=payload)
    with patch.object(module2_api, "_now", return_value=now), patch.object(
        module2_api.feeds, "fetch_spot_candles", return_value=df if spot_return_set else _frame(
            datetime.datetime(2026, 12, 20, 12, 0, tzinfo=UTC), 240
        )
    ) as spot:
        handler.do_GET()
    return sent, spot


def test_module2_uses_readonly_5m_spot_and_closed_only_filter():
    # 20:00 UTC start is 5h before 12:00 UTC? Use 06:00 UTC -> 10:00 UTC (48 bars) + 10:00..11:55.
    start = datetime.datetime(2026, 12, 21, 4, 0, tzinfo=UTC)
    df = _frame(start, 100)  # 04:00 .. 12:15 opens; now is 12:17:30 UTC -> 12:15 bar still forming
    sent, spot = _get("/api/module2?symbol=XAU%2FUSD&source=spot&interval=5m&outputsize=5000", df=df)
    assert sent["status"] == 200
    payload = sent["payload"]
    assert payload["ok"] is True, payload
    assert payload["interval"] == "5m" and payload["intervalSeconds"] == 300
    assert payload["symbol"] == "XAU/USD" and payload["source"] == "spot" and payload["provider"] == "twelvedata"
    assert payload["asOf"] == int(NOW.timestamp())
    # 04:00 .. 12:10 inclusive = 99 closed bars (12:10 + 5m = 12:15 <= 12:17:30; 12:15 + 5m = 12:20 > now)
    assert payload["count"] == 99 == len(payload["candles"])
    assert payload["dataQuality"]["excluded_incomplete_candles"] == 1
    for row in payload["candles"]:
        assert row["time"] % 300 == 0
        assert row["time"] + 300 <= payload["asOf"]
        assert row["high"] >= max(row["open"], row["close"]) and row["low"] <= min(row["open"], row["close"])
    spot.assert_called_once_with(
        symbol="XAU/USD", interval="5m", period="1mo", outputsize=5000, require_interval=True,
    )


def test_module2_rejects_futures_or_non5m_without_fetching():
    for path in (
        "/api/module2?symbol=GC%3DF&source=futures",
        "/api/module2?source=futures",
        "/api/module2?interval=1h",
        "/api/module2?outputsize=99999",
        "/api/module2?outputsize=abc",
        "/api/module2?source=spot&source=spot",
    ):
        sent, spot = _get(path, df=_frame(datetime.datetime(2026, 12, 21, 4, 0, tzinfo=UTC), 100))
        assert sent["status"] == 400, path
        assert sent["payload"]["ok"] is False
        spot.assert_not_called()


def test_module2_rejects_duplicates_or_bad_ohlc_instead_of_partial_window():
    base = datetime.datetime(2026, 12, 21, 4, 0, tzinfo=UTC)
    dup = _frame(base, 100)
    dup.loc[50, "time"] = dup.loc[49, "time"]
    sent, _ = _get(df=dup)
    assert sent["status"] == 200 and sent["payload"]["ok"] is False
    assert sent["payload"]["candles"] == []

    bad = _frame(base, 100)
    bad.loc[30, "high"] = bad.loc[30, "low"] - 5
    sent, _ = _get(df=bad)
    assert sent["payload"]["ok"] is False and sent["payload"]["candles"] == []


def test_module2_fails_soft_without_futures_fallback():
    sent, _ = _get(df=None)
    assert sent["status"] == 200 and sent["payload"]["ok"] is False and sent["payload"]["candles"] == []


def test_analyze_entrypoint_delegates_module2_and_keeps_5m_out_of_post_analyze():
    module2_handler_cls = module2_api.handler
    called = {}
    original = module2_handler_cls.do_GET
    module2_handler_cls.do_GET = lambda self: called.setdefault("get", self.path)
    try:
        inst = analyze_api.handler.__new__(analyze_api.handler)
        inst.path = "/api/module2?interval=5m"
        inst.do_GET()
        assert called["get"] == "/api/module2?interval=5m"
    finally:
        module2_handler_cls.do_GET = original

    raw = json.dumps({"symbol": "XAU/USD", "source": "spot", "interval": "5m"}).encode()
    post = analyze_api.handler.__new__(analyze_api.handler)
    post.headers = {"Content-Length": str(len(raw))}
    post.rfile = __import__("io").BytesIO(raw)
    post.path = "/api/analyze"
    out = {}
    post._send_json = lambda status, payload: out.update(status=status, payload=payload)
    post.do_POST()
    assert out["status"] == 400 and "interval" in out["payload"]["error"]


def test_fetch_spot_candles_maps_5m_to_5min_utc_and_checks_meta_interval(monkeypatch):
    monkeypatch.setenv("TWELVE_DATA_API_KEY", "secret-test-key")
    monkeypatch.setattr(feeds, "_utc_now", lambda: pd.Timestamp("2026-12-21T12:00:00Z"))
    captured = {}

    def fake_get(url, params, timeout):
        captured.update(params)
        response = Mock()
        response.raise_for_status.return_value = None
        response.json.return_value = {
            "meta": {"symbol": "XAU/USD", "interval": "5min"},  # no exchange_timezone needed: intraday UTC
            "values": [{
                "datetime": "2026-12-21 05:00:00",
                "open": "3666.00", "high": "3668.65", "low": "3653.64", "close": "3659.82",
            }],
            "status": "ok",
        }
        return response

    with patch("requests.get", side_effect=fake_get):
        result = feeds.fetch_spot_candles(interval="5m", require_interval=True)
    assert result is not None and len(result) == 1
    assert captured["interval"] == "5min" and captured["timezone"] == "UTC" and captured["order"] == "asc"
    assert result["time"].iloc[0].isoformat() == "2026-12-21T05:00:00+00:00"

    def wrong_interval(url, params, timeout):
        r = fake_get(url, params, timeout)
        r.json.return_value["meta"]["interval"] = "15min"
        return r

    with patch("requests.get", side_effect=wrong_interval):
        assert feeds.fetch_spot_candles(interval="5m", require_interval=True) is None
    assert feeds.fetch_spot_candles(interval="3m", require_interval=True) is None
