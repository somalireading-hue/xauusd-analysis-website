# XAU/USD Smart Money Concepts Scanner — cloud-native

Runs the **XAU/USD Smart Money Concepts (SMC)** scanner and chart viewer in the
cloud: **Next.js on Vercel** (dashboard) + **Supabase** (PostgreSQL cache + signal
log) + a **Python SMC service** (Vercel serverless, `smartmoneyconcepts`).

No local device is required 24/7 — a Vercel Cron Job fetches 1H and 4H candles,
runs the market-structure analysis, and writes the results to Supabase every
~hour. The dashboard reads the cached state, so it loads instantly for the bot
and the browser without burning API credits.

## Architecture

```
                 ┌──────────────────────────────────────────────┐
                 │  Vercel (Next.js)  xauusd-analysis-website  │
                 │                                              │
  Vercel cron ──▶ │  /api/cron/scan-xauusd                      │
  (hourly)       │      │                                     │
                 │      │ HTTP POST /api/analyze              │
                 │      ▼                                     │
                 │  ┌────────────────────────────┐            │
                 │  │ Python service              │            │
                 │  │ (smartmoneyconcepts)        │            │
                 │  │ swings → BOS/CHOCH → OB/FVG│            │
                 │  │ → liquidity → waves →       │            │
                 │  │   confluence signals        │            │
                 │  └────────────────────────────┘            │
                 │      │ shared Supabase client (service role)│
                 │      ▼                                     │
                 │  Supabase ── candles · swings · BOS/CHOCH · │
                 │  order_blocks · fvgs · liquidity_zones ·   │
                 │  previous_high_low · wave_swings ·         │
                 │  signals · scan_runs · cache_meta          │
                 │                                             │
                 │  Dashboard (server components) ◀────────────┤
                 │  lightweight-charts                          │
                 └──────────────────────────────────────────────┘
```

- **Dashboard** — server-rendered `app/page.tsx` showing four panels:
  **HMS** (top-left), **Liq Contour Map** (top-right), **Market Waves Pro**
  (bottom-left) and the **Signal Engine / Confluence Log** (bottom-right).
- **Cron** — `app/api/cron/scan-xauusd/route.ts` (Vercel Cron, hourly) calls the
  Python service over HTTP and persists every interval's snapshot into Supabase.
- **Python service** — zero-config Vercel Python function (`service/api/analyze.py`,
  project root directory `service/`, framework auto-detected, no Flask/Next.js
  preset). Compute-only — it never writes to the database.
  **Repo note:** the service is meant to live in a standalone repo
  (`somalireading-hue/xauusd-analysis-service`). The standalone repo exists, but
  the integration currently has no write access to it, so the service currently
  lives in this repo's `service/` directory (Vercel Services pattern: one repo,
  two projects). To move it: grant the integration write access to the new repo,
  then push the `service/` directory contents to it and re-point the service
  project.

## Environment

| Variable | Where | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | dashboard | public Supabase URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | dashboard | public, RLS read-only anon key |
| `SUPABASE_URL` | dashboard | server-side cron writer |
| `SUPABASE_SERVICE_ROLE_KEY` | dashboard | **sensitive** — cron writer, never exposed to the browser |
| `CRON_SECRET` | dashboard | **sensitive** — Vercel Cron sends `Authorization: Bearer <CRON_SECRET>` |
| `PYTHON_SERVICE_URL` | dashboard | base URL of the Python service — **set after the service deploys** |
| `TWELVE_DATA_API_KEY` | service (optional) | spot XAU/USD candles; without it the service returns futures-only data |

## Deploy runbook

Both Vercel projects are **sourceless** in this account (created via the API —
they do not auto-deploy from git pushes), so deployments are triggered manually:

1. Run `npm run build` and `pytest service/tests -q` (or `npm run build` on Vercel).
2. Push the branch to GitHub — the repo is the source of truth for both projects.
3. In the Vercel dashboard, trigger a deployment of the dashboard project
   (`xauusd-analysis-website`, framework Next.js) from the branch, then deploy the
   Python service project (`xauusd-smc-service`, root directory `service/`).
   Alternatively deploy from the CLI: `vercel deploy`.
4. Verify the service deployed — hit `https://<service>.vercel.app/api/analyze`
   with `GET` (should return `{"ok":true,...}`).
5. Set `PYTHON_SERVICE_URL` = the service's base URL (no trailing slash) on the
   dashboard project.
6. Trigger a manual scan:
   `curl -X GET https://<dashboard>/api/cron/scan-xauusd -H "Authorization: Bearer $CRON_SECRET"`
   — or let the hourly Vercel Cron do it.
7. Open the dashboard — it reads the Supabase cache.

## Development

```bash
npm install
npm run dev        # dashboard (needs SUPABASE_URL + anon key in .env.local)
npm run build      # production build
pytest service/tests -q   # Python service tests
```

Dashboard renders a clear "Supabase is not configured" banner when the
environment variables are missing — it never crashes.

## Data model (Supabase)

`supabase/migrations/20261218000001_init.sql` — candles, swings, BOS/CHOCH,
order_blocks, fvgs, liquidity_zones, previous_high_low, wave_swings, signals,
scan_runs, cache_meta (+ indexes, RLS read-only for `anon`, service-role-only
writes). Migration `20261218000002_scan_runs_indicator_columns.sql` adds the
momentum/wave_direction/exhaustion/latest_close columns to `scan_runs`.

## What the dashboard shows (the 4 indicators)

| Panel | Source | What it renders |
|---|---|---|
| **HMS** Holographic Microstructure | swings + BOS/CHOCH + OB + FVG | candles with structure markers, order-block/FVG price lines, floating summary (Flow / Struct / Wave / Liquid / Diverg) |
| **Liq Contour Map** | liquidity zones + swing-high/low clusters | PDH/PDL/EQH-EQL price lines, liquidity-zone lines (swept vs unswept), sweep markers |
| **Market Waves Pro** | wave_swings + RSI + momentum | wave-swing markers (exhaustion flagged), Wave / Momentum / RSI / Exhaustion status card |
| **Signal Engine / Confluence Log** | signals table | SCAN / SWEEP / SIGNAL events with a **3-way confluence badge** when microstructure + liquidity + waves all agree |

## Honest status / limitations

- **Verified here**: production build (Next.js), the service engine (pytest, 6/6
  against synthetic OHLCV), dashboard render (HTTP 200, all four panels, graceful
  no-config state), Vercel projects created, Supabase schema applied (+ column
  migration), env vars provisioned.
- **Needs a real deploy to fully verify**: the cron running against the live
  Python service, and the service fetching live yfinance candles (needs outbound
  network from Vercel, which the sandbox does not have for Yahoo Finance).
- The HMS summary metrics (Flow / Struct / Liquid / Diverg) are transparent
  heuristics over the cached rows — they are honest read-outs, not
  predictions.
- The blueprint's exact hybrid pattern (`/api/analyze.py` inside the Next.js
  project) is **not supported by Vercel** (framework preset takes precedence;
  see Vercel docs "Python Functions in the /api Directory") — this repo uses
  the documented Services pattern instead: one repo, two Vercel projects, one
  service project with `root_directory: service`.
