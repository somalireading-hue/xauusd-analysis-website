"""Data feeds for the XAU/USD SMC service.

Default feed: yfinance futures candles (GC=F, futures volume) — keyless, free.
Optional feed: Twelve Data spot XAU/USD candles (enabled only when
TWELVE_DATA_API_KEY is set in the environment).

All functions fail soft: they return ``None`` and let the caller decide
(the analysis still runs on futures data).
"""

import os
import time
import datetime
from urllib.parse import urlencode

import pandas as pd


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


def _frame_from_yf(df):
    if df is None or len(df) == 0:
        return None
    df = df.reset_index()
    if "Datetime" in df.columns:
        df = df.rename(columns={"Datetime": "time"})
    elif "Date" in df.columns:
        df = df.rename(columns={"Date": "time"})
    df["time"] = pd.to_datetime(df["time"], utc=True)
    cols = {c.lower(): c for c in df.columns}
    rename = {
        "open": "open",
        "high": "high",
        "low": "low",
        "close": "close",
        "volume": "volume",
    }
    rename = {src: dst for src, dst in rename.items() if src in cols}
    inv = {v: k for k, v in rename.items()}
    out = df.rename(columns=inv)
    keep = [c for c in ["time", "open", "high", "low", "close", "volume"] if c in out.columns]
    out = out[keep]
    if "volume" not in out.columns:
        out["volume"] = 0.0
    out = out.dropna(subset=["time", "open", "high", "low", "close"])
    out = out.sort_values("time").reset_index(drop=True)
    return out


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
        return _validated_frame(_frame_from_yf(df))
    except Exception as e:  # noqa: BLE001 - network boundary; caller degrades gracefully
        print(f"[feeds] yfinance fetch failed: {e}")
        return None


def fetch_spot_candles(symbol="XAU/USD", interval="1h", period="1mo"):
    """Fetch spot XAU/USD candles via Twelve Data (optional, env-gated).

    Returns None when TWELVE_DATA_API_KEY is missing or the request fails.
    """
    api_key = os.getenv("TWELVE_DATA_API_KEY")
    if not api_key:
        return None
    try:
        import requests

        # Twelve Data TIME_SERIES endpoint; period in days for 1h/4h granularity.
        days = max(1, min(int(period.rstrip("mo").replace("y", "") or 1), 30)) if period.isdigit() else 30
        v = {
            "1h": "1h",
            "4h": "4h",
            "1d": "1day",
            "1wk": "1week",
        }.get(interval, "1h")
        # Intraday TwelveData defaults to Exchange time. Pin UTC explicitly so
        # naive parsing below cannot silently mix broker/exchange calendars.
        url = "https://api.twelvedata.com/time_series?" + urlencode(
            {
                "symbol": symbol,
                "interval": v,
                "outputsize": 5000,
                "apikey": api_key,
                "timezone": "UTC",
                "order": "asc",
            }
        )
        resp = requests.get(url, timeout=30)
        resp.raise_for_status()
        payload = resp.json()
        values = payload.get("values")
        if not values:
            return None
        meta = payload.get("meta") or {}
        exchange_timezone = meta.get("exchange_timezone")
        # Twelve Data honors timezone=UTC only for intraday bars. Daily and
        # weekly bars remain in exchange-local time and need explicit metadata.
        intraday = v not in {"1day", "1week", "1month"}
        rows = []
        for item in values:
            # Provider datetime is the bar-open time. Respect an explicit
            # offset; localize naive values only using the documented context.
            t = pd.Timestamp(item["datetime"])
            if t.tzinfo is None:
                if intraday:
                    t = t.tz_localize("UTC")
                else:
                    if not exchange_timezone:
                        raise ValueError("daily/weekly feed is missing exchange_timezone")
                    t = t.tz_localize(exchange_timezone)
            t = t.tz_convert("UTC")
            rows.append(
                {
                    "time": t,
                    "open": float(item["open"]),
                    "high": float(item["high"]),
                    "low": float(item["low"]),
                    "close": float(item["close"]),
                    "volume": float(item.get("volume", 0) or 0),
                }
            )
        if not rows:
            return None
        out = pd.DataFrame(rows).sort_values("time").reset_index(drop=True)
        return _validated_frame(out)
    except Exception as e:  # noqa: BLE001
        print(f"[feeds] twelvedata spot fetch failed: {e}")
        return None


def fetch_candles(symbol, interval="1h", period="1mo"):
    """Default fetch: yfinance futures candles. Returns DataFrame or None."""
    return fetch_futures_candles(symbol=symbol, interval=interval, period=period)


def fetch_dual_feed(symbol="GC=F", spot_symbol="XAU/USD", interval="1h", period="1mo"):
    """Fetch futures + (optional) spot candles. Returns a dict, never raises."""
    futures = fetch_futures_candles(symbol=symbol, interval=interval, period=period)
    spot = None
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
