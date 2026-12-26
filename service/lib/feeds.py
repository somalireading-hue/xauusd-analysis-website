"""Provider feeds and point-in-time OHLCV validation for XAU/USD analysis.

Futures (GC=F) and spot (XAU/USD) are independent identities. Live spot candles
come only from Twelve Data; futures candles come only from yfinance. Current
quote functions never substitute a historical close for an unavailable price.
"""

from __future__ import annotations

import datetime
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor
from contextvars import ContextVar
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd

SPOT_SYMBOL = "XAU/USD"
SPOT_SOURCE = "spot"
FUTURES_SYMBOL = "GC=F"
FUTURES_SOURCE = "futures"
UTC = datetime.timezone.utc
PROVIDER_CLOCK_SKEW = datetime.timedelta(minutes=5)

INTERVAL_SECONDS = {"1h": 3_600, "4h": 14_400, "1d": 86_400, "1wk": 604_800}

# Read-only spot intraday intervals for the separate Module 2 NY-midnight engine.
# Kept OUT of INTERVAL_SECONDS on purpose so POST /api/analyze, INTERVAL_SECONDS
# consumers, and Strategy Lab scans keep their exact supported interval set.
M2_SPOT_INTERVALS = {
    "5m": (300, "5min"),
    "15m": (900, "15min"),
    "30m": (1800, "30min"),
}

def _iso(ts):
    if hasattr(ts, "isoformat"):
        return ts.isoformat()
    return str(ts)


def _stamp():
    return datetime.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"


def _utc_now():
    """Injectable clock for provider timestamp validation tests."""
    return pd.Timestamp.now(tz="UTC")


def _validated_frame(out):
    """Reject future bar opens; Twelve Data timestamps identify bar opening."""
    if out is None or out.empty:
        return out
    latest_open = out["time"].iloc[-1]
    now = _utc_now()
    # Allow five minutes for clock skew, but never persist a future-opened bar.
    if latest_open > now + pd.Timedelta(minutes=5):
        raise ValueError(
            f"provider returned future bar-open {latest_open.isoformat()}; now is {now.isoformat()}"
        )
    return out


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
    """Normalize yfinance's single- and multi-level OHLCV layouts.

    Recent yfinance versions return title-case columns and often a MultiIndex
    even for one ticker. Normalize names before selecting columns; otherwise a
    valid response can be mistaken for an unavailable feed.
    """
    if df is None or len(df) == 0:
        return None
    df = _flatten_columns(df).reset_index()
    names = []
    for column in df.columns:
        name = str(column).strip().lower()
        names.append("time" if name in {"datetime", "date"} else name)
    df.columns = names
    if df.columns.duplicated().any():
        raise ValueError("yfinance response contains ambiguous OHLCV columns")
    required = ["time", "open", "high", "low", "close"]
    missing = [name for name in required if name not in df.columns]
    if missing:
        raise ValueError(f"yfinance response is missing columns: {', '.join(missing)}")
    keep = required + (["volume"] if "volume" in df.columns else [])
    out = df[keep].copy()
    out["time"] = pd.to_datetime(out["time"], utc=True)
    out = out.dropna(subset=required)
    if "volume" not in out.columns:
        out["volume"] = 0.0
    return out.sort_values("time").reset_index(drop=True)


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


def parse_provider_timestamp(value, timezone_name, now=None, future_tolerance=datetime.timedelta(0)):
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
    if timestamp > current + future_tolerance:
        raise ValueError(f"provider candle opens in the future: {timestamp.isoformat()} > {current.isoformat()}")
    return timestamp


def _frame_time_error(frame, now=None, future_tolerance=PROVIDER_CLOCK_SKEW, label="candle"):
    """Reject naive or future bar opens before analysis or persistence."""
    if frame is None or "time" not in frame.columns or frame["time"].empty:
        return f"{label} timestamps are missing"
    current = now or datetime.datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    for value in frame["time"]:
        if not isinstance(value, (datetime.datetime, pd.Timestamp)) or value.tzinfo is None:
            return f"{label} timestamp is naive: {value!r}; no analysis returned"
        timestamp = value.to_pydatetime() if isinstance(value, pd.Timestamp) else value
        if timestamp.astimezone(UTC) > current.astimezone(UTC) + future_tolerance:
            return f"{label} opens in the future: {timestamp.isoformat()}; no analysis returned"
    return None


def spot_frame_time_error(frame, now=None, future_tolerance=PROVIDER_CLOCK_SKEW):
    """Reject naive or future spot candle opens before analysis/persistence."""
    return _frame_time_error(frame, now, future_tolerance, "spot candle")


def futures_frame_time_error(frame, now=None, future_tolerance=PROVIDER_CLOCK_SKEW):
    """Reject naive or future futures candle opens before analysis/persistence."""
    return _frame_time_error(frame, now, future_tolerance, "futures candle")


def fetch_futures_candles(symbol="GC=F", interval="1h", period="1mo"):
    """Fetch COMEX Gold futures candles via yfinance. Returns None on failure."""
    if symbol != FUTURES_SYMBOL:
        return None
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
        out = _validated_frame(_frame_from_yf(df))
        if out is not None:
            out.attrs.update(symbol=FUTURES_SYMBOL, source=FUTURES_SOURCE, provider="yfinance")
        return out
    except Exception as exc:  # noqa: BLE001 - network boundary; caller degrades gracefully
        print(f"[feeds] yfinance fetch failed: {exc}")
        return None


class _TwelveDataRateLimitError(Exception):
    """Marker for provider API-credit exhaustion; never carries URLs or keys."""


_SPOT_CANDLE_LAST_ERROR = ContextVar("twelve_data_spot_candle_last_error", default=None)


def _is_rate_limit_payload(payload):
    if not isinstance(payload, dict):
        return False
    if payload.get("status") != "error":
        return False
    message = str(payload.get("message") or "").lower()
    return payload.get("code") == 429 or (
        "credit" in message or "rate limit" in message or "too many" in message
    )


def _safe_twelve_data_error(exc, fallback):
    """Return a short public reason without ever echoing URLs or the API key.

    ``requests`` exception strings include the full request URL (which contains
    ``apikey=...``), so only HTTP status codes, known marker classes, and fixed
    strings may reach API responses or application logs.
    """
    if isinstance(exc, _TwelveDataRateLimitError):
        return "Twelve Data rate limit reached — retry after this minute resets"
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    if status == 429:
        return "Twelve Data rate limit reached — retry after this minute resets"
    if isinstance(status, int) and not isinstance(status, bool) and 400 <= status <= 599:
        return f"Twelve Data provider HTTP {status}"
    if "Timeout" in type(exc).__name__:
        return "Twelve Data request timed out"
    return fallback


def fetch_spot_candles(
    symbol=SPOT_SYMBOL, interval="1h", period="1mo", outputsize=5000, require_interval=False,
):
    """Fetch verified spot XAU/USD candles from Twelve Data.

    A missing/mismatched provider symbol, naive timestamp without a known zone,
    or future-opened bar invalidates the whole batch. No futures substitution
    occurs in this function.
    """
    if str(symbol).upper() != SPOT_SYMBOL:
        raise ValueError("the spot feed only supports XAU/USD")
    if (isinstance(outputsize, bool) or not isinstance(outputsize, int)
            or not 1 <= outputsize <= 5000):
        raise ValueError("outputsize must be an integer between 1 and 5000")
    api_key = os.getenv("TWELVE_DATA_API_KEY")
    if not api_key:
        _SPOT_CANDLE_LAST_ERROR.set("Twelve Data API key is not configured")
        return None
    _SPOT_CANDLE_LAST_ERROR.set(None)
    try:
        import requests

        interval_value = {
            "1h": "1h", "4h": "4h", "1d": "1day", "1wk": "1week",
        }.get(interval)
        if interval_value is None and interval in M2_SPOT_INTERVALS:
            interval_value = M2_SPOT_INTERVALS[interval][1]
        if interval_value is None:
            _SPOT_CANDLE_LAST_ERROR.set("Unsupported spot candle interval")
            return None
        intraday = interval in {"1h", "4h"} or interval in M2_SPOT_INTERVALS
        params = {
            "symbol": SPOT_SYMBOL,
            "interval": interval_value,
            "outputsize": outputsize,
            "apikey": api_key,
            "order": "asc",
            **({"timezone": "UTC"} if intraday else {}),
        }
        response = requests.get(
            "https://api.twelvedata.com/time_series",
            params=params,
            timeout=30,
        )
        response.raise_for_status()
        payload = response.json()
        if _is_rate_limit_payload(payload):
            raise _TwelveDataRateLimitError()
        meta = payload.get("meta") or {}
        returned_symbol = str(meta.get("symbol") or payload.get("symbol") or "").upper()
        if returned_symbol != SPOT_SYMBOL:
            _SPOT_CANDLE_LAST_ERROR.set("Provider symbol mismatch (spot feed requires XAU/USD)")
            print(f"[feeds] rejected non-spot Twelve Data response: {returned_symbol or 'missing symbol'}")
            return None
        if require_interval:
            returned_interval = str(meta.get("interval") or payload.get("interval") or "").lower()
            allowed_labels = {str(interval).lower(), str(interval_value).lower()}
            if returned_interval not in allowed_labels:
                _SPOT_CANDLE_LAST_ERROR.set("Provider interval mismatch in spot history")
                print("[feeds] rejected Twelve Data response with mismatched interval")
                return None
        values = payload.get("values")
        if not values:
            _SPOT_CANDLE_LAST_ERROR.set("Twelve Data returned no spot candles")
            return None
        rows = []
        current = _utc_now()
        fetched_at = current.to_pydatetime() if isinstance(current, pd.Timestamp) else current
        output_timezone = "UTC" if intraday else str(meta.get("exchange_timezone") or "")
        for item in values:
            rows.append({
                "time": parse_provider_timestamp(
                    item["datetime"], output_timezone, now=fetched_at,
                    future_tolerance=PROVIDER_CLOCK_SKEW,
                ),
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
        reason = _safe_twelve_data_error(exc, "Twelve Data spot candles unavailable")
        _SPOT_CANDLE_LAST_ERROR.set(reason)
        print(f"[feeds] twelvedata spot fetch failed: {type(exc).__name__} ({reason})")
        return None


def _live_candle_clock(now=None):
    """Return an aware UTC clock for forming-candle validation."""
    current = now or _utc_now()
    if isinstance(current, pd.Timestamp):
        current = current.to_pydatetime()
    if not isinstance(current, datetime.datetime):
        raise ValueError("live candle clock must be a datetime")
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    return current.astimezone(UTC)


def _live_candle_error(symbol, interval, error, fetched_at=None):
    """Return an honest empty live-candle response without another feed fallback."""
    return {
        "ok": False,
        "symbol": symbol,
        "interval": interval,
        "source": "spot",
        "provider": "twelvedata",
        "fetchedAt": fetched_at or _stamp(),
        "candle": None,
        "error": error,
    }


def fetch_spot_live_candle(symbol=SPOT_SYMBOL, interval="1h", now=None):
    """Return only the latest provider-supplied, still-forming XAU/USD candle.

    The analysis feed deliberately filters forming candles. This separate
    read-only path keeps that boundary intact while allowing the dashboard to
    display an explicitly unfinished candle. A closed latest candle is not
    relabeled as live, and an older forming candle is never substituted.
    """
    if symbol != SPOT_SYMBOL:
        raise ValueError("live candles only support XAU/USD spot")
    if interval not in {"1h", "4h"}:
        raise ValueError("live candles support only 1h and 4h intervals")
    api_key = os.getenv("TWELVE_DATA_API_KEY")
    fetched_at = _stamp()
    if not api_key:
        return _live_candle_error(symbol, interval, "Twelve Data API key is not configured", fetched_at)

    current = _live_candle_clock(now)

    try:
        import requests

        response = requests.get(
            "https://api.twelvedata.com/time_series",
            params={
                "symbol": SPOT_SYMBOL,
                "interval": interval,
                "outputsize": 5,
                "apikey": api_key,
                "order": "DESC",
                "timezone": "UTC",
            },
            timeout=12,
        )
        fetched_at = _stamp()
        # A slow response can cross a candle boundary. Validate against the
        # response-time clock unless a test supplied an explicit clock.
        if now is None:
            current = _live_candle_clock()
        response.raise_for_status()
        payload = response.json()
        if _is_rate_limit_payload(payload):
            raise _TwelveDataRateLimitError()
        if payload.get("status") != "ok":
            raise ValueError("provider returned an error")
        meta = payload.get("meta") or {}
        returned_symbol = str(meta.get("symbol") or payload.get("symbol") or "").upper()
        if returned_symbol != SPOT_SYMBOL:
            raise ValueError("provider symbol mismatch")
        returned_interval = str(meta.get("interval") or payload.get("interval") or "").lower()
        if returned_interval != interval:
            raise ValueError("provider interval mismatch")
        values = payload.get("values")
        if not isinstance(values, list) or not values:
            raise ValueError("provider returned no candle")

        rows = []
        output_timezone = str(meta.get("exchange_timezone") or "UTC")
        interval_seconds = INTERVAL_SECONDS[interval]
        for item in values:
            if not isinstance(item, dict):
                raise ValueError("provider candle is not an object")
            open_time = parse_provider_timestamp(
                item["datetime"], output_timezone, now=current,
                future_tolerance=PROVIDER_CLOCK_SKEW,
            )
            if int(open_time.timestamp()) % interval_seconds != 0:
                raise ValueError("provider candle is not interval aligned")
            rows.append((open_time, {
                "open": float(item["open"]),
                "high": float(item["high"]),
                "low": float(item["low"]),
                "close": float(item["close"]),
                "volume": float(item.get("volume", 0) or 0),
            }))
        rows.sort(key=lambda row: row[0], reverse=True)
        open_time, candle = rows[0]
        if open_time > current:
            raise ValueError("latest candle opens in the future")
        if open_time + datetime.timedelta(seconds=interval_seconds) <= current:
            return _live_candle_error(
                symbol, interval, "No forming candle is currently available", fetched_at,
            )

        prices = [candle[name] for name in ("open", "high", "low", "close")]
        open_, high, low, close = prices
        if (not all(math.isfinite(value) and value > 0 for value in prices)
                or high < max(open_, close, low) or low > min(open_, close, high)):
            raise ValueError("invalid live candle OHLC")
        if not math.isfinite(candle["volume"]) or candle["volume"] < 0:
            raise ValueError("invalid live candle volume")

        candle.update({
            "symbol": SPOT_SYMBOL,
            "interval": interval,
            "source": "spot",
            "provider": "twelvedata",
            "time": open_time.isoformat().replace("+00:00", "Z"),
            "status": "forming",
            "closed": False,
            "checkedAt": fetched_at,
        })
        return {
            "ok": True,
            "symbol": SPOT_SYMBOL,
            "interval": interval,
            "source": "spot",
            "provider": "twelvedata",
            "fetchedAt": fetched_at,
            "candle": candle,
            "error": None,
        }
    except Exception as exc:  # noqa: BLE001 - provider/network boundary
        reason = _safe_twelve_data_error(exc, "Twelve Data live candle unavailable")
        print(f"[feeds] twelvedata live candle failed: {type(exc).__name__} ({reason})")
        return _live_candle_error(symbol, interval, reason, fetched_at)


def _live_history_error(symbol, interval, error, fetched_at=None):
    """Return an empty, explicitly identified history response."""
    payload = _live_candle_error(symbol, interval, error, fetched_at)
    payload["history"] = []
    payload["historyTruncated"] = False
    payload["historyFresh"] = False
    return payload


def _live_history_from_frame(frame, interval, current, fetched_at):
    """Validate a spot frame and label closed/forming rows at one clock.

    This is a display/data path only. It deliberately does not call the analysis
    engine or create any official artifact.
    """
    if frame is None or len(frame) == 0:
        return None, None, False, "Twelve Data spot history unavailable", False
    attrs = getattr(frame, "attrs", {}) or {}
    if (attrs.get("symbol") != SPOT_SYMBOL or attrs.get("source") != SPOT_SOURCE
            or attrs.get("provider") != "twelvedata"):
        return None, None, False, "Spot feed identity/provider verification failed", False
    required = {"time", "open", "high", "low", "close"}
    if not required.issubset(set(frame.columns)):
        return None, None, False, "Spot history OHLC columns are missing", False
    if spot_frame_time_error(frame, now=current):
        return None, None, False, "Spot history contains an invalid or future timestamp", False

    work = frame.copy()
    work["time"] = pd.to_datetime(work["time"], utc=True, errors="coerce")
    if work["time"].isna().any() or work["time"].duplicated().any():
        return None, None, False, "Spot history timestamps are invalid or duplicated", False
    for name in ("open", "high", "low", "close"):
        work[name] = pd.to_numeric(work[name], errors="coerce")
    if "volume" not in work.columns:
        work["volume"] = 0.0
    work["volume"] = pd.to_numeric(work["volume"], errors="coerce")
    work = work.sort_values("time", kind="stable").reset_index(drop=True)
    interval_seconds = INTERVAL_SECONDS[interval]
    interval_delta = pd.Timedelta(seconds=interval_seconds)
    rows = []
    forming_indexes = []
    for index, item in work.iterrows():
        open_time = item["time"]
        if int(open_time.timestamp()) % interval_seconds != 0:
            return None, None, False, "Spot history candle is not interval aligned", False
        if open_time > current:
            return None, None, False, "Spot history contains a future candle", False
        elapsed = open_time + interval_delta <= current
        forming = open_time <= current < open_time + interval_delta
        if not elapsed and not forming:
            return None, None, False, "Spot history contains an invalid candle state", False
        prices = [float(item[name]) for name in ("open", "high", "low", "close")]
        volume = float(item["volume"])
        open_, high, low, close = prices
        if (not all(math.isfinite(value) and value > 0 for value in prices)
                or high < max(open_, close, low) or low > min(open_, close, high)
                or not math.isfinite(volume) or volume < 0):
            return None, None, False, "Spot history OHLCV is invalid", False
        if forming:
            forming_indexes.append(index)
        rows.append({
            "symbol": SPOT_SYMBOL,
            "interval": interval,
            "source": SPOT_SOURCE,
            "provider": "twelvedata",
            "time": open_time.isoformat().replace("+00:00", "Z"),
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": volume,
            "status": "closed" if elapsed else "forming",
            "closed": bool(elapsed),
        })
    if len(forming_indexes) > 1 or (forming_indexes and forming_indexes[0] != len(rows) - 1):
        return None, None, False, "Spot history has an invalid forming row", False
    differences = work["time"].diff().dt.total_seconds()
    truncated = any(
        float(differences.iloc[position]) != interval_seconds
        for position in range(1, len(work))
    )
    candle = None
    if rows and rows[-1]["status"] == "forming":
        latest = rows[-1]
        candle = {
            **latest,
            "checkedAt": fetched_at,
        }
    latest_end = None
    if rows:
        latest_end = pd.Timestamp(rows[-1]["time"]) + interval_delta
    history_fresh = bool(
        rows and (
            rows[-1]["status"] == "forming"
            or current - latest_end <= datetime.timedelta(minutes=5)
        )
    )
    return rows, candle, truncated, None, history_fresh


def fetch_spot_live_history(symbol=SPOT_SYMBOL, interval="1h", now=None):
    """Return validated, read-only Twelve Data spot history for the dashboard.

    The response contains closed rows and at most one current forming row. It
    never invokes provisional/official analysis, persistence, backtests, paper
    positions, or a futures fallback. A valid history can have no forming row;
    callers must still check ``historyFresh`` before presenting it as live.
    """
    if symbol != SPOT_SYMBOL:
        raise ValueError("live history only supports XAU/USD spot")
    if interval not in {"1h", "4h"}:
        raise ValueError("live history supports only 1h and 4h intervals")
    current = _live_candle_clock(now)
    fetched_at = current.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    if not os.getenv("TWELVE_DATA_API_KEY"):
        return _live_history_error(symbol, interval, "Twelve Data API key is not configured", fetched_at)
    try:
        token = _SPOT_CANDLE_LAST_ERROR.set(None)
        try:
            frame = fetch_spot_candles(
                symbol=SPOT_SYMBOL, interval=interval, outputsize=200, require_interval=True,
            )
        finally:
            spot_reason = _SPOT_CANDLE_LAST_ERROR.get()
            _SPOT_CANDLE_LAST_ERROR.reset(token)
        if now is None:
            current = _live_candle_clock()
        fetched_at = current.replace(microsecond=0).isoformat().replace("+00:00", "Z")
        if frame is None:
            return _live_history_error(
                symbol, interval, spot_reason or "Twelve Data spot history unavailable", fetched_at,
            )
        rows, candle, truncated, error, history_fresh = _live_history_from_frame(
            frame, interval, current, fetched_at,
        )
        if error:
            return _live_history_error(symbol, interval, error, fetched_at)
        return {
            "ok": True,
            "symbol": symbol,
            "interval": interval,
            "source": "spot",
            "provider": "twelvedata",
            "fetchedAt": fetched_at,
            "candle": candle,
            "history": rows,
            "historyTruncated": truncated,
            "historyFresh": history_fresh,
            "error": None,
        }
    except Exception as exc:  # noqa: BLE001 - provider/network boundary
        print(f"[feeds] twelvedata live history failed: {type(exc).__name__}")
        return _live_history_error(symbol, interval, "Twelve Data live history unavailable", fetched_at)


def _provisional_error_payload(symbol, interval, error, fetched_at, candle=None):
    """Keep a valid forming price separate from an unavailable analysis."""
    return {
        "ok": candle is not None,
        "symbol": symbol,
        "interval": interval,
        "source": "spot",
        "provider": "twelvedata",
        "fetchedAt": fetched_at,
        "candle": candle,
        "provisional": {
            "ok": False,
            "status": "provisional",
            "official": False,
            "symbol": symbol,
            "interval": interval,
            "source": "spot",
            "provider": "twelvedata",
            "fetchedAt": fetched_at,
            "candleTime": candle.get("time") if candle else None,
            "lastClosedTime": None,
            "closedCandleCount": 0,
            "dataRows": 0,
            "historyGaps": 0,
            "historyTruncated": False,
            "indicators": None,
            "provisionalSignals": [],
            "error": error,
        },
        "error": None if candle is not None else error,
    }


def _provisional_candle_from_frame(frame, interval, current, fetched_at):
    """Extract only the latest still-forming row from a verified spot frame."""
    if frame is None or len(frame) == 0:
        return None, "spot candle data unavailable (Twelve Data)"
    required = {"time", "open", "high", "low", "close"}
    if not required.issubset(set(frame.columns)):
        return None, "spot candle OHLC columns are missing"
    time_error = spot_frame_time_error(frame, now=current)
    if time_error:
        return None, time_error
    work = frame.copy()
    work["time"] = pd.to_datetime(work["time"], utc=True, errors="coerce")
    if work["time"].isna().any() or work["time"].duplicated().any():
        return None, "spot candle timestamps are invalid or duplicated"
    work = work.sort_values("time", kind="stable").reset_index(drop=True)
    interval_seconds = INTERVAL_SECONDS[interval]
    for value in work["time"]:
        if int(value.timestamp()) % interval_seconds != 0:
            return None, "provider candle is not interval aligned"
    latest = work.iloc[-1]
    open_time = latest["time"]
    if open_time > current:
        return None, "latest candle opens in the future"
    if open_time + pd.Timedelta(seconds=interval_seconds) <= current:
        return None, "No forming candle is currently available"
    try:
        prices = [float(latest[name]) for name in ("open", "high", "low", "close")]
        volume = float(latest.get("volume", 0) or 0)
    except (TypeError, ValueError, OverflowError):
        return None, "invalid live candle OHLC"
    open_, high, low, close = prices
    if (not all(math.isfinite(value) and value > 0 for value in prices)
            or high < max(open_, close, low) or low > min(open_, close, high)
            or not math.isfinite(volume) or volume < 0):
        return None, "invalid live candle OHLC"
    candle = {
        "symbol": SPOT_SYMBOL,
        "interval": interval,
        "source": "spot",
        "provider": "twelvedata",
        "time": open_time.isoformat().replace("+00:00", "Z"),
        "open": open_,
        "high": high,
        "low": low,
        "close": close,
        "volume": volume,
        "status": "forming",
        "closed": False,
        "checkedAt": fetched_at,
    }
    return candle, None


def _provisional_signal_rows(rows, candle, interval):
    """Add explicit provisional identity; never pass through an official row."""
    if not isinstance(rows, list):
        raise ValueError("provisional signals are not a list")
    candle_time = pd.Timestamp(candle["time"])

    def timestamp(value):
        try:
            stamp = pd.Timestamp(value)
            if pd.isna(stamp) or stamp.tzinfo is None:
                return None
            return stamp.tz_convert("UTC")
        except (TypeError, ValueError, OverflowError):
            return None

    output = []
    seen_types = set()
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError("provisional signal row is not an object")
        if (("official" in row and row["official"] is not False)
                or ("status" in row and row["status"] != "provisional")
                or ("symbol" in row and row["symbol"] != SPOT_SYMBOL)
                or ("interval" in row and row["interval"] != interval)
                or ("source" in row and row["source"] != "spot")
                or ("provider" in row and row["provider"] != "twelvedata")
                or ("candleStatus" in row and row["candleStatus"] != "forming")):
            raise ValueError("an official or conflicting signal row cannot be relabeled")
        row_type = row.get("type")
        if row_type not in {"SCAN", "SWEEP", "SIGNAL"} or row_type in seen_types:
            raise ValueError("provisional signal type is invalid or duplicated")
        seen_types.add(row_type)
        direction = row.get("direction")
        if direction not in {None, "bullish", "bearish"}:
            raise ValueError("provisional signal direction is invalid")
        message = row.get("message")
        event_id = row.get("event_id")
        if (not isinstance(message, str) or not message.strip() or len(message) > 500
                or not isinstance(event_id, str) or not event_id.strip() or len(event_id) > 200):
            raise ValueError("provisional signal identity is incomplete")
        row_time = timestamp(row.get("time"))
        event_time = timestamp(row.get("event_time"))
        if row_time != candle_time or event_time is None or event_time > candle_time:
            raise ValueError("provisional signal is not tied to the current forming candle")
        confluence = row.get("confluence")
        if not isinstance(confluence, dict) or any(
                not isinstance(confluence.get(key), bool) for key in ("scan", "sweep", "signal")):
            raise ValueError("provisional signal confluence is invalid")
        agreement = row.get("agreement")
        if not isinstance(agreement, bool):
            raise ValueError("provisional signal agreement is invalid")
        output.append({
            "symbol": SPOT_SYMBOL,
            "interval": interval,
            "time": candle["time"],
            "type": row_type,
            "direction": direction,
            "message": message,
            "confluence": {key: confluence[key] for key in ("scan", "sweep", "signal")},
            "event_id": event_id,
            "event_time": event_time.isoformat().replace("+00:00", "Z"),
            "agreement": agreement,
            "status": "provisional",
            "official": False,
            "candleStatus": "forming",
        })
    return output


def _provisional_analysis(frame, candle, interval, current, fetched_at):
    """Run the existing engine on a contiguous closed prefix plus one forming bar."""
    try:
        closed, quality = select_closed_candles(frame, interval=interval, now=current)
        invalid_keys = (
            "invalid_candle_times", "invalid_ohlc_rows", "duplicate_candle_times",
            "excluded_future_candles",
        )
        if any(quality.get(key, 0) for key in invalid_keys):
            return None, "provisional history contains invalid, future, or duplicate rows"
        if quality.get("excluded_incomplete_candles") != 1 or len(closed) + 1 != len(frame):
            return None, "provisional history must contain exactly one current forming row"
        excluded_time = pd.to_datetime(quality.get("latest_excluded_candle"), utc=True, errors="coerce")
        candle_time = pd.Timestamp(candle["time"])
        if pd.isna(excluded_time) or excluded_time != candle_time:
            return None, "the latest excluded row is not the current forming candle"
        if len(closed) < 30:
            return None, "at least 30 closed candles are required for provisional analysis"
        interval_seconds = INTERVAL_SECONDS[interval]
        interval_delta = pd.Timedelta(seconds=interval_seconds)
        if closed["time"].iloc[-1] + interval_delta != candle_time:
            return None, "the last closed candle is not immediately before the forming candle"

        # Do not calculate across a provider gap. Use only the contiguous tail;
        # report older gaps rather than silently pretending the series is whole.
        differences = closed["time"].diff().dt.total_seconds()
        gap_positions = [
            position for position in range(1, len(closed))
            if float(differences.iloc[position]) != interval_seconds
        ]
        tail_start = gap_positions[-1] if gap_positions else 0
        tail = closed.iloc[tail_start:].reset_index(drop=True)
        if len(tail) < 30:
            return None, "fewer than 30 contiguous closed candles are available"
        work = frame.copy()
        work["time"] = pd.to_datetime(work["time"], utc=True, errors="coerce")
        work = work.sort_values("time", kind="stable").reset_index(drop=True)
        forming = work.iloc[[-1]].copy()
        for name in ("open", "high", "low", "close", "volume"):
            forming[name] = candle[name]
        df = pd.concat([tail, forming], ignore_index=True, sort=False)
        if "volume" not in df.columns:
            df["volume"] = 0.0
        for name in ("open", "high", "low", "close", "volume"):
            df[name] = pd.to_numeric(df[name], errors="raise")
        df["time"] = pd.to_datetime(df["time"], utc=True, errors="raise")

        from lib.analysis import analyze
        from lib.strategy_rules import indicator_context

        result = analyze(df, signal_only=True, include_strategies=False)
        meta = result.get("meta") or {}
        errors = [
            value for key, value in meta.items()
            if key == "error" or key.endswith("_error")
        ]
        if errors:
            return None, str(errors[0])
        raw = indicator_context(df)

        def number(value, *, positive=False, minimum=None, maximum=None):
            try:
                parsed = float(value)
            except (TypeError, ValueError, OverflowError):
                return None
            if not math.isfinite(parsed):
                return None
            if positive and parsed <= 0:
                return None
            if minimum is not None and parsed < minimum:
                return None
            if maximum is not None and parsed > maximum:
                return None
            return parsed

        close = number(raw.get("close"), positive=True)
        if close is None or close != float(candle["close"]):
            return None, "provisional indicator close does not match the forming candle"
        indicators = {
            "close": close,
            "ema20": number(raw.get("ema20"), positive=True),
            "ema50": number(raw.get("ema50"), positive=True),
            "rsi": number(raw.get("rsi"), minimum=0, maximum=100),
            "atr": number(raw.get("atr"), positive=True),
        }
        signals = _provisional_signal_rows(result.get("signals") or [], candle, interval)
        last_closed = tail["time"].iloc[-1]
        provisional = {
            "ok": True,
            "status": "provisional",
            "official": False,
            "symbol": SPOT_SYMBOL,
            "interval": interval,
            "source": "spot",
            "provider": "twelvedata",
            "fetchedAt": fetched_at,
            "candleTime": candle["time"],
            "lastClosedTime": last_closed.isoformat().replace("+00:00", "Z"),
            "closedCandleCount": len(tail),
            "dataRows": len(df),
            "historyGaps": len(gap_positions),
            "historyTruncated": bool(gap_positions),
            "indicators": indicators,
            "provisionalSignals": signals,
            "error": None,
        }
        return provisional, None
    except Exception as exc:  # noqa: BLE001 - fail soft at the provider boundary
        print(f"[feeds] provisional analysis failed: {type(exc).__name__}")
        return None, "Provisional engine analysis unavailable"


def fetch_spot_provisional_payload(symbol=SPOT_SYMBOL, interval="1h", now=None):
    """Return a forming candle and an optional, strictly provisional engine result.

    This is read-only and uses one bounded Twelve Data history request. It never
    invokes scans, persistence, strategy setups, backtests, or paper positions.
    """
    if symbol != SPOT_SYMBOL:
        raise ValueError("provisional analysis only supports XAU/USD spot")
    if interval not in {"1h", "4h"}:
        raise ValueError("provisional analysis supports only 1h and 4h intervals")
    current = _live_candle_clock(now)
    fetched_at = current.replace(microsecond=0).isoformat().replace("+00:00", "Z")
    if not os.getenv("TWELVE_DATA_API_KEY"):
        return _provisional_error_payload(
            symbol, interval, "Twelve Data API key is not configured", fetched_at,
        )
    try:
        frame = fetch_spot_candles(
            symbol=SPOT_SYMBOL, interval=interval, outputsize=200, require_interval=True,
        )
        if now is None:
            current = _live_candle_clock()
        fetched_at = current.replace(microsecond=0).isoformat().replace("+00:00", "Z")
        if frame is None:
            return _provisional_error_payload(
                symbol, interval, "Twelve Data provisional history unavailable", fetched_at,
            )
        attrs = getattr(frame, "attrs", {}) or {}
        if (attrs.get("symbol") != SPOT_SYMBOL or attrs.get("source") != "spot"
                or attrs.get("provider") != "twelvedata"):
            return _provisional_error_payload(
                symbol, interval, "spot feed identity/provider verification failed", fetched_at,
            )
        candle, candle_error = _provisional_candle_from_frame(frame, interval, current, fetched_at)
        if candle_error:
            return _provisional_error_payload(symbol, interval, candle_error, fetched_at)
        provisional, analysis_error = _provisional_analysis(
            frame, candle, interval, current, fetched_at,
        )
        if analysis_error:
            return _provisional_error_payload(symbol, interval, analysis_error, fetched_at, candle)
        return {
            "ok": True,
            "symbol": symbol,
            "interval": interval,
            "source": "spot",
            "provider": "twelvedata",
            "fetchedAt": fetched_at,
            "candle": candle,
            "provisional": provisional,
            "error": None,
        }
    except Exception as exc:  # noqa: BLE001 - provider/network boundary
        print(f"[feeds] twelvedata provisional candle failed: {type(exc).__name__}")
        return _provisional_error_payload(
            symbol, interval, "Twelve Data provisional analysis unavailable", fetched_at,
        )


def _current_unavailable(kind, symbol, provider, error):
    """An honest empty quote; never substitute a candle close or another symbol."""
    return {
        "kind": kind,
        "symbol": symbol,
        "price": None,
        "currency": "USD",
        "provider": provider,
        "contract": None,
        "marketState": None,
        "quotedAt": None,
        "checkedAt": _stamp(),
        "delayMinutes": None,
        "error": error,
    }


def _provider_timestamp(value):
    """Return an explicit provider timestamp as UTC, or None when not supplied."""
    if isinstance(value, dict):
        value = value.get("raw")
    if isinstance(value, bool):
        return None
    try:
        if isinstance(value, (int, float)):
            stamp = datetime.datetime.fromtimestamp(value, tz=datetime.timezone.utc)
        elif isinstance(value, str) and value.strip():
            stamp = pd.Timestamp(value)
            if stamp.tzinfo is None:
                return None
            stamp = stamp.tz_convert("UTC").to_pydatetime()
        else:
            return None
        return stamp.isoformat().replace("+00:00", "Z")
    except (ValueError, TypeError, OverflowError, OSError):
        return None


def fetch_spot_price(symbol="XAU/USD"):
    """Fetch only Twelve Data's latest XAU/USD price, never candle history."""
    provider = "Twelve Data"
    api_key = os.getenv("TWELVE_DATA_API_KEY")
    if not api_key:
        return _current_unavailable("spot", symbol, provider, "Twelve Data API key is not configured")
    try:
        import requests

        def _fetch(path):
            resp = requests.get(
                f"https://api.twelvedata.com{path}",
                params={"symbol": symbol, "apikey": api_key},
                timeout=12,
            )
            resp.raise_for_status()
            data = resp.json()
            if data.get("status") == "error":
                raise ValueError("provider returned an error")
            return data

        # /quote carries the provider's last-trade timestamp (epoch seconds);
        # /price does not, which made a closing-market quote look freshly
        # fetched. Prefer /quote, fall back to /price (quotedAt stays None).
        try:
            payload = _fetch("/quote")
        except Exception:
            payload = _fetch("/price")
        if payload.get("symbol") not in (None, symbol):
            raise ValueError("provider symbol mismatch")
        price = float(payload["price"])
        if not math.isfinite(price) or price <= 0:
            raise ValueError("invalid current price")
        quoted_at = None
        try:
            epoch = int(float(payload.get("timestamp")))
        except (TypeError, ValueError):
            epoch = None
        if epoch is not None and epoch > 0:
            candidate = datetime.datetime.fromtimestamp(epoch, datetime.timezone.utc)
            # Reject future-dated provider stamps beyond a small clock skew.
            if candidate <= datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(seconds=120):
                quoted_at = candidate.replace(microsecond=0).strftime("%Y-%m-%dT%H:%M:%SZ")
        return {
            "kind": "spot",
            "symbol": symbol,
            "price": price,
            "currency": "USD",
            "provider": provider,
            "contract": None,
            # /quote supplies the last-trade time; checkedAt is our retrieval
            # time and must never be mistaken for the tick time.
            "marketState": None,
            "quotedAt": quoted_at,
            "checkedAt": _stamp(),
            "delayMinutes": None,
            "error": None,
        }
    except Exception as exc:  # noqa: BLE001 - network/provider boundary
        print(f"[feeds] twelvedata current price failed: {type(exc).__name__}")
        return _current_unavailable("spot", symbol, provider, "Twelve Data current price unavailable")


def fetch_futures_price(symbol="GC=F"):
    """Fetch Yahoo's current GC=F metadata through a one-second window.

    The chart endpoint's meta block carries the latest quote. A one-second
    period window returns that metadata without a historical range; any
    timestamp/indicator arrays are deliberately ignored. No Ticker.info,
    fast_info, or historical Close fallback is used.
    """
    provider = "Yahoo Finance"
    try:
        import requests

        now = int(time.time())
        response = requests.get(
            f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}",
            params={
                "period1": now,
                "period2": now + 1,
                "interval": "1m",
                "includePrePost": "false",
            },
            headers={"User-Agent": "Mozilla/5.0 (compatible; XAUUSDQuote/1.0)"},
            timeout=12,
        )
        response.raise_for_status()
        raw = response.json()
        chart = (raw or {}).get("chart") or {}
        if chart.get("error"):
            raise ValueError("provider returned an error")
        results = chart.get("result") or []
        meta = next(
            (row.get("meta") for row in results if isinstance(row, dict) and isinstance(row.get("meta"), dict)),
            None,
        )
        if not isinstance(meta, dict) or meta.get("symbol") != symbol:
            raise ValueError("provider symbol mismatch")
        if str(meta.get("instrumentType", "")).upper() != "FUTURE" or meta.get("isCMEFuture") is not True:
            raise ValueError("provider instrument is not a CME futures contract")
        if meta.get("exchangeName") != "CMX" and "COMEX" not in str(meta.get("fullExchangeName", "")).upper():
            raise ValueError("provider contract is not COMEX gold")
        contract = meta.get("shortName") or meta.get("longName")
        if not isinstance(contract, str) or "gold" not in contract.lower():
            raise ValueError("provider contract is not gold")
        if meta.get("currency") not in (None, "USD"):
            raise ValueError("unexpected futures currency")
        price = float(meta["regularMarketPrice"])
        if not math.isfinite(price) or price <= 0:
            raise ValueError("invalid current price")
        quoted_at = _provider_timestamp(meta.get("regularMarketTime"))
        if quoted_at is None:
            raise ValueError("provider quote timestamp unavailable")
        market_state = meta.get("marketState")
        delay = meta.get("exchangeDataDelayedBy")
        if isinstance(delay, bool) or not isinstance(delay, (int, float)) or not math.isfinite(delay) or delay < 0:
            delay = None
        return {
            "kind": "futures",
            "symbol": symbol,
            "price": price,
            "currency": "USD",
            "provider": provider,
            "contract": contract.strip()[:100],
            "marketState": market_state.strip().upper()[:24] if isinstance(market_state, str) else None,
            "quotedAt": quoted_at,
            "checkedAt": _stamp(),
            "delayMinutes": delay,
            "error": None,
        }
    except Exception as exc:  # noqa: BLE001 - network/provider boundary
        print(f"[feeds] yahoo current futures quote failed: {type(exc).__name__}")
        return _current_unavailable("futures", symbol, provider, "Yahoo Finance futures quote unavailable")


def fetch_current_quotes():
    """Return exactly two independent current quotes; perform no persistence."""
    with ThreadPoolExecutor(max_workers=2) as pool:
        spot_request = pool.submit(fetch_spot_price, symbol="XAU/USD")
        futures_request = pool.submit(fetch_futures_price, symbol="GC=F")
        try:
            spot = spot_request.result()
        except Exception:  # noqa: BLE001 - defensive provider isolation
            spot = _current_unavailable("spot", "XAU/USD", "Twelve Data", "Twelve Data current price unavailable")
        try:
            futures = futures_request.result()
        except Exception:  # noqa: BLE001 - defensive provider isolation
            futures = _current_unavailable("futures", "GC=F", "Yahoo Finance", "Yahoo Finance futures quote unavailable")
    quotes = [spot, futures]
    return {
        "ok": all(quote.get("price") is not None for quote in quotes),
        "fetchedAt": _stamp(),
        "quotes": quotes,
    }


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
