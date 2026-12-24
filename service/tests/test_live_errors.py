"""Live feed failures report safe reasons (rate limits) and never leak API keys."""

from __future__ import annotations

import datetime
import os
import sys
from unittest.mock import Mock, patch

import requests

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib import feeds  # noqa: E402

UTC = datetime.timezone.utc
NOW = datetime.datetime(2026, 12, 21, 1, 38, 40, tzinfo=UTC)
SECRET = "test-secret-apikey-should-not-leak"


def _http_error(status):
    response = Mock(status_code=status)
    err = requests.HTTPError(f"{status} Client Error for url: https://api.twelvedata.com/time_series?apikey={SECRET}")
    err.response = response
    return err


def _error_response(status=None, body=None):
    response = Mock(status_code=status)
    if body is not None:
        response.json.return_value = body
    else:
        response.json.side_effect = ValueError("not json")
    if status is not None and status >= 400:
        response.raise_for_status.side_effect = _http_error(status)
    else:
        response.raise_for_status.return_value = None
    return response


def test_live_candle_reports_rate_limit_for_http_429():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": SECRET}), patch(
        "requests.get", return_value=_error_response(status=429)
    ):
        payload = feeds.fetch_spot_live_candle(interval="1h", now=NOW)

    assert payload["ok"] is False
    assert payload["candle"] is None
    assert "rate limit" in payload["error"].lower()
    assert SECRET not in payload["error"]


def test_live_candle_reports_rate_limit_for_json_429_body():
    body = {"status": "error", "code": 429, "message": "You have run out of API credits for the current minute"}
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": SECRET}), patch(
        "requests.get", return_value=_error_response(body=body)
    ):
        payload = feeds.fetch_spot_live_candle(interval="1h", now=NOW)

    assert payload["ok"] is False
    assert "rate limit" in payload["error"].lower()
    assert SECRET not in payload["error"]


def test_live_history_surfaces_rate_limit_from_spot_candles():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": SECRET}), patch(
        "requests.get", return_value=_error_response(status=429)
    ):
        payload = feeds.fetch_spot_live_history(symbol="XAU/USD", interval="1h", now=NOW)

    assert payload["ok"] is False
    assert payload["history"] == []
    assert payload["historyFresh"] is False
    assert payload["candle"] is None
    assert "rate limit" in payload["error"].lower()
    assert SECRET not in payload["error"]


def test_network_error_logs_and_payloads_never_echo_api_key_urls(capsys):
    err = requests.ConnectionError(
        f"Failed to establish connection to https://api.twelvedata.com/time_series?apikey={SECRET}"
    )
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": SECRET}), patch("requests.get", side_effect=err):
        payload = feeds.fetch_spot_live_history(symbol="XAU/USD", interval="1h", now=NOW)
        live = feeds.fetch_spot_live_candle(symbol="XAU/USD", interval="1h", now=NOW)

    printed = capsys.readouterr().out
    assert SECRET not in printed
    assert SECRET not in (payload["error"] or "")
    assert SECRET not in (live["error"] or "")


def test_non_rate_limit_http_error_is_reported_with_status_only():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": SECRET}), patch(
        "requests.get", return_value=_error_response(status=503)
    ):
        payload = feeds.fetch_spot_live_candle(interval="1h", now=NOW)

    assert payload["ok"] is False
    assert "503" in payload["error"]
    assert SECRET not in payload["error"]
