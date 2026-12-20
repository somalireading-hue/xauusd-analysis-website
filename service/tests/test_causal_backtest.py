"""Synthetic regression tests for causal events and executable backtests.

These tests deliberately use no network and no optimized market history.  They
check information timestamps and accounting identities, not profitability.
"""

from __future__ import annotations

import os
import sys
from dataclasses import replace

import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.backtest import (  # noqa: E402
    BASE_COSTS,
    CostModel,
    StrategyConfig,
    _swap_cost,
    bootstrap_metrics,
    metrics,
    run_backtest,
    simulate_trade,
)
from lib.causal_smc import SMCResult, StructureEvent, build_mtf_arrays, compute_smc, generate_signals  # noqa: E402
from lib.feed_alignment import align_feeds, normalize_feed, trailing_basis, translate_futures_levels  # noqa: E402


ZERO_COSTS = CostModel(
    name="zero",
    spread=0.0,
    slippage_per_side=0.0,
    session_open_extra=0.0,
    gap_extra=0.0,
    stop_extra=0.0,
    commission_per_side=0.0,
    swap_annual_long=0.0,
    swap_annual_short=0.0,
)


def _frame(rows: list[tuple[float, float, float, float]], start: str = "2024-01-01") -> pd.DataFrame:
    times = pd.date_range(start, periods=len(rows), freq="1h", tz="UTC")
    return pd.DataFrame(
        {
            "time": times,
            "open": [row[0] for row in rows],
            "high": [row[1] for row in rows],
            "low": [row[2] for row in rows],
            "close": [row[3] for row in rows],
            "volume": [1000.0] * len(rows),
        }
    )


def _manual_result(frame: pd.DataFrame) -> SMCResult:
    features = frame.copy()
    features["atr"] = 1.0
    return SMCResult(
        df=frame.reset_index(drop=True),
        features=features.reset_index(drop=True),
        interval=pd.Timedelta(hours=1),
        swings=[],
        structure=[],
        liquidity=[],
        fvgs=[],
        order_blocks=[],
    )


def _signal(index: int = 1, direction: int = 1, atr: float = 1.0) -> dict:
    return {
        "index": index,
        "entry_index": index + 1,
        "direction_code": direction,
        "direction": "bullish" if direction == 1 else "bearish",
        "atr": atr,
        "sweep_extreme": 99.0 if direction == 1 else 103.0,
        "ob_bottom": None,
        "ob_top": None,
        "pdh": None,
        "pdl": None,
    }


def test_fvg_uses_the_actual_gap_boundaries():
    # The middle candle is bullish and the right low is above the left high.
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.5),
            (100.5, 103.0, 100.0, 102.0),
            (102.0, 103.0, 101.5, 102.5),
            (102.5, 103.0, 102.0, 102.5),
        ]
    )
    result = compute_smc(frame, "1h", swing_length=1)
    event = next(event for event in result.fvgs if event.known_index == 2)
    assert event.direction == 1
    assert event.bottom == pytest.approx(101.0)
    assert event.top == pytest.approx(101.5)
    assert event.top > event.bottom


def test_bearish_fvg_uses_the_actual_gap_boundaries():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 99.5),
            (99.5, 100.0, 97.0, 98.0),
            (98.0, 98.5, 96.0, 97.0),
            (97.0, 98.0, 96.0, 97.0),
        ]
    )
    result = compute_smc(frame, "1h", swing_length=1)
    event = next(event for event in result.fvgs if event.known_index == 2)
    assert event.direction == -1
    assert event.bottom == pytest.approx(98.5)
    assert event.top == pytest.approx(99.0)
    assert event.top > event.bottom


def test_causal_signal_prefix_is_not_rewritten_by_future_bars():
    rng = np.random.default_rng(7)
    n = 420
    close = 100 + np.cumsum(rng.normal(0, 1.0, n)) + np.sin(np.arange(n) / 8) * 4
    open_ = np.r_[close[0], close[:-1]]
    high = np.maximum(open_, close) + rng.uniform(0.2, 1.5, n)
    low = np.minimum(open_, close) - rng.uniform(0.2, 1.5, n)
    frame = pd.DataFrame(
        {
            "time": pd.date_range("2022-01-01", periods=n, freq="1h", tz="UTC"),
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": rng.integers(500, 5000, n),
        }
    )
    cut = 280
    full = compute_smc(frame, "1h", swing_length=3)
    prefix = compute_smc(frame.iloc[:cut], "1h", swing_length=3)
    kwargs = dict(lookback=40, wave_mode="ema", cooldown=0)
    full_signals = [s for s in generate_signals(full, **kwargs) if s["index"] < cut - 1]
    prefix_signals = [s for s in generate_signals(prefix, **kwargs) if s["index"] < cut - 1]
    assert full_signals == prefix_signals
    assert all(event.known_index < cut for event in prefix.fvgs)
    assert all(event.known_index < cut for event in prefix.order_blocks)


def test_entry_is_next_open_and_fill_accounting_reconciles():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 104.0, 101.0, 103.0),
            (103.0, 104.0, 102.0, 103.0),
        ]
    )
    result = _manual_result(frame)
    config = StrategyConfig(
        stop_mode="atr",
        atr_stop_multiple=1.0,
        tp_mode="fixed",
        target_r=2.0,
        max_holding_bars=10,
    )
    trade, reason = simulate_trade(result, _signal(), config, ZERO_COSTS)
    assert reason is None
    assert trade is not None
    assert trade.entry_index == 2
    assert trade.entry_raw == pytest.approx(101.0)
    assert trade.entry_raw != pytest.approx(frame["close"].iloc[1])
    assert trade.net_pnl == pytest.approx(2.0)
    assert trade.net_r == pytest.approx(2.0)
    fill_net = sum(
        trade.direction_code * (item["fill"] - trade.entry_fill) * item["weight"]
        for item in trade.exits
    ) - trade.swap_cost
    assert fill_net == pytest.approx(trade.net_pnl)


def test_same_bar_collision_has_explicit_sensitivity_not_hidden_path():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 104.0, 99.5, 102.0),
            (102.0, 103.0, 101.0, 102.0),
        ]
    )
    result = _manual_result(frame)
    base = StrategyConfig(stop_mode="atr", atr_stop_multiple=1.0, tp_mode="fixed", target_r=2.0)
    stop_first, _ = simulate_trade(result, _signal(), replace(base, collision_rule="stop_first"), ZERO_COSTS)
    target_first, _ = simulate_trade(result, _signal(), replace(base, collision_rule="target_first"), ZERO_COSTS)
    assert stop_first is not None and target_first is not None
    assert stop_first.net_r == pytest.approx(-1.0)
    assert target_first.net_r == pytest.approx(2.0)


def test_partial_breakeven_and_opening_gap_weights():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (102.0, 103.0, 101.5, 102.6),
            (102.5, 103.0, 99.5, 100.0),
            (100.0, 101.0, 99.0, 100.0),
        ]
    )
    result = _manual_result(frame)
    config = StrategyConfig(
        stop_mode="atr",
        atr_stop_multiple=1.0,
        tp_mode="partial",
        partial_r=1.5,
        partial_fraction=0.5,
        final_target_r=3.0,
        move_to_breakeven=True,
        max_holding_bars=10,
    )
    trade, _ = simulate_trade(result, _signal(), config, ZERO_COSTS)
    assert trade is not None
    assert [item["weight"] for item in trade.exits] == [0.5, 0.5]
    assert trade.exits[0]["reason"] == "partial"
    assert trade.exits[1]["reason"] == "stop"
    assert trade.net_r == pytest.approx(0.75)

    gap_frame = frame.iloc[:4].copy()
    gap_frame.loc[3, ["open", "high", "low", "close"]] = [104.0, 104.5, 103.5, 104.0]
    gap_trade, _ = simulate_trade(_manual_result(gap_frame), _signal(), config, ZERO_COSTS)
    assert gap_trade is not None
    assert len(gap_trade.exits) == 2
    assert all(item["gap"] for item in gap_trade.exits)
    assert all(item["time_convention"] == "bar_open" for item in gap_trade.exits)
    assert sum(item["weight"] for item in gap_trade.exits) == pytest.approx(1.0)


def test_adverse_gap_can_lose_more_than_planned_r():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (99.0, 100.0, 98.0, 99.0),
        ]
    )
    config = StrategyConfig(stop_mode="atr", atr_stop_multiple=1.0, tp_mode="fixed", target_r=2.0)
    trade, _ = simulate_trade(_manual_result(frame), _signal(), config, ZERO_COSTS)
    assert trade is not None
    assert trade.exit_reason == "gap_stop"
    assert trade.net_r == pytest.approx(-2.0)


def test_swap_uses_weighted_remaining_position_and_triple_wednesday():
    costs = replace(ZERO_COSTS, swap_annual_long=0.0365, triple_wednesday=True)
    exits = [{"time": "2024-01-04T12:00:00+00:00", "weight": 1.0}]
    # Wednesday 22:00 UTC rollover is charged three days for a one-ounce position.
    value = _swap_cost(pd.Timestamp("2024-01-03T12:00:00+00:00"), 100.0, 1, exits, costs)
    assert value == pytest.approx(0.03)
    partial = [
        {"time": "2024-01-03T21:00:00+00:00", "weight": 0.5},
        {"time": "2024-01-04T12:00:00+00:00", "weight": 0.5},
    ]
    # The first half is gone before rollover; only the remaining half is charged.
    assert _swap_cost(pd.Timestamp("2024-01-03T12:00:00+00:00"), 100.0, 1, partial, costs) == pytest.approx(0.015)


def test_fold_window_liquidates_without_using_later_bars():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 102.0, 100.5, 101.5),
            (101.5, 150.0, 101.0, 149.0),
            (149.0, 150.0, 148.0, 149.0),
        ]
    )
    result = _manual_result(frame)
    config = StrategyConfig(stop_mode="atr", atr_stop_multiple=1.0, tp_mode="fixed", target_r=2.0, max_holding_bars=120)
    trade, _ = simulate_trade(result, _signal(), config, ZERO_COSTS, window_end_index=3)
    assert trade is not None
    assert trade.exit_index == 3
    assert trade.exit_reason == "window_end"
    assert trade.net_pnl == pytest.approx(0.5)


def test_mtf_mapping_waits_for_the_higher_timeframe_close():
    base_frame = _frame([(100, 101, 99, 100)] * 10)
    higher_frame = _frame([(100, 101, 99, 100), (101, 102, 100, 101)], start="2024-01-01")
    higher_frame["time"] = pd.to_datetime(["2024-01-01T00:00:00Z", "2024-01-01T04:00:00Z"])
    base = _manual_result(base_frame)
    higher = _manual_result(higher_frame)
    higher.interval = pd.Timedelta(hours=4)
    higher.features["wave_dir_ema"] = [1, -1]
    higher.structure = [StructureEvent(index=1, direction=-1, event="CHOCH", level=101.0, swing_pivot_index=0)]
    structure, ema = build_mtf_arrays(base, higher)
    # Base closes 01:00..03:00 are inside the first forming 4H bar.
    assert structure[:3].tolist() == [0, 0, 0]
    assert ema[:3].tolist() == [0, 0, 0]
    # At 04:00 the first higher bar is complete; its state becomes available.
    assert structure[3] == 0 and ema[3] == 1
    # At 08:00 the second higher bar, including its CHOCH, is complete.
    assert structure[7] == -1 and ema[7] == -1


def test_feed_alignment_rejects_naive_time_and_keeps_basis_causal():
    times = pd.date_range("2024-01-01", periods=4, freq="1h", tz="UTC")
    futures = pd.DataFrame({"time": times, "open": [101, 102, 103, 104], "high": [102, 103, 104, 105], "low": [100, 101, 102, 103], "close": [101.5, 102.5, 103.5, 104.5], "volume": [10, 20, 30, 40]})
    spot = pd.DataFrame({"time": times, "open": [100, 101, 102, 103], "high": [101, 102, 103, 104], "low": [99, 100, 101, 102], "close": [100.5, 101.5, 102.5, 103.5], "volume": [100, 200, 300, 400]})
    with pytest.raises(ValueError, match="naive_timezone"):
        normalize_feed(futures.assign(time=futures["time"].dt.tz_localize(None)))
    result = align_feeds(futures, spot)
    assert result["paired_rows_at_best_lag"] == 4
    assert result["close_basis_median"] == pytest.approx(1.0)
    assert result["volume_spearman"] == pytest.approx(1.0)
    paired = result["paired"].copy()
    future = paired.iloc[[0]].copy()
    future["time"] = pd.Timestamp("2024-01-02T00:00:00Z")
    future["close_futures"] = 999.0
    paired = pd.concat([paired, future], ignore_index=True)
    assert trailing_basis(paired, "2024-01-01T03:00:00Z") == pytest.approx(1.0)
    assert translate_futures_levels({"entry": 101.0, "stop": 99.0, "target": 105.0}, 1.0) == {"entry": 100.0, "stop": 98.0, "target": 104.0}


def test_run_backtest_enforces_non_overlap_and_metrics_counts():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 104.0, 101.0, 103.0),
            (103.0, 104.0, 102.0, 103.0),
            (103.0, 104.0, 102.0, 103.0),
        ]
    )
    result = _manual_result(frame)
    config = StrategyConfig(stop_mode="atr", atr_stop_multiple=1.0, tp_mode="fixed", target_r=2.0, cooldown=0)
    signals = [_signal(1), _signal(2)]
    trades, skipped = run_backtest(result, config, ZERO_COSTS, signals=signals)
    assert len(trades) == 1
    assert skipped["overlap"] == 1
    assert metrics(trades)["trades"] == 1
    assert metrics(trades)["net_profit_r"] == pytest.approx(trades[0].net_r)


def _liquidity_frame(
    pivots: tuple[int, ...] = (1, 3, 5, 7),
    n: int = 12,
    sweep_index: int | None = None,
    sweep_close: float = 104.0,
) -> pd.DataFrame:
    rows = []
    for i in range(n):
        open_, high, low, close = 100.0, 101.0, 99.0, 100.0
        if i in pivots:
            high, low = 105.0, 99.5
        if i == sweep_index:
            high, low, close = 106.0, 99.0, sweep_close
        rows.append((open_, high, low, close))
    return pd.DataFrame(
        {
            "time": pd.date_range("2024-01-01", periods=n, freq="1h", tz="UTC"),
            "open": [row[0] for row in rows],
            "high": [row[1] for row in rows],
            "low": [row[2] for row in rows],
            "close": [row[3] for row in rows],
            "volume": [1000.0] * n,
        }
    )


def test_liquidity_chain_is_confirmed_and_bounds_swing_reuse():
    result = compute_smc(_liquidity_frame(), "1h", swing_length=1)
    zones = [zone for zone in result.liquidity if zone.direction == "high"]
    assert [(zone.first_swing_index, zone.second_swing_index) for zone in zones] == [(1, 3), (3, 5), (5, 7)]
    assert [zone.known_index for zone in zones] == [4, 6, 8]
    assert all(zone.known_index == zone.second_swing_index + 1 for zone in zones)
    # The confirming swing may start the next EQH pair, but is then removed:
    # an interior swing occurs in at most two zones and no pair is duplicated.
    usage = {pivot: 0 for pivot in (1, 3, 5, 7)}
    pairs = set()
    for zone in zones:
        usage[zone.first_swing_index] += 1
        usage[zone.second_swing_index] += 1
        pair = tuple(sorted((zone.first_swing_index, zone.second_swing_index)))
        assert pair not in pairs
        pairs.add(pair)
    assert usage == {1: 1, 3: 2, 5: 2, 7: 1}


def test_liquidity_sweep_requires_rejection_and_cannot_predate_knowledge():
    rejected = compute_smc(_liquidity_frame((1, 3), 9, 5, 104.0), "1h", swing_length=1)
    zone = next(zone for zone in rejected.liquidity if zone.direction == "high")
    assert (zone.known_index, zone.swept_index, zone.sweep_direction) == (4, 5, -1)
    event = next(event for event in rejected.sweep_events() if event["zone_id"] == zone.id)
    assert event["known_index"] <= event["index"]

    breach_only = compute_smc(_liquidity_frame((1, 3), 9, 5, 106.0), "1h", swing_length=1)
    zone = next(zone for zone in breach_only.liquidity if zone.direction == "high")
    assert (zone.known_index, zone.swept_index, zone.sweep_direction) == (4, 5, 0)
    assert not [event for event in breach_only.sweep_events() if event["zone_id"] == zone.id]


def test_metric_labels_distinguish_partial_stop_from_net_loss():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (102.0, 103.0, 101.5, 102.6),
            (102.5, 103.0, 99.5, 100.0),
            (100.0, 101.0, 99.0, 100.0),
        ]
    )
    config = StrategyConfig(
        stop_mode="atr",
        atr_stop_multiple=1.0,
        tp_mode="partial",
        partial_r=1.5,
        partial_fraction=0.5,
        final_target_r=3.0,
        move_to_breakeven=True,
    )
    trade, _ = simulate_trade(_manual_result(frame), _signal(), config, ZERO_COSTS)
    assert trade is not None and trade.stop_out and trade.net_r > 0
    values = metrics([trade])
    assert values["win_rate"] == 1.0
    assert values["net_loss_rate"] == 0.0
    assert values["trades_with_any_stop_exit_rate"] == 1.0
    assert values["pre_cost_pnl_r"] == pytest.approx(trade.gross_r)
    assert "gross_profit_r" not in values and "stop_out_rate" not in values

    empty = metrics([])
    assert empty["commission_cost_r"] == 0.0
    assert empty["pre_cost_pnl_r"] == 0.0
    assert empty["net_loss_rate"] is None
    assert empty["trades_with_any_stop_exit_rate"] is None


def test_bootstrap_exposes_single_month_degeneracy():
    frame = _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 101.0, 99.0, 100.5),
            (101.0, 102.0, 100.5, 101.5),
            (101.5, 104.0, 101.0, 103.0),
            (103.0, 104.0, 102.0, 103.0),
        ]
    )
    config = StrategyConfig(stop_mode="atr", atr_stop_multiple=1.0, tp_mode="fixed", target_r=2.0)
    trade, _ = simulate_trade(_manual_result(frame), _signal(), config, ZERO_COSTS)
    assert trade is not None
    second = replace(trade, exit_time="2024-01-02T04:00:00+00:00")
    values = bootstrap_metrics([trade, second], iterations=20)
    assert values["month_blocks"] == 1
    assert values["single_block_degenerate"] is True
    assert values["expectancy_ci95"] == pytest.approx([trade.net_r, trade.net_r])
