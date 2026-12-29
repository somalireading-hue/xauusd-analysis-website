"""Point-in-time SCAN / SWEEP / SIGNAL construction.

The SMC package stores BOS/CHOCH on an originating swing row and records the
actual break in ``BrokenIndex``. Liquidity similarly stores the actual sweep in
``Swept``. Lookback windows and event identities below use those occurrence
indices, not the older origin row. Every row still carries the current three
confluence flags for the existing dashboard.
"""

from __future__ import annotations

import numpy as np
import pandas as pd


def _position(row_index, df) -> int | None:
    try:
        if isinstance(row_index, (int, np.integer)):
            position = int(row_index)
            return position if 0 <= position < len(df) else None
        location = df.index.get_loc(row_index)
        if isinstance(location, (int, np.integer)):
            return int(location)
        return None
    except Exception:
        return None


def _event_time(row_index, df):
    position = _position(row_index, df)
    if position is None:
        return None
    try:
        value = df["time"].iloc[position] if "time" in df.columns else df.index[position]
        return value.isoformat() if hasattr(value, "isoformat") else str(value)
    except Exception:
        return None


def _occurrence_index(row, row_index, df, column_name) -> int | None:
    """Return the actual occurrence candle, never the originating swing row.

    Missing/malformed occurrence metadata fails closed. Falling back to the
    origin row would misdate the event and could create a false recent signal.
    """
    try:
        if column_name not in row.index:
            return None
        value = row.get(column_name)
        if value is None or pd.isna(value) or float(value) <= 0:
            return None
        position = int(value)
        if float(value) != position or not 0 <= position < len(df):
            return None
        return position
    except (TypeError, ValueError, OverflowError):
        return None


def _recent_events(frame, value_column: str, occurrence_column: str, df, lookback: int):
    if frame is None or frame.empty or value_column not in frame.columns:
        return []
    if occurrence_column not in frame.columns:
        return []
    if value_column == "BOS":
        mask = frame["BOS"].notna() | frame["CHOCH"].notna()
    else:
        mask = frame[value_column].notna()
    mask &= frame[occurrence_column].notna() & (frame[occurrence_column] > 0)
    events = []
    first_recent = max(0, len(df) - lookback)
    for row_index, row in frame.loc[mask].iterrows():
        occurrence = _occurrence_index(row, row_index, df, occurrence_column)
        origin = _position(row_index, df)
        if occurrence is not None and origin is not None and first_recent <= occurrence < len(df):
            events.append((occurrence, origin, row_index, row))
    events.sort(key=lambda item: (item[0], item[1]))
    return events


def _bos_direction(row):
    directions = []
    for column in ("BOS", "CHOCH"):
        try:
            value = row.get(column)
            if value is not None and pd.notna(value) and float(value) != 0:
                directions.append("bullish" if float(value) > 0 else "bearish")
        except (TypeError, ValueError):
            continue
    return directions[0] if directions and all(item == directions[0] for item in directions) else None


def _liquidity_direction(row):
    try:
        value = float(row.get("Liquidity", 0))
        return "bullish" if value > 0 else "bearish" if value < 0 else None
    except (TypeError, ValueError):
        return None


def build_signals(
    df: pd.DataFrame,
    swings: pd.DataFrame,
    bos: pd.DataFrame,
    ob: pd.DataFrame,
    fvg: pd.DataFrame,
    liquidity: pd.DataFrame,
    waves: pd.DataFrame,
    exhaustion: dict,
    last_time: str,
    lookback: int = 20,
):
    """Construct current SCAN/SWEEP/SIGNAL records for one closed-candle prefix."""
    signals = []
    if df is None or len(df) == 0:
        return signals

    lookback = max(1, min(int(lookback), len(df)))
    recent_bos = _recent_events(bos, "BOS", "BrokenIndex", df, lookback)
    recent_liq = _recent_events(liquidity, "Liquidity", "Swept", df, lookback)
    has_scan = bool(recent_bos)
    has_sweep = bool(recent_liq)
    exhaustion = exhaustion or {}
    has_signal = bool(exhaustion.get("exhausted"))
    flags = {"scan": has_scan, "sweep": has_sweep, "signal": has_signal}

    scan_direction = None
    scan_event_id = None
    if has_scan:
        occurrence, _, row_index, row = recent_bos[-1]
        scan_direction = _bos_direction(row)
        scan_event_id = f"SCAN:{occurrence}:{scan_direction or 'unresolved'}"
        # Age of the occurrence in closed bars. The light may stay lit for the
        # whole lookback window, but a trade may not: strategy_rules refuses a
        # setup whose lit lights are older than SIGNAL_FRESH_BARS.
        scan_age_bars = int(max(0, len(df) - 1 - occurrence))
        signals.append(
            {
                "type": "SCAN",
                "age_bars": scan_age_bars,
                "message": f"BOS/CHOCH {scan_direction or 'direction unresolved'} in the last {lookback} bars",
                "direction": scan_direction,
                "confluence": dict(flags),
                "time": last_time,
                "event_time": _event_time(occurrence, df),
                "event_id": scan_event_id,
            }
        )

    sweep_direction = None
    sweep_event_id = None
    if has_sweep:
        occurrence, _, row_index, row = recent_liq[-1]
        sweep_direction = _liquidity_direction(row)
        sweep_event_id = f"SWEEP:{occurrence}:{sweep_direction or 'unresolved'}"
        sweep_age_bars = int(max(0, len(df) - 1 - occurrence))
        try:
            level = float(row["Level"])
            message = f"Liquidity zone swept near {level:.2f}"
        except (KeyError, TypeError, ValueError):
            message = "Liquidity zone swept; level unavailable"
        signals.append(
            {
                "type": "SWEEP",
                "age_bars": sweep_age_bars,
                "message": message,
                "direction": sweep_direction,
                "confluence": dict(flags),
                "time": last_time,
                "event_time": _event_time(occurrence, df),
                "event_id": sweep_event_id,
            }
        )

    trend = exhaustion.get("trend")
    wave_direction = "bullish" if trend == "up" else "bearish" if trend == "down" else None
    wave_event_id = f"SIGNAL:exhaustion:{trend or 'unresolved'}" if has_signal else None
    agree = bool(
        has_scan
        and has_sweep
        and has_signal
        and scan_direction is not None
        and scan_direction == sweep_direction == wave_direction
    )

    if agree:
        signals.append(
            {
                "type": "SIGNAL",
                "age_bars": 0,
                "message": "3-way confluence: microstructure + liquidity + waves all agree",
                "direction": scan_direction,
                "confluence": dict(flags),
                "time": last_time,
                "event_time": last_time,
                "event_id": wave_event_id,
            }
        )
    elif has_signal:
        signals.append(
            {
                "type": "SIGNAL",
                "age_bars": 0,
                "message": f"Wave exhaustion — {exhaustion.get('reason', 'momentum fading')}",
                "direction": wave_direction,
                "confluence": dict(flags),
                "time": last_time,
                "event_time": last_time,
                "event_id": wave_event_id,
            }
        )

    # Presence flags and directional agreement are deliberately separate.
    # The dashboard must not turn three active but conflicting lights into a
    # full-confluence alert.
    for row in signals:
        row["agreement"] = agree
    return signals
