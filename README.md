# XAU/USD Smart Money Concepts Scanner — cloud-native

Runs the **XAU/USD Smart Money Concepts (SMC)** scanner and chart viewer in the
cloud: **Next.js on Vercel** (dashboard) + **Supabase** (PostgreSQL cache + signal
log) + a **Python SMC service** (Vercel serverless, `smartmoneyconcepts`).

No local device is required 24/7 — a Vercel Cron Job fetches 1H and 4H candles,
runs the market-structure analysis, and writes the results to Supabase every
~hour. The dashboard reads cached candles for its charts; the separate current-quote
header uses provider requests (including Twelve Data API credits) and shows their
check times rather than treating cached candles as live ticks.

## Causal research audit — no strategy promoted

See **[`docs/QUANT_AUDIT.md`](docs/QUANT_AUDIT.md)** for the 2026-12-18 causal
engine review, nested walk-forward results, frozen-config external evaluation,
feed/cost limitations, freeze-hash verification, and reproducible drivers.
**No candidate passed the promotion gates.** The production scanner still uses
the legacy full-frame `smartmoneyconcepts` engine; its signals and `last.close`
risk levels are reference output, not causally validated executions. The
GetData external sample has already been evaluated and must not be reused for
retuning or a fresh-OOS claim. Feed labels now identify the last-scan provider,
but stored futures/spot history is not feed-aligned and no Supabase strategy
schema was promoted.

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
  The header shows the existing XAU/USD chart ticker plus current-only Gold spot
  (`XAU/USD`) and Gold futures (`GC=F`) cards directly below it. Those cards
  auto-refresh once per minute, show provider/check times, and are never charted.
  A source-aware last-scan feed badge, timeframe toggle (1H/4H), manual Run Scan
  trigger and a full-width
  **Risk · ATR(14)** strip — entry (last close), stop (1.5 × ATR) and
  TP1/TP2/TP3 in risk multiples (1× / 2× / 3×), composited from the latest
  confluence verdict and current bias. Reference levels for manual sizing — not an order.
- **Cron** — `app/api/cron/scan-xauusd/route.ts` (Vercel Cron, hourly) calls the
  Python service over HTTP and persists every interval's snapshot into Supabase.
- **Python service** — zero-config Vercel Python functions (`service/api/analyze.py`
  and `service/api/quotes.py`, project root directory `service/`, framework
  auto-detected, no Flask/Next.js preset). Compute-only — they never write to the
  database. `GET /api/quotes` supplies the two current-only header cards through
  the dashboard's server-only `/api/quotes` route; it returns no historical series.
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
| `PYTHON_SERVICE_URL` | dashboard | production/base URL of the Python service — **set after the service deploys** |
| `PYTHON_SERVICE_URL_PREVIEW` | dashboard preview only | optional branch-scoped service preview URL; used only when `VERCEL_ENV=preview`, never in production |
| `TWELVE_DATA_API_KEY` | service (optional) | spot XAU/USD candles and current `/price` quotes; current-price requests consume API credits |

## Deploy runbook

The repo is the source of truth for both projects; pushes to the branch trigger
auto-deployments (preview). The production deployment is triggered explicitly
(production target from the branch) since the branch is not `main`.

1. `npm test && npm run typecheck && npm run build` and `PYTHONPATH=service pytest service/tests -q` (or let Vercel build). The UI tests use Node 22's built-in TypeScript stripping.
2. For an isolated branch preview, set `PYTHON_SERVICE_URL_PREVIEW` to the service's branch URL with target `preview` and the current `git_branch`. Push the branch to GitHub — this creates preview deployments on both projects. Do not point the production `PYTHON_SERVICE_URL` at a preview deployment.
3. Trigger production deployments of the dashboard and the Python service from
   the branch (production target, then verify both are `READY`/`PROMOTED`).
4. Verify the service — `GET /api/analyze` on the service URL (should return
   `{"ok":true,...}`).
5. Set `PYTHON_SERVICE_URL` = the service production URL on the dashboard project
   (once set, rebuild the dashboard so it's baked in).
6. Trigger a manual scan:
   `curl -X GET https://<dashboard>/api/cron/scan-xauusd -H "Authorization: Bearer $CRON_SECRET"`
   — or let the (daily) Vercel Cron do it.
7. Open the dashboard — it reads the Supabase cache.

## Development

```bash
npm install
npm run dev        # dashboard (needs SUPABASE_URL + anon key in .env.local)
npm test           # chart/signal, scan persistence/routing, and timestamp regressions (Node 22+)
npm run build      # production build
PYTHONPATH=service pytest service/tests -q   # Python service + research tests
```

Dashboard renders a clear "Supabase is not configured" banner when the
environment variables are missing — it never crashes.

## Data model (Supabase)

`supabase/migrations/20261218000001_init.sql` — candles, swings, BOS/CHOCH,
order_blocks, fvgs, liquidity_zones, previous_high_low, wave_swings, signals,
scan_runs, cache_meta (+ indexes, RLS read-only for `anon`, service-role-only
writes). Migration `20261218000002_scan_runs_indicator_columns.sql` adds the
momentum/wave_direction/exhaustion/latest_close columns to `scan_runs`.

Snapshot rows use the service's validated actual identity (`GC=F` for futures or
`XAU/USD` for spot), not merely the requested symbol. Future bar-open timestamps
and symbol/source mismatches are rejected before persistence. Legacy mislabeled
rows are read in place for compatibility and are not automatically migrated.

## What the dashboard shows (the 4 indicators)

| Panel | Source | What it renders |
|---|---|---|
| **HMS** Holographic Microstructure | swings + BOS/CHOCH + OB + FVG | candles with structure markers, order-block/FVG price lines, floating summary (Flow / Struct / Wave / Liquid / Diverg) |
| **Liq Contour Map** | liquidity zones + swing-high/low clusters | PDH/PDL/EQH-EQL price lines, liquidity-zone lines (swept vs unswept), sweep markers |
| **Market Waves Pro** | wave_swings + RSI + momentum | wave-swing markers (exhaustion flagged), Wave / Momentum / RSI / Exhaustion status card |
| **Signal Engine / Confluence Log** | signals table + swings | SCAN / SWEEP / SIGNAL log rows and same-bar chart markers (specific signals replace swing markers on their bar), with a **3-way confluence badge** when microstructure + liquidity + waves all agree |

## Honest status / limitations

- **Earlier baseline verification** (the current research evidence and limits are
  in the audit above): production build (Next.js), the baseline service engine
  (pytest, 6/6 against synthetic OHLCV), dashboard render (HTTP 200, all four panels, graceful
  no-config state), Vercel projects created (dashboard + Python service, production
  deployments READY), Supabase schema applied (+ column migration), env vars
  provisioned.
- **Deployed** (2026-12-18, branch `arena/9da3eca3-xauusd-analysis-website`):
  - dashboard `xauusd-analysis-website` (Next.js, production) —
    https://xauusd-analysis-website-somalireading-2111.vercel.app
    (cron `0 0 * * *` registered, `PYTHON_SERVICE_URL` = the service production URL)
  - service `xauusd-smc-service` (Python, production, root `service/`) —
    https://xauusd-smc-service-somalireading-2111.vercel.app
    (`POST /api/analyze`, `maxDuration: 60`, `memory: 1024`)
- **Needs the user / the live cron to fully verify**: the first scheduled scan
  (the cron runs once per day at 00:00 UTC; the route has a 30-minute re-fetch
  guard, so overlapping runs are cheap no-ops) and the service fetching live yfinance candles (outbound from Vercel —
  the sandbox has none). Trigger one immediately with:
  `curl -X GET https://xauusd-analysis-website-somalireading-2111.vercel.app/api/cron/scan-xauusd -H "Authorization: Bearer $CRON_SECRET"`
  — then confirm rows in Supabase (`scan_runs`, `candles`, `signals`) and that the
  dashboard shows all four panels.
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
