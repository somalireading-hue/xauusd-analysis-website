# 08 — cTrader M1 feed & `/ctrader` report

Data-only pipeline: cTrader Open API → Supabase `xauusd_candles` (M1) →
Realtime → `/ctrader` chart. Full setup runbook: `docs/CTRADER_SETUP.md`
(read it before touching this area). Cost $0; transport is **read-only by
construction** (6 whitelisted payload types; an order message cannot be sent).

## Flow

```text
cron-job.org (every minute, POST + Bearer CRON_SECRET)
  → POST /api/cron/ctrader-sync (app/api/cron/ctrader-sync/route.ts, 25s abort)
  → Supabase Edge Function xauusd-sync (service-role key server-side only)
      wss://demo.ctraderapi.com:5036 (JSON, no protobuf)
      ApplicationAuthReq(2100) → AccountAuthReq(2102)
      → GetTrendbarsReq(2137) M1×10 → decode → upsert changed rows
  → public.xauusd_candles (Realtime publication)
  → /ctrader (lib/ctraderFeed.ts + XauusdLiveChart.tsx)
```

Stateless 3–5s socket per run; weekend/holiday ⇒ `fetched/written 0` (normal).

## Files

| File | Role |
|---|---|
| `supabase/functions/xauusd-sync/ctrader.ts` (678) | JSON transport, auth, account/symbol discovery, trendbar decode. **Price decode gotcha:** delta-encoded integers at fixed `PRICE_SCALE=100_000`; symbol `digits` (2) is display rounding only, never the divisor. `symbolId` broker-specific → discovered once into `ctrader_meta`, never hardcoded |
| `supabase/functions/xauusd-sync/index.ts` (539) | Actions `sync` (default) / `discover` / `accounts` / `backfill` (1000-bar pages, 100s budget + `nextTo` cursor, auto-halves on `INCORRECT_BOUNDARIES`, ~5 req/s spacing); symbol auto-discovery cached in `ctrader_meta` |
| `app/api/cron/ctrader-sync/route.ts` (106) | External-scheduler entry; timing-safe `CRON_SECRET`; invokes function with service-role key so cron-job.org never holds it |
| `lib/ctraderFeed.ts` (85) | Browser: `fetchXauusdCandles(limit=400)` + `subscribeXauusdCandles` (INSERT=new bar, UPDATE=final close); badge `connecting|live|offline`, 5s retry |
| `app/components/XauusdLiveChart.tsx` (256) + `app/ctrader/page.tsx` | Live chart (fresh load always re-reads the table) |
| Migration `20261224000016` | `xauusd_candles`, `ctrader_meta`, anon-select RLS, Realtime publication |

Separateness is deliberate: `public.candles` enforces `GC=F/futures` /
`XAU/USD/spot` (migration 014); cTrader is a third feed with its own table so
no legacy identity is rewritten. Volume = **broker tick volume** only.

## Secrets & token lifecycle

Edge secrets only (`supabase secrets set`, never Vercel/DB/Git):
`CTRADER_CLIENT_ID/SECRET`, `CTRADER_ACCESS_TOKEN` (~30-day playground token,
scope **`accounts`** view-only — never `trading`), optional
`CTRADER_ACCOUNT_ID` (pin when token grants several accounts →
`CTRADER_ACCOUNT_AMBIGUOUS`), `CTRADER_HOST`, `CTRADER_SYMBOL_NAME`
(default `XAUUSD`). Refresh via `openapi.ctrader.com/apps/token`
(`docs/CTRADER_SETUP.md` §9); expired ⇒ `INVALID_TOKEN` errors while cron
keeps firing. Deploy: `supabase functions deploy xauusd-sync` (keep
`verify_jwt=true`) or the manual GitHub workflow (report 13).

## ⛔ Critical gotchas

1. **Never call the old deployed `backfill` with H1/M15/M5/H4** — v1 upserts
   *every* period into the M1-only table keyed by timestamp, overwriting M1
   bars. Period-separated writer (→ `xauusd_analysis_candles`) exists in-repo
   (PR #15) but needs the multi-file deploy; see report 10/13. Supported
   backfill periods once deployed: `M1 M5 M15 M30 H1 H4 D1`.
2. **`verify_jwt=true` ≠ service-role auth.** The deployed handler historically
   accepted any valid JWT (incl. anon) for `sync`/`backfill`. In-repo guard:
   service-role-only POST check (`index.ts:494ff`, `SUPABASE_SERVICE_ROLE_KEY`
   compare) — **not deployed**; do not invoke write actions with an anon key.
   Tests pin both behaviors (`tests/intelligence-edge-auth.test.ts`,
   `tests/intelligence-backfill-guard.test.ts`) — read them before deploying.
3. Session hours are broker-dependent; demo ≠ live. Verify `CTRADER_HOST`
   environment matches the token's accounts (`CTRADER_PROVENANCE_MISMATCH`).

**Tests:** `tests/ctrader.test.ts` (443, mock socket), `tests/ctrader-cron.test.ts` (214).
