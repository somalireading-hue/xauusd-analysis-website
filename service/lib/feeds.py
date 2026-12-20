"""Verified Twelve Data spot XAU/USD candles for the SMC service.

The provider's returned symbol is checked before a frame is accepted. Feed
failures return ``None``; callers must never substitute futures or another
instrument and label the result as spot.
"""

import datetime
import os
from zoneinfo import ZoneInfo

import pandas as pd

SPOT_SYMBOL = "XAU/USD"
SPOT_SOURCE = "spot"
UTC = datetime.timezone.utc


def parse_provider_timestamp(value, timezone_name, now=None):
    """Return an aware UTC candle-open timestamp.

    Twelve Data defaults to exchange-local naive datetimes. Intraday requests
    explicitly pass ``timezone=UTC``; daily requests use the response's IANA
    ``exchange_timezone`` because the provider ignores ``timezone`` there.
    Naive values are never silently interpreted without one of those explicit
    conventions. Future opening timestamps fail the whole feed.
    """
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
        raise ValueError(
            f"provider candle opens in the future: {timestamp.isoformat()} > {current.isoformat()}"
        )
    return timestamp


def spot_frame_time_error(frame, now=None):
    """Validate aware, non-future candle opens before analysis or persistence."""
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
    """Fetch verified spot XAU/USD candles via Twelve Data.

    Returns None when TWELVE_DATA_API_KEY is missing, the request fails, or the
    provider response identifies an instrument other than XAU/USD.
    """
    if symbol.upper() != SPOT_SYMBOL:
        raise ValueError("the spot feed only supports XAU/USD")
    api_key = os.getenv("TWELVE_DATA_API_KEY")
    if not api_key:
        return None
    try:
        import requests

        interval_value = {
            "1h": "1h",
            "4h": "4h",
            "1d": "1day",
            "1wk": "1week",
        }.get(interval, "1h")
        intraday = interval in {"1h", "4h"}
        resp = requests.get(
            "https://api.twelvedata.com/time_series",
            params={
                "symbol": SPOT_SYMBOL,
                "interval": interval_value,
                "outputsize": 5000,
                "apikey": api_key,
                # The provider otherwise defaults to exchange-local naive time.
                # It ignores this parameter for daily/weekly intervals.
                **({"timezone": "UTC"} if intraday else {}),
            },
            timeout=30,
        )
        resp.raise_for_status()
        payload = resp.json()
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
            timestamp = parse_provider_timestamp(item["datetime"], output_timezone, now=fetched_at)
            rows.append(
                {
                    "time": timestamp,
                    "open": float(item["open"]),
                    "high": float(item["high"]),
                    "low": float(item["low"]),
                    "close": float(item["close"]),
                    "volume": float(item.get("volume", 0) or 0),
                }
            )
        out = pd.DataFrame(rows).sort_values("time").reset_index(drop=True)
        out.attrs["symbol"] = SPOT_SYMBOL
        out.attrs["source"] = SPOT_SOURCE
        out.attrs["provider"] = "twelvedata"
        return out
    except Exception as e:  # noqa: BLE001 - network boundary; caller degrades gracefully
        print(f"[feeds] twelvedata spot fetch failed: {e}")
        return None


def fetch_candles(symbol=SPOT_SYMBOL, interval="1h", period="1mo"):
    """Compatibility alias for the spot-only feed; never selects futures."""
    return fetch_spot_candles(symbol=symbol, interval=interval, period=period)
