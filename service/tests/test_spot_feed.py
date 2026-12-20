"""Market-identity tests: futures must never be accepted or labeled as spot."""

import datetime
import importlib
import io
import json
import os
import sys
from unittest.mock import Mock, patch

import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("SMC_CREDIT", "0")

from lib import feeds  # noqa: E402

analyze_api = importlib.import_module("api.analyze")


def _values():
    return [
        {
            "datetime": "2020-01-02 00:00:00",
            "open": "4000",
            "high": "4002",
            "low": "3999",
            "close": "4001",
            "volume": "10",
        }
    ]


def _response(symbol, values=None):
    response = Mock()
    response.raise_for_status.return_value = None
    response.json.return_value = {
        "meta": {"symbol": symbol, "exchange_timezone": "America/New_York"},
        "values": values if values is not None else _values(),
        "status": "ok",
    }
    return response


def test_spot_feed_rejects_mismatched_provider_symbol():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch("requests.get", return_value=_response("GC=F")):
        assert feeds.fetch_spot_candles() is None


def test_spot_feed_marks_verified_identity():
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch("requests.get", return_value=_response("XAU/USD")) as get:
        frame = feeds.fetch_spot_candles()
        assert frame is not None
        assert frame.attrs == {"symbol": "XAU/USD", "source": "spot", "provider": "twelvedata"}
        assert get.call_args.kwargs["params"]["symbol"] == "XAU/USD"
        assert get.call_args.kwargs["params"]["timezone"] == "UTC"
        assert frame["time"].iloc[0].tzinfo is not None
        assert frame["time"].iloc[0].isoformat() == "2020-01-02T00:00:00+00:00"


def test_provider_timestamp_honors_explicit_offsets_and_rejects_future_opens():
    now = datetime.datetime(2026, 12, 18, 19, 2, tzinfo=datetime.timezone.utc)
    parsed = feeds.parse_provider_timestamp("2026-12-18T14:00:00-05:00", "UTC", now=now)
    assert parsed.isoformat() == "2026-12-18T19:00:00+00:00"
    with pytest.raises(ValueError, match="opens in the future"):
        feeds.parse_provider_timestamp("2026-12-19 06:00:00", "UTC", now=now)
    with pytest.raises(ValueError, match="opens in the future"):
        feeds.parse_provider_timestamp("2026-12-18T19:02:00.000001+00:00", "UTC", now=now)
    with pytest.raises(ValueError, match="no explicit timezone"):
        feeds.parse_provider_timestamp("2026-12-18 18:00:00", "", now=now)


def test_spot_feed_rejects_a_future_batch_instead_of_returning_partial_rows():
    future = _values()
    future[0]["datetime"] = "2999-12-19 06:00:00"
    with patch.dict(os.environ, {"TWELVE_DATA_API_KEY": "test"}), patch(
        "requests.get", return_value=_response("XAU/USD", future)
    ):
        assert feeds.fetch_spot_candles() is None


def test_spot_feed_rejects_futures_request():
    with pytest.raises(ValueError, match="only supports XAU/USD"):
        feeds.fetch_spot_candles(symbol="GC=F")


def _post(body):
    raw = json.dumps(body).encode("utf-8")
    request_handler = analyze_api.handler.__new__(analyze_api.handler)
    request_handler.headers = {"Content-Length": str(len(raw))}
    request_handler.rfile = io.BytesIO(raw)
    sent = {}
    request_handler._send_json = lambda status, payload: sent.update(status=status, payload=payload)
    request_handler.do_POST()
    return sent


def test_explicit_spot_unavailable_never_falls_back_to_futures():
    with patch.object(analyze_api.feeds, "fetch_spot_candles", return_value=None) as spot, patch.object(
        analyze_api.feeds, "fetch_candles"
    ) as futures:
        sent = _post({"symbol": "XAU/USD", "source": "spot"})
        assert sent["status"] == 200
        assert sent["payload"]["ok"] is False
        assert "futures fallback is disabled" in sent["payload"]["error"]
        spot.assert_called_once_with(symbol="XAU/USD", interval="1h", period="1mo")
        futures.assert_not_called()


def test_analyze_rejects_mismatched_explicit_identity_before_fetching():
    with patch.object(analyze_api.feeds, "fetch_spot_candles") as spot, patch.object(
        analyze_api.feeds, "fetch_candles"
    ) as futures:
        sent = _post({"symbol": "GC=F", "source": "spot"})
        assert sent["status"] == 400
        assert sent["payload"]["ok"] is False
        spot.assert_not_called()
        futures.assert_not_called()


def test_explicit_futures_request_uses_only_the_futures_feed():
    with patch.object(analyze_api.feeds, "fetch_candles", return_value=None) as futures, patch.object(
        analyze_api.feeds, "fetch_spot_candles"
    ) as spot:
        sent = _post({"symbol": "GC=F", "source": "futures"})
        assert sent["status"] == 200
        assert sent["payload"]["ok"] is False
        assert sent["payload"]["meta"]["symbol"] == "GC=F"
        assert sent["payload"]["meta"]["source"] == "futures"
        futures.assert_called_once_with(symbol="GC=F", interval="1h", period="1mo")
        spot.assert_not_called()


def test_analyze_rejects_unverified_frame_identity():
    frame = pd.DataFrame({"close": range(30)})
    frame.attrs.update(symbol="GC=F", source="futures")
    with patch.object(analyze_api.feeds, "fetch_spot_candles", return_value=frame), patch.object(analyze_api, "analyze") as analyze:
        sent = _post({"symbol": "XAU/USD", "source": "spot"})
        assert sent["status"] == 200
        assert sent["payload"]["ok"] is False
        assert "identity/provider verification failed" in sent["payload"]["error"]
        analyze.assert_not_called()


def test_analyze_rejects_naive_frame_timestamps_before_analysis():
    frame = pd.DataFrame({
        "time": [datetime.datetime(2020, 1, 2)] * 30,
        "close": range(30),
    })
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    with patch.object(analyze_api.feeds, "fetch_spot_candles", return_value=frame), patch.object(
        analyze_api, "analyze"
    ) as analyze:
        sent = _post({"symbol": "XAU/USD", "source": "spot"})
        assert sent["status"] == 200
        assert sent["payload"]["ok"] is False
        assert "timestamp is naive" in sent["payload"]["error"]
        analyze.assert_not_called()


def test_analyze_rejects_future_frame_timestamps_before_analysis():
    frame = pd.DataFrame({
        "time": [datetime.datetime(2999, 1, 2, tzinfo=datetime.timezone.utc)] * 30,
        "close": range(30),
    })
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    with patch.object(analyze_api.feeds, "fetch_spot_candles", return_value=frame), patch.object(
        analyze_api, "analyze"
    ) as analyze:
        sent = _post({"symbol": "XAU/USD", "source": "spot"})
        assert sent["status"] == 200
        assert sent["payload"]["ok"] is False
        assert "opens in the future" in sent["payload"]["error"]
        analyze.assert_not_called()
