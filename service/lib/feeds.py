"""Data feeds for the XAU/USD SMC service.

Default feed: yfinance futures candles (GC=F, futures volume) — keyless, free.
Optional feed: Twelve Data spot XAU/USD candles (enabled only when
TWELVE_DATA_API_KEY is set in the environment).

Candle functions fail soft: they return ``None`` and let the caller decide
(the analysis still runs on futures data). Current-quote functions return an
explicit per-instrument unavailable result instead of substituting another feed.
"""

import os
import time
import math
import datetime
from concurrent.futures import ThreadPoolExecutor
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

        response = requests.get(
            "https://api.twelvedata.com/price",
            params={"symbol": symbol, "apikey": api_key},
            timeout=12,
        )
        response.raise_for_status()
        payload = response.json()
        if payload.get("status") == "error":
            raise ValueError("provider returned an error")
        if payload.get("symbol") not in (None, symbol):
            raise ValueError("provider symbol mismatch")
        price = float(payload["price"])
        if not math.isfinite(price) or price <= 0:
            raise ValueError("invalid current price")
        return {
            "kind": "spot",
            "symbol": symbol,
            "price": price,
            "currency": "USD",
            "provider": provider,
            "contract": None,
            # /price has no provider timestamp or market-state field. checkedAt
            # below is our retrieval time, not a claim about the last tick.
            "marketState": None,
            "quotedAt": None,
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
