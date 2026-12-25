"""Check one bounded API Ninjas gold futures historical request without logging credentials.

Requires API_NINJAS_KEY in the process environment. Does not write market data.
A success response is not proof of COMEX contract identity or redistribution rights.
"""
import datetime as dt
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request


def check(key: str, now: dt.datetime | None = None) -> dict:
    if not key:
        return {"ok": False, "category": "missing_secret"}
    now = now or dt.datetime.now(dt.timezone.utc)
    # Use a completed historic weekday window, not an ongoing or Christmas session.
    start = int(dt.datetime(2026, 12, 22, 13, tzinfo=dt.timezone.utc).timestamp())
    end = int(dt.datetime(2026, 12, 22, 14, tzinfo=dt.timezone.utc).timestamp())
    if now.timestamp() < end:
        return {"ok": False, "category": "window_not_closed"}
    query = urllib.parse.urlencode({"period": "5m", "start": start, "end": end})
    req = urllib.request.Request(
        "https://api.api-ninjas.com/v1/goldpricehistorical?" + query,
        headers={"X-Api-Key": key, "Accept": "application/json"},
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            data = json.load(response)
    except urllib.error.HTTPError as error:
        return {"ok": False, "category": "http_error", "status": error.code}
    except (TimeoutError, OSError, ValueError):
        return {"ok": False, "category": "network_or_parse_error"}
    if not isinstance(data, list):
        return {"ok": False, "category": "unexpected_response_shape"}
    good = [row for row in data if isinstance(row, dict) and all(
        isinstance(row.get(field), (int, float)) for field in ("time", "open", "high", "low", "close")
    )]
    return {
        "ok": bool(good), "category": "historical_bars" if good else "no_valid_bars",
        "returned": len(data), "valid": len(good),
        "first": min((row["time"] for row in good), default=None),
        "last": max((row["time"] for row in good), default=None),
        "contract_identity_in_response": all("futures_contract" in row for row in good) if good else False,
    }


if __name__ == "__main__":
    result = check(os.environ.get("API_NINJAS_KEY", ""))
    print(json.dumps(result, sort_keys=True))
    sys.exit(0 if result["ok"] else 1)
