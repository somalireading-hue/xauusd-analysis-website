"""Confluence signal builder — the 3-way agreement rule.

The blueprint asks: "Alert me when all 3 agree" across the three indicators.

Scan  : microstructure break (BOS/CHOCH) in the last ``lookback`` bars
Sweep: a liquidity sweep (or wick beyond PDH/PDL) in the last ``lookback`` bars
Signal: wave exhaustion / structure-aligned wave event

Every recorded signal carries its three-way confluence flags so the dashboard
can filter. When all three align we emit a ``SIGNAL`` with confluence=True.
"""

from __future__ import annotations

import pandas as pd


def _event_time(row_index, df):
    try:
        i = int(row_index)
        if "time" in df.columns:
            t = df["time"].iloc[i]
            if t is not None:
                return t.isoformat() if hasattr(t, "isoformat") else str(t)
        return df.index[i].isoformat() if hasattr(df.index[i], "isoformat") else str(df.index[i])
    except Exception:
        return None


def _last_n_events(frame, column_name, n):
    if frame is None or frame.empty:
        return []
    rows = frame[frame[column_name].notna()]
    return rows.tail(n)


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
    """Construct SCAN/SWEEP/SIGNAL records for the dashboard log."""
    signals = []
    if df is None or len(df) == 0:
        return signals

    n = min(lookback, len(df))
    recent_bos = bos[bos["BOS"].notna() | bos["CHOCH"].notna()].tail(lookback) if bos is not None else None
    recent_liq = liquidity[liquidity["Swept"].notna() & (liquidity["Swept"] != 0)].tail(lookback) if liquidity is not None else None

    has_scan = bool(recent_bos is not None and len(recent_bos))
    has_sweep = bool(recent_liq is not None and len(recent_liq))
    has_signal = bool(exhaustion and exhaustion.get("exhausted"))

    # SCAN — recent BOS/CHOCH event
    if has_scan:
        row = recent_bos.iloc[-1]
        direction = "bullish" if (row.get("BOS", 0) or row.get("CHOCH", 0)) > 0 else "bearish"
        signals.append(
            {
                "type": "SCAN",
                "message": f"BOS/CHOCH {direction} in the last {n} bars",
                "direction": direction,
                "confluence": {"scan": True, "sweep": has_sweep, "signal": has_signal},
                "time": last_time,
            }
        )

    # SWEEP — liquidity sweep in the last N bars
    if has_sweep:
        row = recent_liq.iloc[-1]
        signals.append(
            {
                "type": "SWEEP",
                "message": f"Liquidity zone swept near {float(row['Level']):.2f}",
                "direction": "bullish" if row.get("Liquidity", 0) > 0 else "bearish",
                "confluence": {"scan": has_scan, "sweep": True, "signal": has_signal},
                "time": last_time,
            }
        )

    # Three-way confluence alert — the blueprint's "Alert me when all 3 agree".
    # Real agreement means the microstructure, liquidity and wave directions
    # are all on the same side.
    if has_scan and recent_bos is not None and len(recent_bos):
        row = recent_bos.iloc[-1]
        bos_val = row.get("BOS", None)
        choch_val = row.get("CHOCH", None)
        val = bos_val if (bos_val is not None and pd.notna(bos_val)) else choch_val
        try:
            scan_dir = "bullish" if float(val) > 0 else "bearish"
        except (TypeError, ValueError):
            scan_dir = "bearish"
    else:
        scan_dir = "bearish"
    sweep_dir = "bullish" if (has_sweep and recent_liq is not None and recent_liq.iloc[-1].get("Liquidity", 0) > 0) else "bearish"
    wave_dir = "bullish" if exhaustion.get("trend") == "up" else "bearish"
    agree = has_scan and has_sweep and has_signal and scan_dir == sweep_dir == wave_dir

    if agree:
        signals.append(
            {
                "type": "SIGNAL",
                "message": "3-way confluence: microstructure + liquidity + waves all agree",
                "direction": scan_dir,
                "confluence": {"scan": True, "sweep": True, "signal": True},
                "time": last_time,
            }
        )
    elif has_signal:
        signals.append(
            {
                "type": "SIGNAL",
                "message": f"Wave exhaustion — {exhaustion.get('reason', 'momentum fading')}",
                "direction": "bearish" if exhaustion.get("trend") == "down" else "bullish",
                "confluence": {"scan": has_scan, "sweep": has_sweep, "signal": True},
                "time": last_time,
            }
        )

    return signals
