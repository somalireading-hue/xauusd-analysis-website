"""Nine transparent paper-trading rule sets shared by live scans and backtests.

These are virtual strategy accounts, not brokerage accounts.  Every account uses
the same exit model so the comparison primarily isolates its entry filters.
"""

from __future__ import annotations

import hashlib
import json
import os
from typing import Any

import numpy as np
import pandas as pd

from lib import waves as _waves

STARTING_EQUITY = 10_000.0
RISK_PCT = 0.01
STOP_ATRS = 1.5
TARGET_R = 2.0
SLIPPAGE_PCT = 0.0002  # 0.02% adverse slippage on each fill
MIN_RANK_TRADES = 5
DEFAULT_STRATEGY_ID = "full-momentum"

# A confluence light stays lit for the whole scanner lookback (20 closed bars),
# so "3/3 confluence" can describe a structure break that happened half a day
# ago. On H1 that produced 9 re-entries off one break on 2026-12-22 (see
# docs/ENGINE_INVESTIGATION.md). A light may only justify a NEW trade while the
# event behind it is this fresh; anything older is display context, not a trade.
#
# The bound is timeframe-specific so both clocks span the same 8 hours:
#   1H -> 8 bars (8h): a six-month diagnostic at a flat 2 bars rejected 111 of
#        116 full-confluence prefixes and starved every min-3 account below
#        the ranking minimum, while 8 bars still bars a stale episode from
#        re-arming (see the flicker test) and lets a sweep that precedes its
#        break by up to 8 candles complete 3/3.
#   4H -> 3 bars (12h): 2 bars starved 4H confluence accounts (only a
#        handful of trades in six months); 3 bars restores the expected
#        trade opportunities while still barring stale episodes.
#   any other interval -> 2 bars.
# An explicit SIGNAL_FRESH_BARS env var (0-20) pins the bound for every
# timeframe (operator override). SIGNAL_FRESH_BARS keeps its historical
# env-or-8 value for back-compatible imports.
FRESH_BARS_BY_INTERVAL = {"1h": 8, "60m": 8, "4h": 3, "240m": 3}
DEFAULT_FRESH_BARS = 2
SIGNAL_FRESH_BARS = max(0, min(20, int(os.environ.get("SIGNAL_FRESH_BARS", "8"))))


def signal_fresh_bars(interval: str | None = None) -> int:
    """Freshness bound in closed bars for one analysis timeframe."""
    pinned = os.environ.get("SIGNAL_FRESH_BARS")
    if pinned is not None and str(pinned).strip() != "":
        return max(0, min(20, int(pinned)))
    if interval is None:
        return DEFAULT_FRESH_BARS
    return FRESH_BARS_BY_INTERVAL.get(str(interval).strip().lower(), DEFAULT_FRESH_BARS)

STRATEGIES: tuple[dict[str, Any], ...] = (
    {
        "id": "direction-baseline",
        "account": 1,
        "name": "Direction Baseline",
        "description": "Any directional SCAN / SWEEP / SIGNAL; the old behavior, for comparison only.",
        "min_confluence": 0,
        "momentum": False,
        "ema": False,
        "rsi": False,
        "pullback": False,
    },
    {
        "id": "two-of-three",
        "account": 2,
        "name": "2/3 Agreement",
        "description": "At least two confluence lights and all active directions must agree.",
        "min_confluence": 2,
        "momentum": False,
        "ema": False,
        "rsi": False,
        "pullback": False,
    },
    {
        "id": "full-confluence",
        "account": 3,
        "name": "Full 3/3",
        "description": "STRUCT, LIQ and WAVES must all be present and point the same way.",
        "min_confluence": 3,
        "momentum": False,
        "ema": False,
        "rsi": False,
        "pullback": False,
    },
    {
        "id": DEFAULT_STRATEGY_ID,
        "account": 4,
        "name": "3/3 + Momentum",
        "description": "Full 3/3 agreement plus BULLISH / BEARISH momentum in the trade direction. Default for the live plan.",
        "min_confluence": 3,
        "momentum": True,
        "ema": False,
        "rsi": False,
        "pullback": False,
    },
    {
        "id": "two-momentum",
        "account": 5,
        "name": "2/3 + Momentum",
        "description": "Two or more agreeing lights plus matching momentum; a higher-trade-count alternative.",
        "min_confluence": 2,
        "momentum": True,
        "ema": False,
        "rsi": False,
        "pullback": False,
    },
    {
        "id": "full-ema",
        "account": 6,
        "name": "3/3 + EMA Trend",
        "description": "Full 3/3 agreement and EMA20 above EMA50 for longs, below it for shorts.",
        "min_confluence": 3,
        "momentum": False,
        "ema": True,
        "rsi": False,
        "pullback": False,
    },
    {
        "id": "full-rsi",
        "account": 7,
        "name": "3/3 + RSI Filter",
        "description": "Full 3/3 agreement while RSI(14) stays between 35 and 65, avoiding extremes.",
        "min_confluence": 3,
        "momentum": False,
        "ema": False,
        "rsi": True,
        "pullback": False,
    },
    {
        "id": "two-ema-rsi",
        "account": 8,
        "name": "2/3 + Trend Filters",
        "description": "Two agreeing lights, matching momentum, EMA alignment and RSI between 35 and 65.",
        "min_confluence": 2,
        "momentum": True,
        "ema": True,
        "rsi": True,
        "pullback": False,
    },
    {
        "id": "strict-all",
        "account": 9,
        "name": "Strict Pullback",
        "description": "Full 3/3, momentum, EMA and RSI filters, with price no more than 1 ATR from EMA20.",
        "min_confluence": 3,
        "momentum": True,
        "ema": True,
        "rsi": True,
        "pullback": True,
    },
)

ASSERTIONS = {
    "starting_equity": STARTING_EQUITY,
    "risk_pct": RISK_PCT,
    "stop_atrs": STOP_ATRS,
    "target_r": TARGET_R,
    "slippage_pct": SLIPPAGE_PCT,
    "entry": "next candle open",
    "ambiguous_bar": "stop first",
    "ranking_min_closed_trades": MIN_RANK_TRADES,
    "candle_policy": "candle-open timestamps; only fully elapsed intervals are used",
    "missing_next_candle": "pending setup expires without a position",
    "mark_to_market": "closed-candle close; adverse entry slippage is marked immediately",
    "signal_freshness_bars": SIGNAL_FRESH_BARS,
    "signal_freshness_bars_by_interval": {**FRESH_BARS_BY_INTERVAL, "default": DEFAULT_FRESH_BARS},
}


def strategy_spec(strategy_id: str) -> dict[str, Any]:
    for spec in STRATEGIES:
        if spec["id"] == strategy_id:
            return dict(spec)
    raise KeyError(strategy_id)


def _iso(value) -> str | None:
    if value is None:
        return None
    return value.isoformat() if hasattr(value, "isoformat") else str(value)


def _time_at(df: pd.DataFrame, index: int) -> str | None:
    try:
        if "time" in df.columns:
            return _iso(df["time"].iloc[index])
        return _iso(df.index[index])
    except Exception:
        return None


def wilder_atr_series(df: pd.DataFrame, period: int = 14) -> pd.Series:
    """ATR matching the dashboard's SMA-seeded Wilder calculation."""
    n = len(df)
    values = np.full(n, np.nan, dtype=float)
    if n == 0:
        return pd.Series(values, index=df.index)
    high = df["high"].astype(float)
    low = df["low"].astype(float)
    close = df["close"].astype(float)
    previous_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - previous_close).abs(), (low - previous_close).abs()],
        axis=1,
    ).max(axis=1)
    tr.iloc[0] = float(high.iloc[0] - low.iloc[0])
    if n < period + 1:
        values[-1] = float(tr.mean())
        return pd.Series(values, index=df.index)
    atr = float(tr.iloc[:period].mean())
    values[period - 1] = atr
    for i in range(period, n):
        atr = (atr * (period - 1) + float(tr.iloc[i])) / period
        values[i] = atr
    return pd.Series(values, index=df.index)


def indicator_context(df: pd.DataFrame) -> dict[str, float]:
    close = df["close"].astype(float)
    ema20 = float(_waves.ema(close, 20).iloc[-1])
    ema50 = float(_waves.ema(close, 50).iloc[-1])
    rsi = float(_waves.rsi(close, 14).iloc[-1])
    atr = float(wilder_atr_series(df, 14).iloc[-1])
    return {
        "close": float(close.iloc[-1]),
        "ema20": ema20,
        "ema50": ema50,
        "rsi": rsi,
        "atr": atr,
    }


def _timestamp(value):
    try:
        stamp = pd.Timestamp(value)
        if pd.isna(stamp):
            return None
        return stamp.tz_localize("UTC") if stamp.tzinfo is None else stamp.tz_convert("UTC")
    except (TypeError, ValueError):
        return None


def signal_context(analysis: dict[str, Any], signal_time=None, interval: str | None = None) -> dict[str, Any]:
    """Build one fail-closed context from rows for the same signal candle."""
    current_time = _timestamp(signal_time)
    rows = []
    for row in analysis.get("signals") or []:
        row_time = _timestamp(row.get("time"))
        if current_time is not None and row_time != current_time:
            continue
        if row.get("type") in ("SCAN", "SWEEP", "SIGNAL"):
            rows.append(row)

    direction_keys = {"scan": "SCAN", "sweep": "SWEEP", "signal": "SIGNAL"}
    by_type: dict[str, dict[str, Any]] = {}
    for row in rows:
        by_type.setdefault(row["type"], row)
    identity_valid = len(rows) == len(by_type)
    for row in rows:
        if not row.get("event_id") or not _timestamp(row.get("event_time")):
            identity_valid = False
    flags = {
        flag: bool((by_type.get(row_type) or {}).get("confluence", {}).get(flag))
        for flag, row_type in direction_keys.items()
    }
    directions: dict[str, str] = {}
    ages: dict[str, int] = {}
    for flag, row_type in direction_keys.items():
        row = by_type.get(row_type)
        if flags[flag] and row and row.get("direction") in ("bullish", "bearish"):
            directions[flag] = row["direction"]
        if flags[flag] and row:
            try:
                ages[flag] = max(0, int(row.get("age_bars") or 0))
            except (TypeError, ValueError):
                ages[flag] = 0
    fresh_bars = signal_fresh_bars(interval)
    stale_flags = sorted(flag for flag, age in ages.items() if age > fresh_bars)
    active_directions = list(directions.values())
    unresolved_active = any(flags[flag] and flag not in directions for flag in flags)
    common_direction = None
    if (active_directions and not unresolved_active
            and all(direction == active_directions[0] for direction in active_directions)):
        common_direction = active_directions[0]

    baseline_direction = None
    for flag, row_type in (("signal", "SIGNAL"), ("scan", "SCAN"), ("sweep", "SWEEP")):
        row = by_type.get(row_type)
        if flags[flag] and row and row.get("direction") in ("bullish", "bearish"):
            baseline_direction = row["direction"]
            break

    # Stable event IDs distinguish a new same-direction break/sweep from an
    # older event still inside the lookback. Missing identity fails closed;
    # mutable price levels and messages are never used as a fallback identity.
    event_ids = {row_type: str(row.get("event_id") or "") for row_type, row in by_type.items()}
    fingerprint_source = json.dumps(
        {
            "flags": flags,
            "directions": directions,
            "common_direction": common_direction,
            "baseline_direction": baseline_direction,
            "event_ids": event_ids,
        },
        sort_keys=True,
        separators=(",", ":"),
    )
    fingerprint = hashlib.sha256(fingerprint_source.encode("utf-8")).hexdigest()[:20]
    return {
        "flags": flags,
        "score": sum(1 for value in flags.values() if value),
        "directions": directions,
        "common_direction": common_direction,
        "baseline_direction": baseline_direction,
        "ages": ages,
        "fresh_bars": fresh_bars,
        "stale_flags": stale_flags,
        "event_ids": event_ids,
        "identity_valid": identity_valid,
        "fingerprint": fingerprint,
    }


# Per-strategy default exit profiles used when a run requests exit_mode
# "auto": baseline/high-frequency setups bank scale-out legs to cut
# drawdowns; high-confluence trend/filter setups ride the fixed target so
# winning momentum is not clipped at +1R. Everywhere else (fixed/scale_out
# run modes) the requested mode applies to all strategies.
EXIT_PROFILES: dict[str, str] = {
    "direction-baseline": "scale_out",
    "two-of-three": "scale_out",
    "full-confluence": "fixed",
    "full-momentum": "fixed",
    "two-momentum": "scale_out",
    "full-ema": "fixed",
    "full-rsi": "fixed",
    "two-ema-rsi": "scale_out",
    "strict-all": "fixed",
}


def resolve_exit_mode(strategy_id: str, exit_mode: str) -> str:
    """Concrete per-strategy exit mode for a run-level request."""
    if exit_mode == "auto":
        return EXIT_PROFILES.get(strategy_id, "fixed")
    return exit_mode


def _rounded_or_none(value, digits: int):
    try:
        number = float(value)
        return round(number, digits) if np.isfinite(number) else None
    except (TypeError, ValueError):
        return None


def evaluate_strategies(
    analysis: dict[str, Any],
    df: pd.DataFrame,
    interval: str = "1h",
    exit_mode: str = "fixed",
) -> list[dict[str, Any]]:
    """Evaluate all nine accounts against one point-in-time analysis snapshot."""
    if exit_mode not in ("fixed", "scale_out", "auto"):
        raise ValueError(f"unsupported exit mode: {exit_mode}")
    if df is None or len(df) == 0:
        return []
    signal_time = _time_at(df, len(df) - 1)
    signals = signal_context(analysis, signal_time=signal_time, interval=interval)
    fresh_bars = signals["fresh_bars"]
    indicators = indicator_context(df)
    momentum = str((analysis.get("momentum") or {}).get("state", "NEUTRAL")).upper()
    indicators_valid = all(np.isfinite(value) for value in indicators.values()) and indicators["atr"] > 0
    setups: list[dict[str, Any]] = []

    for spec in STRATEGIES:
        score = signals["score"]
        direction = signals["baseline_direction"] if spec["id"] == "direction-baseline" else signals["common_direction"]
        reason = "Valid setup"
        valid = True

        if direction not in ("bullish", "bearish"):
            valid = False
            reason = "No agreeing trade direction"
        elif score < int(spec["min_confluence"]):
            valid = False
            reason = f"Requires {spec['min_confluence']}/3 confluence; currently {score}/3"
        elif spec["min_confluence"] > 0 and signals["common_direction"] is None:
            valid = False
            reason = "Active signal directions disagree"

        if valid and signals["stale_flags"]:
            valid = False
            reason = (
                "Confluence light(s) older than "
                f"{fresh_bars} bars: "
                + ", ".join(f"{flag.upper()} {signals['ages'][flag]}b" for flag in signals["stale_flags"])
            )

        expected_momentum = "BULLISH" if direction == "bullish" else "BEARISH"
        if valid and spec["momentum"] and momentum != expected_momentum:
            valid = False
            reason = f"Momentum is {momentum}, not {expected_momentum}"
        if valid and spec["ema"]:
            ema_ok = indicators["ema20"] > indicators["ema50"] if direction == "bullish" else indicators["ema20"] < indicators["ema50"]
            if not ema_ok:
                valid = False
                reason = "EMA20 / EMA50 do not confirm the direction"
        if valid and spec["rsi"] and not 35.0 <= indicators["rsi"] <= 65.0:
            valid = False
            reason = f"RSI {indicators['rsi']:.1f} is outside 35–65"
        if valid and spec["pullback"] and abs(indicators["close"] - indicators["ema20"]) > indicators["atr"]:
            valid = False
            reason = "Price is more than 1 ATR from EMA20 (extended entry)"
        if valid and not indicators_valid:
            valid = False
            reason = "Indicator context is unavailable"
        if valid and not signals["identity_valid"]:
            valid = False
            reason = "Signal event identity is missing, duplicated, or malformed"

        resolved_exit_mode = resolve_exit_mode(spec["id"], exit_mode)
        setup_key_source = f"{spec['id']}|{signal_time}|{signals['fingerprint']}|{direction}"
        setup_key = hashlib.sha256(setup_key_source.encode("utf-8")).hexdigest()[:24]
        setups.append(
            {
                "strategy_id": spec["id"],
                "strategy_name": spec["name"],
                "account": spec["account"],
                "valid": bool(valid),
                "reason": reason,
                "direction": direction if valid else None,
                "signal_time": signal_time,
                "setup_key": setup_key,
                "signal_fingerprint": signals["fingerprint"],
                "confluence": signals["flags"],
                "confluence_score": score,
                "confluence_ages": signals["ages"],
                "stale_flags": signals["stale_flags"],
                "fresh_bars": fresh_bars,
                "exit_mode": resolved_exit_mode,
                "momentum": momentum,
                "rsi": _rounded_or_none(indicators["rsi"], 4),
                "ema20": _rounded_or_none(indicators["ema20"], 4),
                "ema50": _rounded_or_none(indicators["ema50"], 4),
                "atr": _rounded_or_none(indicators["atr"], 6),
                "entry_reference": _rounded_or_none(indicators["close"], 4),
                "stop_atrs": STOP_ATRS,
                "target_r": 3.0 if resolved_exit_mode == "scale_out" else TARGET_R,
                "rules": dict(spec),
            }
        )
    return setups
