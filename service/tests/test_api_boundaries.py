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
    frame = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=rows, freq="1h", tz="UTC"),
            "open": close - 0.25,
            "high": close + 1.0,
            "low": close - 1.0,
            "close": close,
            "volume": 1000.0,
        }
    )
    frame.attrs.update(symbol="GC=F", source="futures", provider="yfinance")
    return frame


def _analysis(df, swing_length=5, limit=50, **kwargs):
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
    assert body["provider"] == "twelvedata"
    assert body["meta"]["source"] == "spot"
    assert body["meta"]["original_identity"] == {"symbol": "GC=F", "source": "futures"}
    assert body["meta"]["legacy_default"] is True
    assert "twelvedata spot" in body["meta"]["fallback_note"]
    assert all(
        row["symbol"] == "XAU/USD" and row["source"] == "spot" and row["provider"] == "twelvedata"
        for row in body["candles"]
    )


def test_partial_market_identity_is_rejected_before_fetch(monkeypatch):
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: pytest.fail("fetch must not be called"))
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: pytest.fail("fetch must not be called"))
    for payload in ({"symbol": "GC=F"}, {"source": "futures"}, {"symbol": "XAU/USD"}):
        status, body = _invoke(payload)
        assert status == 400
        assert "provided together" in body["error"]


def test_explicit_futures_outage_never_uses_spot(monkeypatch):
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: None)
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: pytest.fail("unexpected fallback"))
    status, body = _invoke({"symbol": "GC=F", "source": "futures"})
    assert status == 200 and body["ok"] is False
    assert body["symbol"] == "GC=F" and body["source"] == "futures"
    assert body["meta"]["provider"] == "yfinance"
    assert "spot fallback is disabled" in body["error"]


def test_futures_feed_cannot_be_relabelled_or_substituted(monkeypatch):
    frame = _frame()
    frame.attrs.update(symbol="XAU/USD", source="spot", provider="twelvedata")
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: frame)
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: pytest.fail("unexpected fallback"))
    monkeypatch.setattr(api, "analyze", lambda *args, **kwargs: pytest.fail("analysis must not run"))
    status, body = _invoke({"symbol": "GC=F", "source": "futures"})
    assert status == 200 and body["ok"] is False
    assert "identity/provider verification failed" in body["error"]


def test_unavailable_feeds_fail_soft_with_honest_empty_metadata(monkeypatch):
    monkeypatch.setattr(api.feeds, "fetch_candles", lambda **kwargs: None)
    monkeypatch.setattr(api.feeds, "fetch_spot_candles", lambda **kwargs: None)
    status, body = _invoke({})
    assert status == 200
    assert body["ok"] is False
    assert body["meta"]["data_rows"] == 0


def _cache_records(rows: int = 40):
    return [
        {
            "time": row.time.isoformat(),
            "open": float(row.open),
            "high": float(row.high),
            "low": float(row.low),
            "close": float(row.close),
            "volume": float(row.volume),
        }
        for row in _frame(rows).itertuples()
    ]


def test_authorized_legacy_cache_ohlcv_gets_explicit_futures_identity(monkeypatch):
    import lib.strategy_backtest as strategy_backtest

    monkeypatch.setattr(api.handler, "_authorized_backtest", lambda self: (True, 200, ""))
    monkeypatch.setattr(api, "analyze", _analysis)
    monkeypatch.setattr(strategy_backtest, "run_backtest", lambda *args, **kwargs: [
        {"strategy_id": "direction-baseline", "assumptions": {}},
    ])
    status, body = _invoke({
        "symbol": "GC=F",
        "source": "cache",
        "backtest": True,
        "candles": _cache_records(),
    })
    assert status == 200 and body["ok"] is True
    assert body["symbol"] == "GC=F" and body["source"] == "cache"
    assert body["provider"] == "yfinance"
    assert body["meta"]["provider"] == "yfinance"
    assert body["meta"]["identity_basis"] == "authorized GC=F/futures cache"
    assert all(
        row["symbol"] == "GC=F" and row["source"] == "futures" and row["interval"] == "1h"
        and row["provider"] == "yfinance"
        for row in body["candles"]
    )
    assert body["backtests"][0]["symbol"] == "GC=F"
    assert body["backtests"][0]["source"] == "futures"
    assert body["backtests"][0]["interval"] == "1h"
    assert body["backtests"][0]["provider"] == "yfinance"


@pytest.mark.parametrize("conflict", [
    {"symbol": "XAU/USD"},
    {"symbol": None},
    {"source": "spot"},
    {"source": None},
    {"interval": "4h"},
    {"interval": None},
    {"provider": "twelvedata"},
    {"provider": None},
])
def test_authorized_cache_rejects_explicit_conflicting_row_identity(monkeypatch, conflict):
    monkeypatch.setattr(api.handler, "_authorized_backtest", lambda self: (True, 200, ""))
    monkeypatch.setattr(api, "analyze", lambda *args, **kwargs: pytest.fail("analysis must not run"))
    records = _cache_records(1)
    records[0].update(conflict)
    status, body = _invoke({
        "symbol": "GC=F",
        "source": "cache",
        "backtest": True,
        "candles": records,
    })
    assert status == 400 and body["ok"] is False
    assert "conflicting market identity" in body["error"]


def test_backtest_engine_cannot_return_conflicting_identity(monkeypatch):
    import lib.strategy_backtest as strategy_backtest

    monkeypatch.setattr(api.handler, "_authorized_backtest", lambda self: (True, 200, ""))
    monkeypatch.setattr(api, "analyze", _analysis)
    monkeypatch.setattr(strategy_backtest, "run_backtest", lambda *args, **kwargs: [
        {"strategy_id": "direction-baseline", "source": "spot", "assumptions": {}},
    ])
    status, body = _invoke({
        "symbol": "GC=F",
        "source": "cache",
        "backtest": True,
        "candles": _cache_records(),
    })
    assert status == 500 and body["ok"] is False
    assert "conflicting source" in body["error"]


def test_backtest_engine_cannot_return_explicit_null_identity(monkeypatch):
    import lib.strategy_backtest as strategy_backtest

    monkeypatch.setattr(api.handler, "_authorized_backtest", lambda self: (True, 200, ""))
    monkeypatch.setattr(api, "analyze", _analysis)
    monkeypatch.setattr(strategy_backtest, "run_backtest", lambda *args, **kwargs: [
        {"strategy_id": "direction-baseline", "symbol": None, "assumptions": {}},
    ])
    status, body = _invoke({
        "symbol": "GC=F",
        "source": "cache",
        "backtest": True,
        "candles": _cache_records(),
    })
    assert status == 500 and body["ok"] is False
    assert "conflicting symbol" in body["error"]


def _spot_cache_records(rows: int = 40):
    return [
        {
            "symbol": "XAU/USD",
            "interval": "1h",
            "source": "ctrader",
            "provider": "ctrader",
            "time": row.time.isoformat(),
            "open": float(row.open),
            "high": float(row.high),
            "low": float(row.low),
            "close": float(row.close),
            "volume": float(row.volume),
        }
        for row in _frame(rows).itertuples()
    ]


def test_spot_ctrader_cache_is_compute_only_with_explicit_identity(monkeypatch):
    """Primary spot path: cTrader database candles analyzed without any
    Twelve Data fetch and without the futures backtest admin gate."""
    def _boom(**kwargs):
        raise AssertionError("spot cache must not fetch provider candles")

    monkeypatch.setattr(api.feeds, "fetch_spot_candles", _boom)
    monkeypatch.setattr(api.feeds, "fetch_candles", _boom)
    monkeypatch.setattr(api, "analyze", _analysis)
    status, body = _invoke({
        "symbol": "XAU/USD",
        "source": "cache",
        "provider": "ctrader",
        "interval": "1h",
        "candles": _spot_cache_records(),
    })
    assert status == 200 and body["ok"] is True
    assert body["symbol"] == "XAU/USD" and body["source"] == "spot"
    assert body["provider"] == "ctrader"
    assert body["meta"]["provider"] == "ctrader"
    assert body["meta"]["identity_basis"] == "cTrader database spot cache"
    assert body["meta"]["requested_source"] == "cache"
    assert "backtests" not in body
    assert all(
        row["symbol"] == "XAU/USD" and row["source"] == "spot" and row["interval"] == "1h"
        and row["provider"] == "ctrader"
        for row in body["candles"]
    )


@pytest.mark.parametrize("payload", [
    {"symbol": "XAU/USD", "source": "cache", "provider": "yfinance"},
    {"symbol": "XAU/USD", "source": "cache"},
])
def test_spot_cache_rejects_wrong_provider_legacy_and_backtest(monkeypatch, payload):
    monkeypatch.setattr(api.handler, "_authorized_backtest", lambda self: (True, 200, ""))
    monkeypatch.setattr(api, "analyze", lambda *args, **kwargs: pytest.fail("analysis must not run"))
    payload = {**payload, "candles": _spot_cache_records(1)}
    status, body = _invoke(payload)
    assert status == 400 and body["ok"] is False


def test_spot_cache_rejects_conflicting_row_identity(monkeypatch):
    monkeypatch.setattr(api, "analyze", lambda *args, **kwargs: pytest.fail("analysis must not run"))
    records = _spot_cache_records(1)
    records[0]["provider"] = "twelvedata"
    status, body = _invoke({
        "symbol": "XAU/USD",
        "source": "cache",
        "provider": "ctrader",
        "candles": records,
    })
    assert status == 400 and body["ok"] is False
    assert "conflicting market identity" in body["error"]


def test_spot_ctrader_cache_backtest_is_compute_only_without_admin_key(monkeypatch):
    """Spot backtest over supplied cTrader candles: no admin key, no provider
    fetch, results stamped XAU/USD/spot/ctrader (never GC=F futures)."""
    def _boom(**kwargs):
        raise AssertionError("spot backtest must not fetch provider candles")

    monkeypatch.setattr(api.feeds, "fetch_spot_candles", _boom)
    monkeypatch.setattr(api.feeds, "fetch_candles", _boom)
    monkeypatch.setattr(api, "analyze", _analysis)

    import lib.strategy_backtest as strategy_backtest

    def _fake_run_backtest(df, swing_length=5, interval="1h", now=None, **kwargs):
        assert df.attrs.get("symbol") == "XAU/USD"
        assert df.attrs.get("source") == "spot"
        assert df.attrs.get("provider") == "ctrader"
        return [{
            "strategy_id": "direction-baseline",
            "summary": {"net_pnl": 1.0, "closed_trades": 0, "open_trades": 0},
            "trades": [],
            "assumptions": {},
        }]

    monkeypatch.setattr(strategy_backtest, "run_backtest", _fake_run_backtest)
    # No x-strategy-admin-key header is sent by _invoke; STRATEGY_ADMIN_KEY is
    # not configured in tests, so any admin gate would fail closed here.
    status, body = _invoke({
        "symbol": "XAU/USD",
        "source": "cache",
        "provider": "ctrader",
        "backtest": True,
        "interval": "1h",
        "candles": _spot_cache_records(),
    })
    assert status == 200 and body["ok"] is True
    assert body["symbol"] == "XAU/USD" and body["source"] == "spot" and body["provider"] == "ctrader"
    assert body["meta"]["identity_basis"] == "cTrader database spot cache"
    assert "backtest_seconds" in body["meta"]
    row = body["backtests"][0]
    assert row["symbol"] == "XAU/USD" and row["source"] == "spot"
    assert row["interval"] == "1h" and row["provider"] == "ctrader"
    assert "data_quality" in row["assumptions"]


def test_spot_backtest_rejects_conflicting_row_identity(monkeypatch):
    monkeypatch.setattr(api, "analyze", lambda *args, **kwargs: pytest.fail("analysis must not run"))
    records = _spot_cache_records()
    records[3]["symbol"] = "GC=F"
    status, body = _invoke({
        "symbol": "XAU/USD",
        "source": "cache",
        "provider": "ctrader",
        "backtest": True,
        "candles": records,
    })
    assert status == 400 and body["ok"] is False
    assert "conflicting market identity" in body["error"]
