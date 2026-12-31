"""Deterministic tests for strategy approval and walk-forward execution."""

import os
import sys

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
os.environ.setdefault("SMC_CREDIT", "0")

import lib.strategy_backtest as backtest_module  # noqa: E402
from lib.strategy_backtest import run_backtest  # noqa: E402
from lib.feeds import drop_future_candles  # noqa: E402
from lib.signals import build_signals  # noqa: E402
from lib.strategy_rules import (  # noqa: E402
    DEFAULT_STRATEGY_ID,
    SLIPPAGE_PCT,
    STRATEGIES,
    STOP_ATRS,
    TARGET_R,
    evaluate_strategies,
)


def _frame(n=70, start=100.0):
    opens = start + np.arange(n, dtype=float)
    return pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=n, freq="1h", tz="UTC"),
            "open": opens,
            "high": opens + 1.0,
            "low": opens - 1.0,
            "close": opens + 0.25,
            "volume": 1000.0,
        }
    )


def _current_analysis(analysis, df):
    """Test fixtures must identify their signal candle explicitly."""
    signal_time = df["time"].iloc[-1].isoformat()
    return {
        **analysis,
        "signals": [
            {
                **row,
                "time": row.get("time") or signal_time,
                "event_time": row.get("event_time") or row.get("time") or signal_time,
                "event_id": row.get("event_id") or f"{row.get('type')}-{signal_time}",
            }
            for row in analysis.get("signals", [])
        ],
    }


def _setup(spec, df, valid=False, direction="bullish"):
    return {
        "strategy_id": spec["id"],
        "strategy_name": spec["name"],
        "account": spec["account"],
        "valid": valid,
        "reason": "test",
        "direction": direction if valid else None,
        "signal_time": df["time"].iloc[-1].isoformat(),
        "setup_key": f"{spec['id']}-{len(df)}",
        "signal_fingerprint": f"fingerprint-{len(df)}",
        "confluence": {"scan": True, "sweep": True, "signal": True},
        "confluence_score": 3,
        "momentum": "BULLISH",
        "rsi": 50.0,
        "ema20": 100.0,
        "ema50": 99.0,
        "atr": 2.0,
        "entry_reference": float(df["close"].iloc[-1]),
        "stop_atrs": STOP_ATRS,
        "target_r": TARGET_R,
        "rules": dict(spec),
    }


def test_nine_accounts_have_unique_ids():
    assert len(STRATEGIES) == 9
    assert len({spec["id"] for spec in STRATEGIES}) == 9
    assert [spec["account"] for spec in STRATEGIES] == list(range(1, 10))


def test_default_rejects_two_of_three_but_baseline_allows_it():
    df = _frame()
    analysis = {
        "signals": [
            {
                "type": "SCAN",
                "direction": "bearish",
                "message": "recent structure",
                "confluence": {"scan": True, "sweep": True, "signal": False},
            },
            {
                "type": "SWEEP",
                "direction": "bearish",
                "message": "recent sweep",
                "confluence": {"scan": True, "sweep": True, "signal": False},
            },
        ],
        "momentum": {"state": "BEARISH"},
    }
    setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
    assert setups[DEFAULT_STRATEGY_ID]["valid"] is False
    assert "3/3" in setups[DEFAULT_STRATEGY_ID]["reason"]
    assert setups["two-of-three"]["valid"] is True
    assert setups["direction-baseline"]["valid"] is True


def test_default_requires_full_agreement_and_matching_momentum():
    df = _frame()
    analysis = {
        "signals": [
            {
                "type": "SCAN",
                "direction": "bearish",
                "message": "structure",
                "confluence": {"scan": True, "sweep": True, "signal": True},
            },
            {
                "type": "SWEEP",
                "direction": "bearish",
                "message": "sweep",
                "confluence": {"scan": True, "sweep": True, "signal": True},
            },
            {
                "type": "SIGNAL",
                "direction": "bearish",
                "message": "wave",
                "confluence": {"scan": True, "sweep": True, "signal": True},
            },
        ],
        "momentum": {"state": "BEARISH"},
    }
    setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
    assert setups[DEFAULT_STRATEGY_ID]["valid"] is True
    assert setups[DEFAULT_STRATEGY_ID]["direction"] == "bearish"

    analysis["momentum"]["state"] = "NEUTRAL"
    setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
    assert setups[DEFAULT_STRATEGY_ID]["valid"] is False
    assert "Momentum" in setups[DEFAULT_STRATEGY_ID]["reason"]


def test_conflicting_active_directions_are_not_valid():
    df = _frame()
    analysis = {
        "signals": [
            {"type": "SCAN", "direction": "bearish", "message": "s", "confluence": {"scan": True, "sweep": True, "signal": True}},
            {"type": "SWEEP", "direction": "bearish", "message": "l", "confluence": {"scan": True, "sweep": True, "signal": True}},
            {"type": "SIGNAL", "direction": "bullish", "message": "w", "confluence": {"scan": True, "sweep": True, "signal": True}},
        ],
        "momentum": {"state": "BEARISH"},
    }
    setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
    assert setups[DEFAULT_STRATEGY_ID]["valid"] is False


def _bos_frame(event_indexes):
    values = [np.nan] * 30
    occurrences = [np.nan] * 30
    for index in event_indexes:
        values[index] = 1.0
        occurrences[index] = float(index)
    return pd.DataFrame({
        "BOS": values,
        "CHOCH": [np.nan] * 30,
        "Level": [100.0] * 30,
        "BrokenIndex": occurrences,
    })


def _liquidity_frame():
    return pd.DataFrame({"Liquidity": [1.0] * 30, "Level": [100.0] * 30, "Swept": [0.0] * 30})


def test_signal_lookback_counts_bars_not_old_events():
    df = _frame(30)
    common = dict(
        df=df,
        swings=pd.DataFrame(),
        bos=_bos_frame([2]),
        ob=pd.DataFrame(),
        fvg=pd.DataFrame(),
        liquidity=_liquidity_frame(),
        waves=pd.DataFrame(),
        exhaustion={"exhausted": False, "trend": "down"},
        last_time=df["time"].iloc[-1].isoformat(),
        lookback=20,
    )
    stale = build_signals(**common)
    assert not any(row["type"] == "SCAN" for row in stale)

    common["bos"] = _bos_frame([25])
    recent = build_signals(**common)
    assert any(row["type"] == "SCAN" for row in recent)


def _fake_analyzer(target_id, signal_prefixes, df_overrides=None):
    def analyze(prefix, **kwargs):
        frame = prefix.copy()
        if df_overrides:
            for index, values in df_overrides.items():
                if index < len(frame):
                    for column, value in values.items():
                        frame.loc[index, column] = value
        return {
            "meta": {},
            "strategy_setups": [
                _setup(spec, frame, valid=spec["id"] == target_id and len(prefix) in signal_prefixes)
                for spec in STRATEGIES
            ],
        }

    return analyze


def test_backtest_enters_at_next_candle_open():
    df = _frame(65)
    rows = run_backtest(
        df,
        min_history=60,
        analyzer=_fake_analyzer("full-momentum", {60}),
    )
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    assert result["summary"]["open_trades"] == 1
    trade = result["trades"][0]
    expected_entry = float(df["open"].iloc[60]) * (1 + SLIPPAGE_PCT)
    assert trade["entry_time"] == df["time"].iloc[60].isoformat()
    assert trade["entry_price"] == pytest.approx(expected_entry, abs=1e-4)
    assert trade["signal_time"] == df["time"].iloc[59].isoformat()


def test_backtest_uses_stop_first_when_bar_touches_both_levels():
    df = _frame(62)
    # Entry is bar 60. Its range touches both the 2R target and 1.5 ATR stop.
    df.loc[60, "high"] = 200.0
    df.loc[60, "low"] = 1.0
    rows = run_backtest(
        df,
        min_history=60,
        analyzer=_fake_analyzer("full-momentum", {60}),
    )
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    assert result["summary"]["closed_trades"] == 1
    trade = result["trades"][0]
    assert trade["exit_reason"] == "stop"
    assert trade["pnl"] < 0
    assert trade["pnl"] == pytest.approx(-100.0, abs=0.02)  # 1% of $10,000 after both fill slippage legs
    assert trade["exit_time"] == df["time"].iloc[60].isoformat()


def test_backtest_rejects_insufficient_history_without_fabricating_trades():
    rows = run_backtest(_frame(20), min_history=60, analyzer=_fake_analyzer("full-momentum", {20}))
    assert len(rows) == 9
    assert all(row["summary"]["closed_trades"] == 0 for row in rows)
    assert all(row["trades"] == [] for row in rows)
    assert all("Need at least" in row["error"] for row in rows)


def test_open_loss_is_included_in_drawdown_and_total_pnl():
    df = _frame(62)
    df.loc[60, "open"] = 101.0
    df.loc[60, "high"] = 102.0
    df.loc[60, "low"] = 99.0
    df.loc[60, "close"] = 99.0
    df.loc[61, "open"] = 99.0
    df.loc[61, "high"] = 100.0
    df.loc[61, "low"] = 98.5
    df.loc[61, "close"] = 99.5
    rows = run_backtest(df, min_history=60, analyzer=_fake_analyzer("full-momentum", {60}))
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    summary = result["summary"]
    assert summary["open_trades"] == 1
    assert summary["net_pnl"] == 0
    assert summary["open_unrealized_pnl"] < 0
    assert summary["total_pnl"] < 0
    assert summary["max_drawdown_pct"] > 0
    assert "open" in summary["drawdown_basis"]


def test_persistent_fingerprint_is_not_duplicated_until_setup_resets():
    df = _frame(64)
    # The first position hits its target on the entry bar.  The same valid
    # fingerprint on the next prefix must not open a duplicate position.
    df.loc[60, "high"] = 200.0
    df.loc[60, "low"] = 100.0

    def analyzer(prefix, **kwargs):
        length = len(prefix)
        setups = []
        for spec in STRATEGIES:
            setup = _setup(spec, prefix, valid=spec["id"] == "full-momentum" and length in {60, 61, 63})
            if spec["id"] == "full-momentum":
                setup["signal_fingerprint"] = "persistent-setup"
            setups.append(setup)
        return {"meta": {}, "strategy_setups": setups}

    rows = run_backtest(df, min_history=60, analyzer=analyzer)
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    assert len(result["trades"]) == 2
    assert result["trades"][0]["status"] == "closed"
    assert result["trades"][0]["entry_time"] == df["time"].iloc[60].isoformat()
    # Prefix 62 is invalid and resets the episode; prefix 63 can then be used.
    assert result["trades"][1]["signal_time"] == df["time"].iloc[62].isoformat()
    assert result["trades"][1]["entry_time"] == df["time"].iloc[63].isoformat()


def test_any_analysis_error_is_counted_and_disables_ranking(monkeypatch):
    monkeypatch.setattr(backtest_module, "MIN_RANK_TRADES", 1)
    df = _frame(63)
    df.loc[60, "high"] = 200.0
    df.loc[60, "low"] = 100.0
    base = _fake_analyzer("full-momentum", {60})

    def analyzer(prefix, **kwargs):
        analyzed = base(prefix, **kwargs)
        if len(prefix) == 61:
            analyzed["meta"]["waves_error"] = "synthetic wave failure"
        return analyzed

    rows = run_backtest(df, min_history=60, analyzer=analyzer)
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    assert result["summary"]["closed_trades"] == 1
    assert result["analysis_errors"] == 1
    assert result["summary"]["rank_eligible"] is False
    assert "ranking disabled" in result["error"]


def test_future_and_forming_candles_are_excluded_until_their_close():
    df = _frame(65)
    cutoff = df["time"].iloc[60]
    clean, report = drop_future_candles(df, now=cutoff)
    assert len(clean) == 60
    assert clean["time"].iloc[-1] == df["time"].iloc[59]
    assert report["excluded_future_candles"] == 4
    assert report["excluded_incomplete_candles"] == 1
    assert report["excluded_unclosed_candles"] == 5
    assert report["latest_excluded_candle"] == df["time"].iloc[-1].isoformat()

    closed, closed_report = drop_future_candles(df, now=cutoff + pd.Timedelta(hours=1))
    assert len(closed) == 61
    assert closed["time"].iloc[-1] == cutoff
    # The next hourly bar has now opened, so it is the one forming bar.
    assert closed_report["excluded_incomplete_candles"] == 1
    assert closed_report["excluded_future_candles"] == 3


def test_future_rows_disable_ranking_even_when_closed_history_is_sufficient(monkeypatch):
    monkeypatch.setattr(backtest_module, "MIN_RANK_TRADES", 1)
    df = _frame(65)
    df.loc[60, "high"] = 200.0
    df.loc[60, "low"] = 100.0
    cutoff = df["time"].iloc[62]
    rows = run_backtest(
        df,
        min_history=60,
        now=cutoff,
        analyzer=_fake_analyzer("full-momentum", {60}),
    )
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    assert result["candle_count"] == 62
    assert result["excluded_future_candles"] == 2
    assert result["excluded_incomplete_candles"] == 1
    assert result["summary"]["closed_trades"] == 1
    assert result["summary"]["rank_eligible"] is False
    assert "future" in result["error"]


def test_backtest_expires_a_setup_when_the_immediate_next_candle_is_missing():
    df = _frame(65)
    df = pd.concat([df.iloc[:60], df.iloc[61:]], ignore_index=True)
    rows = run_backtest(
        df,
        min_history=60,
        analyzer=_fake_analyzer("full-momentum", {60}),
    )
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    assert result["trades"] == []
    assert result["summary"]["unactivated_setups"] == 1


def test_backtest_reports_forming_and_future_candles_it_excludes():
    df = _frame(65)
    cutoff = df["time"].iloc[60]
    rows = run_backtest(
        df,
        min_history=60,
        now=cutoff,
        analyzer=_fake_analyzer("full-momentum", {60}),
    )
    assert all(row["candle_count"] == 60 for row in rows)
    assert all(row["excluded_incomplete_candles"] == 1 for row in rows)
    assert all(row["excluded_future_candles"] == 4 for row in rows)
    assert all("Need at least" in row["error"] for row in rows)


def test_signal_identity_uses_actual_event_and_ignores_stale_rows():
    df = _frame(30)
    bos = _bos_frame([2])
    bos["BrokenIndex"] = [25.0 if index == 2 else np.nan for index in range(30)]
    liquidity = _liquidity_frame()
    common = dict(
        df=df,
        swings=pd.DataFrame(),
        bos=bos,
        ob=pd.DataFrame(),
        fvg=pd.DataFrame(),
        liquidity=liquidity,
        waves=pd.DataFrame(),
        exhaustion={"exhausted": False, "trend": "down"},
        last_time=df["time"].iloc[-1].isoformat(),
        lookback=20,
    )
    rows = build_signals(**common)
    scan = next(row for row in rows if row["type"] == "SCAN")
    assert scan["event_id"] == "SCAN:25:bullish"
    assert scan["event_time"] == df["time"].iloc[25].isoformat()

    analysis = {"signals": rows, "momentum": {"state": "BULLISH"}}
    first = evaluate_strategies(analysis, df)[0]["signal_fingerprint"]
    changed = {**analysis, "signals": [{**row, "event_id": row.get("event_id", "") + "-new"} for row in rows]}
    second = evaluate_strategies(changed, df)[0]["signal_fingerprint"]
    assert first != second

    stale = {**analysis, "signals": [{**row, "time": df["time"].iloc[0].isoformat()} for row in rows]}
    stale_setups = evaluate_strategies(stale, df)
    assert all(not row["valid"] for row in stale_setups)


def test_missing_occurrence_or_event_identity_fails_closed():
    df = _frame(30)
    bos = _bos_frame([25]).drop(columns=["BrokenIndex"])
    liquidity = _liquidity_frame()
    rows = build_signals(
        df=df,
        swings=pd.DataFrame(),
        bos=bos,
        ob=pd.DataFrame(),
        fvg=pd.DataFrame(),
        liquidity=liquidity,
        waves=pd.DataFrame(),
        exhaustion={"exhausted": False, "trend": "down"},
        last_time=df["time"].iloc[-1].isoformat(),
        lookback=20,
    )
    assert rows == []

    analysis = {
        "signals": [{
            "type": "SCAN",
            "direction": "bullish",
            "time": df["time"].iloc[-1].isoformat(),
            "confluence": {"scan": True, "sweep": False, "signal": False},
        }],
        "momentum": {"state": "BULLISH"},
    }
    setup = evaluate_strategies(analysis, df)[0]
    assert setup["valid"] is False
    assert "identity" in setup["reason"]


def test_unresolved_active_direction_cannot_count_toward_agreement():
    df = _frame()
    analysis = {
        "signals": [
            {"type": "SCAN", "direction": "bullish", "confluence": {"scan": True, "sweep": True, "signal": False}},
            {"type": "SWEEP", "direction": None, "confluence": {"scan": True, "sweep": True, "signal": False}},
        ],
        "momentum": {"state": "BULLISH"},
    }
    setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
    assert setups["two-of-three"]["valid"] is False
    assert setups["full-momentum"]["valid"] is False


def test_conflicting_directions_are_not_full_agreement():
    df = _frame(30)
    bos = _bos_frame([25])
    liquidity = _liquidity_frame()
    liquidity["Swept"] = [26.0 if index == 2 else 0.0 for index in range(30)]
    rows = build_signals(
        df=df,
        swings=pd.DataFrame(),
        bos=bos,
        ob=pd.DataFrame(),
        fvg=pd.DataFrame(),
        liquidity=liquidity,
        waves=pd.DataFrame(),
        exhaustion={"exhausted": True, "trend": "down", "reason": "test divergence"},
        last_time=df["time"].iloc[-1].isoformat(),
        lookback=20,
    )
    assert {row["type"] for row in rows} == {"SCAN", "SWEEP", "SIGNAL"}
    assert all(row["agreement"] is False for row in rows)
    setups = evaluate_strategies({"signals": rows, "momentum": {"state": "BEARISH"}}, df)
    assert all(not row["valid"] for row in setups if row["strategy_id"] != "direction-baseline")


# ---------------------------------------------------------------------------
# 2026-12-22 regression: one structure break + one sweep stayed inside the
# 20-bar lookback for ~12 hours while the exhaustion leg flickered on/off.
# Every flicker produced a "new" fingerprint, so nine accounts re-entered the
# same already-consumed break (journal: 9 losses, -9.3R in one session).
# A lit light older than SIGNAL_FRESH_BARS must never justify a new trade.
# ---------------------------------------------------------------------------


def _confluence_rows(flags, direction="bearish", scan_age=0, sweep_age=0):
    rows = []
    for row_type, age in (("SCAN", scan_age), ("SWEEP", sweep_age), ("SIGNAL", 0)):
        if not flags[row_type.lower()]:
            continue
        rows.append(
            {
                "type": row_type,
                "direction": direction,
                "message": row_type.lower(),
                "confluence": dict(flags),
                "age_bars": age,
            }
        )
    return rows


def test_stale_confluence_light_cannot_open_a_new_trade():
    from lib.strategy_rules import SIGNAL_FRESH_BARS

    df = _frame()
    fresh = {"scan": True, "sweep": True, "signal": True}
    analysis = {"signals": _confluence_rows(fresh, scan_age=0, sweep_age=0), "momentum": {"state": "BEARISH"}}
    fresh_setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
    assert fresh_setups[DEFAULT_STRATEGY_ID]["valid"] is True
    assert fresh_setups[DEFAULT_STRATEGY_ID]["stale_flags"] == []

    ages = sorted({0, SIGNAL_FRESH_BARS + 1, 20})
    for age in ages[1:]:
        aged = {
            "signals": _confluence_rows(fresh, scan_age=age, sweep_age=0),
            "momentum": {"state": "BEARISH"},
        }
        setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(aged, df), df)}
        for strategy_id, setup in setups.items():
            assert setup["valid"] is False, f"{strategy_id} traded a {age}-bar-old light"
            assert "older than" in setup["reason"]
            assert "SCAN" in setup["reason"]
        assert setups[DEFAULT_STRATEGY_ID]["fresh_bars"] == SIGNAL_FRESH_BARS


def test_flickering_exhaustion_cannot_resell_the_same_break():
    """The exact 12/22 sequence: 3/3 at 05:00, signal leg blinks, then 2/3."""
    df = _frame()
    full = {"scan": True, "sweep": True, "signal": True}
    degraded = {"scan": True, "sweep": True, "signal": False}

    trades = []
    # The break is consumed while fresh; afterwards only its age grows past
    # SIGNAL_FRESH_BARS (8), so the same episode can never re-arm a trade.
    for scan_age in (0, 9, 13, 17):
        flags = full if scan_age % 2 else degraded
        analysis = {
            "signals": _confluence_rows(flags, scan_age=scan_age if flags["scan"] else 0),
            "momentum": {"state": "BEARISH"},
        }
        setups = {row["strategy_id"]: row for row in evaluate_strategies(_current_analysis(analysis, df), df)}
        trades.append(sum(1 for setup in setups.values() if setup["valid"]))

    assert trades[0] >= 1, "a fresh 3/3 print must still trade"
    assert trades[1:] == [0, 0, 0], f"stale lights re-armed trades: {trades}"


def _best_exit_position(direction="bearish"):
    return {
        "status": "closed",
        "direction": direction,
        "pnl": -10.0,
        "entry_time": "2026-01-01T00:00:00+00:00",
        "entry_price": 100.0,
        "stop_price": 110.0 if direction == "bearish" else 90.0,
        "quantity": 2.0,
        "atr": 10.0 / STOP_ATRS,
    }


def test_best_exit_producer_excludes_the_coarse_exit_bar_and_serializes_utc():
    from lib.strategy_backtest import _best_exit_fields, _trade_json

    df = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=4, freq="1h", tz="UTC"),
            "open": [100.0, 99.0, 95.0, 105.0],
            "high": [101.0, 102.0, 103.0, 999.0],
            "low": [99.0, 90.0, 95.0, 1.0],
            "close": [100.0, 95.0, 100.0, 105.0],
        }
    )
    fields = _best_exit_fields(_best_exit_position(), df, 3, "1h")
    assert fields["best_exit_time"] == "2026-01-01T01:00:00+00:00"
    assert fields["best_exit_price"] == 90.0
    assert fields["best_pnl"] == 20.0
    assert fields["best_r"] == 1.0
    assert fields["best_exit_after_entry_ms"] == 3_600_000
    assert fields["best_exit_never_in_profit"] is False
    serialized = _trade_json({**_best_exit_position(), **fields})
    assert serialized["best_exit_time"] == fields["best_exit_time"]
    assert serialized["best_pnl"] == 20.0
    assert serialized["best_r"] == 1.0


def test_best_exit_producer_uses_high_for_long_and_never_in_profit_when_unfavourable():
    from lib.strategy_backtest import _best_exit_fields

    df = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=3, freq="5min", tz="UTC"),
            "open": [100.0, 101.0, 102.0],
            "high": [101.0, 110.0, 105.0],
            "low": [99.0, 100.0, 101.0],
            "close": [100.0, 105.0, 102.0],
        }
    )
    fields = _best_exit_fields(_best_exit_position("bullish"), df, 2, "5m")
    assert fields["best_exit_price"] == 110.0
    assert fields["best_pnl"] == 20.0
    assert fields["best_exit_after_entry_ms"] == 300_000

    unfavourable = df.copy()
    # Keep the fixture OHLC-valid: an open above the high would be malformed,
    # rather than evidence of a valid no-profit search.
    unfavourable["open"] = [100.0, 100.0, 100.0]
    unfavourable["high"] = [100.0, 100.0, 100.0]
    unfavourable["close"] = [100.0, 100.0, 100.0]
    unfavourable["low"] = [99.0, 99.0, 99.0]
    never = _best_exit_fields(_best_exit_position("bullish"), unfavourable, 2, "5m")
    assert never["best_exit_time"] is None
    assert never["best_exit_never_in_profit"] is True


def test_best_exit_does_not_claim_never_from_an_empty_or_invalid_search():
    from lib.strategy_backtest import _best_exit_fields

    one_bar = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=1, freq="1h", tz="UTC"),
            "open": [100.0],
            "high": [90.0],
            "low": [80.0],
            "close": [95.0],
        }
    )
    # The only coarse bar is the ambiguous exit bar, so there is no eligible
    # pre-exit evidence from which to make a Never-in-profit claim.
    empty = _best_exit_fields(_best_exit_position(), one_bar, 0, "1h")
    assert empty["best_exit_never_in_profit"] is None
    assert empty["best_exit_time"] is None

    invalid = one_bar.copy()
    invalid["high"] = [float("nan")]
    invalid = _best_exit_fields(_best_exit_position("bullish"), invalid, 0, "5m")
    assert invalid["best_exit_never_in_profit"] is None
    assert invalid["best_exit_time"] is None


def test_best_exit_producer_rejects_an_off_grid_recorded_exit_boundary():
    from lib.strategy_backtest import _best_exit_fields

    df = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=3, freq="5min", tz="UTC"),
            "open": [100.0, 100.0, 100.0],
            "high": [101.0, 102.0, 103.0],
            "low": [99.0, 99.0, 99.0],
            "close": [100.0, 101.0, 102.0],
        }
    )
    position = _best_exit_position("bullish")
    position["exit_time"] = "2026-01-01T00:02:30+00:00"
    fields = _best_exit_fields(position, df, 1, "5m")
    assert fields["best_exit_time"] is None
    assert fields["best_exit_never_in_profit"] is None


def _worst_exit_position(direction="bearish", pnl=30.0):
    position = _best_exit_position(direction)
    position["pnl"] = pnl
    return position


def test_worst_exit_producer_covers_winners_and_excludes_the_coarse_exit_bar():
    from lib.strategy_backtest import _trade_json, _worst_exit_fields

    df = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=4, freq="1h", tz="UTC"),
            "open": [100.0, 99.0, 95.0, 105.0],
            "high": [101.0, 110.0, 103.0, 999.0],
            "low": [99.0, 90.0, 95.0, 1.0],
            "close": [100.0, 95.0, 100.0, 105.0],
        }
    )
    # A winning short whose trade first ran 10 against it (high 110 on bar 1).
    fields = _worst_exit_fields(_worst_exit_position(), df, 3, "1h")
    assert fields["worst_exit_time"] == "2026-01-01T01:00:00+00:00"
    assert fields["worst_exit_price"] == 110.0
    assert fields["worst_pnl"] == -20.0
    assert fields["worst_r"] == -1.0
    assert fields["worst_exit_after_entry_ms"] == 3_600_000
    assert fields["worst_exit_never_in_loss"] is False
    serialized = _trade_json({**_worst_exit_position(), **fields})
    assert serialized["worst_exit_time"] == fields["worst_exit_time"]
    assert serialized["worst_pnl"] == -20.0
    assert serialized["worst_r"] == -1.0


def test_worst_exit_producer_uses_low_for_long_and_never_in_loss_when_unfavourable_never_happens():
    from lib.strategy_backtest import _worst_exit_fields

    df = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=3, freq="1h", tz="UTC"),
            "open": [100.0, 101.0, 102.0],
            "high": [101.0, 102.0, 103.0],
            "low": [100.0, 90.0, 101.0],
            "close": [100.0, 101.0, 102.0],
        }
    )
    fields = _worst_exit_fields(_worst_exit_position("bullish"), df, 2, "1h")
    assert fields["worst_exit_price"] == 90.0
    assert fields["worst_pnl"] == -20.0
    assert fields["worst_r"] == -1.0

    unfavourable = df.copy()
    # Lows never below the 100 entry: the long was never underwater.
    unfavourable["low"] = [100.0, 101.0, 102.0]
    never = _worst_exit_fields(_worst_exit_position("bullish"), unfavourable, 2, "1h")
    assert never["worst_exit_time"] is None
    assert never["worst_exit_never_in_loss"] is True


def test_worst_exit_does_not_claim_never_from_an_empty_search():
    from lib.strategy_backtest import _worst_exit_fields

    one_bar = pd.DataFrame(
        {
            "time": pd.date_range("2026-01-01", periods=1, freq="1h", tz="UTC"),
            "open": [100.0],
            "high": [110.0],
            "low": [95.0],
            "close": [100.0],
        }
    )
    # The only coarse bar is the ambiguous exit bar: no eligible evidence.
    empty = _worst_exit_fields(_worst_exit_position(), one_bar, 0, "1h")
    assert empty["worst_exit_never_in_loss"] is None
    assert empty["worst_exit_time"] is None


# ---------------------------------------------------------------------------
# Timeframe-specific freshness: 1H = 8 bars, 4H = 2 bars (both 8 hours),
# default 2; an explicit SIGNAL_FRESH_BARS env var pins every timeframe.
# ---------------------------------------------------------------------------


def test_signal_fresh_bars_by_interval(monkeypatch):
    from lib.strategy_rules import signal_fresh_bars

    monkeypatch.delenv("SIGNAL_FRESH_BARS", raising=False)
    assert signal_fresh_bars("1h") == 8
    assert signal_fresh_bars("60m") == 8
    assert signal_fresh_bars("4h") == 3
    assert signal_fresh_bars("240m") == 3
    assert signal_fresh_bars("1d") == 2
    assert signal_fresh_bars(None) == 2
    monkeypatch.setenv("SIGNAL_FRESH_BARS", "5")
    assert signal_fresh_bars("1h") == 5
    assert signal_fresh_bars("4h") == 5
    monkeypatch.setenv("SIGNAL_FRESH_BARS", "")
    assert signal_fresh_bars("1h") == 8


def test_freshness_bound_is_timeframe_specific():
    df = _frame()
    fresh = {"scan": True, "sweep": True, "signal": True}
    analysis = {"signals": _confluence_rows(fresh, scan_age=4, sweep_age=0), "momentum": {"state": "BEARISH"}}
    wrapped = _current_analysis(analysis, df)
    h1 = {row["strategy_id"]: row for row in evaluate_strategies(wrapped, df, interval="1h")}
    h4 = {row["strategy_id"]: row for row in evaluate_strategies(wrapped, df, interval="4h")}
    assert h1[DEFAULT_STRATEGY_ID]["valid"] is True
    assert h1[DEFAULT_STRATEGY_ID]["fresh_bars"] == 8
    assert h4[DEFAULT_STRATEGY_ID]["valid"] is False
    assert h4[DEFAULT_STRATEGY_ID]["fresh_bars"] == 3
    assert "older than 3 bars" in h4[DEFAULT_STRATEGY_ID]["reason"]


def test_evaluate_stamps_exit_mode_and_runner_target():
    df = _frame()
    flags = {"scan": True, "sweep": True, "signal": True}
    analysis = {"signals": _confluence_rows(flags), "momentum": {"state": "BEARISH"}}
    wrapped = _current_analysis(analysis, df)
    fixed = {row["strategy_id"]: row for row in evaluate_strategies(wrapped, df)}
    scale_out = {row["strategy_id"]: row for row in evaluate_strategies(wrapped, df, exit_mode="scale_out")}
    assert fixed[DEFAULT_STRATEGY_ID]["exit_mode"] == "fixed"
    assert fixed[DEFAULT_STRATEGY_ID]["target_r"] == TARGET_R
    assert scale_out[DEFAULT_STRATEGY_ID]["exit_mode"] == "scale_out"
    assert scale_out[DEFAULT_STRATEGY_ID]["target_r"] == 3.0
    # auto: stamped per-strategy profile (full-momentum rides the fixed target)
    auto = {row["strategy_id"]: row for row in evaluate_strategies(wrapped, df, exit_mode="auto")}
    assert auto[DEFAULT_STRATEGY_ID]["exit_mode"] == "fixed"
    assert auto[DEFAULT_STRATEGY_ID]["target_r"] == TARGET_R
    assert auto["direction-baseline"]["exit_mode"] == "scale_out"
    assert auto["direction-baseline"]["target_r"] == 3.0
    assert auto["two-momentum"]["exit_mode"] == "scale_out"
    assert auto["strict-all"]["exit_mode"] == "fixed"


# ---------------------------------------------------------------------------
# Scale-out execution: 50% @ +1R (stop to -0.5R), 25% @ +2R (stop to
# break-even incl. slippage buffer), 25% runner @ +3R. _setup uses atr=2.0,
# so at the bar-60 entry (open 160) stop_distance = 3.0, entry = 160.032,
# initial stop = 157.032, legs at 163.032 / 166.032 / 169.032, post-leg1
# stop = 158.532, break-even stop = 160.064.
# ---------------------------------------------------------------------------


def test_auto_mode_applies_per_strategy_profiles_in_backtest():
    def analyzer(prefix, **kwargs):
        frame = prefix.copy()
        valid_ids = {"direction-baseline", "full-momentum"}
        return {
            "meta": {},
            "strategy_setups": [
                _setup(spec, frame, valid=spec["id"] in valid_ids and len(prefix) == 60)
                for spec in STRATEGIES
            ],
        }

    df = _frame(70)
    _set_bar(df, 61, 161.0, 164.0, 161.0, 163.0)
    _set_bar(df, 62, 162.0, 167.0, 162.0, 165.0)
    _set_bar(df, 63, 165.0, 170.0, 165.0, 168.0)
    rows = run_backtest(df, min_history=60, analyzer=analyzer, exit_mode="auto")
    assumptions = next(iter(rows))["assumptions"]
    assert assumptions["exit_mode"] == "auto"
    assert assumptions["exit_profiles"]["direction-baseline"] == "scale_out"
    assert assumptions["exit_profiles"]["full-momentum"] == "fixed"

    baseline = next(row for row in rows if row["strategy_id"] == "direction-baseline")
    trade = baseline["trades"][0]
    assert trade["exit_mode"] == "scale_out"
    assert len(trade["legs"]) == 3
    assert trade["target_r"] == 3.0

    momentum = next(row for row in rows if row["strategy_id"] == "full-momentum")
    fixed_trade = momentum["trades"][0]
    assert fixed_trade["exit_mode"] == "fixed"
    assert not fixed_trade.get("legs")
    assert fixed_trade["target_r"] == TARGET_R
    assert fixed_trade["status"] == "closed"
    assert fixed_trade["exit_reason"] == "target"


def _scale_out_result(df):
    rows = run_backtest(
        df,
        min_history=60,
        analyzer=_fake_analyzer("full-momentum", {60}),
        exit_mode="scale_out",
    )
    return next(row for row in rows if row["strategy_id"] == "full-momentum")


def _set_bar(df, index, o, h, l, c):
    df.loc[index, ["open", "high", "low", "close"]] = [o, h, l, c]


def test_scale_out_runner_reaches_plus_3r():
    df = _frame(70)
    _set_bar(df, 61, 161.0, 164.0, 161.0, 163.0)
    _set_bar(df, 62, 162.0, 167.0, 162.0, 165.0)
    _set_bar(df, 63, 165.0, 170.0, 165.0, 168.0)
    result = _scale_out_result(df)
    assert result["summary"]["closed_trades"] == 1
    trade = result["trades"][0]
    assert trade["exit_mode"] == "scale_out"
    assert trade["exit_reason"] == "target"
    assert [leg["fraction"] for leg in trade["legs"]] == [0.5, 0.25, 0.25]
    assert [leg["exit_reason"] for leg in trade["legs"]] == ["target", "target", "target"]
    assert trade["pnl"] == pytest.approx(sum(leg["pnl"] for leg in trade["legs"]), abs=0.01)
    assert 1.65 < trade["pnl_r"] < 1.75
    assert trade["initial_stop_price"] == pytest.approx(157.032, abs=0.001)
    assert trade["current_stop_price"] == pytest.approx(160.064, abs=0.001)
    assert trade["target_price"] == pytest.approx(169.032, abs=0.001)
    adjustments = trade["stop_adjustments"]
    assert [row["reason"] for row in adjustments] == ["leg1-filled", "leg2-filled"]
    assert adjustments[0]["to_price"] == pytest.approx(158.532, abs=0.001)
    assert adjustments[1]["to_price"] == pytest.approx(160.064, abs=0.001)
    assert "remaining_quantity" not in trade


def test_scale_out_stop_after_leg1_still_banks_profit():
    df = _frame(70)
    _set_bar(df, 61, 161.0, 164.0, 161.0, 163.0)
    _set_bar(df, 62, 160.5, 161.0, 158.0, 159.0)
    result = _scale_out_result(df)
    trade = result["trades"][0]
    assert result["summary"]["closed_trades"] == 1
    assert trade["exit_reason"] == "stop"
    assert len(trade["legs"]) == 2
    assert trade["legs"][1]["exit_reason"] == "stop"
    assert trade["legs"][1]["fraction"] == 0.5
    assert trade["pnl"] > 0
    assert 0.20 < trade["pnl_r"] < 0.27


def test_scale_out_initial_stop_before_leg1_loses_full_risk():
    df = _frame(70)
    _set_bar(df, 61, 160.0, 161.0, 156.0, 157.0)
    result = _scale_out_result(df)
    trade = result["trades"][0]
    assert trade["exit_reason"] == "stop"
    assert len(trade["legs"]) == 1
    assert trade["legs"][0]["fraction"] == 1.0
    assert trade["legs"][0]["exit_reason"] == "stop"
    assert trade["stop_adjustments"] == []
    assert trade["pnl"] == pytest.approx(-100.0, abs=0.05)
    assert trade["pnl_r"] == pytest.approx(-1.0, abs=0.01)


def test_scale_out_stop_first_when_bar_touches_stop_and_targets():
    df = _frame(70)
    df.loc[60, "high"] = 200.0
    df.loc[60, "low"] = 1.0
    result = _scale_out_result(df)
    trade = result["trades"][0]
    assert trade["exit_reason"] == "stop"
    assert len(trade["legs"]) == 1
    assert trade["legs"][0]["exit_reason"] == "stop"
    assert trade["pnl"] == pytest.approx(-100.0, abs=0.05)


def test_scale_out_gap_stop_after_leg1_fills_at_open():
    df = _frame(70)
    _set_bar(df, 61, 161.0, 164.0, 161.0, 163.0)
    _set_bar(df, 62, 157.0, 158.0, 156.5, 157.5)
    result = _scale_out_result(df)
    trade = result["trades"][0]
    assert trade["exit_reason"] == "gap-stop"
    assert trade["legs"][1]["exit_reason"] == "gap-stop"
    assert trade["legs"][1]["exit_price"] == pytest.approx(157.0 * (1 - SLIPPAGE_PCT), abs=0.001)


def test_scale_out_open_trade_banks_leg1_and_marks_remainder():
    df = _frame(62)
    _set_bar(df, 61, 161.0, 164.0, 161.0, 163.0)
    result = _scale_out_result(df)
    summary = result["summary"]
    trade = result["trades"][0]
    assert summary["open_trades"] == 1
    assert trade["status"] == "open"
    assert len(trade["legs"]) == 1
    assert trade["realized_pnl"] == pytest.approx(48.94, abs=0.02)
    assert trade["current_stop_price"] == pytest.approx(158.532, abs=0.001)
    assert summary["net_pnl"] == pytest.approx(trade["realized_pnl"], abs=0.01)
    from lib.strategy_rules import STARTING_EQUITY
    assert summary["realized_equity"] == pytest.approx(STARTING_EQUITY + trade["realized_pnl"], abs=0.01)
    assert summary["total_pnl"] == pytest.approx(summary["net_pnl"] + summary["open_unrealized_pnl"], abs=0.05)


def test_scale_out_runner_stops_at_break_even():
    df = _frame(70)
    _set_bar(df, 61, 161.0, 164.0, 161.0, 163.0)
    _set_bar(df, 62, 162.0, 167.0, 162.0, 165.0)
    _set_bar(df, 63, 163.0, 165.0, 159.5, 161.0)
    result = _scale_out_result(df)
    trade = result["trades"][0]
    assert trade["exit_reason"] == "stop"
    assert len(trade["legs"]) == 3
    assert trade["legs"][2]["exit_reason"] == "stop"
    assert 0.95 < trade["pnl_r"] < 1.01


def test_scale_out_bearish_mirror():
    df = _frame(70)

    def analyzer(prefix, **kwargs):
        return {
            "meta": {},
            "strategy_setups": [
                _setup(spec, prefix, valid=spec["id"] == "full-momentum", direction="bearish")
                for spec in STRATEGIES
            ],
        }

    _set_bar(df, 61, 159.0, 159.5, 156.0, 157.5)
    _set_bar(df, 62, 158.5, 162.0, 158.0, 159.5)
    rows = run_backtest(df, min_history=60, analyzer=analyzer, exit_mode="scale_out")
    result = next(row for row in rows if row["strategy_id"] == "full-momentum")
    trade = result["trades"][0]
    assert trade["direction"] == "bearish"
    assert trade["exit_reason"] == "stop"
    assert len(trade["legs"]) == 2
    assert trade["legs"][0]["exit_reason"] == "target"
    assert trade["pnl"] > 0
    assert 0.20 < trade["pnl_r"] < 0.27


def test_backtest_rejects_unknown_exit_mode():
    with pytest.raises(ValueError):
        run_backtest(
            _frame(65),
            min_history=60,
            analyzer=_fake_analyzer("full-momentum", {60}),
            exit_mode="trailing",
        )
