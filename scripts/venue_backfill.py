"""Bounded Yahoo GC=F/GLD history ingestion from GitHub Actions. No LBMA data."""
import datetime as dt
import json
import os
import sys
import time
import http.cookiejar
import urllib.error
import urllib.parse
import urllib.request

ROOT = f"https://{os.environ['SUPABASE_PROJECT_REF']}.supabase.co"
KEY = os.environ['SUPABASE_SERVICE_ROLE_KEY']
NOW = int(time.time())
SYMBOLS = {'comex': 'GC=F', 'gld': 'GLD'}
PERIODS = {'M5': ('5m', 60, 6), 'M15': ('15m', 60, 6), 'H1': ('60m', 190, 25)}
NY = dt.timezone(dt.timedelta(hours=-5))  # replaced by ZoneInfo in functions below
from zoneinfo import ZoneInfo
NY = ZoneInfo('America/New_York')

_opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def request(url, body=None, use_key=False):
    headers = {'User-Agent': 'Mozilla/5.0 (compatible; venue-history/1.0)', 'Accept': 'application/json'}
    if body is not None or use_key:
        headers.update({'apikey': KEY, 'Authorization': 'Bearer ' + KEY})
    if body is not None:
        headers.update({'Content-Type': 'application/json', 'Prefer': 'resolution=ignore-duplicates,return=minimal'})
    with _opener.open(urllib.request.Request(url, data=body, headers=headers, method='POST' if body is not None else 'GET'), timeout=35) as resp:
        return resp.status, resp.read()

def fetch_yahoo(url):
    """GET a Yahoo chart URL: query1 -> query2 -> cookie+crumb retry.

    Yahoo intermittently answers datacenter IPs with HTTP 401/403 unless a
    consent cookie + crumb are presented. Only HTTP status codes propagate
    into diagnostics; response bodies are never printed.
    """
    last = None
    for candidate in (url, url.replace('query1.finance.yahoo.com', 'query2.finance.yahoo.com')):
        try:
            return request(candidate)[1]
        except urllib.error.HTTPError as exc:
            last = exc
            if exc.code not in (401, 403, 429):
                raise
    # Crumb flow: seed cookies, fetch crumb, retry once with it appended.
    try:
        request('https://fc.yahoo.com/')
        crumb = request('https://query2.finance.yahoo.com/v1/test/getcrumb')[1].decode().strip()
        if crumb and len(crumb) < 64:
            retry = url.replace('query1.finance.yahoo.com', 'query2.finance.yahoo.com') + '&crumb=' + urllib.parse.quote(crumb, safe='')
            return request(retry)[1]
    except Exception:
        pass
    raise last

def ny(t):
    return dt.datetime.fromtimestamp(t, dt.timezone.utc).astimezone(NY)

GC_ROLL_SOURCE = 'inferred_calendar'

def infer_gc_contract_month(stamp):
    """COMEX GC front delivery month (YYYY-MM) inferred from the first-notice
    calendar: delivery months Feb/Apr/Jun/Aug/Oct/Dec; front switches on the
    first business day of a delivery month. Yahoo rolls GC=F by volume, which
    can precede first notice, so this stays labelled inferred. Mirrors
    lib/venueHistory.ts inferGcContractMonth."""
    y, m, d = stamp.year, stamp.month, stamp.day
    if m in (2, 4, 6, 8, 10, 12):
        dow1 = dt.date(y, m, 1).weekday()  # Mon=0 .. Sun=6
        first_bd = 3 if dow1 == 5 else 2 if dow1 == 6 else 1
        if d < first_bd:
            return f'{y}-{m:02d}'
        return f'{y+1}-02' if m == 12 else f'{y}-{m+2:02d}'
    cand = m + 1
    if cand % 2:
        cand += 1
    return f'{y+1}-02' if cand > 12 else f'{y}-{cand:02d}'

def stamp_gc(rows):
    """Stamp inferred contract month + within-page roll switches (rows ts-sorted)."""
    prev = None
    for r in rows:
        if r['source'] != 'comex':
            r.update(contract_month=None, is_roll=False, roll_source=None)
            continue
        cm = infer_gc_contract_month(dt.datetime.fromisoformat(r['ts']))
        r['contract_month'] = cm
        r['roll_source'] = GC_ROLL_SOURCE
        r['is_roll'] = prev is not None and cm != prev
        prev = cm
    return rows

def prev_contract_month(period, before_ts):
    query = urllib.parse.urlencode({'select': 'contract_month', 'source': 'eq.comex', 'symbol': 'eq.GC=F', 'period': 'eq.' + period, 'ts': 'lt.' + before_ts, 'order': 'ts.desc', 'limit': '1'})
    _, body = request(ROOT + '/rest/v1/xauusd_analysis_candles?' + query, use_key=True)
    data = json.loads(body)
    return data[0]['contract_month'] if data else None

def parse(payload, source, period, now):
    result = payload['chart']['result'][0]
    quote = result['indicators']['quote'][0]
    rows = {}
    for i, timestamp in enumerate(result.get('timestamp') or []):
        if timestamp is None: continue
        local = ny(timestamp)
        size = {'M5': 5, 'M15': 15, 'H1': 60}[period]
        duration = size
        if source == 'gld':
            minute = local.hour * 60 + local.minute
            if local.weekday() > 4 or not 570 <= minute < 960: continue
            duration = min(size, 960 - minute)
        if timestamp + duration*60 > now: continue
        values = [quote.get(k, [None]*len(result['timestamp']))[i] for k in ('open','high','low','close')]
        if any(not isinstance(v,(float,int)) or v <= 0 for v in values): continue
        o,h,l,c = values
        if h < max(o,l,c) or l > min(o,h,c): continue
        volume = (quote.get('volume') or [None]*len(result['timestamp']))[i]
        if not isinstance(volume,int) or volume < 0: volume = None
        stamp = dt.datetime.fromtimestamp(timestamp,dt.timezone.utc).isoformat()
        rows[stamp] = dict(source=source,environment='independent',symbol=SYMBOLS[source],period=period,ts=stamp,o=o,h=h,l=l,c=c,activity=volume,activity_unit='futures_contracts' if source=='comex' else 'etf_shares',duration_minutes=duration,partial=duration<size)
    return stamp_gc(sorted(rows.values(),key=lambda r:r['ts']))

def h4(rows,source):
    groups={}
    for row in rows:
        stamp=dt.datetime.fromisoformat(row['ts']); local=stamp.astimezone(NY)
        if source=='comex':
            anchor=local.replace(hour=17,minute=0,second=0,microsecond=0)
            if local<anchor: anchor-=dt.timedelta(days=1)
            start=anchor+dt.timedelta(hours=4*int((stamp-anchor).total_seconds()//14400))
        else:
            anchor=local.replace(hour=9,minute=30,second=0,microsecond=0)
            start=anchor+dt.timedelta(hours=4 if local>=anchor+dt.timedelta(hours=4) else 0)
        groups.setdefault(start.astimezone(dt.timezone.utc).isoformat(),[]).append(row)
    output=[]
    for start,bars in groups.items():
        bars.sort(key=lambda r:r['ts']); short=source=='gld' and ny(dt.datetime.fromisoformat(start).timestamp()).hour==13
        size=3 if short else 4
        expected=[(dt.datetime.fromisoformat(start)+dt.timedelta(hours=i)).isoformat() for i in range(size)]
        if len(bars)!=size or [b['ts'] for b in bars]!=expected:continue
        if short and bars[-1]['duration_minutes']!=30:continue
        row={**bars[0], 'period':'H4','ts':start,'h':max(b['h'] for b in bars),'l':min(b['l'] for b in bars),'c':bars[-1]['c'],'activity':sum(b['activity'] for b in bars) if all(b['activity'] is not None for b in bars) else None,'duration_minutes':150 if short else 240,'partial':short}
        output.append(row)
    return output

def main():
    test = len(sys.argv)>1 and sys.argv[1]=='test'
    for source in SYMBOLS:
        for period,(interval,days,step) in PERIODS.items():
            end=NOW; lower=NOW-days*86400
            while end>lower:
                begin=max(lower,end-step*86400)
                query=urllib.parse.urlencode({'period1':begin,'period2':end,'interval':interval,'events':'false'})
                url=f'https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(SYMBOLS[source],safe="")}?{query}'
                stage='yahoo'
                try:
                    content=fetch_yahoo(url)
                    rows=parse(json.loads(content),source,period,NOW)
                    if period=='H1':rows+=h4(rows,source)
                    if source=='comex':
                        for p in {r['period'] for r in rows}:
                            first=min((r for r in rows if r['period']==p),key=lambda r:r['ts'])
                            pm=prev_contract_month(p,first['ts'])
                            if pm and first.get('contract_month')!=pm:first['is_roll']=True
                    stage='supabase'
                    for i in range(0,len(rows),200):
                        request(ROOT+'/rest/v1/xauusd_analysis_candles?on_conflict=source,environment,symbol,period,ts',json.dumps(rows[i:i+200]).encode())
                    counts={p:sum(r['period']==p for r in rows) for p in ('M5','M15','H1','H4')}
                    print(f'PAGE source={source} period={period} begin={dt.datetime.fromtimestamp(begin,dt.timezone.utc).isoformat()} end={dt.datetime.fromtimestamp(end,dt.timezone.utc).isoformat()} counts={counts}',flush=True)
                except urllib.error.HTTPError as exc:
                    print(f'FAILED source={source} period={period} stage={stage} http={exc.code}',flush=True)
                    with open(os.environ['GITHUB_OUTPUT'],'a') as output: output.write(f'diagnostic={source}_{period}_{stage}_http_{exc.code}\n')
                    raise SystemExit(1)
                except Exception as exc:
                    print(f'FAILED source={source} period={period} stage={stage} category={type(exc).__name__}',flush=True)
                    with open(os.environ['GITHUB_OUTPUT'],'a') as output: output.write(f'diagnostic={source}_{period}_{stage}_{type(exc).__name__}\n')
                    raise SystemExit(1)
                if test: return
                end=begin
                time.sleep(2)

if __name__=='__main__':main()
