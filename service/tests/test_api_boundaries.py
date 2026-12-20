"""HTTP boundary regressions with mocked feeds; no network or persistence."""

from __future__ import annotations

import io
import json
import os
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from api import analyze as api  # noqa: E402


def _frame(rows: int = 40) -> pd.DataFrame:
    close = pd.Series(100.0 + np.arange(rows), dtype=float)
    return pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=rows, freq="1h", tz="UTC"),
            "open": close - 0.25,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0,
        }
    )


def _analysis(df, swing_length=5, limit=50):
    return {
        "meta": {"fetched_at": "2026-01-01T00:00:00Z", "latest_close": float(df["close"].iloc[-1])},
        "swings": [],
        "bos_choch": [],
        "order_blocks": [],
        "fvgs": [],
        "liquidity_zones": [],
        "previous_high_low": [],
        "waves": [],
        "signals": [],
        "momentum": {},
        "exhaustion": {},
        "wave_direction": "NEUTRAL",
    }


def _invoke(payload=None, *, raw: bytes | None = None, content_length: int | None = None):
    if raw is None:
        raw = json.dumps({} if payload is None else payload).encode()
    instance = object.__new__(api.handler)
    instance.headers = {"Content-Length": str(len(raw) if content_length is None else content_length)}
    instance.rfile = io.BytesIO(raw)
    responses = []
    instance._send_json = lambda status, body: responses.append((status, body))
    instance.do_POST()
    assert len(responses) == 1
    return responses[0]


@pytest.mark.parametrize(
    "payload",
    [
        [],
        {"swing_length": "bad"},
        {"swing_length": True},
        {"swing_length": 0},
        {"candle_limit": 0},
        {"swing_limit": 1.5},
        {"interval": "5m"},
        {"source": "ctrader"},
        {"symbol": "EUR/USD"},
        {"period": ""},
    ],
)
def test_invalid_requests_return_400_before_fetch(payload, monkeypatch):
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: pytest.fail("fetch must not be called"))
    status, body = _invoke(payload)
    assert status == 400
    assert body["ok"] is False
    assert "invalid request" in body["error"]


def test_malformed_json_and_oversized_body_return_400():
    status, body = _invoke(raw=b"{")
    assert status == 400 and body["ok"] is False
    status, body = _invoke(raw=b"", content_length=api.MAX_BODY_BYTES + 1)
    assert status == 413 and "invalid request" in body["error"]


def test_valid_futures_request_preserves_contract_and_limits(monkeypatch):
    frame = _frame()
    calls = {}

    def fetch(**kwargs):
        calls.update(kwargs)
        return frame

    monkeypatch.setattr(api.feeds, "fetch_candles", fetch)
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: pytest.fail("unexpected spot fallback"))
    monkeypatch.setattr(api, "analyze", _analysis)
    status, body = _invoke({"swing_length": 3, "candle_limit": 7, "swing_limit": 9})
    assert status == 200 and body["ok"] is True
    assert body["symbol"] == "GC=F" and body["source"] == "futures"
    assert len(body["candles"]) == 7
    assert calls == {"symbol": "GC=F", "interval": "1h", "period": "1mo"}


def test_spot_fallback_reports_actual_source_and_symbol(monkeypatch):
    frame = _frame()
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: None)
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: frame)
    monkeypatch.setattr(api, "analyze", _analysis)
    status, body = _invoke({})
    assert status == 200 and body["ok"] is True
    assert body["symbol"] == "XAU/USD" and body["source"] == "spot"
    assert body["meta"]["source"] == "spot"
    assert "twelvedata spot" in body["meta"]["fallback_note"]


def test_unavailable_feeds_fail_soft_with_honest_empty_metadata(monkeypatch):
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: None)
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: None)
    status, body = _invoke({})
    assert status == 200
    assert body["ok"] is False
    assert body["meta"]["data_rows"] == 0
