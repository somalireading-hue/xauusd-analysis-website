# cTrader XAUUSD Minute Feed — Setup Guide

Data-only integration with the **cTrader Open API** that pulls XAUUSD M1
candles into Supabase every minute and streams them to the Next.js chart at
**`/ctrader`**. Total cost: **$0** (Supabase Free + Vercel Hobby + free
cTrader demo account).

```text
cron-job.org (every minute) → POST /api/cron/ctrader-sync  (Bearer CRON_SECRET)
      → Supabase Edge Function "xauusd-sync"
        connect wss://demo.ctraderapi.com:5036  (JSON protocol, no protobuf deps)
          → ApplicationAuthReq (2100)
          → AccountAuthReq     (2102)
          → GetTrendbarsReq    (2137)  { symbolId: XAUUSD, period: M1, count: 10 }
          → upsert changed rows into public.xauusd_candles
          → close socket            (total runtime ≈ 3–5s, well under all limits)

public.xauusd_candles ── Realtime ──▶ /ctrader page (supabase.channel + lightweight-charts)
```

This is the same external-scheduler pattern the repo already uses for
`POST /api/gold-intensity/ingest`: cron-job.org is free, fires as often as
once per minute, and only ever holds `CRON_SECRET` — the Supabase
service-role key stays server-side on Vercel.

Design properties:

- **Read-only by construction.** The transport in
  `supabase/functions/xauusd-sync/ctrader.ts` whitelists only six request
  payload types (app auth, account auth, account list, symbol list, symbol by
  id, trendbars). An order message cannot be sent even by mistake — the repo
  test suite asserts this.
- **View-only OAuth scope.** Use scope `accounts`, not `trading`:
  "performing trading operations will be impossible" for this grant.
- **Stateless.** Each run opens, auths, pulls, writes, and closes in seconds.
  No heartbeat management, no reconnection logic, nothing to leak overnight.
- **Separate table on purpose.** `public.candles` enforces market identity
  (`GC=F/futures` or `XAU/USD/spot`, migration `20261220000014`). cTrader is
  a third feed, so it lives in `public.xauusd_candles` with its own Realtime
  publication — no legacy identity is rewritten.

---

## 1. Create the Open API application

1. Sign in at <https://openapi.ctrader.com> with your cTrader ID (create a
   free demo account at your broker of choice first if you don't have one).
2. Open **My Apps** → create an application.
3. Choose scope **`accounts`** (view only).
4. Copy the **Client ID** and **Client Secret**.

## 2. Get an access token (Playground — no OAuth UI needed)

1. In the same developer portal, open the app's **Playground**.
2. Authorize with scope `accounts` — you get an **access token** valid ~30
   days. (If the flow also returns a **refresh token**, keep it: see
   [Token refresh](#9-token-refresh).)
3. You do **not** need redirect URIs, login flows, or any OAuth UI for this
   pipeline.

## 3. Apply the database migration

From this repo (or paste `supabase/migrations/20261224000016_ctrader_xauusd_feed.sql`
into the Supabase SQL editor):

```bash
supabase link --project-ref <PROJECT-REF>
supabase db push
```

This creates `xauusd_candles`, `ctrader_meta`, read-only anon policies, and
adds `xauusd_candles` to the `supabase_realtime` publication.

## 4. Store the secrets

```bash
supabase secrets set \
  CTRADER_CLIENT_ID="<client-id>" \
  CTRADER_CLIENT_SECRET="<client-secret>" \
  CTRADER_ACCESS_TOKEN="<access-token>" \
  CTRADER_ACCOUNT_ID="<ctid-trader-account-id>"   # optional — see step 6
```

| Secret | Required | Purpose |
|---|---|---|
| `CTRADER_CLIENT_ID` / `CTRADER_CLIENT_SECRET` | yes | ApplicationAuthReq (2100) |
| `CTRADER_ACCESS_TOKEN` | yes | AccountAuthReq (2102) + account list (2149) |
| `CTRADER_ACCOUNT_ID` | only if ambiguous | Pins the trading account id |
| `CTRADER_HOST` | no | default `wss://demo.ctraderapi.com:5036`; live is `wss://live.ctraderapi.com:5036` |
| `CTRADER_SYMBOL_NAME` | no | default `XAUUSD`; override if your broker lists e.g. `GOLD` |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided to Edge Functions
by the platform — do not set them manually. **Never** put these secrets in
Vercel env vars or in the database: `ctrader_meta` only stores the non-sensitive
symbol id / digits.

## 5. Deploy the Edge Function

```bash
supabase functions deploy xauusd-sync
```

No `--no-verify-jwt` needed: callers authenticate with any valid Supabase JWT
(anon or service role key).

## 6. One-time verification

**a) Probe the token and pick the account:**

```bash
curl -s "https://<PROJECT-REF>.supabase.co/functions/v1/xauusd-sync?action=accounts" \
  -H "Authorization: Bearer <SERVICE_ROLE_KEY>"
```

Expected: `"viewOnly": true`, your demo account listed, and `"selected"` set.
If `selectionError` is `CTRADER_ACCOUNT_AMBIGUOUS`, copy the right account's
`id` into `CTRADER_ACCOUNT_ID` (step 4) and re-run. If the account lives on a
different host than `CTRADER_HOST` (demo vs live), set `CTRADER_HOST`
accordingly.

**b) Run the sync once** (also auto-discovers the symbol on first run):

```bash
curl -s -X POST "https://<PROJECT-REF>.supabase.co/functions/v1/xauusd-sync?action=sync" \
  -H "Authorization: Bearer <SERVICE_ROLE_KEY>" -H "Content-Type: application/json" -d '{}'
```

Expected: `"ok": true`, `"discovered": true`, `"written": N`, and rows in
`public.xauusd_candles`:

```sql
select ts, o, h, l, c, volume from public.xauusd_candles order by ts desc limit 5;
select * from public.ctrader_meta;   -- "symbol" = {symbolId, digits, …}, "last_sync"
```

The symbol lookup (`ProtoOASymbolsListReq` → find `XAUUSD` →
`ProtoOASymbolByIdReq` for `digits`) runs automatically once and is cached in
`ctrader_meta.symbol`. Force a re-run with `?action=discover`.

## 7. Schedule every minute with cron-job.org

This repo schedules sub-hourly jobs with the free external scheduler
[cron-job.org](https://cron-job.org) (60 executions/hour, custom headers and
POST supported, 30s per-request timeout) — the same way
`/api/gold-intensity/ingest` is triggered every 5 minutes. Vercel's own
schedule is only used for the 15-minute scanner.

**One-time env:** set `CRON_SECRET` on the Vercel project (any long random
string) and redeploy — the route fails closed without it.

**Create the job** (dashboard → *Create cronjob*):

| Field | Value |
|---|---|
| URL | `https://<VERCEL-PROJECT>.vercel.app/api/cron/ctrader-sync` |
| Request method | `POST` |
| Headers | `Authorization: Bearer <CRON_SECRET>` |
| Schedule | every minute (`minutes: [-1]` / "every minute"), your timezone |
| Request body | empty |

Then press **Test Run** — expect HTTP 200 with `"ok": true` and
`"written": N` (or `"written": 0` on weekends). The job's execution history
(response code + body, kept 2 days) is your per-minute observability; enable
the failure email notification so an expired cTrader token pages you instead
of failing silently.

What happens each minute:

1. cron-job.org `POST /api/cron/ctrader-sync` with `Bearer $CRON_SECRET`
   (`app/api/cron/ctrader-sync/route.ts`, timing-safe compare).
2. The route server-side invokes the `xauusd-sync` Edge Function with the
   Supabase service-role key — that key never reaches cron-job.org.
3. The function runs the 3–5s socket flow and upserts only changed bars.
   The route aborts at 25s so cron-job.org's 30s cutoff is never hit blind.

### Alternative: Supabase-side pg_cron (no third party)

If you prefer not to depend on an external scheduler, run once in the SQL
editor (or `psql`):

```sql
create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'xauusd-sync',
  '* * * * *',
  $$
  select net.http_post(
    url := 'https://<PROJECT-REF>.supabase.co/functions/v1/xauusd-sync?action=sync',
    headers := jsonb_build_object(
      'Content-Type',  'application/json',
      'Authorization', 'Bearer <SERVICE_ROLE_KEY>'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  ) as request_id;
  $$
);
```

Notes for this variant:

- The service-role key is stored inside the pg_cron job definition (superuser
  readable only). This is the standard Supabase pg_net pattern.
- Each run is 3–5s, so consecutive jobs never overlap. To inspect or stop:
  `select * from cron.job where jobname = 'xauusd-sync';` and
  `select cron.unschedule('xauusd-sync');`.
- Weekend/holiday runs return `"fetched": 0, "written": 0` — that is normal.
- Don't run both schedulers at once; one minute-level job is enough (the
  upsert is idempotent, but two would double the socket connections for no
  benefit).

## 8. Backfill history (optional)

`action=backfill` pages through history 1000 bars at a time (respecting the
broker's ~5 historical requests/second), stops at a 100s budget, and returns a
`nextTo` cursor to resume:

```bash
# Import December M1 bars; loop until "truncated" is false:
curl -s -X POST "https://<PROJECT-REF>.supabase.co/functions/v1/xauusd-sync?action=backfill&from=2026-12-01T00:00:00Z&to=2026-12-24T00:00:00Z&period=M1" \
  -H "Authorization: Bearer <SERVICE_ROLE_KEY>" -H "Content-Type: application/json" -d '{}'
```

```bash
# Resume loop (bash):
NEXT="2026-12-24T00:00:00Z"
while [ -n "$NEXT" ]; do
  RESP=$(curl -s -X POST "https://<PROJECT-REF>.supabase.co/functions/v1/xauusd-sync?action=backfill&from=2026-12-01T00:00:00Z&to=${NEXT}&period=M1" \
    -H "Authorization: Bearer <SERVICE_ROLE_KEY>" -H "Content-Type: application/json" -d '{}')
  echo "$RESP"
  NEXT=$(echo "$RESP" | sed -n 's/.*"nextTo": *"\([^"]*\)".*/\1/p')
  [ "$(echo "$RESP" | grep -c '"truncated": false')" -gt 0 ] && NEXT=""
  sleep 2
done
```

Supported periods: `M1 M5 M15 M30 H1 H4 D1`. One year of M1 ≈ 526 requests
≈ a few minutes of looped calls. Backfill upserts are conflict-safe — run it
any time, even after the cron is live.

## 9. Token refresh

Access tokens from the Playground last ~30 days. If your app flow issued a
refresh token, mint a new access token with:

```bash
curl -s -G 'https://openapi.ctrader.com/apps/token' \
  --data-urlencode 'grant_type=refresh_token' \
  --data-urlencode "refresh_token=$REFRESH_TOKEN" \
  --data-urlencode "client_id=$CTRADER_CLIENT_ID" \
  --data-urlencode "client_secret=$CTRADER_CLIENT_SECRET"
# → {"access_token": "...", "refresh_token": "...", "expires_in": ...}

supabase secrets set CTRADER_ACCESS_TOKEN="<new-access-token>"
```

Without a refresh token, re-copy the access token from the Playground before
it expires (set a personal reminder at day ~25). Expired tokens surface as
`INVALID_TOKEN`/auth errors from `?action=sync` — the cron keeps firing but
writes nothing until the secret is updated.

## 10. See it live

Open **`/ctrader`**: history loads once, then Supabase Realtime
(`postgres_changes` on `xauusd_candles`) keeps the chart updating. The badge
shows LIVE / CONNECTING / OFFLINE; a fresh page load re-reads the table, so
the chart is always consistent even if Realtime reconnects.

---

## Price decoding (the one real gotcha)

cTrader trendbars are delta-encoded: `open = low + deltaOpen`,
`high = low + deltaHigh`, `close = low + deltaClose`, with `low` itself
absolute. **All of these are integers in a fixed 1/100000 price scale** —
verified against Spotware's proto comments (`relativeStopLoss`: "1/100000 of
unit of a price. e.g. 53423782 means 534.23782") and multiple production
feeds. The symbol's `digits` (e.g. 2 for XAUUSD) is the **display precision**
the decoded prices are rounded to — *not* the divisor.

```ts
const PRICE_SCALE = 100_000                       // fixed protocol scale
const low  = rawLow / PRICE_SCALE                 // 204550000 → 2045.50
const open = (rawLow + raw.deltaOpen) / PRICE_SCALE
// digits=2 → round to 2 decimals for storage/display
```

Other facts worth remembering:

- **`symbolId` is broker-specific** — never hardcode it. It is discovered
  once and stored in `ctrader_meta`.
- **Bar open time** is `utcTimestampInMinutes * 60000`.
- **Session times are broker-dependent** — demo gold bars may start at a
  slightly different hour than another broker's.
- **Historical rate limit** ~5 req/s — the backfill spaces requests 250ms.
- **Trendbar span limits** differ per period; on `INCORRECT_BOUNDARIES` the
  backfill halves its window automatically.

## Troubleshooting

| Symptom / error code | Meaning | Fix |
|---|---|---|
| `CTRADER_MISSING_SECRET_*` | A required secret is unset | `supabase secrets set …` (step 4), redeploy not needed |
| `CTRADER_ACCOUNT_AMBIGUOUS` | Token grants several same-environment accounts | Set `CTRADER_ACCOUNT_ID` |
| `CTRADER_ACCOUNT_NOT_IN_TOKEN` | Pinned account not on this token | Fix `CTRADER_ACCOUNT_ID` or re-authorize |
| `CTRADER_SYMBOL_NOT_FOUND` | Broker doesn't list `XAUUSD` under that name | Set `CTRADER_SYMBOL_NAME` (e.g. `GOLD`), then `?action=discover` |
| `CTRADER_SYMBOL_AMBIGUOUS` | Multiple name matches | Rename the target to the exact broker symbol |
| `INVALID_TOKEN` / auth error (2142) | Access token expired/revoked | Section 9 — refresh the secret |
| `INCORRECT_BOUNDARIES` | Requested time span too large for the period | Backfill auto-halves; manual syncs don't hit this |
| `CTRADER_PROVENANCE_MISMATCH` | Response for a different account/symbol | Check `CTRADER_ACCOUNT_ID` / host environment |
| `CTRADER_OPERATION_NOT_ALLOWED` | Someone asked the transport to send a non-read message | By design — this pipeline never trades |
| cron route returns 401 | `CRON_SECRET` mismatch between Vercel and the cron-job.org header | Make both sides the same string, redeploy Vercel, re-test |
| cron route returns 500 "CRON_SECRET is not set" | Vercel env missing | Set `CRON_SECRET` and redeploy |
| cron route returns 502 "unreachable or timed out" | Edge Function deploy missing or slow | `supabase functions deploy xauusd-sync`, check function logs |
| cron-job.org job shows failures | Scheduler-side (URL, header, network) | Use the job's execution history + Test Run; enable failure emails |
| chart says "No cTrader candles yet" | Table empty | Run `?action=sync` once, confirm the cron-job.org job is enabled |
| badge stuck OFFLINE | Realtime channel dropped | It auto-retries every 5s; check `supabase_realtime` publication |

## Files

| File | Role |
|---|---|
| `supabase/migrations/20261224000016_ctrader_xauusd_feed.sql` | Tables, RLS, Realtime publication |
| `supabase/functions/xauusd-sync/index.ts` | Edge Function: sync / discover / accounts / backfill |
| `supabase/functions/xauusd-sync/ctrader.ts` | Read-only JSON transport + decoders (shared with tests) |
| `lib/ctraderFeed.ts` | Browser history reads + Realtime subscription |
| `app/components/XauusdLiveChart.tsx`, `app/ctrader/page.tsx` | The `/ctrader` live chart |
| `app/api/cron/ctrader-sync/route.ts` | cron-job.org entry point: `CRON_SECRET` → Edge Function |
| `tests/ctrader.test.ts` | Protocol/decode/session tests (mock socket, no network) |
| `tests/ctrader-cron.test.ts` | Cron route auth + forwarding tests (mocked fetch) |
