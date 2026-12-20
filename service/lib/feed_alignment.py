"""Read-only diagnostics for futures/spot candle alignment.

This module does not fetch credentials or alter either feed. It makes timestamp,
price-basis and volume-unit assumptions explicit. A high volume correlation is
not evidence that CME contracts and OTC tick updates are interchangeable.
"""

from __future__ import annotations

from typing import Any, Iterable

import numpy as np
import pandas as pd


PRICE_COLUMNS = ("open", "high", "low", "close")


def normalize_feed(
    frame: pd.DataFrame,
    *,
    naive_timezone: str | None = None,
    time_column: str = "time",
) -> pd.DataFrame:
    """Return sorted UTC OHLCV rows without guessing a naive timezone.

    ``naive_timezone`` must be supplied for naive timestamps and must come from
    the feed's documented contract.Aware timestamps are converted, not relabeled.
    """

    if frame is None or len(frame) == 0:
        raise ValueError("feed frame is empty")
    out = frame.copy()
    if time_column not in out.columns:
        if isinstance(out.index, pd.DatetimeIndex):
            out = out.reset_index().rename(columns={out.index.name or "index": time_column})
        else:
            raise ValueError(f"missing {time_column} column")
    raw_time = out[time_column]
    parsed = pd.to_datetime(raw_time)
    if getattr(parsed.dt, "tz", None) is None:
        if naive_timezone is None:
            raise ValueError("naive feed timestamps require an explicit documented naive_timezone")
        parsed = parsed.dt.tz_localize(naive_timezone)
    out["time"] = parsed.dt.tz_convert("UTC")
    lower = {str(column).lower(): column for column in out.columns}
    rename = {lower[name]: name for name in (*PRICE_COLUMNS, "volume") if name in lower}
    out = out.rename(columns=rename)
    missing = [column for column in ("time", *PRICE_COLUMNS) if column not in out.columns]
    if missing:
        raise ValueError(f"missing feed columns: {missing}")
    if "volume" not in out.columns:
        out["volume"] = np.nan
    for column in (*PRICE_COLUMNS, "volume"):
        out[column] = pd.to_numeric(out[column], errors="coerce")
    out = out[["time", *PRICE_COLUMNS, "volume"]].dropna(subset=["time", *PRICE_COLUMNS])
    out = out.sort_values("time").drop_duplicates("time", keep="last").reset_index(drop=True)
    return out


def _paired_at_lag(futures: pd.DataFrame, spot: pd.DataFrame, lag_minutes: int) -> pd.DataFrame:
    left = futures.copy()
    right = spot.copy()
    # Positive lag means the spot timestamp is moved later to test a spot feed
    # that is early relative to futures. This is a diagnostic, not a correction.
    right["time"] = right["time"] + pd.Timedelta(minutes=lag_minutes)
    paired = left.merge(right, on="time", how="inner", suffixes=("_futures", "_spot"), validate="one_to_one")
    return paired


def align_feeds(
    futures: pd.DataFrame,
    spot: pd.DataFrame,
    *,
    futures_naive_timezone: str | None = None,
    spot_naive_timezone: str | None = None,
    lag_candidates_minutes: Iterable[int] = (-120, -60, -30, -15, 0, 15, 30, 60, 120),
) -> dict[str, Any]:
    """Measure exact-bar coverage, best diagnostic lag, basis and volume relation."""

    f = normalize_feed(futures, naive_timezone=futures_naive_timezone)
    s = normalize_feed(spot, naive_timezone=spot_naive_timezone)
    candidates = []
    for lag in lag_candidates_minutes:
        paired = _paired_at_lag(f, s, int(lag))
        candidates.append((len(paired), int(lag), paired))
    count, best_lag, paired = max(candidates, key=lambda item: (item[0], -abs(item[1])))
    result: dict[str, Any] = {
        "futures_rows": len(f),
        "spot_rows": len(s),
        "paired_rows_at_best_lag": count,
        "futures_coverage_pct": 100.0 * count / len(f) if len(f) else 0.0,
        "spot_coverage_pct": 100.0 * count / len(s) if len(s) else 0.0,
        "best_diagnostic_lag_minutes": best_lag,
        "lag_candidates": [{"lag_minutes": lag, "paired_rows": n} for n, lag, _ in candidates],
        "timestamp_convention": "inner join on bar-open timestamps after explicit UTC normalization; best lag is diagnostic only",
        "volume_units": "futures contracts versus spot provider-defined/tick volume; not directly comparable",
        "paired": paired,
    }
    if count:
        for column in PRICE_COLUMNS:
            difference = paired[f"{column}_futures"] - paired[f"{column}_spot"]
            result[f"{column}_basis_median"] = float(difference.median())
            result[f"{column}_basis_mae"] = float(difference.abs().mean())
            result[f"{column}_basis_std"] = float(difference.std(ddof=1)) if count > 1 else 0.0
        fv = paired["volume_futures"].astype(float)
        sv = paired["volume_spot"].astype(float)
        valid = fv.notna() & sv.notna() & np.isfinite(fv) & np.isfinite(sv)
        result["volume_pairs"] = int(valid.sum())
        # Rank-then-Pearson is Spearman and avoids an undeclared SciPy
        # dependency in the Vercel Python environment.
        result["volume_spearman"] = float(fv[valid].rank().corr(sv[valid].rank())) if valid.sum() >= 3 and fv[valid].nunique() > 1 and sv[valid].nunique() > 1 else None
        result["median_absolute_close_basis"] = float((paired["close_futures"] - paired["close_spot"]).abs().median())
    else:
        result["volume_spearman"] = None
        result["median_absolute_close_basis"] = None
    return result


def trailing_basis(
    paired: pd.DataFrame,
    asof: str | pd.Timestamp,
    *,
    lookback: int = 20,
) -> float | None:
    """Median futures-minus-spot close basis using only pairs known at ``asof``."""

    if lookback < 1:
        raise ValueError("lookback must be >= 1")
    timestamp = pd.Timestamp(asof)
    if timestamp.tzinfo is None:
        timestamp = timestamp.tz_localize("UTC")
    else:
        timestamp = timestamp.tz_convert("UTC")
    times = pd.DatetimeIndex(paired["time"])
    if times.tz is None:
        times = times.tz_localize("UTC")
    else:
        times = times.tz_convert("UTC")
    eligible = paired.loc[times <= timestamp].tail(lookback)
    if eligible.empty:
        return None
    values = eligible["close_futures"] - eligible["close_spot"]
    return float(values.median()) if values.notna().any() else None


def translate_futures_levels(levels: dict[str, float], futures_minus_spot_basis: float) -> dict[str, float]:
    """Translate price levels under a constant-basis assumption.

    Entry must still be the actual next spot open in execution. If basis changes
    between signal, entry and exit, this translation does not preserve R or P&L.
    """

    return {name: float(value) - float(futures_minus_spot_basis) for name, value in levels.items()}
