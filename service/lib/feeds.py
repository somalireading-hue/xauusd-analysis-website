"""Verified Twelve Data spot XAU/USD candles for the SMC service.

The provider's returned symbol is checked before a frame is accepted. Feed
failures return ``None``; callers must never substitute futures or another
instrument and label the result as spot.
"""

import datetime
import os

import pandas as pd

SPOT_SYMBOL = "XAU/USD"
SPOT_SOURCE = "spot"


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
        resp = requests.get(
            "https://api.twelvedata.com/time_series",
            params={
                "symbol": SPOT_SYMBOL,
                "interval": interval_value,
                "outputsize": 5000,
                "apikey": api_key,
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
        for item in values:
            timestamp = datetime.datetime.fromisoformat(item["datetime"].replace("Z", "+00:00"))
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
