"""Closed-only 5m XAU/USD spot bar selection for the separate Module 2 engine.

Read-only and independent of ``INTERVAL_SECONDS`` so the operational SMC
scanner, Strategy Lab and PO3 1h/4h contracts are unchanged. Bars opening at
``t`` close at ``t + 300`` seconds and are eligible only when ``t + 300 <= now``.
"""

from __future__ import annotations

import datetime

import numpy as np
import pandas as pd

M2_INTERVAL = "5m"
M2_INTERVAL_SECONDS = 300
M2_MIN_BARS = 50
M2_MIN_OUTPUTSIZE = 600
M2_MAX_OUTPUTSIZE = 5000
M2_DEFAULT_OUTPUTSIZE = 5000


def _iso(ts):
    return ts.isoformat() if hasattr(ts, "isoformat") else str(ts)


def select_closed_5m_bars(df, now=None):
    """Return ``(clean_df, quality_report)`` with closed, aligned, unique 5m bars."""
    cutoff = pd.Timestamp(now) if now is not None else pd.Timestamp.now(tz="UTC")
    cutoff = cutoff.tz_localize("UTC") if cutoff.tzinfo is None else cutoff.tz_convert("UTC")
    report = {
        "candle_interval_seconds": M2_INTERVAL_SECONDS,
        "validated_at": _iso(cutoff),
        "input_rows": int(len(df)) if df is not None else 0,
        "invalid_candle_times": 0,
        "invalid_ohlc_rows": 0,
        "unaligned_candle_times": 0,
        "duplicate_candle_times": 0,
        "excluded_future_candles": 0,
        "excluded_incomplete_candles": 0,
        "excluded_rows": 0,
        "latest_excluded_candle": None,
        "gap_count": 0,
    }
    if df is None or len(df) == 0:
        return df if df is not None else pd.DataFrame(columns=["time", "open", "high", "low", "close"]), report
    if "time" not in df.columns:
        report["invalid_candle_times"] = int(len(df))
        report["excluded_rows"] = int(len(df))
        return df.iloc[0:0].copy(), report

    work = df.copy()
    work["time"] = pd.to_datetime(work["time"], utc=True, errors="coerce")
    valid_time = work["time"].notna()
    report["invalid_candle_times"] = int((~valid_time).sum())

    future = valid_time & (work["time"] > cutoff)
    interval_delta = pd.Timedelta(seconds=M2_INTERVAL_SECONDS)
    incomplete = valid_time & ~future & (work["time"] + interval_delta > cutoff)
    report["excluded_future_candles"] = int(future.sum())
    report["excluded_incomplete_candles"] = int(incomplete.sum())

    candidate = work.loc[valid_time & ~future & ~incomplete].copy()
    epoch_seconds = candidate["time"].map(lambda value: int(value.timestamp())).astype("int64")
    aligned = (epoch_seconds % M2_INTERVAL_SECONDS) == 0
    report["unaligned_candle_times"] = int((~aligned).sum())
    candidate = candidate.loc[aligned].copy()

    for name in ("open", "high", "low", "close"):
        candidate[name] = pd.to_numeric(candidate[name], errors="coerce")
    values = candidate[["open", "high", "low", "close"]].to_numpy(dtype=float)
    with np.errstate(invalid="ignore"):
        finite = np.isfinite(values).all(axis=1)
        positive = (values > 0).all(axis=1)
        o, h, low, c = values[:, 0], values[:, 1], values[:, 2], values[:, 3]
        coherent = (h >= low) & (h >= o) & (h >= c) & (low <= o) & (low <= c)
    valid_ohlc = finite & positive & coherent
    report["invalid_ohlc_rows"] = int((~valid_ohlc).sum())
    candidate = candidate.loc[valid_ohlc].copy()

    candidate = candidate.sort_values("time", kind="stable")
    duplicated = candidate.duplicated(subset=["time"], keep="last")
    report["duplicate_candle_times"] = int(duplicated.sum())
    clean = candidate.loc[~duplicated].sort_values("time").reset_index(drop=True)

    excluded_times = work.loc[future | incomplete, "time"]
    report["latest_excluded_candle"] = _iso(excluded_times.max()) if len(excluded_times) else None
    report["excluded_rows"] = int(len(work) - len(clean))
    if len(clean) > 1:
        diffs = clean["time"].diff().iloc[1:].dropna().dt.total_seconds().to_numpy()
        report["gap_count"] = int((diffs != M2_INTERVAL_SECONDS).sum())
    return clean[["time", "open", "high", "low", "close"]], report


def bars_to_records(df) -> list[dict]:
    """Compact plain JSON records with integer Unix open timestamps."""
    records = []
    for row in df.itertuples(index=False):
        ts = row.time
        epoch = int(ts.timestamp()) if hasattr(ts, "timestamp") else int(ts)
        records.append({
            "time": epoch,
            "open": float(row.open),
            "high": float(row.high),
            "low": float(row.low),
            "close": float(row.close),
        })
    return records


def has_hard_quality_failure(report: dict) -> bool:
    """Corrupted rows are rejected whole rather than silently dropped."""
    return any(
        int(report.get(key, 0)) > 0
        for key in ("invalid_candle_times", "invalid_ohlc_rows", "unaligned_candle_times", "duplicate_candle_times")
    )


def utc_iso(now: datetime.datetime) -> str:
    utc = now.astimezone(datetime.timezone.utc)
    return utc.replace(microsecond=0).isoformat().replace("+00:00", "Z")
