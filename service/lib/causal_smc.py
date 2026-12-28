"""Causal Smart Money Concepts events for research and live analysis.

The pinned ``smartmoneyconcepts==0.0.27`` package confirms pivots with future
candles but stamps the resulting events on the pivot/origin row.  That is not
safe for an event-time backtest.  This module makes the information timestamp
explicit: an event indexed by ``known_index`` is knowable only at that candle's
close.  No function uses a full-sample high/low or rewrites an earlier event.

Price bars use open timestamps.  Consequently bar ``i`` closes at
``time[i] + interval`` and a signal on bar ``i`` can first be executed at the
open of bar ``i + 1``.
"""

from __future__ import annotations

from bisect import bisect_left
from dataclasses import asdict, dataclass
import math
from typing import Any, Iterable

import numpy as np
import pandas as pd


ENGINE_VERSION = "causal-smc-v1"


@dataclass
class SwingEvent:
    pivot_index: int
    known_index: int
    direction: int  # +1 high, -1 low
    level: float


@dataclass
class StructureEvent:
    index: int
    direction: int  # +1 bullish, -1 bearish
    event: str  # BOS or CHOCH
    level: float
    swing_pivot_index: int


@dataclass
class LiquidityZone:
    id: int
    direction: str  # high = buy-side, low = sell-side
    known_index: int
    level: float
    extreme: float
    first_swing_index: int
    second_swing_index: int
    swept_index: int | None = None
    sweep_direction: int = 0  # trade direction after rejection; 0 = no signal
    sweep_extreme: float | None = None


@dataclass
class FVGEvent:
    known_index: int
    origin_index: int
    direction: int
    top: float
    bottom: float
    displacement_atr: float
    mitigated_index: int | None = None


@dataclass
class OrderBlockEvent:
    known_index: int
    origin_index: int
    structure_index: int
    direction: int
    top: float
    bottom: float
    ob_volume: float
    percentage: float
    volume_ratio: float
    displacement_atr: float
    mitigated_index: int | None = None


@dataclass
class SMCResult:
    df: pd.DataFrame
    features: pd.DataFrame
    interval: pd.Timedelta
    swings: list[SwingEvent]
    structure: list[StructureEvent]
    liquidity: list[LiquidityZone]
    fvgs: list[FVGEvent]
    order_blocks: list[OrderBlockEvent]

    def sweep_events(self) -> list[dict[str, Any]]:
        events = [
            {
                "index": zone.swept_index,
                "direction": zone.sweep_direction,
                "zone_id": zone.id,
                "zone_direction": zone.direction,
                "level": zone.level,
                "extreme": zone.sweep_extreme,
                "known_index": zone.known_index,
            }
            for zone in self.liquidity
            if zone.swept_index is not None and zone.sweep_direction != 0
        ]
        return sorted(events, key=lambda event: event["index"])


def dealing_range_state(range_high: float, range_low: float, price: float) -> dict[str, Any] | None:
    """Premium/discount/equilibrium classification for a dealing range.

    Equilibrium = (range_high + range_low) / 2.  Premium is above
    equilibrium, discount below it.  Pure arithmetic — range selection is
    the caller's job (see causal_dealing_range).  Returns None for a
    non-finite or inverted range instead of inventing a classification.
    """
    if not (math.isfinite(range_high) and math.isfinite(range_low) and math.isfinite(price)):
        return None
    if range_high < range_low:
        return None
    equilibrium = (range_high + range_low) / 2.0
    if price > equilibrium:
        zone = "premium"
    elif price < equilibrium:
        zone = "discount"
    else:
        zone = "equilibrium"
    position = (price - range_low) / (range_high - range_low) if range_high > range_low else 0.5
    return {"equilibrium": equilibrium, "zone": zone, "position": position}


def causal_dealing_range(result: SMCResult, index: int) -> dict[str, Any] | None:
    """Dealing range from the latest *confirmed* swing high/low known by `index`.

    Uses only swings whose known_index <= index, so the range can never
    include a pivot that was not yet confirmable — no future information.
    Returns None until both a confirmed high and a confirmed low exist.
    """
    if index < 0 or index >= len(result.features):
        return None
    high_swing: SwingEvent | None = None
    low_swing: SwingEvent | None = None
    for swing in result.swings:
        if swing.known_index > index:
            break
        if swing.direction == 1:
            high_swing = swing
        elif swing.direction == -1:
            low_swing = swing
    if high_swing is None or low_swing is None:
        return None
    price = float(result.features["close"].iloc[index])
    state = dealing_range_state(float(high_swing.level), float(low_swing.level), price)
    if state is None:
        return None
    return {
        **state,
        "range_high": float(high_swing.level),
        "range_low": float(low_swing.level),
        "high_pivot_index": int(high_swing.pivot_index),
        "low_pivot_index": int(low_swing.pivot_index),
        "price": price,
    }


def normalize_candles(df: pd.DataFrame, interval: str | pd.Timedelta) -> tuple[pd.DataFrame, pd.Timedelta]:
    """Return sorted, unique OHLCV bars with a UTC ``time`` column.

    Naive timestamps are explicitly labelled UTC by the caller's feed contract;
    this function does not guess a broker timezone.  Use ``localize_timestamps``
    before calling when a documented fixed offset is available.
    """

    if df is None or len(df) == 0:
        raise ValueError("candle frame is empty")
    out = df.copy()
    if "time" not in out.columns:
        if not isinstance(out.index, pd.DatetimeIndex):
            raise ValueError("a time column or DatetimeIndex is required")
        out = out.reset_index().rename(columns={out.index.name or "index": "time"})
    out["time"] = pd.to_datetime(out["time"], utc=True)
    lower = {str(column).lower(): column for column in out.columns}
    rename = {lower[name]: name for name in ("open", "high", "low", "close", "volume") if name in lower}
    out = out.rename(columns=rename)
    required = ["time", "open", "high", "low", "close"]
    missing = [column for column in required if column not in out.columns]
    if missing:
        raise ValueError(f"missing candle columns: {missing}")
    if "volume" not in out.columns:
        out["volume"] = 0.0
    out = out[required + ["volume"]].copy()
    for column in ("open", "high", "low", "close", "volume"):
        out[column] = pd.to_numeric(out[column], errors="coerce")
    out = out.dropna(subset=required).sort_values("time")
    out = out.drop_duplicates(subset="time", keep="last").reset_index(drop=True)
    if len(out) < 3:
        raise ValueError("at least three candles are required")
    if (out["high"] < out[["open", "close"]].max(axis=1)).any() or (
        out["low"] > out[["open", "close"]].min(axis=1)
    ).any() or (out["high"] < out["low"]).any():
        raise ValueError("invalid OHLC envelope")
    delta = pd.Timedelta(interval)
    if delta <= pd.Timedelta(0):
        raise ValueError("interval must be positive")
    return out, delta


def localize_fixed_offset(df: pd.DataFrame, offset_hours: float) -> pd.DataFrame:
    """Convert naive broker timestamps to UTC using a documented fixed offset."""

    out = df.copy()
    if "time" not in out.columns:
        out = out.reset_index().rename(columns={out.index.name or "index": "time"})
    timestamps = pd.to_datetime(out["time"])
    if timestamps.dt.tz is not None:
        raise ValueError("timestamps are already timezone-aware")
    out["time"] = timestamps.dt.tz_localize("UTC") - pd.Timedelta(hours=offset_hours)
    return out


def wilder_atr(df: pd.DataFrame, period: int = 14) -> pd.Series:
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    close = df["close"].astype(float)
    previous_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - previous_close).abs(), (low - previous_close).abs()],
        axis=1,
    ).max(axis=1)
    result = pd.Series(np.nan, index=df.index, dtype=float)
    if len(df) < period:
        return result
    # ATR(14) at row 13 uses TR rows 0..13; row zero has no previous close.
    initial = tr.iloc[:period].mean()
    result.iloc[period - 1] = initial
    value = initial
    for i in range(period, len(df)):
        value = (value * (period - 1) + float(tr.iloc[i])) / period
        result.iloc[i] = value
    return result


def wilder_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0)
    loss = -delta.clip(upper=0)
    result = pd.Series(50.0, index=close.index, dtype=float)
    if len(close) <= period:
        return result
    avg_gain = float(gain.iloc[1 : period + 1].mean())
    avg_loss = float(loss.iloc[1 : period + 1].mean())

    def value(gain_value: float, loss_value: float) -> float:
        if loss_value == 0:
            return 100.0 if gain_value > 0 else 50.0
        if gain_value == 0:
            return 0.0
        return 100.0 - 100.0 / (1.0 + gain_value / loss_value)

    result.iloc[period] = value(avg_gain, avg_loss)
    for i in range(period + 1, len(close)):
        avg_gain = (avg_gain * (period - 1) + float(gain.iloc[i])) / period
        avg_loss = (avg_loss * (period - 1) + float(loss.iloc[i])) / period
        result.iloc[i] = value(avg_gain, avg_loss)
    return result


def _feature_frame(df: pd.DataFrame) -> pd.DataFrame:
    close = df["close"].astype(float)
    features = df[["time", "open", "high", "low", "close", "volume"]].copy()
    features["atr"] = wilder_atr(df, 14)
    features["ema20"] = close.ewm(span=20, adjust=False).mean()
    features["ema50"] = close.ewm(span=50, adjust=False).mean()
    features["ema20_slope"] = features["ema20"].diff(3)
    features["rsi"] = wilder_rsi(close, 14)
    features["price_change_10"] = close.diff(10)
    features["rsi_change_10"] = features["rsi"].diff(10)
    features["volume_median_20"] = df["volume"].astype(float).shift(1).rolling(20, min_periods=5).median()
    features["volume_ratio"] = df["volume"].astype(float) / features["volume_median_20"].replace(0, np.nan)

    price_change = features["price_change_10"]
    rsi_change = features["rsi_change_10"]
    features["wave_divergence"] = (
        ((price_change > 0) & (rsi_change < 0.5))
        | ((price_change <= 0) & (rsi_change > -0.5))
    ) & price_change.notna() & rsi_change.notna()
    features["wave_dir_exhaustion"] = np.where(price_change > 0, 1, -1)
    ema_bull = (features["ema20"] > features["ema50"]) & (features["ema20_slope"] > 0)
    ema_bear = (features["ema20"] < features["ema50"]) & (features["ema20_slope"] < 0)
    features["wave_dir_ema"] = np.select([ema_bull, ema_bear], [1, -1], default=0)

    # Previous *completed* UTC day.  Weekend/holiday gaps simply use the last
    # available completed session; the forming day is never included.
    features["pdh"] = np.nan
    features["pdl"] = np.nan
    features["broken_high"] = False
    features["broken_low"] = False
    dates = features["time"].dt.date
    previous_high: float | None = None
    previous_low: float | None = None
    running_high = -math.inf
    running_low = math.inf
    current_date = None
    for i in range(len(features)):
        date = dates.iloc[i]
        if date != current_date:
            if current_date is not None:
                previous_high = running_high
                previous_low = running_low
            current_date = date
            running_high = -math.inf
            running_low = math.inf
        if previous_high is not None and previous_low is not None:
            features.at[i, "pdh"] = previous_high
            features.at[i, "pdl"] = previous_low
        running_high = max(running_high, float(features["high"].iloc[i]))
        running_low = min(running_low, float(features["low"].iloc[i]))
        if previous_high is not None:
            features.at[i, "broken_high"] = bool(running_high > previous_high)
            features.at[i, "broken_low"] = bool(running_low < previous_low)
    return features


def compute_smc(
    df: pd.DataFrame,
    interval: str | pd.Timedelta,
    swing_length: int = 5,
    liquidity_tolerance_atr: float = 0.35,
    liquidity_max_age_bars: int = 100,
) -> SMCResult:
    """Compute causal swings, structure, liquidity, FVG and order-block events."""

    if swing_length < 1:
        raise ValueError("swing_length must be >= 1")
    frame, delta = normalize_candles(df, interval)
    features = _feature_frame(frame)
    n = len(frame)
    high = frame["high"].to_numpy(dtype=float)
    low = frame["low"].to_numpy(dtype=float)
    open_ = frame["open"].to_numpy(dtype=float)
    close = frame["close"].to_numpy(dtype=float)
    volume = frame["volume"].to_numpy(dtype=float)
    atr = features["atr"].to_numpy(dtype=float)

    swings: list[SwingEvent] = []
    swings_by_known: dict[int, list[SwingEvent]] = {}
    # A pivot at i is confirmed at i + swing_length, at that bar's close.
    for pivot in range(swing_length, n - swing_length):
        known = pivot + swing_length
        left_high = high[pivot - swing_length : pivot]
        right_high = high[pivot + 1 : pivot + swing_length + 1]
        left_low = low[pivot - swing_length : pivot]
        right_low = low[pivot + 1 : pivot + swing_length + 1]
        is_high = high[pivot] >= max(float(left_high.max()), float(right_high.max()))
        is_low = low[pivot] <= min(float(left_low.min()), float(right_low.min()))
        if is_high == is_low:
            # Skip outside/ambiguous bars rather than inventing a direction.
            continue
        event = SwingEvent(pivot, known, 1 if is_high else -1, float(high[pivot] if is_high else low[pivot]))
        swings.append(event)
        swings_by_known.setdefault(known, []).append(event)

    structure: list[StructureEvent] = []
    liquidity: list[LiquidityZone] = []
    fvgs: list[FVGEvent] = []
    order_blocks: list[OrderBlockEvent] = []
    # Active lists avoid an O(bars × historical-events) mitigation scan.  The
    # master lists remain immutable history apart from their first mitigation.
    active_fvgs: list[FVGEvent] = []
    active_obs: list[OrderBlockEvent] = []
    active_zones: list[LiquidityZone] = []
    unpaired: dict[int, list[SwingEvent]] = {1: [], -1: []}
    active_high: SwingEvent | None = None
    active_low: SwingEvent | None = None
    trend = 0
    next_zone_id = 1

    def atr_at(index: int) -> float:
        value = float(atr[index])
        if not math.isfinite(value) or value <= 0:
            # Warm-up only; later rows always have a causal ATR.
            return float(high[index] - low[index]) or 1e-8
        return value

    def make_order_block(index: int, direction: int) -> None:
        origin = None
        for j in range(index - 1, max(-1, index - 6), -1):
            if (direction == 1 and close[j] < open_[j]) or (direction == -1 and close[j] > open_[j]):
                origin = j
                break
        if origin is None:
            return
        recent_volume = volume[max(0, index - 2) : index + 1]
        ob_volume = float(recent_volume.sum())
        first = float(volume[index] + (volume[index - 1] if index >= 1 else 0.0))
        second = float(volume[index - 2] if index >= 2 else 0.0)
        denominator = max(first, second)
        percentage = 100.0 * min(first, second) / denominator if denominator > 0 else 0.0
        median = float(features["volume_median_20"].iloc[index])
        volume_ratio = float(volume[index] / median) if median > 0 else 0.0
        ob = OrderBlockEvent(
            known_index=index,
            origin_index=origin,
            structure_index=index,
            direction=direction,
            top=float(high[origin]),
            bottom=float(low[origin]),
            ob_volume=ob_volume,
            percentage=float(percentage),
            volume_ratio=volume_ratio,
            displacement_atr=float((high[index] - low[index]) / atr_at(index)),
        )
        order_blocks.append(ob)
        active_obs.append(ob)

    for i in range(n):
        # Mitigation only affects state after the event's known timestamp.
        for fvg in active_fvgs.copy():
            if i > fvg.known_index and (
                (fvg.direction == 1 and low[i] <= fvg.bottom)
                or (fvg.direction == -1 and high[i] >= fvg.top)
            ):
                fvg.mitigated_index = i
                active_fvgs.remove(fvg)
        for ob in active_obs.copy():
            if i > ob.known_index and (
                (ob.direction == 1 and low[i] < ob.bottom)
                or (ob.direction == -1 and high[i] > ob.top)
            ):
                ob.mitigated_index = i
                active_obs.remove(ob)

        for swing in swings_by_known.get(i, []):
            if swing.direction == 1:
                active_high = swing
            else:
                active_low = swing

            tolerance = liquidity_tolerance_atr * atr_at(i)
            candidates = [
                prior
                for prior in unpaired[swing.direction]
                if swing.pivot_index - prior.pivot_index <= liquidity_max_age_bars
                and abs(prior.level - swing.level) <= tolerance
            ]
            if candidates:
                prior = min(candidates, key=lambda item: abs(item.level - swing.level))
                unpaired[swing.direction].remove(prior)
                if swing.direction == 1:
                    level = (prior.level + swing.level) / 2.0
                    extreme = max(prior.level, swing.level)
                    direction = "high"
                else:
                    level = (prior.level + swing.level) / 2.0
                    extreme = min(prior.level, swing.level)
                    direction = "low"
                zone = LiquidityZone(
                    id=next_zone_id,
                    direction=direction,
                    known_index=i,
                    level=float(level),
                    extreme=float(extreme),
                    first_swing_index=prior.pivot_index,
                    second_swing_index=swing.pivot_index,
                )
                # A paired swing must not remain available for unlimited reuse.
                # The confirming swing starts the next candidate pair so EQH/EQL
                # chains can form without future knowledge.
                unpaired[swing.direction].append(swing)
                next_zone_id += 1
                # If the level had already failed before this zone became
                # knowable, retain it as history but never emit a past sweep.
                start = max(0, prior.known_index)
                for j in range(start, i):
                    breached = high[j] > zone.extreme if direction == "high" else low[j] < zone.extreme
                    if breached:
                        zone.swept_index = j
                        zone.sweep_direction = 0
                        zone.sweep_extreme = float(high[j] if direction == "high" else low[j])
                        break
                liquidity.append(zone)
                if zone.swept_index is None:
                    active_zones.append(zone)
            else:
                unpaired[swing.direction].append(swing)

        # Three-candle FVG: middle candle i-1, right/confirming candle i.
        if i >= 2:
            origin = i - 1
            bullish = close[origin] > open_[origin] and low[i] > high[i - 2]
            bearish = close[origin] < open_[origin] and high[i] < low[i - 2]
            if bullish != bearish:
                direction = 1 if bullish else -1
                if direction == 1:
                    # Bullish gap: left high -> right low.
                    top = float(low[i])
                    bottom = float(high[i - 2])
                else:
                    # Bearish gap: right high (bottom) -> left low (top).
                    top = float(low[i - 2])
                    bottom = float(high[i])
                fvg = FVGEvent(
                    known_index=i,
                    origin_index=origin,
                    direction=direction,
                    top=top,
                    bottom=bottom,
                    displacement_atr=float((high[origin] - low[origin]) / atr_at(origin)),
                )
                fvgs.append(fvg)
                active_fvgs.append(fvg)

        # Structure breaks are stamped on the break/confirmation bar, never on
        # an earlier swing.  A close is used to avoid intrabar ambiguity.
        break_direction = 0
        break_swing: SwingEvent | None = None
        if active_high is not None and active_high.known_index <= i and close[i] > active_high.level:
            break_direction = 1
            break_swing = active_high
            active_high = None
        elif active_low is not None and active_low.known_index <= i and close[i] < active_low.level:
            break_direction = -1
            break_swing = active_low
            active_low = None
        if break_direction and break_swing is not None:
            event_type = "CHOCH" if trend == -break_direction else "BOS"
            structure.append(
                StructureEvent(
                    index=i,
                    direction=break_direction,
                    event=event_type,
                    level=float(break_swing.level),
                    swing_pivot_index=break_swing.pivot_index,
                )
            )
            trend = break_direction
            make_order_block(i, break_direction)

        # A sweep requires both a extreme breach and a close back through the
        # zone.  A mere break removes the zone without creating a reversal.
        for zone in active_zones.copy():
            if i < zone.known_index:
                continue
            breached = False
            if zone.direction == "high" and high[i] > zone.extreme:
                breached = True
                zone.swept_index = i
                zone.sweep_extreme = float(high[i])
                if close[i] < zone.level:
                    zone.sweep_direction = -1
            elif zone.direction == "low" and low[i] < zone.extreme:
                breached = True
                zone.swept_index = i
                zone.sweep_extreme = float(low[i])
                if close[i] > zone.level:
                    zone.sweep_direction = 1
            if breached:
                active_zones.remove(zone)

    return SMCResult(frame, features, delta, swings, structure, liquidity, fvgs, order_blocks)


def _event_indices(events: Iterable[Any]) -> list[int]:
    return [int(event.index) for event in events]


def generate_signals(
    result: SMCResult,
    *,
    lookback: int = 20,
    wave_mode: str = "exhaustion",  # exhaustion | ema
    exhaustion_min_atr: float = 0.0,
    mtf_mode: str = "off",  # off | structure | ema | structure_ema
    mtf_structure: np.ndarray | None = None,
    mtf_ema: np.ndarray | None = None,
    min_ob_volume_ratio: float = 0.0,
    min_ob_percentage: float = 0.0,
    min_fvg_displacement_atr: float = 0.0,
    require_fvg_after_sweep: bool = False,
    cooldown: int | None = None,
) -> list[dict[str, Any]]:
    """Build directional 3/3 candidates using only events known at each close.

    The three legs are (1) recent BOS/CHoCH, (2) recent rejected liquidity
    sweep, and (3) causal wave state.  A low sweep/reclaim is bullish; a high
    sweep/rejection is bearish.  Optional OB/FVG and MTF filters are applied
    here so the expensive event stream can be reused across the sweep grid.
    """

    if lookback < 1:
        raise ValueError("lookback must be >= 1")
    if wave_mode not in {"exhaustion", "ema"}:
        raise ValueError("wave_mode must be exhaustion or ema")
    if mtf_mode not in {"off", "structure", "ema", "structure_ema"}:
        raise ValueError("invalid mtf_mode")
    cooldown = lookback if cooldown is None else cooldown
    features = result.features
    n = len(features)
    structure = sorted(result.structure, key=lambda event: event.index)
    structure_indices = _event_indices(structure)
    sweeps = result.sweep_events()
    sweep_indices = [int(event["index"]) for event in sweeps]
    obs_by_structure = {ob.structure_index: ob for ob in result.order_blocks}
    fvg_indices = [fvg.known_index for fvg in result.fvgs]
    signals: list[dict[str, Any]] = []
    last_signal_index = -10**9

    for i in range(n):
        if i - last_signal_index < cooldown:
            continue
        atr = float(features["atr"].iloc[i])
        if not math.isfinite(atr) or atr <= 0:
            continue

        if wave_mode == "exhaustion":
            divergence = bool(features["wave_divergence"].iloc[i])
            price_change = float(features["price_change_10"].iloc[i])
            enough_move = math.isfinite(price_change) and abs(price_change) >= max(0.5, exhaustion_min_atr * atr)
            wave_direction = int(features["wave_dir_exhaustion"].iloc[i]) if divergence and enough_move else 0
        else:
            wave_direction = int(features["wave_dir_ema"].iloc[i])
        if wave_direction == 0:
            continue

        s_pos = bisect_left(structure_indices, i - lookback + 1)
        s_end = bisect_left(structure_indices, i + 1)
        l_pos = bisect_left(sweep_indices, i - lookback + 1)
        l_end = bisect_left(sweep_indices, i + 1)
        if s_pos >= s_end or l_pos >= l_end:
            continue
        # Match the current scanner's "latest event" semantics rather than
        # searching backwards for a conveniently agreeing older event.
        structure_event = structure[s_end - 1]
        sweep = sweeps[l_end - 1]
        if structure_event.index > i or int(sweep["index"]) > i:
            continue
        if structure_event.direction != wave_direction or int(sweep["direction"]) != wave_direction:
            continue

        if mtf_mode != "off":
            if mtf_structure is None or mtf_ema is None:
                raise ValueError("MTF arrays are required when mtf_mode is enabled")
            if "structure" in mtf_mode and int(mtf_structure[i]) != wave_direction:
                continue
            if "ema" in mtf_mode and int(mtf_ema[i]) != wave_direction:
                continue

        ob = obs_by_structure.get(structure_event.index)
        if (min_ob_volume_ratio > 0 or min_ob_percentage > 0) and ob is None:
            continue
        if ob is not None:
            if ob.volume_ratio < min_ob_volume_ratio or ob.percentage < min_ob_percentage:
                continue

        fvg_used = None
        if require_fvg_after_sweep or min_fvg_displacement_atr > 0:
            start = bisect_left(fvg_indices, int(sweep["index"]))
            end = bisect_left(fvg_indices, i + 1)
            for fvg in reversed(result.fvgs[start:end]):
                if fvg.direction != wave_direction or fvg.displacement_atr < min_fvg_displacement_atr:
                    continue
                if fvg.mitigated_index is not None and fvg.mitigated_index <= i:
                    continue
                fvg_used = fvg
                break
            if fvg_used is None:
                continue

        direction = "bullish" if wave_direction == 1 else "bearish"
        close_time = features["time"].iloc[i] + result.interval
        signal = {
            "type": "SIGNAL",
            "message": "3/3 causal confluence: structure + rejected sweep + " + wave_mode,
            "direction": direction,
            "direction_code": wave_direction,
            "confluence": {"scan": True, "sweep": True, "signal": True},
            "index": i,
            "bar_time": features["time"].iloc[i].isoformat(),
            "time": close_time.isoformat(),
            "known_at": close_time.isoformat(),
            "entry_index": i + 1,
            "lookback": lookback,
            "wave_mode": wave_mode,
            "structure_index": structure_event.index,
            "structure_event": structure_event.event,
            "sweep_index": int(sweep["index"]),
            "sweep_zone_id": int(sweep["zone_id"]),
            "sweep_level": float(sweep["level"]),
            "sweep_extreme": float(sweep["extreme"]),
            "ob_origin_index": ob.origin_index if ob else None,
            "ob_top": ob.top if ob else None,
            "ob_bottom": ob.bottom if ob else None,
            "ob_volume_ratio": ob.volume_ratio if ob else None,
            "ob_percentage": ob.percentage if ob else None,
            "fvg_index": fvg_used.known_index if fvg_used else None,
            "atr": atr,
            "pdh": float(features["pdh"].iloc[i]) if pd.notna(features["pdh"].iloc[i]) else None,
            "pdl": float(features["pdl"].iloc[i]) if pd.notna(features["pdl"].iloc[i]) else None,
            "engine_version": ENGINE_VERSION,
        }
        signals.append(signal)
        last_signal_index = i
    return signals


def event_dict(event: Any) -> dict[str, Any]:
    """JSON-friendly dataclass conversion used by audits and the API."""

    return asdict(event)


def build_mtf_arrays(base: SMCResult, higher: SMCResult) -> tuple[np.ndarray, np.ndarray]:
    """Map only the last closed higher-timeframe state to each base close.

    A base bar closing inside a forming higher-timeframe bar receives the
    previous higher bar's state. A base bar closing exactly at the higher bar's
    close may use that now-completed state. No forming-high/low/EMA value is
    sampled.
    """

    n_higher = len(higher.df)
    structure_state = np.zeros(n_higher, dtype=np.int8)
    events = sorted(higher.structure, key=lambda event: event.index)
    event_index = 0
    current = 0
    for i in range(n_higher):
        while event_index < len(events) and events[event_index].index == i:
            current = events[event_index].direction
            event_index += 1
        structure_state[i] = current
    ema_state = higher.features["wave_dir_ema"].fillna(0).to_numpy(dtype=np.int8)
    close_times = pd.DatetimeIndex(higher.df["time"] + higher.interval)
    base_close = pd.DatetimeIndex(base.df["time"] + base.interval)
    positions = close_times.searchsorted(base_close, side="right") - 1
    valid = positions >= 0
    structure = np.zeros(len(base.df), dtype=np.int8)
    ema = np.zeros(len(base.df), dtype=np.int8)
    structure[valid] = structure_state[positions[valid]]
    ema[valid] = ema_state[positions[valid]]
    return structure, ema


def completed_session_resample(
    df: pd.DataFrame,
    source_interval_minutes: int,
    target: str,
    target_minutes: int,
    *,
    min_source_bars: int = 1,
) -> pd.DataFrame:
    """Aggregate completed UTC sessions without requiring a 24-hour market.

    XAU/USD has scheduled closures, so requiring every 15-minute slot would
    erase every daily bar. This helper keeps days with at least
    ``min_source_bars`` observations, drops the first and last observed days
    (possible dataset endpoints), and returns coverage for an audit trail.
    The resulting bar is not readable until the following UTC day; MTF mapping
    uses that close timestamp rather than the forming day's prices.
    """

    if source_interval_minutes <= 0 or target_minutes <= 0:
        raise ValueError("intervals must be positive")
    if str(target).lower() == "1d":
        target = "1D"  # pandas 3 deprecates lowercase daily frequency.
    if min_source_bars < 1:
        raise ValueError("min_source_bars must be >= 1")
    frame = df.copy()
    frame["time"] = pd.to_datetime(frame["time"], utc=True)
    frame = frame.set_index("time").sort_index()
    aggregated = frame.resample(target, label="left", closed="left").agg(
        {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}
    )
    counts = frame["open"].resample(target, label="left", closed="left").count()
    aggregated["source_bars"] = counts
    aggregated = aggregated.dropna(subset=["open", "high", "low", "close"])
    aggregated = aggregated[aggregated["source_bars"] >= min_source_bars]
    # Endpoint days can be partial even when their observed count passes the
    # threshold. They are not used as completed higher-timeframe history.
    if len(aggregated) > 2:
        aggregated = aggregated.iloc[1:-1]
    else:
        aggregated = aggregated.iloc[0:0]
    return aggregated.reset_index()


def completed_bar_resample(
    df: pd.DataFrame,
    source_interval_minutes: int,
    target: str,
    target_minutes: int,
) -> pd.DataFrame:
    """Aggregate left-labelled bars and discard incomplete target windows."""

    if target_minutes % source_interval_minutes != 0:
        raise ValueError("target interval must be a multiple of source interval")
    expected = target_minutes // source_interval_minutes
    frame = df.copy()
    frame["time"] = pd.to_datetime(frame["time"], utc=True)
    frame = frame.set_index("time").sort_index()
    aggregated = frame.resample(target, label="left", closed="left").agg(
        {
            "open": "first",
            "high": "max",
            "low": "min",
            "close": "last",
            "volume": "sum",
        }
    )
    counts = frame["open"].resample(target, label="left", closed="left").count()
    aggregated["source_bars"] = counts
    aggregated = aggregated.dropna(subset=["open", "high", "low", "close"])
    aggregated = aggregated[aggregated["source_bars"] == expected].drop(columns="source_bars")
    return aggregated.reset_index()
