"""Read-only live spot history tests; all provider and engine I/O is mocked."""

from __future__ import annotations

import datetime
import os
import sys
from unittest.mock import patch

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api import live_candle as api  # noqa: E402
from lib import feeds  # noqa: E402

UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 20, 23, 43, 31, tzinfo=UTC)


def _frame(interval="1h", closed_count=40):
    seconds = feeds.INTERVAL_SECONDS[interval]
    forming = NOW.replace(minute=0, second=0, microsecond=0)
    if interval == "4h":
        forming = forming.replace(hour=20)
    start = forming - pd.Timedelta(seconds=seconds * closed_count)
    rows = []
    for index in range(closed_count + 1):
        close = 3600 + index * 2
        rows.append({
            "time": start + pd.Timedelta(seconds=seconds * index),
            "open": close - 1,
            "high": close + 4,
            "low": close - 4,
            "close": close,
            "volume": 10 + index,
        })
    frame = pd.DataFrame(rows)
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    return frame


def _run(frame, now=NOW, interval="1h"):
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch.object(
        feeds, "fetch_spot_candles", return_value=frame,
    ) as fetch, patch("lib.analysis.analyze", side_effect=AssertionError("engine must not run")) as engine:
        payload = feeds.fetch_spot_live_history(now=now, interval=interval)
    return payload, fetch, engine


def test_history_returns_closed_and_forming_rows_without_running_analysis():
    payload, fetch, engine = _run(_frame())

    assert payload["ok"] is True
    assert payload["historyFresh"] is True
    assert payload["candle"]["status"] == "forming"
    assert payload["candle"]["closed"] is False
    assert payload["history"][-2]["status"] == "closed"
    assert payload["history"][-2]["closed"] is True
    assert payload["history"][-1]["status"] == "forming"
    assert payload["history"][-1]["closed"] is False
    assert "provisional" not in payload
    assert "signals" not in payload
    fetch.assert_called_once_with(
        symbol="XAU/USD", interval="1h", outputsize=200, require_interval=True,
    )
    engine.assert_not_called()


def test_closed_only_history_is_valid_but_not_a_forming_candle():
    now = datetime.datetime(2026, 12, 20, 23, 2, tzinfo=UTC)
    frame = _frame(closed_count=2)
    # The frame's last row is 23:00, which is still forming at 23:02. Use a
    # closed-only window ending at 22:00 instead.
    frame = frame.iloc[:-1].copy()
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    payload, _, engine = _run(frame, now=now)

    assert payload["ok"] is True
    assert payload["candle"] is None
    assert payload["historyFresh"] is True
    assert all(row["closed"] for row in payload["history"])
    engine.assert_not_called()


def test_stale_history_is_explicitly_not_fresh():
    payload, _, _ = _run(_frame(), now=NOW + datetime.timedelta(days=3))

    assert payload["ok"] is True
    assert payload["historyFresh"] is False
    assert payload["candle"] is None


def test_invalid_history_never_returns_a_partial_or_fallback_payload():
    duplicate = _frame()
    duplicate = pd.concat([duplicate, duplicate.iloc[[-1]]], ignore_index=True)
    duplicate.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    payload, _, engine = _run(duplicate)
    assert payload["ok"] is False
    assert payload["history"] == []
    assert payload["candle"] is None
    engine.assert_not_called()

    invalid = _frame()
    invalid.loc[invalid.index[2], "high"] = invalid.loc[invalid.index[2], "low"] - 1
    payload, _, _ = _run(invalid)
    assert payload["ok"] is False
    assert payload["history"] == []


def test_history_http_option_is_separate_from_provisional_analysis():
    instance = object.__new__(api.handler)
    instance.path = "/api/live_candle?interval=4h&history=1"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))
    expected = {"ok": True, "history": [], "candle": None}
    with patch.object(api.feeds, "fetch_spot_live_history", return_value=expected) as history, patch.object(
        api.feeds, "fetch_spot_provisional_payload"
    ) as provisional, patch.object(api.feeds, "fetch_spot_live_candle") as live:
        instance.do_GET()

    assert responses == [(200, expected)]
    history.assert_called_once_with(symbol="XAU/USD", interval="4h")
    provisional.assert_not_called()
    live.assert_not_called()

    instance = object.__new__(api.handler)
    instance.path = "/api/live_candle?history=1&analysis=1"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))
    with patch.object(api.feeds, "fetch_spot_live_history") as history:
        instance.do_GET()
    assert responses[0][0] == 400
    history.assert_not_called()
