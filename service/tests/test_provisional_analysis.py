"""Read-only provisional forming-candle analysis; all provider/engine I/O is mocked."""

from __future__ import annotations

import datetime
import os
import sys
from unittest.mock import Mock, patch

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api import live_candle as api  # noqa: E402
from lib import feeds  # noqa: E402

UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 20, 23, 43, 31, tzinfo=UTC)


def _frame(closed_count=40, interval="1h", remove=None):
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
    if remove is not None:
        rows.pop(remove)
    frame = pd.DataFrame(rows)
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    return frame


def _result(frame):
    candle_time = frame["time"].iloc[-1].isoformat().replace("+00:00", "Z")
    return {
        "meta": {},
        "signals": [{
            "type": "SCAN",
            "direction": "bullish",
            "message": "Provisional BOS condition",
            "confluence": {"scan": True, "sweep": False, "signal": False},
            "time": candle_time,
            "event_time": candle_time,
            "event_id": "SCAN:1:bullish",
            "agreement": False,
        }],
    }


def _run(frame, result=None, now=NOW, interval="1h"):
    result = _result(frame) if result is None else result
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch.object(
        feeds, "fetch_spot_candles", return_value=frame,
    ) as fetch, patch("lib.analysis.analyze", return_value=result) as engine, patch(
        "lib.strategy_rules.evaluate_strategies",
        side_effect=AssertionError("strategy evaluation is forbidden"),
    ) as strategies:
        payload = feeds.fetch_spot_provisional_payload(now=now, interval=interval)
    return payload, fetch, engine, strategies


def test_provisional_payload_uses_engine_and_never_returns_official_artifacts():
    frame = _frame()
    payload, fetch, engine, strategies = _run(frame)

    assert payload["ok"] is True
    assert payload["candle"]["status"] == "forming"
    assert payload["provisional"]["ok"] is True
    assert payload["provisional"]["status"] == "provisional"
    assert payload["provisional"]["official"] is False
    assert payload["provisional"]["closedCandleCount"] == 40
    assert payload["provisional"]["dataRows"] == 41
    assert payload["provisional"]["indicators"]["close"] == frame["close"].iloc[-1]
    assert payload["provisional"]["provisionalSignals"][0]["official"] is False
    assert payload["provisional"]["provisionalSignals"][0]["status"] == "provisional"
    assert "strategy_setups" not in payload["provisional"]
    assert "backtests" not in payload["provisional"]
    assert "paper_positions" not in payload["provisional"]
    assert "scan" not in payload["provisional"]
    fetch.assert_called_once_with(
        symbol="XAU/USD", interval="1h", outputsize=200, require_interval=True,
    )
    assert engine.call_args.kwargs["signal_only"] is True
    assert engine.call_args.kwargs["include_strategies"] is False
    strategies.assert_not_called()


def test_4h_provisional_history_uses_four_hour_adjacency():
    frame = _frame(closed_count=40, interval="4h")
    payload, fetch, engine, _ = _run(frame, interval="4h")

    assert payload["ok"] is True
    assert payload["provisional"]["ok"] is True
    assert payload["provisional"]["interval"] == "4h"
    assert payload["provisional"]["closedCandleCount"] == 40
    assert payload["candle"]["time"] == "2026-12-20T20:00:00Z"
    assert payload["provisional"]["lastClosedTime"] == "2026-12-20T16:00:00Z"
    fetch.assert_called_once_with(
        symbol="XAU/USD", interval="4h", outputsize=200, require_interval=True,
    )
    assert engine.call_args.args[0]["time"].iloc[-1] == frame["time"].iloc[-1]


def test_successive_forming_values_are_recomputed_not_reused():
    first = _frame()
    second = _frame()
    second.loc[second.index[-1], "close"] += 17
    second.loc[second.index[-1], "high"] += 17
    first_payload, _, _, _ = _run(first)
    second_payload, _, _, _ = _run(second)

    assert first_payload["provisional"]["indicators"]["close"] != second_payload["provisional"]["indicators"]["close"]
    assert second_payload["candle"]["close"] == second["close"].iloc[-1]


def test_exact_close_boundary_does_not_relabel_a_closed_bar_as_forming():
    frame = _frame()
    forming = frame["time"].iloc[-1].to_pydatetime()
    payload, _, engine, _ = _run(frame, now=forming + datetime.timedelta(hours=1))

    assert payload["ok"] is False
    assert payload["candle"] is None
    assert payload["provisional"]["ok"] is False
    assert "No forming candle" in payload["error"]
    engine.assert_not_called()


def test_stale_and_misaligned_history_cannot_produce_provisional_analysis():
    stale = _frame(remove=39)
    payload, _, engine, _ = _run(stale)
    assert payload["ok"] is True  # the forming price remains visible
    assert payload["provisional"]["ok"] is False
    assert "immediately before" in payload["provisional"]["error"]
    engine.assert_not_called()

    misaligned = _frame()
    misaligned.loc[misaligned.index[-1], "time"] += pd.Timedelta(minutes=30)
    payload, _, engine, _ = _run(misaligned)
    assert payload["ok"] is False
    assert payload["provisional"]["ok"] is False
    engine.assert_not_called()


def test_invalid_ohlc_disables_analysis_without_inventing_a_fallback():
    invalid_forming = _frame()
    invalid_forming.loc[invalid_forming.index[-1], "high"] = 1
    payload, _, engine, _ = _run(invalid_forming)
    assert payload["candle"] is None
    assert payload["provisional"]["ok"] is False
    engine.assert_not_called()

    invalid_history = _frame()
    invalid_history.loc[invalid_history.index[2], "high"] = invalid_history.loc[
        invalid_history.index[2], "low"
    ] - 1
    payload, _, engine, _ = _run(invalid_history)
    assert payload["ok"] is True
    assert payload["provisional"]["ok"] is False
    assert "invalid" in payload["provisional"]["error"]
    engine.assert_not_called()


def test_older_gap_is_truncated_but_a_gap_next_to_forming_fails_closed():
    gapped = _frame(closed_count=45, remove=5)
    payload, _, engine, _ = _run(gapped)
    assert payload["provisional"]["ok"] is True
    assert payload["provisional"]["historyGaps"] == 1
    assert payload["provisional"]["historyTruncated"] is True
    assert payload["provisional"]["closedCandleCount"] == 39
    first_analysis_time = engine.call_args.args[0]["time"].iloc[0]
    assert first_analysis_time == gapped["time"].iloc[5]

    recent_gap = _frame(closed_count=45, remove=44)
    payload, _, engine, _ = _run(recent_gap)
    assert payload["provisional"]["ok"] is False
    engine.assert_not_called()

    insufficient_tail = _frame(closed_count=45, remove=15)
    payload, _, engine, _ = _run(insufficient_tail)
    assert payload["provisional"]["ok"] is False
    engine.assert_not_called()


def test_an_official_input_row_is_never_relabeled_as_provisional():
    frame = _frame()
    result = _result(frame)
    result["signals"][0]["official"] = True
    payload, _, engine, _ = _run(frame, result)

    assert payload["ok"] is True
    assert payload["provisional"]["ok"] is False
    assert payload["provisional"]["provisionalSignals"] == []
    engine.assert_called_once()


def test_provisional_feed_rejects_a_mismatched_provider_interval():
    response = Mock()
    response.raise_for_status.return_value = None
    response.json.return_value = {
        "meta": {"symbol": "XAU/USD", "interval": "4h", "exchange_timezone": "UTC"},
        "values": [{
            "datetime": "2026-12-20 20:00:00", "open": "3600", "high": "3610",
            "low": "3590", "close": "3605", "volume": "10",
        }],
        "status": "ok",
    }
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=response,
    ), patch.object(feeds, "_utc_now", return_value=NOW):
        payload = feeds.fetch_spot_provisional_payload(now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None
    assert payload["provisional"]["ok"] is False


def test_live_candle_http_analysis_option_is_explicit_and_read_only():
    payload = {"ok": True, "candle": {"status": "forming"}, "provisional": {"official": False}}
    instance = object.__new__(api.handler)
    instance.path = "/api/live_candle?interval=4h&analysis=1"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))
    with patch.object(api.feeds, "fetch_spot_provisional_payload", return_value=payload) as provisional, patch.object(
        api.feeds, "fetch_spot_live_candle"
    ) as live:
        instance.do_GET()

    assert responses == [(200, payload)]
    provisional.assert_called_once_with(symbol="XAU/USD", interval="4h")
    live.assert_not_called()

    instance = object.__new__(api.handler)
    instance.path = "/api/live_candle?analysis=yes"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))
    with patch.object(api.feeds, "fetch_spot_provisional_payload") as provisional:
        instance.do_GET()
    assert responses[0][0] == 400
    provisional.assert_not_called()
