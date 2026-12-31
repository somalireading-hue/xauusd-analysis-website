"""XAU/USD Smart Money Concepts analysis engine.

Pure compute: takes an OHLCV DataFrame, runs swing detection, BOS/CHOCH,
order blocks, FVG, liquidity zones, previous-high/low, waves and confluence
signals, and returns a JSON-serialisable dict.

Designed to run on a Vercel Python serverless function — fail soft, never
throw at the boundary; return ``None`` / empty lists and let the caller degrade.
"""

import datetime

import numpy as np
import pandas as pd

try:
    import os

    os.environ.setdefault("SMC_CREDIT", "0")
    from smartmoneyconcepts import smc
except ImportError:  # pragma: no cover - dependency is installed in prod
    smc = None

from lib import waves as _waves
from lib.signals import build_signals


def _iso(ts):
    if ts is None:
        return None
    try:
        if hasattr(ts, "isoformat"):
            return ts.isoformat()
        return str(ts)
    except Exception:
        return None


def _safe_float(v):
    try:
        if v is None:
            return None
        f = float(v)
        return f if np.isfinite(f) else None
    except Exception:
        return None


def _time_at(df, idx):
    """Serialize either a positional integer or an SMC index label."""
    try:
        if isinstance(idx, (int, np.integer)):
            position = int(idx)
            if position < 0 or position >= len(df):
                return None
            value = df["time"].iloc[position] if "time" in df.columns else df.index[position]
        elif "time" in df.columns:
            position = df.index.get_loc(idx)
            if not isinstance(position, (int, np.integer)):
                return None
            value = df["time"].iloc[int(position)]
        else:
            value = idx
        return _iso(value)
    except Exception:
        return None


def _latest_close(df):
    try:
        return float(df["close"].iloc[-1])
    except Exception:
        return None


def _candle_payload(df: pd.DataFrame, limit: int):
    n = min(limit, len(df))
    slice_ = df.tail(n)
    records = []
    for _, row in slice_.iterrows():
        records.append(
            {
                "time": _iso(row.get("time")),
                "open": _safe_float(row.get("open")),
                "high": _safe_float(row.get("high")),
                "low": _safe_float(row.get("low")),
                "close": _safe_float(row.get("close")),
                "volume": _safe_float(row.get("volume")),
            }
        )
    return records


def _swing_payload(swings: pd.DataFrame, df: pd.DataFrame, limit: int):
    records = []
    if swings is None or swings.empty:
        return records
    vals = swings.dropna(subset=["HighLow"]).tail(limit)
    for idx, row in vals.iterrows():
        records.append(
            {
                "time": _time_at(df, idx),
                "direction": "high" if float(row["HighLow"]) == 1 else "low",
                "level": _safe_float(row["Level"]),
            }
        )
    return records


def _bos_payload(bos: pd.DataFrame, df: pd.DataFrame, limit: int):
    records = []
    if bos is None or bos.empty or "BrokenIndex" not in bos.columns:
        return records
    vals = bos[bos["BOS"].notna() | bos["CHOCH"].notna()].tail(limit)
    for idx, row in vals.iterrows():
        bos_val = _safe_float(row.get("BOS"))
        choch_val = _safe_float(row.get("CHOCH"))
        occurrence = _safe_float(row.get("BrokenIndex"))
        if occurrence is None or occurrence <= 0:
            continue
        event = "BOS" if bos_val is not None else "CHOCH"
        direction = bos_val if bos_val is not None else choch_val
        event_time = _time_at(df, int(occurrence))
        if event_time is None or direction is None:
            continue
        records.append(
            {
                "time": event_time,
                "origin_time": _time_at(df, idx),
                "event": event,
                "direction": "bullish" if direction > 0 else "bearish",
                "level": _safe_float(row.get("Level")),
            }
        )
    return records


def _ob_payload(ob: pd.DataFrame, df: pd.DataFrame, limit: int):
    records = []
    if ob is None or ob.empty:
        return records
    vals = ob.dropna(subset=["OB"]).tail(limit)
    for idx, row in vals.iterrows():
        ob_val = _safe_float(row.get("OB"))
        if ob_val is None or ob_val == 0:
            continue
        top = _safe_float(row.get("Top"))
        bottom = _safe_float(row.get("Bottom"))
        records.append(
            {
                "time": _time_at(df, idx),
                "type": "bullish" if ob_val > 0 else "bearish",
                "top": top,
                "bottom": bottom,
                "ob_volume": _safe_float(row.get("OBVolume")),
                "percentage": _safe_float(row.get("Percentage")),
                "mitigated_index": _safe_float(row.get("MitigatedIndex")),
                "active": _safe_float(row.get("MitigatedIndex")) is None,
            }
        )
    return records


def _fvg_payload(fvg: pd.DataFrame, df: pd.DataFrame, limit: int):
    records = []
    if fvg is None or fvg.empty:
        return records
    vals = fvg.dropna(subset=["FVG"]).tail(limit)
    for idx, row in vals.iterrows():
        fvg_val = _safe_float(row.get("FVG"))
        if fvg_val is None or fvg_val == 0:
            continue
        records.append(
            {
                "time": _time_at(df, idx),
                "direction": "bullish" if fvg_val > 0 else "bearish",
                "top": _safe_float(row.get("Top")),
                "bottom": _safe_float(row.get("Bottom")),
                "mitigated_index": _safe_float(row.get("MitigatedIndex")),
            }
        )
    return records


def _liquidity_payload(liquidity: pd.DataFrame, df: pd.DataFrame, limit: int):
    records = []
    if liquidity is None or liquidity.empty:
        return records
    vals = liquidity.dropna(subset=["Liquidity"]).tail(limit)
    for idx, row in vals.iterrows():
        lvl = _safe_float(row.get("Level"))
        if lvl is None:
            continue
        swept_index = _safe_float(row.get("Swept"))
        swept = bool(swept_index) if swept_index is not None else None
        event_time = _time_at(df, int(swept_index)) if swept_index and swept_index > 0 else None
        if swept and event_time is None:
            continue
        records.append(
            {
                "time": event_time or _time_at(df, idx),
                "origin_time": _time_at(df, idx),
                "direction": "high" if float(row.get("Liquidity", 0)) > 0 else "low",
                "level": lvl,
                "end": _safe_float(row.get("End")),
                "swept": swept,
            }
        )
    return records


def _prev_hl_payload(prev: pd.DataFrame, df: pd.DataFrame, limit: int):
    records = []
    if prev is None or prev.empty:
        return records
    vals = prev.dropna(subset=["PreviousHigh"]).tail(limit)
    for idx, row in vals.iterrows():
        records.append(
            {
                "time": _time_at(df, idx),
                "previous_high": _safe_float(row.get("PreviousHigh")),
                "previous_low": _safe_float(row.get("PreviousLow")),
                "broken_high": bool(_safe_float(row.get("BrokenHigh"))) if _safe_float(row.get("BrokenHigh")) is not None else None,
                "broken_low": bool(_safe_float(row.get("BrokenLow"))) if _safe_float(row.get("BrokenLow")) is not None else None,
            }
        )
    return records


def _previous_high_low_point_in_time(df: pd.DataFrame) -> pd.DataFrame:
    """Prior completed daily range with explicit day-boundary semantics.

    The package's ``periods_before - 2`` lookup selects two days back at an
    exact midnight boundary. Here each candle uses the previous available
    completed daily bar, including at 00:00, and break flags use only the
    current day's expanding range through that candle.
    """
    if df is None or len(df) == 0:
        return pd.DataFrame(columns=["PreviousHigh", "PreviousLow", "BrokenHigh", "BrokenLow"])
    times = pd.to_datetime(df["time"] if "time" in df.columns else df.index, utc=True, errors="coerce")
    if times.isna().any():
        raise ValueError("previous high/low requires valid candle timestamps")
    work = df.copy()
    work.index = pd.DatetimeIndex(times)
    daily = work.resample("1D").agg(
        {"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"}
    ).dropna()
    previous_high = daily["high"].shift(1)
    previous_low = daily["low"].shift(1)
    high_by_day = previous_high.to_dict()
    low_by_day = previous_low.to_dict()

    days = pd.DatetimeIndex(times).floor("D")
    highs = work["high"].astype(float)
    lows = work["low"].astype(float)
    cumulative_high = highs.groupby(days).cummax()
    cumulative_low = lows.groupby(days).cummin()
    out = pd.DataFrame(index=df.index)
    out["PreviousHigh"] = [high_by_day.get(day, np.nan) for day in days]
    out["PreviousLow"] = [low_by_day.get(day, np.nan) for day in days]
    out["BrokenHigh"] = [
        int(pd.notna(previous) and current > previous)
        for current, previous in zip(cumulative_high, out["PreviousHigh"])
    ]
    out["BrokenLow"] = [
        int(pd.notna(previous) and current < previous)
        for current, previous in zip(cumulative_low, out["PreviousLow"])
    ]
    return out


def analyze(
    df: pd.DataFrame,
    swing_length: int = 5,
    limit: int = 50,
    signal_only: bool = False,
    include_strategies: bool = True,
    interval: str | None = None,
    exit_mode: str = "fixed",
):
    """Run the SMC analysis. Returns a serialisable dict.

    ``signal_only`` skips display-only zones during walk-forward backtests;
    it still computes the structure, liquidity, momentum and confluence inputs.
    Fails soft — on any error it returns a minimal payload with ``error``
    and empty lists so the client can degrade gracefully.
    """
    out = {
        "swings": [],
        "bos_choch": [],
        "order_blocks": [],
        "fvgs": [],
        "liquidity_zones": [],
        "previous_high_low": [],
        "waves": [],
        "signals": [],
        "strategy_setups": [],
        "momentum": {"state": "NEUTRAL", "rsi": 50.0, "ema20_slope": "flat", "ema_spread": 0.0},
        "exhaustion": {"exhausted": False, "reason": "not computed"},
        "wave_direction": "NEUTRAL",
        "meta": {"data_rows": len(df), "swing_length": swing_length},
    }
    if df is None or len(df) < 30:
        out["meta"]["error"] = "not enough candles (< 30)"
        return out
    if smc is None:
        out["meta"]["error"] = "smartmoneyconcepts unavailable"
        return out

    try:
        swings = smc.swing_highs_lows(df, swing_length)
        bos = smc.bos_choch(df, swings)
        liquidity = smc.liquidity(df, swings)
        if signal_only:
            ob = fvg = prev = None
        else:
            ob = smc.ob(df, swings)
            fvg = smc.fvg(df)
            prev = _previous_high_low_point_in_time(df)
    except Exception as e:  # noqa: BLE001
        out["meta"]["error"] = f"analysis failure: {e}"
        return out

    out["swings"] = _swing_payload(swings, df, limit)
    out["bos_choch"] = _bos_payload(bos, df, limit)
    out["order_blocks"] = _ob_payload(ob, df, limit)
    out["fvgs"] = _fvg_payload(fvg, df, limit)
    out["liquidity_zones"] = _liquidity_payload(liquidity, df, limit)
    out["previous_high_low"] = _prev_hl_payload(prev, df, limit)

    try:
        out["momentum"] = _waves.momentum_state(df)
        out["wave_direction"] = _waves.wave_direction(swings)
        out["exhaustion"] = _waves.exhaustion_flag(df)
        out["waves"] = [] if signal_only else _waves.swing_wave_records(df, swings)
    except Exception as e:  # noqa: BLE001
        out["meta"]["waves_error"] = str(e)

    try:
        out["signals"] = build_signals(
            df=df,
            swings=swings,
            bos=bos,
            ob=ob,
            fvg=fvg,
            liquidity=liquidity,
            waves=out["waves"],
            exhaustion=out["exhaustion"],
            last_time=_time_at(df, len(df) - 1),
            lookback=20,
        )
    except Exception as e:  # noqa: BLE001
        out["meta"]["signals_error"] = str(e)

    if include_strategies:
        try:
            from lib.strategy_rules import evaluate_strategies

            out["strategy_setups"] = evaluate_strategies(out, df, interval=interval or "1h", exit_mode=exit_mode)
        except Exception as e:  # noqa: BLE001
            out["meta"]["strategy_setups_error"] = str(e)

    out["meta"]["latest_close"] = _latest_close(df)
    out["meta"]["fetched_at"] = datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()
    return out


def candles_to_json(
    df: pd.DataFrame,
    limit: int = 200,
    *,
    symbol: str | None = None,
    source: str | None = None,
    interval: str | None = None,
    provider: str | None = None,
):
    """Serialize OHLCV with explicit identity when supplied by the API boundary."""
    records = _candle_payload(df, limit)
    if symbol is not None or source is not None or interval is not None or provider is not None:
        for record in records:
            if symbol is not None:
                record["symbol"] = symbol
            if source is not None:
                record["source"] = source
            if interval is not None:
                record["interval"] = interval
            if provider is not None:
                record["provider"] = provider
    return records
