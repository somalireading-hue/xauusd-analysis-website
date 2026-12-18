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

- **Dashboard** — server-rendered `app/page.tsx`, institutional dark-mode (`#0b0e14`
  obsidian, slate `#1e293b` borders, JetBrains Mono / Fira Code), a dedicated
  10 AM Power of 3 trade map plus four SMC panels:
  **PO3 Trade Map** (full width): configurable timezone/session open/entry hour,
  bias and accumulation candle counts, 1H candles, O/A/M/D markers, accumulation
  boxes, open-low-high / open-high-low paths, marked LONG/SHORT entries, stops,
  range targets, latest-session state and a historical session table.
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
  The header shows a spot-gold ticker and a feed badge that displays
  `XAU/USD · SPOT` only after a successful, identity-verified spot scan;
  timeframe toggle (1H/4H), a manual Run Scan trigger and a full-width
  **Risk · ATR(14)** strip — entry (last close), stop (1.5 × ATR) and
  TP1/TP2/TP3 in risk multiples (1× / 2× / 3×), composited from the latest
  confluence verdict and current bias. Reference levels for manual sizing — not an order.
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
| `TWELVE_DATA_API_KEY` | service (required) | verified spot XAU/USD candles; without it scans fail rather than substituting futures |

## Market-data identity

The dashboard, PO3 engine input, scanner, and cache all use **XAU/USD spot gold**,
not COMEX gold futures (`GC=F`). Twelve Data's response symbol and the analyzed
frame identity are verified by the service. Before persisting anything, the
Next.js scanner independently requires top-level `symbol: "XAU/USD"` and
`source: "spot"`; otherwise the interval fails with no candle/analysis writes.
There is no futures fallback. Dashboard candle and scan queries also filter to
the canonical symbol and spot source, so historical `GC=F` rows remain untouched
and are never presented as spot.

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
6. Trigger a manual scan:
   `curl -X GET https://<dashboard>/api/cron/scan-xauusd -H "Authorization: Bearer $CRON_SECRET"`
   — or let the (daily) Vercel Cron do it.
7. Open the dashboard — it reads the Supabase cache.

## Development

```bash
npm install
npm run dev        # dashboard (needs SUPABASE_URL + anon key in .env.local)
npm test           # PO3 engine, spot-identity guards, and panel rendering
npm run typecheck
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
Migration `20261218000003_spot_source_defaults.sql` changes source defaults to
`spot` without modifying existing rows.

## 10 AM Power of 3 rules

The PO3 panel is computed from cached **1H candles** (`lib/powerOf3.ts`), even
when the original SMC panels are set to 4H. It needs no additional database
table or service payload. Defaults are **00:00 → 10:00 UTC**; the form also
supports New York, Nairobi and London time, a different same-day open/entry
hour, 1–8 bias candles and 3–10 accumulation candles.

1. **Bias / expected path** — the close of the last completed opening-drive
   candle is compared with the session open. Above = bullish (`Open → Low →
   High`); below = bearish (`Open → High → Low`); exactly equal = no trade.
2. **Accumulation (A)** — a rolling range proxy: the configured number of
   preceding candles must have overlapping bodies, limited net directional
   travel, and a total range no greater than **2.5 × ATR(14)**. This is a
   transparent consolidation heuristic, not proof of institutional activity.
3. **Manipulation (M)** — bullish price must sweep below both the accumulation
   low and session open, then close back above the accumulation low with a
   bullish rejection candle. Bearish is the exact reverse above the range/open.
   A sweep without reclaim is **not** a trade.
4. **Entry** — after the reclaim candle closes, entry is marked at the next
   available candle open, never before the configured entry hour. If the setup
   is already known before 10:00, the marker is the 10:00 candle open. If price
   trades through the sweep-based stop before entry, the setup is invalidated.
5. **Distribution (D)** — separately confirmed by a completed candle closing
   beyond the opposite accumulation boundary. It never retroactively changes an
   entry. Stop = manipulation extreme ± **0.10 × ATR**; the displayed target is
   the opposite accumulation boundary when it is still in the trade direction.

The engine excludes forming candles from bias/A/M/D confirmation and uses only
information available at each signal. Chart markers are historical rule output,
not live orders, guaranteed setups or a claim of profitability.

## What the dashboard shows

| Panel | Source | What it renders |
|---|---|---|
| **10 AM Power of 3** | cached 1H candles + configurable pure-TS engine | O/A/M/D markers, accumulation zones, OLHC/OHLC paths, entry/stop/target levels and session audit table |
| **HMS** Holographic Microstructure | swings + BOS/CHOCH + OB + FVG | candles with structure markers, order-block/FVG price lines, floating summary (Flow / Struct / Wave / Liquid / Diverg) |
| **Liq Contour Map** | liquidity zones + swing-high/low clusters | PDH/PDL/EQH-EQL price lines, liquidity-zone lines (swept vs unswept), sweep markers |
| **Market Waves Pro** | wave_swings + RSI + momentum | wave-swing markers (exhaustion flagged), Wave / Momentum / RSI / Exhaustion status card |
| **Signal Engine / Confluence Log** | signals table | SCAN / SWEEP / SIGNAL events with a **3-way confluence badge** when microstructure + liquidity + waves all agree |

## Honest status / limitations

- **Checks on this branch**: `npm test` (11/11: eight PO3/render tests, two
  scanner identity tests and one feed-badge test), `pytest service/tests -q`
  (12/12, including six spot-feed/API identity tests), `npm run typecheck`,
  `npm run build`, and `git diff --check`. Browser canvas rendering and the
  configured deployment's live feed still need verification.
- **Verified here**: production build (Next.js), the service engine and spot
  identity guards (pytest, 12/12 against synthetic OHLCV and mocked provider
  responses), dashboard render (HTTP 200, graceful no-config state), canonical
  XAU/USD spot rows in Supabase, Vercel projects created (dashboard + Python service, production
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
  guard, so overlapping runs are cheap no-ops) and the service fetching live
  Twelve Data XAU/USD spot candles. Trigger one immediately with:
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
