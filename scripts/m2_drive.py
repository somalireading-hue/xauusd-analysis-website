#!/usr/bin/env python3
"""Temporary driver: run xauusd-sync backfill windows from the trigger JSON.

Reads .github/m2-drive-trigger.json: {"mode":"backfill","windows":[{period,from,to}]}
Invokes the deployed Edge Function with the service-role Bearer from env.
Prints only safe aggregate fields (rows/written/truncated/timestamps).
Stops on first failure. Safe to re-run: upserts ignoreDuplicates.
"""
import json
import os
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone

TRIGGER = ".github/m2-drive-trigger.json"
MAX_RESUMES = 8


def to_ms(iso: str) -> int:
    dt = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return int(dt.timestamp() * 1000)


def call_backfill(base: str, key: str, period: str, from_ms: int, to_ms_: int):
    qs = urllib.parse.urlencode(
        {"action": "backfill", "period": period, "from": from_ms, "to": to_ms_, "count": 1000}
    )
    req = urllib.request.Request(
        f"{base}/functions/v1/xauusd-sync?{qs}",
        data=b"{}",
        method="POST",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=170) as resp:
        return json.load(resp)


def main() -> int:
    ref = os.environ.get("SUPABASE_PROJECT_REF", "")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY", "")
    if not ref or not key:
        print("MISSING_SECRET: SUPABASE_PROJECT_REF and/or SUPABASE_SERVICE_ROLE_KEY not set")
        return 1
    trig = json.load(open(TRIGGER))
    if trig.get("mode") != "backfill":
        print(f"SKIP: trigger mode={trig.get('mode')} (handled elsewhere)")
        return 0
    base = f"https://{ref}.supabase.co"
    windows = trig.get("windows", [])
    print(f"WINDOWS total={len(windows)}")
    grand_rows = 0
    grand_written = 0
    for idx, w in enumerate(windows, 1):
        period = w["period"]
        from_ms = to_ms(w["from"])
        cur_to = to_ms(w["to"])
        print(f"WINDOW {idx}/{len(windows)} period={period} {w['from']}..{w['to']}")
        tot_rows = tot_written = tot_req = 0
        first_ts = last_ts = None
        for attempt in range(MAX_RESUMES + 1):
            try:
                r = call_backfill(base, key, period, from_ms, cur_to)
            except Exception as e:  # HTTPError etc. — print type/status only, no body
                code = getattr(e, "code", "ERR")
                print(f"WINDOW_FAILED idx={idx} http={code} type={type(e).__name__}")
                return 1
            if not r.get("ok"):
                print(f"WINDOW_FAILED idx={idx} code={r.get('error')} http_ok=false")
                return 1
            tot_rows += int(r.get("rows") or 0)
            tot_written += int(r.get("written") or 0)
            tot_req += int(r.get("requests") or 0)
            first_ts = first_ts or r.get("firstTs")
            last_ts = r.get("lastTs") or last_ts
            print(
                f"CALL idx={idx} attempt={attempt} rows={r.get('rows')} written={r.get('written')} "
                f"truncated={r.get('truncated')} requests={r.get('requests')} "
                f"first={r.get('firstTs')} last={r.get('lastTs')} ms={r.get('durationMs')}"
            )
            if not r.get("truncated"):
                break
            nxt = r.get("nextTo")
            if not nxt:
                print(f"WINDOW_FAILED idx={idx} truncated_without_nextTo")
                return 1
            cur_to = to_ms(nxt)
            time.sleep(1)
        else:
            print(f"WINDOW_FAILED idx={idx} too_many_resumes")
            return 1
        grand_rows += tot_rows
        grand_written += tot_written
        print(
            f"WINDOW_DONE idx={idx} period={period} rows={tot_rows} written={tot_written} "
            f"requests={tot_req} first={first_ts} last={last_ts}"
        )
        if idx < len(windows):
            time.sleep(2)
    print(f"DONE mode=backfill windows={len(windows)} rows={grand_rows} written={grand_written}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
