"""Deterministic mathematical verification for the causal SMC engine.

Synthetic candles with hand-computed expectations (pivot confirmation lag,
close-vs-wick breaks, BOS/CHOCH, FVG mitigation boundary, OB origin,
liquidity tolerance/sweep rules, premium/discount, prefix invariance,
resampling completeness). No network, no market data.
"""

from __future__ import annotations

import os
import sys

import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.causal_smc import (  # noqa: E402
    causal_dealing_range,
    completed_bar_resample,
    compute_smc,
    dealing_range_state,
)


def _frame(rows, freq="1h"):
    times = pd.date_range("2024-01-01", periods=len(rows), freq=freq, tz="UTC")
    return pd.DataFrame(
        {
            "time": times,
            "open": [r[0] for r in rows],
            "high": [r[1] for r in rows],
            "low": [r[2] for r in rows],
            "close": [r[3] for r in rows],
            "volume": [1000.0] * len(rows),
        }
    )


# Warmup with strictly decreasing highs / increasing lows: no fractal pivots
# form accidentally. Pivot high 110 at idx5 (swing_length=1 -> known idx6).
BOS_UP = [
    (100.0, 105.0, 95.0, 100.0),
    (100.0, 104.9, 95.1, 100.0),
    (100.0, 104.8, 95.2, 100.0),
    (100.0, 104.7, 95.3, 100.0),
    (100.0, 104.6, 95.4, 101.0),
    (101.0, 110.0, 100.0, 102.0),  # pivot high 110 @5, known @6 (L=1)
    (102.0, 106.0, 101.0, 105.0),
    (105.0, 106.0, 104.0, 105.5),
    (105.5, 112.0, 105.0, 110.5),  # close 110.5 > 110 -> BOS @8
]


def test_swing_pivot_confirmation_lag_is_exact():
    result = compute_smc(_frame(BOS_UP), "1h", swing_length=1)
    pivot = next(s for s in result.swings if s.pivot_index == 5 and s.direction == 1)
    assert pivot.level == pytest.approx(110.0)
    assert pivot.known_index == 6, "pivot at 5 with L=1 is only knowable at bar 6 close"


def test_swing_length_two_confirms_at_pivot_plus_two():
    result = compute_smc(_frame(BOS_UP), "1h", swing_length=2)
    pivot = next(s for s in result.swings if s.pivot_index == 5 and s.direction == 1)
    assert pivot.known_index == 7


def test_bos_uses_close_not_wick_and_stamps_the_break_bar():
    result = compute_smc(_frame(BOS_UP), "1h", swing_length=1)
    assert [(e.index, e.direction, e.event) for e in result.structure] == [(8, 1, "BOS")]
    assert result.structure[0].level == pytest.approx(110.0)
    assert result.structure[0].swing_pivot_index == 5


def test_wick_above_pivot_with_close_back_inside_is_not_a_break():
    rows = list(BOS_UP)
    rows[8] = (105.5, 112.0, 105.0, 109.0)  # wick 112 > 110, close 109 < 110
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert [e for e in result.structure if e.index == 8] == []


def test_latest_confirmed_swing_replaces_active_level_before_break():
    rows = [
        (100.0, 105.0, 95.0, 100.0),
        (100.0, 104.9, 95.1, 100.0),
        (100.0, 104.8, 95.2, 100.0),
        (100.0, 104.7, 95.3, 100.0),
        (100.0, 104.6, 95.4, 100.0),
        (100.0, 110.0, 100.0, 102.0),  # pivot high 110 @5 known @6
        (102.0, 106.0, 101.0, 105.0),
        (105.0, 112.0, 104.0, 106.0),  # pivot high 112 @7 known @8 replaces 110
        (106.0, 111.5, 105.0, 111.0),  # close 111 > old 110 but < active 112: no BOS
        (111.0, 113.0, 110.0, 112.5),  # close > 112: BOS @9 at level 112
    ]
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert [(e.index, e.direction, e.event) for e in result.structure] == [(9, 1, "BOS")]
    assert result.structure[0].level == pytest.approx(112.0)
    assert result.structure[0].swing_pivot_index == 7


def test_choch_on_first_counter_trend_break_after_bos():
    rows = list(BOS_UP) + [
        (110.5, 111.0, 104.0, 105.0),   # idx9 dip
        (105.0, 106.0, 99.0, 100.0),    # idx10 pivot low 99 (L=1 known @11)
        (100.0, 101.0, 99.8, 100.8),   # idx11
        (100.8, 101.0, 98.0, 98.5),     # idx12 close < 99 -> CHOCH bearish
    ]
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert [(e.index, e.direction, e.event) for e in result.structure] == [(8, 1, "BOS"), (12, -1, "CHOCH")]


def test_fvg_mitigation_requires_touching_the_far_edge_not_just_ce():
    rows = [
        (100.0, 101.0, 99.0, 100.5),
        (100.5, 103.0, 100.0, 102.0),   # middle bullish
        (102.0, 103.0, 101.5, 102.5),   # bullish FVG [101.0, 101.5], CE 101.25, known @2
        (102.5, 103.0, 101.25, 102.5),  # low == CE: partial only
        (102.5, 103.0, 100.9, 102.0),   # low <= bottom 101.0: fully mitigated @4
    ]
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert len(result.fvgs) == 1
    event = result.fvgs[0]
    assert (event.known_index, event.direction) == (2, 1)
    assert event.bottom == pytest.approx(101.0)
    assert event.top == pytest.approx(101.5)
    assert event.mitigated_index == 4


def test_fvg_doji_middle_candle_creates_no_gap():
    rows = [
        (100.0, 101.0, 99.0, 100.5),
        (100.5, 103.0, 100.0, 100.5),  # doji middle: close == open
        (102.0, 103.0, 101.5, 102.5),
    ]
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert [f for f in result.fvgs if f.known_index == 2] == []


def test_order_block_origin_is_last_opposite_candle_and_mitigation_needs_penetration():
    rows = [
        (100.0, 105.0, 95.0, 100.0),
        (100.0, 104.9, 95.1, 100.0),
        (100.0, 104.8, 95.2, 100.0),
        (100.0, 104.7, 95.3, 100.0),
        (102.0, 104.6, 95.4, 100.0),   # down candle @4 -> bullish OB origin
        (100.0, 110.0, 100.0, 102.0),  # pivot high 110 @5 known @6
        (102.0, 106.0, 101.0, 105.0),
        (105.0, 106.0, 104.0, 105.5),
        (105.5, 112.0, 105.0, 110.5),  # BOS @8 -> OB from origin @4
        (110.5, 111.0, 96.0, 105.0),   # low 96 > bottom 95.4: not mitigated
        (105.0, 106.0, 95.0, 100.0),   # low 95.0 < 95.4: mitigated @10
    ]
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert len(result.order_blocks) == 1
    ob = result.order_blocks[0]
    assert ob.origin_index == 4
    assert ob.top == pytest.approx(104.6)
    assert ob.bottom == pytest.approx(95.4)
    assert ob.mitigated_index == 10


def _eqh_frame(second_high: float):
    return _frame(
        [
            (100.0, 101.0, 99.0, 100.0),
            (100.0, 110.0, 99.5, 100.5),   # swing high 110 @1 known @2
            (100.5, 101.0, 99.0, 100.0),   # dip
            (100.0, second_high, 99.8, 100.5),  # swing high @3 known @4
            (100.5, 101.5, 100.0, 101.0),
            (101.0, 110.3, 100.5, 102.0),  # approach: above level, below extreme 110.4
            (102.0, 110.6, 100.8, 101.0),  # breach extreme, close back below level -> sweep @6
        ]
    )


def test_liquidity_approach_without_breach_is_not_a_sweep():
    result = compute_smc(_eqh_frame(110.4), "1h", swing_length=1)
    zone = next(z for z in result.liquidity if z.direction == "high")
    assert zone.level == pytest.approx(110.2)
    assert zone.extreme == pytest.approx(110.4)
    assert (zone.swept_index, zone.sweep_direction) == (6, -1)
    events = result.sweep_events()
    assert [e["index"] for e in events] == [6], "approach bar 5 must not emit a sweep"


def test_liquidity_tolerance_rejects_far_apart_equal_highs():
    result = compute_smc(_eqh_frame(115.0), "1h", swing_length=1)
    assert [z for z in result.liquidity if z.direction == "high"] == []


def test_premium_discount_equilibrium_arithmetic():
    state = dealing_range_state(110.0, 99.0, 120.0)
    assert state["equilibrium"] == pytest.approx(104.5)
    assert state["zone"] == "premium"
    assert state["position"] == pytest.approx(21.0 / 11.0)
    assert dealing_range_state(110.0, 99.0, 104.5)["zone"] == "equilibrium"
    assert dealing_range_state(110.0, 99.0, 90.0)["zone"] == "discount"
    assert dealing_range_state(99.0, 110.0, 100.0) is None  # inverted range


def test_causal_dealing_range_uses_only_confirmed_swings():
    rows = list(BOS_UP) + [
        (110.5, 111.0, 104.0, 105.0),
        (105.0, 106.0, 99.0, 100.0),    # pivot low 99 @10 known @11
        (100.0, 101.0, 99.8, 100.8),
    ]
    result = compute_smc(_frame(rows), "1h", swing_length=1)
    assert causal_dealing_range(result, 5) is None   # high pivot @5 not known until @6
    assert causal_dealing_range(result, 10) is None  # low pivot @10 not known until @11
    state = causal_dealing_range(result, 11)
    assert state is not None
    # Latest confirmed swing high by idx11 is the idx8 high (112, known @9), not the broken 110 pivot.
    assert state["range_high"] == pytest.approx(112.0)
    assert state["range_low"] == pytest.approx(99.0)
    assert state["equilibrium"] == pytest.approx(105.5)
    assert state["price"] == pytest.approx(100.8)
    assert state["zone"] == "discount"


def test_prefix_invariance_events_before_cutoff_are_identical():
    rows = list(BOS_UP) + [
        (110.5, 111.0, 104.0, 105.0),
        (105.0, 106.0, 99.0, 100.0),
        (100.0, 101.0, 99.8, 100.8),
        (100.8, 101.0, 98.0, 98.5),
        (98.5, 99.0, 97.0, 98.0),
    ]
    frame = _frame(rows)
    full = compute_smc(frame, "1h", swing_length=1)
    prefix = compute_smc(frame.iloc[:10].copy(), "1h", swing_length=1)

    def struct_key(e):
        return (e.index, e.direction, e.event, e.level, e.swing_pivot_index)

    assert [struct_key(e) for e in prefix.structure] == [
        struct_key(e) for e in full.structure if e.index < 10
    ]
    assert [(s.pivot_index, s.known_index, s.direction, s.level) for s in prefix.swings if s.known_index < 10] == [
        (s.pivot_index, s.known_index, s.direction, s.level) for s in full.swings if s.known_index < 10
    ]
    assert [
        (f.known_index, f.direction, f.top, f.bottom) for f in prefix.fvgs if f.known_index < 10
    ] == [(f.known_index, f.direction, f.top, f.bottom) for f in full.fvgs if f.known_index < 10]


def test_completed_bar_resample_drops_incomplete_windows():
    complete = [(100.0, 101.0, 99.0, 100.5), (100.5, 102.0, 100.0, 101.0), (101.0, 102.0, 100.5, 101.5), (101.5, 103.0, 101.0, 102.0)]
    incomplete = complete[:3]  # hour 2 missing its 4th 15m bar
    frame = _frame(complete + incomplete + complete, freq="15min")
    out = completed_bar_resample(frame, 15, "1h", 60)
    assert len(out) == 2, "only the two complete hourly windows survive"
    assert out.iloc[0]["open"] == pytest.approx(100.0)
    assert out.iloc[0]["close"] == pytest.approx(102.0)
    assert out.iloc[0]["high"] == pytest.approx(103.0)
    assert out.iloc[0]["low"] == pytest.approx(99.0)
