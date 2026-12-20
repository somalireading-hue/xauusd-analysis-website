"""Event-time XAU/USD backtest with explicit execution and holding costs.

All returns are USD per troy ounce for an initial one-ounce position and in R,
where R is the planned initial stop distance *after* entry/exit frictions.
There is no compounding or account-size assumption. OHLC bars cannot reveal
intraday path order. ``collision_rule='stop_first'`` resolves same-bar
stop/target collisions to the stop; ``'target_first'`` is a sensitivity case,
not an executable claim. A partial fill always ends that bar's remaining
simulation because the two prices cannot establish the subsequent path.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field, replace
import math
from typing import Any, Iterable

import numpy as np
import pandas as pd

from lib.causal_smc import SMCResult, generate_signals


@dataclass(frozen=True)
class CostModel:
    """Scenario assumptions, not a claim about a specific broker's tariff."""

    name: str = "base"
    spread: float = 0.40  # full bid/ask spread, USD/oz per round turn
    slippage_per_side: float = 0.05
    session_open_extra: float = 0.10
    gap_extra: float = 0.25
    stop_extra: float = 0.10
    commission_per_side: float = 0.0
    swap_annual_long: float = 0.04
    swap_annual_short: float = 0.02
    triple_wednesday: bool = True
    rollover_hour_utc: int = 22

    def scaled(self, name: str, multiplier: float) -> "CostModel":
        return replace(
            self,
            name=name,
            spread=self.spread * multiplier,
            slippage_per_side=self.slippage_per_side * multiplier,
            session_open_extra=self.session_open_extra * multiplier,
            gap_extra=self.gap_extra * multiplier,
            stop_extra=self.stop_extra * multiplier,
            commission_per_side=self.commission_per_side * multiplier,
            swap_annual_long=self.swap_annual_long * multiplier,
            swap_annual_short=self.swap_annual_short * multiplier,
        )


BASE_COSTS = CostModel()
LOW_COSTS = CostModel(
    name="low",
    spread=0.30,
    slippage_per_side=0.02,
    session_open_extra=0.05,
    gap_extra=0.10,
    stop_extra=0.05,
    swap_annual_long=0.02,
    swap_annual_short=0.01,
)
STRESS_COSTS = CostModel(
    name="stress",
    spread=0.50,
    slippage_per_side=0.10,
    session_open_extra=0.25,
    gap_extra=0.50,
    stop_extra=0.20,
    swap_annual_long=0.08,
    swap_annual_short=0.05,
)


@dataclass(frozen=True)
class StrategyConfig:
    swing_length: int = 5
    lookback: int = 20
    wave_mode: str = "exhaustion"
    exhaustion_min_atr: float = 0.0
    cooldown: int | None = None
    mtf_mode: str = "off"
    stop_mode: str = "atr"  # atr | sweep | ob | structural
    atr_stop_multiple: float = 1.5
    stop_buffer_atr: float = 0.25
    min_stop_atr: float = 0.20
    max_stop_atr: float = 6.0
    tp_mode: str = "fixed"  # fixed | partial | liquidity | liquidity_partial
    target_r: float = 2.0
    partial_r: float = 1.5
    partial_fraction: float = 0.5
    final_target_r: float = 3.0
    move_to_breakeven: bool = True
    liquidity_min_r: float = 1.5
    liquidity_max_r: float= 6.0
    liquidity_fallback_r: float | None = 3.0
    session_mode: str = "24h"  # 24h | london_ny | overlap | london | ny
    session_shift_hours: int = 0
    collision_rule: str = "stop_first"  # stop_first | target_first sensitivity
    min_ob_volume_ratio: float = 0.0
    min_ob_percentage: float = 0.0
    min_fvg_displacement_atr: float = 0.0
    require_fvg_after_sweep: bool = False
    max_holding_bars: int = 120

    @property
    def cooldown_bars(self) -> int:
        return self.lookback if self.cooldown is None else self.cooldown

    def __post_init__(self) -> None:
        if self.collision_rule not in {"stop_first", "target_first"}:
            raise ValueError(f"unknown collision rule: {self.collision_rule}")

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


@dataclass
class Trade:
    signal_index: int
    entry_index: int
    exit_index: int
    direction: str
    direction_code: int
    entry_time: str
    exit_time: str
    entry_raw: float
    entry_fill: float
    stop_raw: float
    initial_risk: float
    gross_pnl: float
    spread_cost: float
    slippage_cost: float
    commission_cost: float
    swap_cost: float
    net_pnl: float
    gross_r: float
    spread_r: float
    slippage_r: float
    commission_r: float
    swap_r: float
    net_r: float
    exit_reason: str
    stop_out: bool
    target_type: str
    target_fallback: bool
    holding_bars: int
    config: dict[str, Any] = field(repr=False)
    costs: dict[str, Any] = field(repr=False)
    exits: list[dict[str, Any]] = field(repr=False)

    def to_dict(self, include_exits: bool = True) -> dict[str, Any]:
        out = asdict(self)
        if not include_exits:
            out.pop("exits", None)
        return out


def _minute_of_day(timestamp: pd.Timestamp, shift_hours: int = 0) -> int:
    value = timestamp + pd.Timedelta(hours=shift_hours)
    return value.hour * 60 + value.minute


def session_allows(timestamp: pd.Timestamp, mode: str, shift_hours: int = 0) -> bool:
    if mode == "24h":
        return True
    minute = _minute_of_day(timestamp, shift_hours)
    windows = {
        "london_ny": ((7 * 60, 9 * 60), (13 * 60, 16 * 60)),
        "overlap": ((13 * 60, 16 * 60),),
        "london": ((7 * 60, 9 * 60),),
        "ny": ((13 * 60, 15 * 60),),
    }
    if mode not in windows:
        raise ValueError(f"unknown session mode: {mode}")
    return any(start <= minute < end for start, end in windows[mode])


def _bar_contains_session_open(timestamp: pd.Timestamp, interval: pd.Timedelta) -> bool:
    # Fixed-UTC windows deliberately cover both standard and daylight time.
    # They are execution-cost proxies, not a news calendar.
    start = timestamp
    end = timestamp + interval
    for hour, minute in ((7, 0), (8, 0), (13, 30), (14, 30)):
        candidate = timestamp.normalize() + pd.Timedelta(hours=hour, minutes=minute)
        if start <= candidate < end:
            return True
    return False


def _is_gap_bar(result: SMCResult, index: int) -> bool:
    if index <= 0:
        return False
    frame = result.df
    time_gap = frame["time"].iloc[index] - frame["time"].iloc[index - 1]
    if time_gap > result.interval * 1.5:
        return True
    previous_atr = float(result.features["atr"].iloc[index - 1])
    if not math.isfinite(previous_atr) or previous_atr <= 0:
        return False
    price_gap = abs(float(frame["open"].iloc[index]) - float(frame["close"].iloc[index - 1]))
    return price_gap > previous_atr


def _active_at(index: int | None, asof: int) -> bool:
    return index is None or index > asof


def liquidity_target(
    result: SMCResult,
    signal: dict[str, Any],
    entry_fill: float,
    risk: float,
    direction: int,
    min_r: float,
    max_r: float,
) -> tuple[float, str] | None:
    """Nearest opposing, previously known and then-unmitigated liquidity target."""

    asof = int(signal["index"])
    candidates: list[tuple[float, str]] = []

    def add(price: Any, kind: str) -> None:
        if price is None:
            return
        value = float(price)
        if not math.isfinite(value):
            return
        reward = direction * (value - entry_fill)
        if min_r * risk <= reward <= max_r * risk:
            candidates.append((value, kind))

    for zone in result.liquidity:
        if zone.known_index > asof or not _active_at(zone.swept_index, asof):
            continue
        if direction == 1 and zone.direction == "high":
            add(zone.extreme, "EQH")
        elif direction == -1 and zone.direction == "low":
            add(zone.extreme, "EQL")
    for ob in result.order_blocks:
        if ob.known_index > asof or not _active_at(ob.mitigated_index, asof):
            continue
        if direction == 1 and ob.direction == -1:
            add(ob.bottom, "opposing_ob")
        elif direction == -1 and ob.direction == 1:
            add(ob.top, "opposing_ob")
    if direction == 1:
        add(signal.get("pdh"), "PDH")
    else:
        add(signal.get("pdl"), "PDL")
    if not candidates:
        return None
    return min(candidates, key=lambda item: direction * (item[0] - entry_fill))


def _swap_cost(
    entry_time: pd.Timestamp,
    entry_raw: float,
    direction: int,
    exits: list[dict[str, Any]],
    costs: CostModel,
) -> float:
    if not exits:
        return 0.0
    final_time = max(pd.Timestamp(item["time"]) for item in exits)
    annual_rate = costs.swap_annual_long if direction == 1 else costs.swap_annual_short
    if annual_rate == 0:
        return 0.0
    total = 0.0
    day = entry_time.normalize()
    while day <= final_time.normalize():
        rollover = day + pd.Timedelta(hours=costs.rollover_hour_utc)
        if entry_time < rollover <= final_time and day.weekday() < 5:
            remaining = 1.0 - sum(
                float(item["weight"]) for item in exits if pd.Timestamp(item["time"]) <= rollover
            )
            remaining = max(0.0, remaining)
            multiplier = 3.0 if costs.triple_wednesday and day.weekday() == 2 else 1.0
            total += entry_raw * annual_rate / 365.0 * remaining * multiplier
        day += pd.Timedelta(days=1)
    return float(total)


def simulate_trade(
    result: SMCResult,
    signal: dict[str, Any],
    config: StrategyConfig,
    costs: CostModel = BASE_COSTS,
    window_end_index: int | None = None,
) -> tuple[Trade | None, str | None]:
    """Simulate one signal from the next bar open through its final exit."""

    n = len(result.df)
    signal_index = int(signal["index"])
    entry_index = signal_index + 1
    if entry_index >= n:
        return None, "no_next_bar"
    direction = int(signal["direction_code"])
    entry_time = pd.Timestamp(result.df["time"].iloc[entry_index])
    if not session_allows(entry_time, config.session_mode, config.session_shift_hours):
        return None, "session"

    frame = result.df
    atr = float(signal["atr"])
    entry_raw = float(frame["open"].iloc[entry_index])
    gap_entry = _is_gap_bar(result, entry_index)
    session_entry = _bar_contains_session_open(entry_time, result.interval)
    entry_slippage = costs.slippage_per_side
    if gap_entry:
        entry_slippage += costs.gap_extra
    if session_entry:
        entry_slippage += costs.session_open_extra
    half_spread = costs.spread / 2.0
    entry_fill = entry_raw + direction * (half_spread + entry_slippage + costs.commission_per_side)

    if config.stop_mode == "atr":
        stop_raw = entry_raw - direction * config.atr_stop_multiple * atr
    else:
        buffer = config.stop_buffer_atr * atr
        sweep_stop = float(signal["sweep_extreme"]) - direction * buffer
        ob_stop = None
        if signal.get("ob_bottom") is not None and signal.get("ob_top") is not None:
            ob_extreme = float(signal["ob_bottom"] if direction == 1 else signal["ob_top"])
            ob_stop = ob_extreme - direction * buffer
        if config.stop_mode == "sweep":
            stop_raw = sweep_stop
        elif config.stop_mode == "ob":
            if ob_stop is None:
                return None, "no_order_block"
            stop_raw = ob_stop
        elif config.stop_mode == "structural":
            if ob_stop is None:
                stop_raw = sweep_stop
            else:
                stop_raw = min(sweep_stop, ob_stop) if direction == 1 else max(sweep_stop, ob_stop)
        else:
            raise ValueError(f"unknown stop mode: {config.stop_mode}")

    normal_exit_slippage = costs.slippage_per_side
    planned_stop_slippage = normal_exit_slippage + costs.stop_extra
    planned_stop_fill = stop_raw - direction * (
        half_spread + planned_stop_slippage + costs.commission_per_side
    )
    risk = direction * (entry_fill - planned_stop_fill)
    if not math.isfinite(risk) or risk <= 0:
        return None, "invalid_stop"
    risk_atr = risk / atr
    if risk_atr < config.min_stop_atr or risk_atr > config.max_stop_atr:
        return None, "stop_atr_bounds"

    target_type = config.tp_mode
    target_fallback = False
    liquidity_price: float | None = None
    if config.tp_mode in {"liquidity", "liquidity_partial"}:
        target = liquidity_target(
            result,
            signal,
            entry_fill,
            risk,
            direction,
            config.liquidity_min_r,
            config.liquidity_max_r,
        )
        if target is None:
            if config.liquidity_fallback_r is None:
                return None, "no_liquidity_target"
            target_fallback = True
            liquidity_price = entry_fill + direction * config.liquidity_fallback_r * risk
            target_type = "fixed_fallback"
        else:
            liquidity_price, target_type = target

    # Targets are raw order coordinates.  Exit frictions are deducted from the
    # fill, so realized net R can be below the nominal target R.
    targets: list[dict[str, Any]] = []
    if config.tp_mode == "fixed":
        targets.append({"raw": entry_fill + direction * config.target_r * risk, "weight": 1.0, "kind": "fixed"})
    elif config.tp_mode == "partial":
        targets = [
            {"raw": entry_fill + direction * config.partial_r * risk, "weight": config.partial_fraction, "kind": "partial"},
            {"raw": entry_fill + direction * config.final_target_r * risk, "weight": 1.0 - config.partial_fraction, "kind": "final"},
        ]
    elif config.tp_mode == "liquidity":
        assert liquidity_price is not None
        targets.append({"raw": liquidity_price, "weight": 1.0, "kind": target_type})
    elif config.tp_mode == "liquidity_partial":
        assert liquidity_price is not None
        targets = [
            {"raw": entry_fill + direction * config.partial_r * risk, "weight": config.partial_fraction, "kind": "partial"},
            {"raw": liquidity_price, "weight": 1.0 - config.partial_fraction, "kind": target_type},
        ]
    else:
        raise ValueError(f"unknown tp_mode: {config.tp_mode}")
    if any(not math.isfinite(float(target["raw"])) for target in targets):
        return None, "invalid_target"

    exits: list[dict[str, Any]] = []
    remaining = 1.0
    target_index = 0
    current_stop = stop_raw
    exit_reason = ""
    last_index = entry_index
    final_index = min(n - 1, entry_index + config.max_holding_bars)
    if window_end_index is not None:
        final_index = min(final_index, window_end_index)
    if final_index < entry_index:
        return None, "period"

    def record_exit(
        index: int,
        raw: float,
        weight: float,
        reason: str,
        stop: bool,
        gap: bool,
        *,
        at_open: bool = False,
    ) -> None:
        nonlocal remaining
        bar_open_time = pd.Timestamp(frame["time"].iloc[index])
        # Gap fills are observable at the open. For an intrabar stop/target the
        # exact time is unknown, so use the close and label that conservative
        # convention in the trade audit rather than inventing a path.
        timestamp = bar_open_time if at_open else bar_open_time + result.interval
        session_exit = _bar_contains_session_open(bar_open_time, result.interval)
        slippage = costs.slippage_per_side
        if stop:
            slippage += costs.stop_extra
        if gap:
            slippage += costs.gap_extra
        if session_exit:
            slippage += costs.session_open_extra
        spread_component = half_spread * weight
        slippage_component = slippage * weight
        commission_component = costs.commission_per_side * weight
        fill = raw - direction * (half_spread + slippage + costs.commission_per_side)
        exits.append(
            {
                "index": index,
                "time": timestamp.isoformat(),
                "time_convention": "bar_open" if at_open else "bar_close_unknown_intrabar",
                "raw": float(raw),
                "fill": float(fill),
                "weight": float(weight),
                "reason": reason,
                "stop": bool(stop),
                "gap": bool(gap),
                "spread_cost": float(spread_component),
                "slippage_cost": float(slippage_component),
                "commission_cost": float(commission_component),
            }
        )
        remaining -= weight
        last_index = index

    for i in range(entry_index, final_index + 1):
        if remaining <= 1e-12:
            break
        last_index = i
        bar_open = float(frame["open"].iloc[i])
        bar_high = float(frame["high"].iloc[i])
        bar_low = float(frame["low"].iloc[i])

        # Adverse opening gap through the active stop.
        stop_gap = (direction == 1 and bar_open <= current_stop) or (
            direction == -1 and bar_open >= current_stop
        )
        if stop_gap:
            record_exit(i, bar_open, remaining, "gap_stop", True, True, at_open=True)
            exit_reason = "gap_stop"
            break

        # Profitable opening gaps can fill one or both scaled targets.
        while target_index < len(targets) and remaining > 1e-12:
            target = targets[target_index]
            target_raw = float(target["raw"])
            target_gap = (direction == 1 and bar_open >= target_raw) or (
                direction == -1 and bar_open <= target_raw
            )
            if not target_gap:
                break
            weight = min(remaining, float(target["weight"]))
            record_exit(i, bar_open, weight, "gap_" + str(target["kind"]), False, True, at_open=True)
            target_index += 1
            if target_index < len(targets) and config.move_to_breakeven:
                # Raw stop which returns the actual entry fill after exit costs.
                exit_cost = half_spread + costs.slippage_per_side + costs.commission_per_side + costs.gap_extra
                current_stop = entry_fill + direction * exit_cost
            if target_index < len(targets):
                # Do not assume two intrabar/gap fills in an unknown path unless
                # the opening print itself crossed both explicit coordinates.
                continue
            exit_reason = "gap_" + str(target["kind"])
            break
        if remaining <= 1e-12:
            break
        if exit_reason:
            break
        if exits and int(exits[-1]["index"]) == i and bool(exits[-1]["gap"]):
            # A partial opening-gap fill consumes the rest of this ambiguous bar.
            continue

        stop_touch = (direction == 1 and bar_low <= current_stop) or (
            direction == -1 and bar_high >= current_stop
        )
        target_touch = False
        if target_index < len(targets):
            target_raw = float(targets[target_index]["raw"])
            target_touch = (direction == 1 and bar_high >= target_raw) or (
                direction == -1 and bar_low <= target_raw
            )

        if config.collision_rule == "stop_first" and stop_touch:
            record_exit(i, current_stop, remaining, "stop", True, False)
            exit_reason = "stop"
            break
        if target_touch:
            target = targets[target_index]
            weight = min(remaining, float(target["weight"]))
            record_exit(i, float(target["raw"]), weight, str(target["kind"]), False, False)
            target_index += 1
            if remaining <= 1e-12:
                exit_reason = str(target["kind"])
                break
            if config.move_to_breakeven:
                exit_cost = half_spread + costs.slippage_per_side + costs.commission_per_side
                current_stop = entry_fill + direction * exit_cost
            # A partial fill consumes the rest of this ambiguous OHLC bar.
            continue
        if stop_touch:
            record_exit(i, current_stop, remaining, "stop", True, False)
            exit_reason = "stop"
            break

    if remaining > 1e-12:
        # Time stop or end-of-data exit at the last available close.
        i = last_index
        raw = float(frame["close"].iloc[i])
        if window_end_index is not None and i >= window_end_index:
            reason = "window_end"
        else:
            reason = "time_stop" if i >= final_index and final_index < n - 1 else "end_of_data"
        record_exit(i, raw, remaining, reason, False, False)
        exit_reason = reason

    entry_slippage_total = entry_slippage
    gross = sum(direction * (float(item["raw"]) - entry_raw) * float(item["weight"]) for item in exits)
    spread_cost = half_spread + sum(float(item["spread_cost"]) for item in exits)
    slippage_cost = entry_slippage_total + sum(float(item["slippage_cost"]) for item in exits)
    commission_cost = costs.commission_per_side + sum(float(item["commission_cost"]) for item in exits)
    swap_cost = _swap_cost(entry_time, entry_raw, direction, exits, costs)
    net = gross - spread_cost - slippage_cost - commission_cost - swap_cost
    exit_time = max(pd.Timestamp(item["time"]) for item in exits)
    exit_index = max(int(item["index"]) for item in exits)
    stop_out = any(bool(item["stop"]) for item in exits)
    if not exit_reason:
        exit_reason = str(exits[-1]["reason"])

    trade = Trade(
        signal_index=signal_index,
        entry_index=entry_index,
        exit_index=exit_index,
        direction="bullish" if direction == 1 else "bearish",
        direction_code=direction,
        entry_time=entry_time.isoformat(),
        exit_time=exit_time.isoformat(),
        entry_raw=entry_raw,
        entry_fill=entry_fill,
        stop_raw=stop_raw,
        initial_risk=risk,
        gross_pnl=float(gross),
        spread_cost=float(spread_cost),
        slippage_cost=float(slippage_cost),
        commission_cost=float(commission_cost),
        swap_cost=float(swap_cost),
        net_pnl=float(net),
        gross_r=float(gross / risk),
        spread_r=float(spread_cost / risk),
        slippage_r=float(slippage_cost / risk),
        commission_r=float(commission_cost / risk),
        swap_r=float(swap_cost / risk),
        net_r=float(net / risk),
        exit_reason=exit_reason,
        stop_out=stop_out,
        target_type=target_type,
        target_fallback=target_fallback,
        holding_bars=exit_index - entry_index + 1,
        config=config.to_dict(),
        costs=asdict(costs),
        exits=exits,
    )
    # Fill-based accounting must reconcile with the cost decomposition.
    fill_net = sum(direction * (float(item["fill"]) - entry_fill) * float(item["weight"]) for item in exits) - swap_cost
    if not math.isclose(fill_net, net, rel_tol=1e-8, abs_tol=1e-7):
        raise AssertionError(f"PnL reconciliation failed: fill={fill_net}, decomposition={net}")
    return trade, None


def _utc_timestamp(value: str | pd.Timestamp) -> pd.Timestamp:
    timestamp = pd.Timestamp(value)
    if timestamp.tzinfo is None:
        return timestamp.tz_localize("UTC")
    return timestamp.tz_convert("UTC")


def run_backtest(
    result: SMCResult,
    config: StrategyConfig,
    costs: CostModel = BASE_COSTS,
    *,
    start: str | pd.Timestamp | None = None,
    end: str | pd.Timestamp | None = None,
    mtf_structure: np.ndarray | None = None,
    mtf_ema: np.ndarray | None = None,
    signals: list[dict[str, Any]] | None = None,
) -> tuple[list[Trade], dict[str, int]]:
    """Run non-overlapping trades; entry eligibility is measured by entry time."""

    if signals is None:
        # Cooldown is enforced after all entry/execution filters here, not before
        # session/stop filters can reject a candidate.
        signals = generate_signals(
            result,
            lookback=config.lookback,
            wave_mode=config.wave_mode,
            exhaustion_min_atr=config.exhaustion_min_atr,
            mtf_mode=config.mtf_mode,
            mtf_structure=mtf_structure,
            mtf_ema=mtf_ema,
            min_ob_volume_ratio=config.min_ob_volume_ratio,
            min_ob_percentage=config.min_ob_percentage,
            min_fvg_displacement_atr=config.min_fvg_displacement_atr,
            require_fvg_after_sweep=config.require_fvg_after_sweep,
            cooldown=0,
        )
    start_time = _utc_timestamp(start) if start is not None else None
    end_time = _utc_timestamp(end) if end is not None else None

    trades: list[Trade] = []
    skipped = {
        "period": 0,
        "cooldown": 0,
        "overlap": 0,
        "session": 0,
        "no_next_bar": 0,
        "no_order_block": 0,
        "invalid_stop": 0,
        "stop_atr_bounds": 0,
        "no_liquidity_target": 0,
        "invalid_target": 0,
    }
    window_end_index = None
    if end_time is not None:
        times = pd.DatetimeIndex(result.df["time"])
        window_end_index = int(times.searchsorted(end_time, side="left") - 1)

    available_from = 0
    last_accepted_signal = -10**9
    for signal in sorted(signals, key=lambda item: item["index"]):
        entry_index = int(signal["entry_index"])
        if entry_index >= len(result.df):
            skipped["no_next_bar"] += 1
            continue
        entry_time = pd.Timestamp(result.df["time"].iloc[entry_index])
        if start_time is not None and entry_time < start_time:
            skipped["period"] += 1
            continue
        if end_time is not None and entry_time >= end_time:
            skipped["period"] += 1
            continue
        if entry_index < available_from:
            skipped["overlap"] += 1
            continue
        if int(signal["index"]) - last_accepted_signal < config.cooldown_bars:
            skipped["cooldown"] += 1
            continue
        trade, reason = simulate_trade(result, signal, config, costs, window_end_index=window_end_index)
        if trade is None:
            key = reason or "invalid_target"
            skipped[key] = skipped.get(key, 0) + 1
            continue
        trades.append(trade)
        last_accepted_signal = int(signal["index"])
        # Another entry on the exit bar would require knowing the intrabar path.
        available_from = trade.exit_index + 1
    return trades, skipped


def max_drawdown(returns: Iterable[float]) -> float:
    equity = 0.0
    peak = 0.0
    maximum = 0.0
    for value in returns:
        equity += float(value)
        peak = max(peak, equity)
        maximum = max(maximum, peak - equity)
    return float(maximum)


def metrics(trades: list[Trade]) -> dict[str, Any]:
    """Closed-trade net-R metrics with explicit, non-ambiguous field names.

    Win rate is the fraction with positive *net* R. Profit factor uses positive
    versus negative net R. Drawdown is closed-trade equity, not intrabar MAE.
    ``pre_cost_pnl_r`` can be negative; it is not a gross-profit-only sum.
    ``trades_with_any_stop_exit_rate`` includes partial-profit trades that later
    stop out and is therefore distinct from ``net_loss_rate``.
    """

    ordered = sorted(trades, key=lambda trade: (trade.exit_time, trade.entry_time))
    returns = np.array([trade.net_r for trade in ordered], dtype=float)
    count = len(returns)
    if count == 0:
        return {
            "trades": 0,
            "win_rate": None,
            "net_loss_rate": None,
            "profit_factor": None,
            "expectancy_r": None,
            "median_r": None,
            "std_r": None,
            "max_drawdown_r": None,
            "net_profit_r": 0.0,
            "net_profit_usd_per_oz": 0.0,
            "pre_cost_pnl_r": 0.0,
            "spread_cost_r": 0.0,
            "slippage_cost_r": 0.0,
            "commission_cost_r": 0.0,
            "swap_cost_r": 0.0,
            "trades_with_any_stop_exit_rate": None,
            "avg_holding_bars": None,
            "avg_win_r": None,
            "avg_loss_r": None,
        }
    gains = float(returns[returns > 0].sum())
    losses = float(-returns[returns < 0].sum())
    pf: float | None
    if losses > 0:
        pf = gains / losses
    elif gains > 0:
        pf = math.inf
    else:
        pf = None
    return {
        "trades": count,
        "win_rate": float((returns > 0).mean()),
        "net_loss_rate": float((returns < 0).mean()),
        "profit_factor": pf,
        "expectancy_r": float(returns.mean()),
        "median_r": float(np.median(returns)),
        "std_r": float(returns.std(ddof=1)) if count > 1 else 0.0,
        "max_drawdown_r": max_drawdown(returns),
        "net_profit_r": float(returns.sum()),
        "net_profit_usd_per_oz": float(sum(trade.net_pnl for trade in ordered)),
        "pre_cost_pnl_r": float(sum(trade.gross_r for trade in ordered)),
        "spread_cost_r": float(sum(trade.spread_r for trade in ordered)),
        "slippage_cost_r": float(sum(trade.slippage_r for trade in ordered)),
        "commission_cost_r": float(sum(trade.commission_r for trade in ordered)),
        "swap_cost_r": float(sum(trade.swap_r for trade in ordered)),
        "trades_with_any_stop_exit_rate": float(np.mean([trade.stop_out for trade in ordered])),
        "avg_holding_bars": float(np.mean([trade.holding_bars for trade in ordered])),
        "avg_win_r": float(returns[returns > 0].mean()) if np.any(returns > 0) else None,
        "avg_loss_r": float(returns[returns < 0].mean()) if np.any(returns < 0) else None,
    }


def bootstrap_metrics(
    trades: list[Trade],
    iterations: int = 2000,
    seed: int = 20261218,
) -> dict[str, Any]:
    """Calendar-month block bootstrap for expectancy and profit factor."""

    ordered = sorted(trades, key=lambda trade: trade.exit_time)
    groups: dict[str, list[Trade]] = {}
    for trade in ordered:
        month = pd.Timestamp(trade.exit_time).strftime("%Y-%m")
        groups.setdefault(month, []).append(trade)
    names = sorted(groups)
    if len(trades) < 2:
        return {
            "expectancy_ci95": None,
            "profit_factor_ci95": None,
            "iterations": iterations,
            "month_blocks": len(names),
            "single_block_degenerate": len(names) <= 1,
        }
    grouped = [groups[name] for name in names]
    rng = np.random.default_rng(seed)
    expectancies = np.empty(iterations)
    profit_factors = np.empty(iterations)
    for b in range(iterations):
        selected = rng.integers(0, len(grouped), size=len(grouped))
        sample = [trade for index in selected for trade in grouped[index]]
        values = np.array([trade.net_r for trade in sample])
        expectancies[b] = values.mean()
        gains = values[values > 0].sum()
        losses = -values[values < 0].sum()
        profit_factors[b] = gains / losses if losses > 0 else np.nan
    return {
        "expectancy_ci95": [float(np.quantile(expectancies, 0.025)), float(np.quantile(expectancies, 0.975))],
        "profit_factor_ci95": [
            float(np.nanquantile(profit_factors, 0.025)),
            float(np.nanquantile(profit_factors, 0.975)),
        ] if np.isfinite(profit_factors).any() else None,
        "iterations": iterations,
        "method": "calendar-month block bootstrap",
        "month_blocks": len(names),
        # Resampling one observed block cannot quantify between-period uncertainty.
        "single_block_degenerate": len(names) <= 1,
    }
