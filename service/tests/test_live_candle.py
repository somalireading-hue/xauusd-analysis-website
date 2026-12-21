"""Verified forming-candle feed and HTTP boundary tests; no network is used."""

from __future__ import annotations

import datetime
import os
import sys
from unittest.mock import Mock, patch

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api import analyze as analyze_api  # noqa: E402
from api import live_candle as api  # noqa: E402
from lib import feeds  # noqa: E402

UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 20, 23, 43, 31, tzinfo=UTC)


def _row(open_time, close="3668.38"):
    return {
        "datetime": open_time,
        "open": "3660",
        "high": "3670",
        "low": "3655",
        "close": close,
        "volume": "12",
    }


def _response(symbol="XAU/USD", values=None, interval="1h"):
    response = Mock()
    response.raise_for_status.return_value = None
    response.json.return_value = {
        "meta": {"symbol": symbol, "interval": interval, "exchange_timezone": "UTC"},
        "values": values if values is not None else [_row("2026-12-20 23:00:00")],
        "status": "ok",
    }
    return response


@pytest.mark.parametrize(
    ("interval", "open_time"),
    [("1h", "2026-12-20 23:00:00"), ("4h", "2026-12-20 20:00:00")],
)
def test_live_candle_returns_only_the_latest_forming_spot_row(interval, open_time):
    previous_open = "2026-12-20 16:00:00" if interval == "4h" else "2026-12-20 19:00:00"
    values = [_row(open_time), _row(previous_open, close="3654.02")]
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(values=values, interval=interval)
    ) as get:
        payload = feeds.fetch_spot_live_candle(interval=interval, now=NOW)

    assert payload["ok"] is True
    assert payload["symbol"] == "XAU/USD"
    assert payload["source"] == "spot"
    assert payload["provider"] == "twelvedata"
    assert payload["candle"]["status"] == "forming"
    assert payload["candle"]["closed"] is False
    assert payload["candle"]["interval"] == interval
    assert payload["candle"]["close"] == 3668.38
    assert get.call_args.kwargs["params"]["interval"] == interval
    assert get.call_args.kwargs["params"]["symbol"] == "XAU/USD"


def test_live_candle_does_not_relabel_a_closed_latest_row():
    values = [_row("2026-12-20 22:00:00"), _row("2026-12-20 21:00:00")]
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(values=values)
    ):
        payload = feeds.fetch_spot_live_candle(now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None
    assert "No forming candle" in payload["error"]


def test_live_candle_uses_response_time_when_request_crosses_interval_boundary():
    clocks = [
        datetime.datetime(2026, 12, 20, 23, 59, 50, tzinfo=UTC),
        datetime.datetime(2026, 12, 21, 0, 0, 10, tzinfo=UTC),
    ]
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(values=[_row("2026-12-20 23:00:00")])
    ), patch.object(feeds, "_utc_now", side_effect=clocks) as clock:
        payload = feeds.fetch_spot_live_candle()

    assert payload["ok"] is False
    assert payload["candle"] is None
    assert clock.call_count == 2


def test_live_candle_rejects_provider_identity_mismatch():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(symbol="GC=F")
    ):
        payload = feeds.fetch_spot_live_candle(now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None
    assert payload["symbol"] == "XAU/USD"


def test_live_candle_rejects_a_future_latest_row():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(values=[_row("2999-12-20 23:00:00")])
    ):
        payload = feeds.fetch_spot_live_candle(now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None


def test_live_candle_rejects_provider_interval_mismatch():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(interval="4h")
    ):
        payload = feeds.fetch_spot_live_candle(now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None


def test_live_candle_rejects_unaligned_provider_bar():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response(values=[_row("2026-12-20 23:30:00")])
    ):
        payload = feeds.fetch_spot_live_candle(now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None


def test_explicit_futures_live_candle_request_is_rejected_before_provider_call():
    instance = object.__new__(api.handler)
    instance.path = "/api/live_candle?symbol=GC=F&source=futures"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))

    with patch.object(api.feeds, "fetch_spot_live_candle") as fetch:
        instance.do_GET()

    assert responses[0][0] == 400
    assert responses[0][1]["ok"] is False
    fetch.assert_not_called()


def test_blank_explicit_identity_is_not_defaulted():
    instance = object.__new__(api.handler)
    instance.path = "/api/live_candle?symbol=&source=spot"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))

    with patch.object(api.feeds, "fetch_spot_live_candle") as fetch:
        instance.do_GET()

    assert responses[0][0] == 400
    fetch.assert_not_called()


def test_analyze_entrypoint_delegates_live_candle_get():
    payload = {"ok": True, "candle": {"status": "forming"}}
    instance = object.__new__(analyze_api.handler)
    instance.path = "/api/live_candle?interval=4h"
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))

    with patch.object(api.feeds, "fetch_spot_live_candle", return_value=payload) as fetch:
        instance.do_GET()

    assert responses == [(200, payload)]
    fetch.assert_called_once_with(symbol="XAU/USD", interval="4h")
