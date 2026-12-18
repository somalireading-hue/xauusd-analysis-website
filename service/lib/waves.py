"""Market Waves analytics.

Pure-pandas EMA/RSI (Wilder) plus wave-swing summaries. No heavy external
indicator packages — the Vercel function stays small and fast.

The returned records are honest summaries of momentum state, not predictions.
"""

import numpy as np
import pandas as pd


def rsi(close: pd.Series, period: int = 14) -> pd.Series:
    """Wilder's RSI on the close series."""
    delta = close.diff()
    gain = delta.clip(lower=0).ewm(alpha=1 / period, adjust=False).mean()
    loss = (-delta.clip(upper=0)).ewm(alpha=1 / period, adjust=False).mean()
    rs = gain / loss.replace(0, np.nan)
    rsi_vals = 100 - (100 / (1 + rs))
    return rsi_vals.fillna(50).clip(0, 100)


def ema(series: pd.Series, period: int) -> pd.Series:
    return series.ewm(span=period, adjust=False).mean()


def momentum_state(df: pd.DataFrame):
    """Return the latest momentum snapshot for the dashboard."""
    if len(df) < 2:
        return {"state": "NEUTRAL", "rsi": 50.0, "ema20_slope": "flat", "ema_spread": 0.0}
    close = df["close"].astype(float)
    rsi_vals = rsi(close, 14)
    e20 = ema(close, 20)
    e50 = ema(close, 50)
    last_rsi = float(rsi_vals.iloc[-1])
    slope = float(e20.iloc[-1] - e20.iloc[-4]) if len(e20) >= 4 else 0.0
    spread = float(e20.iloc[-1] - e50.iloc[-1]) if len(e50) >= 1 else 0.0
    if last_rsi >= 70:
        state = "OVERBOUGHT"
    elif last_rsi <= 30:
        state = "OVERSOLD"
    elif last_rsi >= 55 and slope > 0:
        state = "BULLISH"
    elif last_rsi <= 45 and slope < 0:
        state = "BEARISH"
    else:
        state = "NEUTRAL"
    return {
        "state": state,
        "rsi": round(last_rsi, 2),
        "ema20_slope": "up" if slope > 0 else ("down" if slope < 0 else "flat"),
        "ema_spread": round(spread, 4),
    }


def wave_direction(swing_df: pd.DataFrame):
    """Direction from the most recent two opposite-type swings."""
    if swing_df is None or swing_df.empty:
        return "NEUTRAL"
    swings = swing_df.dropna(subset=["HighLow"])
    if len(swings) < 2:
        return "NEUTRAL"
    last = swings.iloc[-1]
    prev = swings.iloc[-2]
    if last["HighLow"] == 1:  # last swing is a high
        return "BULL" if last["Level"] > prev["Level"] else "BEAR"
    if last["HighLow"] == -1:  # last swing is a low
        return "BEAR" if last["Level"] < prev["Level"] else "BULL"
    return "NEUTRAL"


def swing_wave_records(df: pd.DataFrame, swing_df: pd.DataFrame):
    """Build wave-swing records for each swing in the series.

    Each record: time, direction ('up'/'down'), rsi, price, exhaustion.
    """
    if df is None or len(df) < 20 or swing_df is None or swing_df.empty:
        return []
    swings = swing_df.dropna(subset=["HighLow"])
    if swings.empty:
        return []
    rsi_vals = rsi(df["close"].astype(float), 14)

    records = []
    for idx, row in swings.iterrows():
        # idx is the row index of the swing's candle in the full ohlc frame.
        try:
            t = df["time"].iloc[int(idx)] if "time" in df.columns else df.index[int(idx)]
            time_val = t.isoformat() if hasattr(t, "isoformat") else str(t)
        except Exception:
            time_val = None
        try:
            rsi_val = float(rsi_vals.iloc[int(idx)])
        except Exception:
            rsi_val = None
        price = float(row["Level"])
        direction = "up" if row["HighLow"] == 1 else "down"
        records.append(
            {
                "time": time_val,
                "direction": direction,
                "price": round(price, 4),
                "rsi": round(rsi_val, 2) if rsi_val is not None else None,
                "exhaustion": False,
            }
        )
    return records


def exhaustion_flag(df: pd.DataFrame):
    """Momentum exhaustion near the latest candle.

    Heuristic: if price moved more than the RSI did over the last 10 bars
    (price extended while momentum fades), flag exhaustion.
    """
    if df is None or len(df) < 20:
        return {"exhausted": False, "reason": "not enough data"}
    close = df["close"].astype(float)
    rsi_vals = rsi(close, 14)
    lookback = min(10, len(close) - 1)
    price_change = float(close.iloc[-1] - close.iloc[-1 - lookback])
    rsi_change = float(rsi_vals.iloc[-1] - rsi_vals.iloc[-1 - lookback])
    trend_up = price_change > 0
    divergence = (trend_up and rsi_change < 0.5) or (not trend_up and rsi_change > -0.5)
    exhausted = bool(divergence and abs(price_change) > 0.5)
    return {
        "exhausted": exhausted,
        "price_change": round(price_change, 4),
        "rsi_change": round(rsi_change, 2),
        "trend": "up" if trend_up else "down",
        "reason": "price/RSI divergence vs trend" if divergence else "momentum intact",
    }
