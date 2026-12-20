"""Data feeds and point-in-time candle validation for the XAU/USD service.

Default feed: yfinance futures candles (GC=F). Optional spot candles are available
from Twelve Data. Candle timestamps are interval **opening** times; analysis and
paper execution use only candles whose full interval has elapsed.
"""

from __future__ import annotations

import datetime
import os
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

SPOT_SYMBOL = "XAU/USD"
SPOT_SOURCE = "spot"
UTC = datetime.timezone.utc

INTERVAL_SECONDS = {"1h": 3_600, "4h": 14_400, "1d": 86_400, "1wk": 604_800}


def _iso(ts):
    if ts is None or pd.isna(ts):
        return None
    return ts.isoformat() if hasattr(ts, "isoformat") else str(ts)


def _stamp():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


def _flatten_columns(df: pd.DataFrame) -> pd.DataFrame:
    """Flatten single-symbol yfinance MultiIndex columns without losing OHLC names."""
    if not isinstance(df.columns, pd.MultiIndex):
        return df
    known = {"datetime", "date", "open", "high", "low", "close", "volume", "adj close"}
    names = []
    for column in df.columns:
        parts = [str(part) for part in column if part is not None and str(part)]
        match = next((part for part in parts if part.lower() in known), None)
        names.append(match or (parts[0] if parts else str(column)))
    out = df.copy()
    out.columns = names
    return out


def _frame_from_yf(df):
    if df is None or len(df) == 0:
        return None
    try:
        out = _flatten_columns(df.reset_index())
        if "Datetime" in out.columns:
            out = out.rename(columns={"Datetime": "time"})
        elif "Date" in out.columns:
            out = out.rename(columns={"Date": "time"})
        elif "datetime" in out.columns:
            out = out.rename(columns={"datetime": "time"})
        elif "date" in out.columns:
            out = out.rename(columns={"date": "time"})
        columns = {str(column).lower(): column for column in out.columns}
        rename = {columns[name]: name for name in ("open", "high", "low", "close", "volume") if name in columns}
        out = out.rename(columns=rename)
        if "time" not in out.columns:
            return None
        out["time"] = pd.to_datetime(out["time"], utc=True, errors="coerce")
        for name in ("open", "high", "low", "close", "volume"):
            if name not in out.columns:
                if name == "volume":
                    out[name] = 0.0
                else:
                    return None
            out[name] = pd.to_numeric(out[name], errors="coerce")
        out = out[["time", "open", "high", "low", "close", "volume"]]
        out["volume"] = out["volume"].fillna(0.0)
        out = out.dropna(subset=["time", "open", "high", "low", "close"])
        return out.sort_values("time").reset_index(drop=True)
    except Exception as exc:  # noqa: BLE001 - feed boundary fails soft
        print(f"[feeds] candle normalization failed: {exc}")
        return None


def frame_from_records(records):
    """Build a clean OHLCV frame from cached dashboard/Supabase records."""
    if not records:
        return None
    return _frame_from_yf(pd.DataFrame(records))


def _empty_quality(cutoff) -> dict:
    return {
        "excluded_future_candles": 0,
        "excluded_incomplete_candles": 0,
        "excluded_unclosed_candles": 0,
        "invalid_candle_times": 0,
        "invalid_ohlc_rows": 0,
        "duplicate_candle_times": 0,
        "excluded_rows": 0,
        "latest_excluded_candle": None,
        "validated_at": cutoff.isoformat(),
        "timestamp_convention": "candle open; only fully elapsed intervals are analyzed",
        "candle_interval_seconds": 0,
    }


def select_closed_candles(df, interval="1h", now=None):
    """Return ``(closed_valid_frame, quality_report)`` without lookahead.

    A bar opening at 13:00 on the 1h feed becomes eligible at 14:00, not at
    13:00. Future, forming, malformed and duplicate rows are counted separately
    and excluded. Duplicate closed timestamps keep the last valid occurrence;
    API callers can reject the report rather than silently accepting it.
    """
    if interval not in INTERVAL_SECONDS:
        raise ValueError(f"unsupported candle interval: {interval}")
    cutoff = pd.Timestamp(now) if now is not None else pd.Timestamp(datetime.datetime.now(datetime.timezone.utc))
    cutoff = cutoff.tz_localize("UTC") if cutoff.tzinfo is None else cutoff.tz_convert("UTC")
    report = _empty_quality(cutoff)
    report["candle_interval_seconds"] = INTERVAL_SECONDS[interval]
    if df is None or len(df) == 0:
        return df, report

    work = df.copy()
    if "time" not in work.columns:
        if isinstance(work.index, pd.DatetimeIndex):
            work["time"] = work.index
        else:
            report["invalid_candle_times"] = int(len(work))
            report["excluded_rows"] = int(len(work))
            return work.iloc[0:0].copy().reset_index(drop=True), report

    work["time"] = pd.to_datetime(work["time"], utc=True, errors="coerce")
    valid_time = work["time"].notna()
    report["invalid_candle_times"] = int((~valid_time).sum())
    future = valid_time & (work["time"] > cutoff)
    interval_delta = pd.Timedelta(seconds=INTERVAL_SECONDS[interval])
    incomplete = valid_time & ~future & (work["time"] + interval_delta > cutoff)
    candidate_mask = valid_time & ~future & ~incomplete
    report["excluded_future_candles"] = int(future.sum())
    report["excluded_incomplete_candles"] = int(incomplete.sum())

    candidate = work.loc[candidate_mask].copy()
    for name in ("open", "high", "low", "close"):
        candidate[name] = pd.to_numeric(candidate[name], errors="coerce")
    values = candidate[["open", "high", "low", "close"]].to_numpy(dtype=float)
    finite = pd.notna(values).all(axis=1)
    with np.errstate(invalid="ignore"):
        finite &= np.isfinite(values).all(axis=1)
        positive = (values > 0).all(axis=1)
        open_, high, low, close = values[:, 0], values[:, 1], values[:, 2], values[:, 3]
        coherent = (high >= low) & (high >= open_) & (high >= close) & (low <= open_) & (low <= close)
    valid_ohlc = finite & positive & coherent
    report["invalid_ohlc_rows"] = int((~valid_ohlc).sum())
    candidate = candidate.loc[valid_ohlc].copy()
    if "volume" in candidate.columns:
        candidate["volume"] = pd.to_numeric(candidate["volume"], errors="coerce").fillna(0.0)
    else:
        candidate["volume"] = 0.0

    candidate = candidate.sort_values("time", kind="stable")
    duplicated = candidate.duplicated(subset=["time"], keep="last")
    report["duplicate_candle_times"] = int(duplicated.sum())
    clean = candidate.loc[~duplicated].sort_values("time").reset_index(drop=True)
    excluded_times = work.loc[future | incomplete, "time"]
    report["latest_excluded_candle"] = _iso(excluded_times.max()) if len(excluded_times) else None
    report["excluded_unclosed_candles"] = report["excluded_future_candles"] + report["excluded_incomplete_candles"]
    report["excluded_rows"] = int(len(work) - len(clean))
    return clean, report


def drop_future_candles(df, now=None, interval="1h"):
    """Backward-compatible name for the closed-candle validator."""
    return select_closed_candles(df, interval=interval, now=now)


def fetch_futures_candles(symbol="GC=F", interval="1h", period="1mo"):
    """Fetch COMEX Gold futures candles via yfinance. Returns None on failure."""
    try:
        import yfinance as yf

        df = yf.download(
            symbol,
            interval=interval,
            period=period,
            auto_adjust=True,
            progress=False,
            timeout=30,
        )
        return _frame_from_yf(df)
    except Exception as exc:  # noqa: BLE001 - network boundary; caller degrades gracefully
        print(f"[feeds] yfinance fetch failed: {exc}")
        return None


def parse_provider_timestamp(value, timezone_name, now=None):
    """Return an aware UTC candle-open timestamp without guessing naive zones."""
    raw = str(value or "").strip()
    if not raw:
        raise ValueError("provider candle has an empty datetime")
    timestamp = datetime.datetime.fromisoformat(raw.replace("Z", "+00:00"))
    if timestamp.tzinfo is None:
        if not timezone_name:
            raise ValueError(f"naive provider datetime {raw!r} has no explicit timezone")
        zone = UTC if timezone_name == "UTC" else ZoneInfo(timezone_name)
        timestamp = timestamp.replace(tzinfo=zone)
    timestamp = timestamp.astimezone(UTC)
    current = now or datetime.datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    current = current.astimezone(UTC)
    if timestamp > current:
        raise ValueError(f"provider candle opens in the future: {timestamp.isoformat()} > {current.isoformat()}")
    return timestamp


def spot_frame_time_error(frame, now=None):
    """Reject naive or future spot candle opens before analysis/persistence."""
    if frame is None or "time" not in frame.columns or frame["time"].empty:
        return "spot candle timestamps are missing"
    current = now or datetime.datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    for value in frame["time"]:
        if not isinstance(value, (datetime.datetime, pd.Timestamp)) or value.tzinfo is None:
            return f"spot candle timestamp is naive: {value!r}; no analysis returned"
        timestamp = value.to_pydatetime() if isinstance(value, pd.Timestamp) else value
        if timestamp.astimezone(UTC) > current.astimezone(UTC):
            return f"spot candle opens in the future: {timestamp.isoformat()}; no analysis returned"
    return None


def fetch_spot_candles(symbol=SPOT_SYMBOL, interval="1h", period="1mo"):
    """Fetch verified spot XAU/USD candles from Twelve Data.

    The provider symbol, explicit timezone, aware timestamps, and future opens
    are checked before a frame is returned. No futures substitution occurs here.
    """
    if str(symbol).upper() != SPOT_SYMBOL:
        raise ValueError("the spot feed only supports XAU/USD")
    api_key = os.getenv("TWELVE_DATA_API_KEY")
    if not api_key:
        return None
    try:
        import requests

        interval_value = {
            "1h": "1h", "4h": "4h", "1d": "1day", "1wk": "1week",
        }.get(interval, "1h")
        intraday = interval in {"1h", "4h"}
        response = requests.get(
            "https://api.twelvedata.com/time_series",
            params={
                "symbol": SPOT_SYMBOL,
                "interval": interval_value,
                "outputsize": 5000,
                "apikey": api_key,
                **({"timezone": "UTC"} if intraday else {}),
            },
            timeout=30,
        )
        response.raise_for_status()
        payload = response.json()
        meta = payload.get("meta") or {}
        returned_symbol = str(meta.get("symbol") or payload.get("symbol") or "").upper()
        if returned_symbol != SPOT_SYMBOL:
            print(f"[feeds] rejected non-spot Twelve Data response: {returned_symbol or 'missing symbol'}")
            return None
        values = payload.get("values")
        if not values:
            return None
        rows = []
        fetched_at = datetime.datetime.now(UTC)
        output_timezone = "UTC" if intraday else str(meta.get("exchange_timezone") or "")
        for item in values:
            rows.append({
                "time": parse_provider_timestamp(item["datetime"], output_timezone, now=fetched_at),
                "open": float(item["open"]),
                "high": float(item["high"]),
                "low": float(item["low"]),
                "close": float(item["close"]),
                "volume": float(item.get("volume", 0) or 0),
            })
        if not rows:
            return None
        out = pd.DataFrame(rows).sort_values("time").reset_index(drop=True)
        out.attrs["symbol"] = SPOT_SYMBOL
        out.attrs["source"] = SPOT_SOURCE
        out.attrs["provider"] = "twelvedata"
        return out
    except Exception as exc:  # noqa: BLE001 - network boundary fails soft
        print(f"[feeds] twelvedata spot fetch failed: {exc}")
        return None


def fetch_candles(symbol, interval="1h", period="1mo"):
    return fetch_futures_candles(symbol=symbol, interval=interval, period=period)


def fetch_dual_feed(symbol="GC=F", spot_symbol="XAU/USD", interval="1h", period="1mo"):
    """Fetch futures + optional spot candles. Returns a dict, never raises."""
    futures = fetch_futures_candles(symbol=symbol, interval=interval, period=period)
    try:
        spot = fetch_spot_candles(symbol=spot_symbol, interval=interval, period=period)
    except Exception:
        spot = None
    return {
        "futures": futures,
        "spot": spot,
        "source": "yfinance+twelvedata" if spot is not None else "yfinance",
        "fetched_at": _stamp(),
    }
