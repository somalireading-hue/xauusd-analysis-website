"""Walk-forward backtest for the nine virtual strategy accounts.

Each setup is computed from a prefix ending at its signal close and enters at
the next candle's open.  This avoids using future candles to create a setup.
"""

from __future__ import annotations

import datetime
import inspect
import math
from typing import Any, Callable

import pandas as pd

from lib.feeds import INTERVAL_SECONDS, select_closed_candles
from lib.strategy_rules import (
    ASSERTIONS,
    EXIT_PROFILES,
    MIN_RANK_TRADES,
    RISK_PCT,
    SLIPPAGE_PCT,
    STARTING_EQUITY,
    STOP_ATRS,
    STRATEGIES,
    TARGET_R,
    resolve_exit_mode,
    signal_fresh_bars,
)

EXIT_MODES = ("fixed", "scale_out", "auto")
# Scale-out ("proven runner") legs: fraction of the original quantity out at
# each target. After leg 1 the stop tightens to -0.5R; after leg 2 it moves
# to break-even (entry plus the slippage buffer). Leg 3 is the runner.
SCALE_OUT_LEG_FRACTIONS = (0.50, 0.25, 0.25)
SCALE_OUT_LEG_TARGETS_R = (1.0, 2.0, 3.0)
SCALE_OUT_POST_LEG1_STOP_R = 0.5


def _iso(value) -> str | None:
    if value is None:
        return None
    if hasattr(value, "isoformat"):
        return value.isoformat()
    return str(value)


def _time_at(df: pd.DataFrame, index: int) -> str | None:
    try:
        if "time" in df.columns:
            return _iso(df["time"].iloc[index])
        return _iso(df.index[index])
    except Exception:
        return None


def _round(value, digits=4):
    try:
        number = float(value)
        return round(number, digits) if pd.notna(number) else None
    except (TypeError, ValueError):
        return None


def _timestamp(value):
    try:
        stamp = pd.Timestamp(value)
        if pd.isna(stamp):
            return None
        return stamp.tz_localize("UTC") if stamp.tzinfo is None else stamp.tz_convert("UTC")
    except (TypeError, ValueError):
        return None


def _new_state(spec: dict[str, Any], exit_mode: str = "fixed") -> dict[str, Any]:
    return {
        "spec": spec,
        "exit_mode": exit_mode,
        "equity": STARTING_EQUITY,
        "peak": STARTING_EQUITY,
        "max_drawdown": 0.0,
        "open": None,
        "pending": None,
        "last_fingerprint": None,
        "unactivated_setups": 0,
        "trades": [],
    }


def _update_drawdown(state: dict[str, Any]) -> None:
    """Track drawdown on realized equity plus any open mark-to-market P&L."""
    position = state["open"]
    unrealized = float(position.get("unrealized_pnl") or 0.0) if position else 0.0
    total_equity = float(state["equity"]) + unrealized
    state["peak"] = max(float(state["peak"]), total_equity)
    state["last_total_equity"] = total_equity
    if float(state["peak"]) > 0:
        drawdown = (float(state["peak"]) - total_equity) / float(state["peak"])
        state["max_drawdown"] = max(float(state["max_drawdown"]), drawdown)


def _activate(state: dict[str, Any], setup: dict[str, Any], df: pd.DataFrame, bar_index: int) -> bool:
    equity_before = float(state["equity"])
    if not pd.notna(equity_before) or equity_before <= 0:
        return False
    direction = 1 if setup["direction"] == "bullish" else -1
    raw_entry = float(df["open"].iloc[bar_index])
    entry = raw_entry * (1 + direction * SLIPPAGE_PCT)
    atr = float(setup["atr"])
    stop_distance = STOP_ATRS * atr
    stop = entry - direction * stop_distance
    target = entry + direction * stop_distance * TARGET_R
    if not math.isfinite(entry + stop + target) or min(entry, stop, target) <= 0:
        return False
    risk_amount = equity_before * RISK_PCT
    # Entry slippage is already embedded in the filled entry and derived stop.
    # Add the adverse exit leg on that stop so a stop risks exactly risk_amount
    # (before output rounding), without double-counting the entry leg.
    quantity = risk_amount / max(stop_distance + SLIPPAGE_PCT * stop, 1e-12)
    if not math.isfinite(quantity) or quantity <= 0:
        return False
    position = {
        "strategy_id": state["spec"]["id"],
        "strategy_name": state["spec"]["name"],
        "setup_key": setup["setup_key"],
        "signal_fingerprint": setup["signal_fingerprint"],
        "signal_time": setup["signal_time"],
        "direction": setup["direction"],
        "status": "open",
        "confluence": setup["confluence"],
        "confluence_score": setup["confluence_score"],
        "momentum": setup["momentum"],
        "rsi": setup["rsi"],
        "atr": atr,
        "stop_atrs": STOP_ATRS,
        "target_r": TARGET_R,
        "entry_time": _time_at(df, bar_index),
        "entry_price": entry,
        "raw_entry_price": raw_entry,
        "stop_price": stop,
        "target_price": target,
        "quantity": quantity,
        "equity_before": equity_before,
        "risk_amount": risk_amount,
        "last_evaluated_time": None,
        "mark_price": raw_entry,
        "unrealized_pnl": 0.0,
        "unrealized_r": 0.0,
        "exit_time": None,
        "exit_price": None,
        "exit_reason": None,
        "pnl": None,
        "pnl_r": None,
    }
    if state.get("exit_mode") == "scale_out":
        position.update(
            {
                "exit_mode": "scale_out",
                "initial_stop_price": stop,
                "current_stop_price": stop,
                "leg1_target_price": entry + direction * stop_distance * SCALE_OUT_LEG_TARGETS_R[0],
                "leg2_target_price": entry + direction * stop_distance * SCALE_OUT_LEG_TARGETS_R[1],
                "leg3_target_price": entry + direction * stop_distance * SCALE_OUT_LEG_TARGETS_R[2],
                "target_r": SCALE_OUT_LEG_TARGETS_R[2],
                "target_price": entry + direction * stop_distance * SCALE_OUT_LEG_TARGETS_R[2],
                "legs": [],
                "stop_adjustments": [],
                "realized_pnl": 0.0,
                "realized_r": 0.0,
                "remaining_quantity": quantity,
            }
        )
    else:
        position["exit_mode"] = "fixed"
    # Mark at the raw opening price immediately: adverse entry slippage is a
    # real open loss, not something to hide until the bar closes.
    price_delta = direction * (raw_entry - entry)
    position["unrealized_pnl"] = price_delta * quantity
    position["unrealized_r"] = price_delta / stop_distance
    state["open"] = position
    state["pending"] = None
    state["trades"].append(position)
    _update_drawdown(state)
    return True


BEST_EXIT_FIELDS = (
    "best_exit_time",
    "best_exit_price",
    "best_pnl",
    "best_r",
    "best_exit_after_entry_ms",
    "best_exit_never_in_profit",
)


def _best_exit_fields(
    position: dict[str, Any], df: pd.DataFrame, exit_index: int, interval: str
) -> dict[str, Any]:
    """Save a losing trade's best favourable extreme, without look-ahead.

    The backtest frame is the trade's own closed-bar series. On coarse bars
    the exit bar is intentionally skipped: its wick cannot be ordered against
    the stop. Lower-timeframe callers may include it, but the timestamp saved
    is still the bar-open time rather than an invented intrabar timestamp.
    An empty or malformed search returns unknown fields, not ``Never in
    profit``: there must be at least one valid eligible bar before that claim
    is meaningful.
    """
    empty = {key: None for key in BEST_EXIT_FIELDS}
    try:
        pnl = float(position.get("pnl"))
    except (TypeError, ValueError):
        return empty
    if position.get("status") != "closed" or not math.isfinite(pnl) or pnl >= 0:
        return empty
    entry_time = _timestamp(position.get("entry_time"))
    if entry_time is None or not isinstance(exit_index, int) or exit_index < 0 or exit_index >= len(df):
        return empty
    recorded_exit_time = _timestamp(position.get("exit_time"))
    exit_time = recorded_exit_time or _timestamp(_time_at(df, exit_index))
    exit_bar_time = _timestamp(_time_at(df, exit_index))
    if (
        exit_time is None or exit_bar_time is None or exit_time < entry_time
        or (recorded_exit_time is not None and exit_bar_time != exit_time)
    ):
        return empty
    entry_index = None
    for index in range(exit_index + 1):
        if _timestamp(_time_at(df, index)) == entry_time:
            entry_index = index
            break
    if entry_index is None:
        return empty

    direction_name = position.get("direction")
    if direction_name not in {"bullish", "bearish"}:
        return empty
    direction = 1 if direction_name == "bullish" else -1
    try:
        quantity = float(position["quantity"])
        entry_price = float(position["entry_price"])
        stop_price = float(position["stop_price"])
        stop_distance = abs(entry_price - stop_price)
    except (KeyError, TypeError, ValueError):
        return empty
    if (
        not math.isfinite(quantity) or quantity <= 0
        or not math.isfinite(entry_price) or entry_price <= 0
        or not math.isfinite(stop_price) or stop_price <= 0
        or not math.isfinite(stop_distance) or stop_distance <= 0
    ):
        return empty
    lower_timeframe = str(interval).lower() in {"1m", "5m", "15m"}
    best = None
    eligible_bars = 0
    invalid_eligible_bar = False
    for index in range(entry_index, exit_index + 1):
        if not lower_timeframe and index == exit_index:
            continue
        bar_time = _timestamp(_time_at(df, index))
        if bar_time is not None and (bar_time < entry_time or bar_time > exit_time):
            continue
        eligible_bars += 1
        try:
            open_price = float(df["open"].iloc[index])
            high = float(df["high"].iloc[index])
            low = float(df["low"].iloc[index])
            close = float(df["close"].iloc[index])
        except (KeyError, TypeError, ValueError, IndexError):
            invalid_eligible_bar = True
            continue
        prices = [open_price, high, low, close]
        if (
            bar_time is None
            or not all(math.isfinite(value) and value > 0 for value in prices)
            or high < max(open_price, close, low)
            or low > min(open_price, close, high)
        ):
            invalid_eligible_bar = True
            continue
        extreme = low if direction == -1 else high
        price_delta = direction * (extreme - entry_price)
        candidate_pnl = price_delta * quantity
        if not math.isfinite(candidate_pnl):
            invalid_eligible_bar = True
            continue
        if candidate_pnl <= 0:
            continue
        r_multiple = price_delta / stop_distance
        if best is None or candidate_pnl > best[0]:
            best = (candidate_pnl, index, extreme, r_multiple, bar_time)

    searched = eligible_bars > 0 and not invalid_eligible_bar
    if not searched:
        return empty
    if best is None:
        return {**empty, "best_exit_never_in_profit": True}
    candidate_pnl, index, extreme, r_multiple, bar_time = best
    after_entry_ms = max(0, int((bar_time - entry_time).total_seconds() * 1000))
    return {
        "best_exit_time": _iso(bar_time),
        "best_exit_price": extreme,
        "best_pnl": candidate_pnl,
        "best_r": r_multiple,
        "best_exit_after_entry_ms": after_entry_ms,
        "best_exit_never_in_profit": False,
    }


WORST_EXIT_FIELDS = (
    "worst_exit_time",
    "worst_exit_price",
    "worst_pnl",
    "worst_r",
    "worst_exit_after_entry_ms",
    "worst_exit_never_in_loss",
)


def _worst_exit_fields(
    position: dict[str, Any], df: pd.DataFrame, exit_index: int, interval: str
) -> dict[str, Any]:
    """Save a closed trade's most adverse extreme, without look-ahead.

    Mirror image of ``_best_exit_fields``: a long uses the lowest low, a short
    the highest high, on the same bounded bar span with the same coarse
    exit-bar exclusion. Unlike the best exit this runs for winners too — how
    far the trade went against its holder before paying is excursion risk the
    final result hides. An empty or malformed search returns unknown fields,
    not ``Never in loss``: there must be at least one valid eligible bar
    before that claim is meaningful.
    """
    empty = {key: None for key in WORST_EXIT_FIELDS}
    try:
        pnl = float(position.get("pnl"))
    except (TypeError, ValueError):
        return empty
    if position.get("status") != "closed" or not math.isfinite(pnl):
        return empty
    entry_time = _timestamp(position.get("entry_time"))
    if entry_time is None or not isinstance(exit_index, int) or exit_index < 0 or exit_index >= len(df):
        return empty
    recorded_exit_time = _timestamp(position.get("exit_time"))
    exit_time = recorded_exit_time or _timestamp(_time_at(df, exit_index))
    exit_bar_time = _timestamp(_time_at(df, exit_index))
    if (
        exit_time is None or exit_bar_time is None or exit_time < entry_time
        or (recorded_exit_time is not None and exit_bar_time != exit_time)
    ):
        return empty
    entry_index = None
    for index in range(exit_index + 1):
        if _timestamp(_time_at(df, index)) == entry_time:
            entry_index = index
            break
    if entry_index is None:
        return empty

    direction_name = position.get("direction")
    if direction_name not in {"bullish", "bearish"}:
        return empty
    direction = 1 if direction_name == "bullish" else -1
    try:
        quantity = float(position["quantity"])
        entry_price = float(position["entry_price"])
        stop_price = float(position["stop_price"])
        stop_distance = abs(entry_price - stop_price)
    except (KeyError, TypeError, ValueError):
        return empty
    if (
        not math.isfinite(quantity) or quantity <= 0
        or not math.isfinite(entry_price) or entry_price <= 0
        or not math.isfinite(stop_price) or stop_price <= 0
        or not math.isfinite(stop_distance) or stop_distance <= 0
    ):
        return empty
    lower_timeframe = str(interval).lower() in {"1m", "5m", "15m"}
    worst = None
    eligible_bars = 0
    invalid_eligible_bar = False
    for index in range(entry_index, exit_index + 1):
        if not lower_timeframe and index == exit_index:
            continue
        bar_time = _timestamp(_time_at(df, index))
        if bar_time is not None and (bar_time < entry_time or bar_time > exit_time):
            continue
        eligible_bars += 1
        try:
            open_price = float(df["open"].iloc[index])
            high = float(df["high"].iloc[index])
            low = float(df["low"].iloc[index])
            close = float(df["close"].iloc[index])
        except (KeyError, TypeError, ValueError, IndexError):
            invalid_eligible_bar = True
            continue
        prices = [open_price, high, low, close]
        if (
            bar_time is None
            or not all(math.isfinite(value) and value > 0 for value in prices)
            or high < max(open_price, close, low)
            or low > min(open_price, close, high)
        ):
            invalid_eligible_bar = True
            continue
        extreme = high if direction == -1 else low
        price_delta = direction * (extreme - entry_price)
        candidate_pnl = price_delta * quantity
        if not math.isfinite(candidate_pnl):
            invalid_eligible_bar = True
            continue
        if candidate_pnl >= 0:
            continue
        r_multiple = price_delta / stop_distance
        if worst is None or candidate_pnl < worst[0]:
            worst = (candidate_pnl, index, extreme, r_multiple, bar_time)

    searched = eligible_bars > 0 and not invalid_eligible_bar
    if not searched:
        return empty
    if worst is None:
        return {**empty, "worst_exit_never_in_loss": True}
    candidate_pnl, index, extreme, r_multiple, bar_time = worst
    after_entry_ms = max(0, int((bar_time - entry_time).total_seconds() * 1000))
    return {
        "worst_exit_time": _iso(bar_time),
        "worst_exit_price": extreme,
        "worst_pnl": candidate_pnl,
        "worst_r": r_multiple,
        "worst_exit_after_entry_ms": after_entry_ms,
        "worst_exit_never_in_loss": False,
    }


def _evaluate_bar(state: dict[str, Any], df: pd.DataFrame, bar_index: int, interval: str = "1h") -> None:
    position = state["open"]
    if position is None:
        return
    if position.get("exit_mode") == "scale_out":
        _evaluate_bar_scale_out(state, df, bar_index, interval)
        return
    direction = 1 if position["direction"] == "bullish" else -1
    open_price = float(df["open"].iloc[bar_index])
    high = float(df["high"].iloc[bar_index])
    low = float(df["low"].iloc[bar_index])
    close = float(df["close"].iloc[bar_index])
    stop = float(position["stop_price"])
    target = float(position["target_price"])

    if direction == 1:
        gap_stop = open_price <= stop
        gap_target = open_price >= target
        stop_hit = low <= stop
        target_hit = high >= target
    else:
        gap_stop = open_price >= stop
        gap_target = open_price <= target
        stop_hit = high >= stop
        target_hit = low <= target

    raw_exit = None
    reason = None
    if gap_stop:
        raw_exit, reason = open_price, "gap-stop"
    elif gap_target:
        raw_exit, reason = open_price, "gap-target"
    elif stop_hit and target_hit:
        # OHLC data cannot tell which level was hit first; use the conservative
        # assumption rather than crediting the target.
        raw_exit, reason = stop, "stop"
    elif stop_hit:
        raw_exit, reason = stop, "stop"
    elif target_hit:
        raw_exit, reason = target, "target"

    if raw_exit is None:
        position["mark_price"] = close
        position["last_evaluated_time"] = _time_at(df, bar_index)
        price_delta = direction * (close - float(position["entry_price"]))
        position["unrealized_pnl"] = price_delta * float(position["quantity"])
        position["unrealized_r"] = price_delta / (STOP_ATRS * float(position["atr"]))
        _update_drawdown(state)
        return

    exit_price = raw_exit * (1 - direction * SLIPPAGE_PCT)
    price_delta = direction * (exit_price - float(position["entry_price"]))
    pnl = price_delta * float(position["quantity"])
    pnl_r = price_delta / (STOP_ATRS * float(position["atr"]))
    position.update(
        {
            "status": "closed",
            "exit_time": _time_at(df, bar_index),
            "exit_price": exit_price,
            "exit_reason": reason,
            "pnl": pnl,
            "pnl_r": pnl_r,
            "mark_price": close,
            "unrealized_pnl": 0.0,
            "unrealized_r": 0.0,
            "last_evaluated_time": _time_at(df, bar_index),
        }
    )
    position.update(_best_exit_fields(position, df, bar_index, interval))
    position.update(_worst_exit_fields(position, df, bar_index, interval))
    state["equity"] = float(state["equity"]) + pnl
    state["open"] = None
    _update_drawdown(state)


def _evaluate_bar_scale_out(state: dict[str, Any], df: pd.DataFrame, bar_index: int, interval: str = "1h") -> None:
    """Scale-out bar evaluation: 50% @ +1R, 25% @ +2R, 25% runner @ +3R.

    Leg fills bank realized P&L into equity immediately; the stop tightens to
    -0.5R after leg 1 and to break-even (entry plus the slippage buffer)
    after leg 2; the runner exits at +3R or the current stop. Intrabar order
    is deterministic and conservative, mirroring the fixed engine: a
    gap-through-stop at the open first, then legs the open already gaps
    through (filled at the slipped open), then the stop-first test for the
    rest of the bar, then intrabar leg fills with the adjusted stop
    re-tested after each fill. ``unrealized_*`` covers the remaining
    quantity only; ``realized_pnl`` is already inside equity.
    """
    position = state["open"]
    direction = 1 if position["direction"] == "bullish" else -1
    open_price = float(df["open"].iloc[bar_index])
    high = float(df["high"].iloc[bar_index])
    low = float(df["low"].iloc[bar_index])
    close = float(df["close"].iloc[bar_index])
    entry = float(position["entry_price"])
    stop_distance = STOP_ATRS * float(position["atr"])
    risk_amount = float(position["risk_amount"])
    original_quantity = float(position["quantity"])

    def stop_touched(level: float) -> bool:
        return low <= level if direction == 1 else high >= level

    def target_touched(level: float) -> bool:
        return high >= level if direction == 1 else low <= level

    def record_fill(raw_price: float, reason: str, quantity: float, target_price: float | None = None) -> None:
        exit_price = raw_price * (1 - direction * SLIPPAGE_PCT)
        leg_pnl = direction * (exit_price - entry) * quantity
        position["legs"].append(
            {
                "leg": len(position["legs"]) + 1,
                "fraction": round(quantity / original_quantity, 6) if original_quantity else 0.0,
                "quantity": quantity,
                "target_price": target_price,
                "exit_time": _time_at(df, bar_index),
                "exit_price": exit_price,
                "exit_reason": reason,
                "pnl": leg_pnl,
                "pnl_r": leg_pnl / risk_amount if risk_amount else 0.0,
            }
        )
        position["realized_pnl"] = float(position.get("realized_pnl") or 0.0) + leg_pnl
        position["realized_r"] = position["realized_pnl"] / risk_amount if risk_amount else 0.0
        position["remaining_quantity"] = max(0.0, float(position["remaining_quantity"]) - quantity)
        state["equity"] = float(state["equity"]) + leg_pnl

    def adjust_stop(new_stop: float, reason: str) -> None:
        old_stop = float(position["current_stop_price"])
        if (direction == 1 and new_stop <= old_stop) or (direction == -1 and new_stop >= old_stop):
            return
        position["current_stop_price"] = new_stop
        position["stop_adjustments"].append(
            {"time": _time_at(df, bar_index), "from_price": old_stop, "to_price": new_stop, "reason": reason}
        )

    def apply_leg_stop(leg_number: int) -> None:
        if leg_number == 1:
            adjust_stop(entry - direction * SCALE_OUT_POST_LEG1_STOP_R * stop_distance, "leg1-filled")
        elif leg_number == 2:
            adjust_stop(entry * (1 + direction * SLIPPAGE_PCT), "leg2-filled")

    def finish(reason: str) -> None:
        filled_quantity = sum(float(leg["quantity"]) for leg in position["legs"])
        weighted_exit = (
            sum(float(leg["exit_price"]) * float(leg["quantity"]) for leg in position["legs"]) / filled_quantity
            if filled_quantity > 0
            else entry
        )
        position.update(
            {
                "status": "closed",
                "exit_time": _time_at(df, bar_index),
                "exit_price": weighted_exit,
                "exit_reason": reason,
                "pnl": float(position["realized_pnl"]),
                "pnl_r": float(position["realized_pnl"]) / risk_amount if risk_amount else 0.0,
                "mark_price": close,
                "unrealized_pnl": 0.0,
                "unrealized_r": 0.0,
                "last_evaluated_time": _time_at(df, bar_index),
            }
        )
        position.update(_best_exit_fields(position, df, bar_index, interval))
        position.update(_worst_exit_fields(position, df, bar_index, interval))
        state["open"] = None
        _update_drawdown(state)

    def fill_remainder(raw_price: float, reason: str) -> None:
        quantity = float(position["remaining_quantity"])
        if quantity > 0:
            record_fill(raw_price, reason, quantity)
        finish(reason)

    def next_leg() -> tuple[int, float, float] | None:
        leg_number = len(position["legs"]) + 1
        if leg_number > 3:
            return None
        price = float(position[f"leg{leg_number}_target_price"])
        if leg_number == 3:
            quantity = float(position["remaining_quantity"])
        else:
            quantity = SCALE_OUT_LEG_FRACTIONS[leg_number - 1] * original_quantity
        return leg_number, price, quantity

    stop = float(position["current_stop_price"])
    if (direction == 1 and open_price <= stop) or (direction == -1 and open_price >= stop):
        fill_remainder(open_price, "gap-stop")
        return

    # Legs the open already gaps through fill at the slipped open.
    while True:
        nxt = next_leg()
        if nxt is None:
            break
        leg_number, price, quantity = nxt
        gapped = open_price >= price if direction == 1 else open_price <= price
        if not gapped:
            break
        record_fill(open_price, "gap-target" if leg_number < 3 else "target", quantity, target_price=price)
        if leg_number == 3:
            finish("target")
            return
        apply_leg_stop(leg_number)

    # Stop-first for the rest of the bar.
    if stop_touched(float(position["current_stop_price"])):
        fill_remainder(float(position["current_stop_price"]), "stop")
        return

    # Intrabar leg fills; the adjusted stop is re-tested after each fill.
    while True:
        nxt = next_leg()
        if nxt is None:
            break
        leg_number, price, quantity = nxt
        if not target_touched(price):
            break
        record_fill(price, "target", quantity, target_price=price)
        if leg_number == 3:
            finish("target")
            return
        apply_leg_stop(leg_number)
        if stop_touched(float(position["current_stop_price"])):
            fill_remainder(float(position["current_stop_price"]), "stop")
            return

    position["mark_price"] = close
    position["last_evaluated_time"] = _time_at(df, bar_index)
    remaining_delta = direction * (close - entry)
    position["unrealized_pnl"] = remaining_delta * float(position["remaining_quantity"])
    position["unrealized_r"] = (
        (float(position["realized_pnl"]) + position["unrealized_pnl"]) / risk_amount if risk_amount else 0.0
    )
    _update_drawdown(state)


def _exit_mode_assumptions(exit_mode: str) -> dict[str, Any]:
    if exit_mode == "scale_out":
        return {
            "exit_mode": "scale_out",
            "scale_out_legs": "50% at +1R (stop to -0.5R) · 25% at +2R (stop to break-even incl. slippage buffer) · 25% runner at +3R",
            "runner_exit": "+3R target or the current (break-even) stop; no swing trailing in v1",
            "ambiguous_bar": "stop first; gap-through fills at the slipped open",
            "open_pnl_basis": "unrealized fields cover the remaining quantity only; realized_pnl is banked per leg",
        }
    if exit_mode == "auto":
        return {
            "exit_mode": "auto",
            "exit_profiles": dict(EXIT_PROFILES),
            "scale_out_legs": "per-strategy profiles: scale_out accounts bank 50% at +1R (stop to -0.5R), 25% at +2R (stop to break-even incl. slippage buffer), 25% runner at +3R; fixed accounts ride the single +2R target",
            "ambiguous_bar": "stop first; gap-through fills at the slipped open",
        }
    return {"exit_mode": "fixed", "scale_out_legs": "none (single +2R target)"}


def _trade_json(position: dict[str, Any]) -> dict[str, Any]:
    price_fields = (
        "atr",
        "entry_price",
        "raw_entry_price",
        "stop_price",
        "target_price",
        "mark_price",
        "exit_price",
        "rsi",
        "ema20",
        "ema50",
    )
    out = dict(position)
    for key in BEST_EXIT_FIELDS:
        out.setdefault(key, None)
    for key in WORST_EXIT_FIELDS:
        out.setdefault(key, None)
    for key in price_fields:
        if key in out:
            out[key] = _round(out[key], 4)
    for key in ("quantity",):
        out[key] = _round(out.get(key), 8)
    for key in ("equity_before", "risk_amount", "pnl", "unrealized_pnl"):
        out[key] = _round(out.get(key), 2)
    for key in ("pnl_r", "unrealized_r", "best_r", "worst_r"):
        out[key] = _round(out.get(key), 4)
    for key in ("best_pnl", "worst_pnl"):
        out[key] = _round(out.get(key), 2)
    out["best_exit_price"] = _round(out.get("best_exit_price"), 4)
    out["worst_exit_price"] = _round(out.get("worst_exit_price"), 4)
    out.pop("raw_entry_price", None)
    out.pop("remaining_quantity", None)
    if out.get("exit_mode") == "scale_out":
        for key in ("initial_stop_price", "current_stop_price", "leg1_target_price", "leg2_target_price", "leg3_target_price"):
            if key in out:
                out[key] = _round(out[key], 4)
        out["realized_pnl"] = _round(out.get("realized_pnl"), 2)
        out["realized_r"] = _round(out.get("realized_r"), 4)
        legs = []
        for leg in out.get("legs") or []:
            item = dict(leg)
            item["fraction"] = _round(item.get("fraction"), 6)
            item["quantity"] = _round(item.get("quantity"), 8)
            item["target_price"] = _round(item.get("target_price"), 4)
            item["exit_price"] = _round(item.get("exit_price"), 4)
            item["pnl"] = _round(item.get("pnl"), 2)
            item["pnl_r"] = _round(item.get("pnl_r"), 4)
            legs.append(item)
        out["legs"] = legs
        adjustments = []
        for adjustment in out.get("stop_adjustments") or []:
            item = dict(adjustment)
            item["from_price"] = _round(item.get("from_price"), 4)
            item["to_price"] = _round(item.get("to_price"), 4)
            adjustments.append(item)
        out["stop_adjustments"] = adjustments
    else:
        out.setdefault("legs", [])
        out.setdefault("stop_adjustments", [])
    return out


def _summary(state: dict[str, Any]) -> dict[str, Any]:
    trades = state["trades"]
    closed = [trade for trade in trades if trade["status"] == "closed"]
    open_trades = [trade for trade in trades if trade["status"] == "open"]
    wins = [trade for trade in closed if float(trade["pnl"]) > 0]
    losses = [trade for trade in closed if float(trade["pnl"]) < 0]
    breakeven = [trade for trade in closed if float(trade["pnl"]) == 0]
    gross_profit = sum(float(trade["pnl"]) for trade in wins)
    gross_loss = -sum(float(trade["pnl"]) for trade in losses)
    realized_pnl = float(state["equity"]) - STARTING_EQUITY
    unrealized_pnl = sum(float(trade.get("unrealized_pnl") or 0) for trade in open_trades)
    closed_count = len(closed)
    return {
        "starting_equity": STARTING_EQUITY,
        "realized_equity": round(float(state["equity"]), 2),
        "final_equity": round(float(state["equity"]) + unrealized_pnl, 2),
        "net_pnl": round(realized_pnl, 2),
        "return_pct": round(realized_pnl / STARTING_EQUITY * 100, 4),
        "open_unrealized_pnl": round(unrealized_pnl, 2),
        "total_pnl": round(realized_pnl + unrealized_pnl, 2),
        "total_return_pct": round((realized_pnl + unrealized_pnl) / STARTING_EQUITY * 100, 4),
        "closed_trades": closed_count,
        "open_trades": len(open_trades),
        "unactivated_setups": int(state.get("unactivated_setups") or 0),
        "wins": len(wins),
        "losses": len(losses),
        "breakeven": len(breakeven),
        "win_rate": round(len(wins) / closed_count * 100, 2) if closed_count else 0.0,
        "gross_profit": round(gross_profit, 2),
        "gross_loss": round(gross_loss, 2),
        "profit_factor": round(gross_profit / gross_loss, 4) if gross_loss > 0 else None,
        "expectancy_r": round(sum(float(trade["pnl_r"]) for trade in closed) / closed_count, 4) if closed_count else 0.0,
        "max_drawdown_pct": round(float(state["max_drawdown"]) * 100, 4),
        "drawdown_basis": "realized equity + open close-marked P&L; entry slippage immediate",
        "rank_eligible": closed_count >= MIN_RANK_TRADES,
    }


def run_backtest(
    df: pd.DataFrame,
    swing_length: int = 5,
    min_history: int = 60,
    analyzer: Callable | None = None,
    interval: str = "1h",
    now=None,
    exit_mode: str = "fixed",
) -> list[dict[str, Any]]:
    """Backtest all accounts on the same OHLCV frame.

    ``analyzer`` is injectable for deterministic unit tests.  It must accept the
    same keyword arguments as ``lib.analysis.analyze``.
    """
    if analyzer is None:
        from lib.analysis import analyze as analyzer  # noqa: N813
    if interval not in INTERVAL_SECONDS:
        raise ValueError(f"unsupported candle interval: {interval}")
    if exit_mode not in EXIT_MODES:
        raise ValueError(f"unsupported exit mode: {exit_mode}")

    frame, data_quality = select_closed_candles(df, interval=interval, now=now)
    if frame is None:
        frame = pd.DataFrame(columns=["time", "open", "high", "low", "close", "volume"])
    else:
        frame = frame.reset_index(drop=True).copy()
    n = len(frame)
    run_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    states = {spec["id"]: _new_state(spec, resolve_exit_mode(spec["id"], exit_mode)) for spec in STRATEGIES}
    run_assumptions = {
        **ASSERTIONS,
        "signal_freshness_bars": signal_fresh_bars(interval),
        **_exit_mode_assumptions(exit_mode),
    }
    try:
        _analyzer_params = inspect.signature(analyzer).parameters
        analyzer_accepts_interval = "interval" in _analyzer_params or any(
            parameter.kind == inspect.Parameter.VAR_KEYWORD for parameter in _analyzer_params.values()
        )
    except (TypeError, ValueError):
        analyzer_accepts_interval = False
    analysis_errors = 0
    evaluated_prefixes = 0
    quality_errors = sum(
        int(data_quality.get(key) or 0)
        for key in (
            "invalid_candle_times",
            "invalid_ohlc_rows",
            "duplicate_candle_times",
            "excluded_future_candles",
        )
    )

    def analyze_prefix(end: int) -> dict[str, Any] | None:
        nonlocal analysis_errors, evaluated_prefixes
        evaluated_prefixes += 1
        try:
            analyze_kwargs: dict[str, Any] = {"swing_length": swing_length, "limit": 20, "signal_only": True}
            if analyzer_accepts_interval:
                analyze_kwargs["interval"] = interval
            analyzed = analyzer(frame.iloc[: end + 1], **analyze_kwargs)
        except Exception:  # noqa: BLE001 - one bad prefix must be disclosed, not crash all accounts
            analysis_errors += 1
            return None
        meta = analyzed.get("meta") or {}
        errors = {key: value for key, value in meta.items() if key == "error" or key.endswith("_error")}
        setups = analyzed.get("strategy_setups")
        expected_ids = {spec["id"] for spec in STRATEGIES}
        setup_ids = [setup.get("strategy_id") for setup in setups] if isinstance(setups, list) else []
        if errors or not isinstance(setups, list) or len(setups) != len(STRATEGIES) or set(setup_ids) != expected_ids or len(set(setup_ids)) != len(setup_ids):
            analysis_errors += 1
            return None
        prefix_time = _timestamp(_time_at(frame, end))
        for setup in setups:
            if not setup.get("valid"):
                continue
            try:
                atr = float(setup.get("atr"))
                valid = (
                    setup.get("direction") in ("bullish", "bearish")
                    and math.isfinite(atr)
                    and atr > 0
                    and bool(setup.get("setup_key"))
                    and bool(setup.get("signal_fingerprint") or setup.get("setup_key"))
                    and _timestamp(setup.get("signal_time")) == prefix_time
                )
            except (TypeError, ValueError):
                valid = False
            if not valid:
                analysis_errors += 1
                return None
        return analyzed

    def register_setups(analyzed: dict[str, Any] | None) -> None:
        if not analyzed:
            return
        setups = {setup.get("strategy_id"): setup for setup in analyzed.get("strategy_setups") or []}
        for strategy_id, state in states.items():
            if state["open"] is not None or state["pending"] is not None:
                continue
            setup = setups.get(strategy_id)
            if not setup or not setup.get("valid"):
                # A persistent fingerprint is one setup episode.  It may be
                # traded again only after the rules have rejected it in between.
                state["last_fingerprint"] = None
                continue
            fingerprint = setup.get("signal_fingerprint") or setup.get("setup_key")
            if not fingerprint or fingerprint == state["last_fingerprint"]:
                continue
            state["pending"] = setup
            state["last_fingerprint"] = fingerprint

    if n < min_history + 2:
        return [
            {
                "strategy_id": spec["id"],
                "strategy_name": spec["name"],
                "account": spec["account"],
                "rules": dict(spec),
                "summary": _summary(states[spec["id"]]),
                "trades": [],
                "assumptions": {**run_assumptions, "data_quality": data_quality},
                "run_at": run_at,
                "candle_count": n,
                "first_candle": _time_at(frame, 0) if n else None,
                "last_candle": _time_at(frame, n - 1) if n else None,
                "evaluated_prefixes": 0,
                "analysis_errors": 0,
                "excluded_future_candles": data_quality["excluded_future_candles"],
                "excluded_incomplete_candles": data_quality["excluded_incomplete_candles"],
                "error": f"Need at least {min_history + 2} closed, valid candles; found {n}",
            }
            for spec in STRATEGIES
        ]

    # The first setup uses exactly min_history candles and can enter on the
    # following candle.  Later prefixes never see beyond their signal close.
    register_setups(analyze_prefix(min_history - 1))
    for bar_index in range(min_history, n):
        candle_time = _timestamp(_time_at(frame, bar_index))
        for state in states.values():
            if state["open"] is not None or state["pending"] is None:
                continue
            pending = state["pending"]
            signal_time = _timestamp(pending.get("signal_time"))
            expected_entry = signal_time + pd.Timedelta(seconds=INTERVAL_SECONDS[interval]) if signal_time is not None else None
            if candle_time is not None and expected_entry is not None and candle_time == expected_entry:
                activated = _activate(state, pending, frame, bar_index)
                if activated:
                    continue
            # A later bar is not the immediate next interval. Never backfill a
            # stale pending setup into a gap or an unavailable account equity.
            if candle_time is None or expected_entry is None or candle_time >= expected_entry:
                state["pending"] = None
                state["unactivated_setups"] += 1
        for state in states.values():
            _evaluate_bar(state, frame, bar_index, interval)

        if bar_index == n - 1:
            break
        needs_setups = any(state["open"] is None and state["pending"] is None for state in states.values())
        if needs_setups:
            register_setups(analyze_prefix(bar_index))

    results = []
    for spec in STRATEGIES:
        state = states[spec["id"]]
        summary = _summary(state)
        summary["rank_eligible"] = bool(summary["rank_eligible"] and analysis_errors == 0 and quality_errors == 0)
        error_reasons = []
        if analysis_errors:
            error_reasons.append(f"{analysis_errors} analysis errors; ranking disabled")
        if quality_errors:
            error_reasons.append(f"{quality_errors} invalid/duplicate/future candle rows; ranking disabled")
        results.append(
            {
                "strategy_id": spec["id"],
                "strategy_name": spec["name"],
                "account": spec["account"],
                "rules": dict(spec),
                "summary": summary,
                "trades": [_trade_json(trade) for trade in state["trades"]],
                "assumptions": {
                    **run_assumptions,
                    "walk_forward": "each setup uses only closed candles available at its signal close",
                    "interval": interval,
                    "ranking": "total hypothetical P&L (realized + open); minimum five closed trades; no analysis/data-quality errors",
                    "drawdown": "realized equity + open close-marked P&L; entry slippage immediate",
                    "deduplication": "one position per continuously valid fingerprint episode",
                    "data_quality": data_quality,
                },
                "run_at": run_at,
                "candle_count": n,
                "first_candle": _time_at(frame, 0),
                "last_candle": _time_at(frame, n - 1),
                "evaluated_prefixes": evaluated_prefixes,
                "analysis_errors": analysis_errors,
                "error": "; ".join(error_reasons) if error_reasons else None,
                "excluded_future_candles": data_quality["excluded_future_candles"],
                "excluded_incomplete_candles": data_quality["excluded_incomplete_candles"],
            }
        )
    return results
