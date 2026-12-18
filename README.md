# XAU/USD Smart Money Concepts Scanner — cloud-native

Runs the **XAU/USD Smart Money Concepts (SMC)** scanner and chart viewer in the
cloud: **Next.js on Vercel** (dashboard) + **Supabase** (PostgreSQL cache + signal
log) + a **Python SMC service** (Vercel serverless, `smartmoneyconcepts`).

No local device is required 24/7 — a Vercel static Schedule fetches 1H and 4H
candles, runs the market-structure analysis, and writes the results to Supabase.
The schedule in `vercel.json` runs every 15 minutes (Hobby uses a 15-minute
jitter window); the database claim skips intervals whose latest closed candle
was already saved. Manual scans use the same path. The dashboard reads the
cached state, so it loads instantly for the bot and the browser without burning
API credits.

## Architecture

```
                 ┌──────────────────────────────────────────────┐
                 │  Vercel (Next.js)  xauusd-analysis-website  │
                 │                                              │
  Vercel Schedule ──▶ │  /api/cron/scan-xauusd                   │
  (scheduled)    │      │                                     │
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

- **Dashboard** — server-rendered `app/page.tsx`, institutional dark-mode (`#0b0e14`
  obsidian, slate `#1e293b` borders, JetBrains Mono / Fira Code), four panels:
  **HMS** (top-left): candlesticks + translucent order-block/FVG zones + dashed
  BOS/CHoCH level lines with labels + floating glassmorphic MICROSTRUCTURE HUD
  (Flow / Struct / Wave / Liquid / Diverg + RSI).
  **Liquidity Contour Map** (top-right): glowing full-width amber/blue bands over
  swing-level clusters (stronger when unmitigated), PDH/PDL/EQH/EQL dashed lines,
  swept-level `SWEPT` markers.
  **Market Waves Pro** (bottom-left): dual-EMA 20/50 cyan→purple gradient ribbon,
  momentum-swing markers, exhaustion flags, floating WAVES glass badge
  (state / momentum / RSI / EMA slope / exhaustion risk).
  **Signal Engine // 3-way confluence** (bottom-right): `[STRUCT]` `[LIQ]` `[WAVES]`
  status lights + terminal log streaming SCAN/SWEEP/SIGNAL rows with neon ALERT
  rows (glowing border) + browser toast on 3/3 agreement.
  The header shows a live spot ticker, feed badge (`GC=F Volume` / `TwelveData`),
  timeframe toggle (1H/4H), a manual Run Scan trigger and a full-width
  **Risk · ATR(14)** strip — when Account 04 (3/3 + matching momentum) passes
  every rule on the latest candle, it shows a paper entry, stop (1.5 × ATR) and
  TP1/TP2/TP3 in risk multiples (1× / 2× / 3×). Otherwise it says **NO TRADE**
  and hides all actionable prices and chart levels. Reference only — not an order.
- **Schedule** — `app/api/cron/scan-xauusd/route.ts` (static Schedule in
  `vercel.json`) calls the Python service over HTTP and persists every changed
  interval's snapshot into Supabase. It remains scan-sampled, not tick-continuous.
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

## Nine-account strategy lab and paper history

The dashboard’s **Strategy Lab** compares nine virtual accounts on the same cached
candles. Account 04 (`3/3 + Momentum`) is the default for the actionable plan;
the other accounts are research comparisons, not alternative live recommendations.

- Walk-forward setups use only the prefix available at each signal close and enter
  at the next candle’s open. Forming rows are excluded and disclosed; future-opening,
  invalid, duplicate, or analysis-error backtest input is rejected before persistence.
- Dashboard and backtest history share one Supabase reader that queries
  `source=futures` and validates every returned row again. Actionable setups also
  require a latest `ok`/`futures` scan and futures-labeled candles. Service OHLCV
  may omit row-level source labels, but an explicit non-futures label is rejected.
  Duplicate timestamps are excluded from the validated series and strict consumers
  reject the input rather than letting the last duplicate silently win.
- Common hypothetical assumptions: $10,000 starting equity per account, 1% equity
  risk, 1.5 ATR stop, 2R target, 0.02% adverse slippage per fill, and stop-first
  handling when one OHLC bar touches both exits.
- Rankings use realized + open hypothetical P&L, require at least five closed
  trades, and are disabled for runs with analysis errors. Drawdown includes open
  mark-to-market P&L. Zero-trade accounts are shown honestly, never crowned.
- **Backtest positions** are append-only hypothetical runs. **Ongoing paper
  journal** rows are recorded by manual/scheduled scans as pending → open → closed;
  transition events are append-only. Neither view represents brokerage executions
  or real-money positions. Overwritten legacy signals are not reconstructed as
  executed history.
- Apply `supabase/migrations/20261218000003_strategy_lab.sql` through
  `20261218000011_scan_phase_and_cache_cleanup.sql` in order before deploying the
  dashboard and Python service. The service remains compute-only; Next.js routes
  persist the virtual results with the server-side Supabase client.

Run checks with `npm run typecheck`, `npm test`, `npm run build`, and
`.venv/bin/pytest service/tests -q` (or `pytest service/tests -q` in the service
Python environment).

## Environment

| Variable | Where | Notes |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | dashboard | public Supabase URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | dashboard | public, RLS read-only anon key |
| `SUPABASE_URL` | dashboard | server-side Schedule/manual writer |
| `SUPABASE_SERVICE_ROLE_KEY` | dashboard | **sensitive** — Schedule/manual writer, never exposed to the browser |
| `CRON_SECRET` | dashboard | **sensitive** — Vercel Schedule sends `Authorization: Bearer <CRON_SECRET>` |
| `STRATEGY_ADMIN_KEY` | dashboard + service | **sensitive** — dedicated same-origin manual scan/backtest credential; never stored by the browser |
| `PYTHON_SERVICE_URL` | dashboard | base URL of the Python service — **set after the service deploys** |
| `SERVICE_BYPASS_SECRET` | dashboard (optional) | server-only Vercel protection bypass for service-to-service calls |
| `TWELVE_DATA_API_KEY` | service (optional) | legacy spot XAU/USD fallback; strategy-scan validation accepts only GC=F futures and rejects spot fallback |

## Deploy runbook

The repo is the source of truth for both projects; pushes to the branch trigger
auto-deployments (preview). The production deployment is triggered explicitly
(production target from the branch) since the branch is not `main`.

1. `npm run build` and `pytest service/tests -q` (or let Vercel build).
2. Push the branch to GitHub — this creates preview deployments on both projects.
3. Trigger production deployments of the dashboard and the Python service from
   the branch (production target, then verify both are `READY`/`PROMOTED`).
4. Verify the service — `GET /api/analyze` on the service URL (should return
   `{"ok":true,...}`).
5. Set `PYTHON_SERVICE_URL` = the service production URL on the dashboard project
   (once set, rebuild the dashboard so it's baked in).
6. Trigger a manual authenticated scan:
   `curl -X GET https://<dashboard>/api/cron/scan-xauusd -H "Authorization: Bearer $CRON_SECRET"`
   — or let the 15-minute Vercel Schedule do it. Browser manual scans and
   backtests use the separate `STRATEGY_ADMIN_KEY`, forwarded only server-side.
7. Open the dashboard — it reads the Supabase cache. Confirm the Schedule is
   registered on the production deployment; changing `vercel.json` alone does
   not alter an already-running deployment.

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

- **Local verification at this checkpoint**: Next.js production build, TypeScript
  typecheck, 25 TypeScript strategy/validator/scanner tests, and 26 Python service tests pass.
  Regression coverage includes mixed spot/futures rows, duplicate timestamps,
  a missing default account, malformed accounts, future rows, analysis errors,
  failed-scan claim reconciliation, and ambiguous save responses. Earlier no-save
  Chromium checks passed at 393/768/1440px. Mocked HTTP captures are not live-market
  proof.
- **Authorized Preview scan and database audit**: migrations through
  `20261218000011` are applied (`0011` version `20261218182523`). The single
  authorized manual Preview run completed as scan 63 (1H) and scan 62 (4H), both
  `ok`/`futures`, and atomically removed 12 stale 1H and four stale 4H rows. No
  manual cache deletion was performed. A read-only post-run audit found 471
  futures + 54 legacy spot 1H rows and 126 futures + 199 legacy spot 4H rows.
  The futures rows have distinct timestamps and zero invalid-OHLC or unclosed
  rows. Each latest scan has nine setups; default `full-momentum` is
  `valid=false` with 1/3 confluence on both intervals, while `direction-baseline`
  is valid. There are 18 virtual accounts, two paper positions, zero backtests,
  and no active operation claims. These are SQL facts, not authenticated browser
  proof.
- **Production baseline**: the previously promoted dashboard deployment is
  `dpl_C6YZAhZ36SQUWSmM5P14dJr6ir7V` at commit `4c4ce6b0d5c855216e560f9781885008e2618b9d`.
  No production promotion has been performed. The commit `809e7805034616b4fa98d0efa1d46fee4c278fdf`
  Preview builds were `READY`/`STAGED`; the source-hardening changes described
  above are not in that build. The production URLs are:
  - dashboard: https://xauusd-analysis-website-somalireading-2111.vercel.app
  - service: https://xauusd-smc-service-somalireading-2111.vercel.app
- **Preview runtime verification remains limited**: the one authorized manual
  run is complete and the Preview Schedule remains Disabled with no next run.
  Anonymous HTTP requests hit Vercel SSO, so `READY` builds and SQL audits do not
  prove authenticated dashboard behavior. Do not rerun a scan/backtest, enable
  recurrence, clean cache rows, apply another migration, or promote production
  without separate authorization. Manual admin writes remain disabled until
  `STRATEGY_ADMIN_KEY` is configured on both projects. A 15-minute Schedule with
  jitter is not a guarantee of execution at every candle close, and missed closes
  are not reconstructed as tick-continuous fills.
- **Not deployable from the sandbox**: pushing the service to the standalone
  repo `somalireading-hue/xauusd-analysis-service` is blocked by the integration
  (403, see the repo-layout note above). Service currently lives in this repo's
  `service/` directory.
- The HMS summary metrics (Flow / Struct / Liquid / Diverg) are transparent
  heuristics over the cached rows — they are honest read-outs, not
  predictions.
- The blueprint's exact hybrid pattern (`/api/analyze.py` inside the Next.js
  project) is **not supported by Vercel** (framework preset takes precedence;
  see Vercel docs "Python Functions in the /api Directory") — this repo uses
  the documented Services pattern instead: one repo, two Vercel projects, one
  service project with `root_directory: service`.
