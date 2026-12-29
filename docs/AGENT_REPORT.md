# Complete agent report — index (read this first)

> **Purpose:** one authoritative handoff so any agent can work in this repo
> without re-searching everything. This file is the index; the detail lives in
> `docs/agent-report/`. If this report and the code disagree, **the code wins** —
> fix the report in the same change.
>
> Baseline: branch `arena/dda09bdb-xauusd-analysis-website` from `main`
> @ `82eda82171e71313c894c45038b134d093fe8f74` (Merge PR #15), 2026-12-25.
> Repo: `somalireading-hue/xauusd-analysis-website` — 248 files, ~52k lines
> (TS/TSX + Python + SQL + Markdown). Companion docs that remain source of
> truth for their topics are linked per section; do not duplicate them.

## Pick your file (task → report)

| # | Report | Covers |
|---|---|---|
| 01 | [`agent-report/01-futures-gcf.md`](agent-report/01-futures-gcf.md) | **All futures (`GC=F`)**: feed, scanner identity, authorization, quotes, COMEX venue, comparisons, validation gates |
| 02 | [`agent-report/02-dashboard-home.md`](agent-report/02-dashboard-home.md) | `/` dashboard shell, 4 chart panes, DeskShell tabs, labels/glossary, header/feed badges |
| 03 | [`agent-report/03-power-of-3.md`](agent-report/03-power-of-3.md) | Power of 3 on `/` (1H, causal) + live/forming variants |
| 04 | [`agent-report/04-module2.md`](agent-report/04-module2.md) | InsideTheCircle Module 2 (NY-midnight 5m spot engine, separate from PO3) |
| 05 | [`agent-report/05-strategy-lab-paper.md`](agent-report/05-strategy-lab-paper.md) | Strategy Lab: 9 virtual accounts, backtests, paper journal |
| 06 | [`agent-report/06-quotes-and-extras.md`](agent-report/06-quotes-and-extras.md) | Current quotes (spot+futures), LBMA/GLD extras, context ticker |
| 07 | [`agent-report/07-live-and-forming-candle.md`](agent-report/07-live-and-forming-candle.md) | Live spot candle/history, provisional forming-candle analysis, forming previews |
| 08 | [`agent-report/08-ctrader-m1.md`](agent-report/08-ctrader-m1.md) | cTrader M1 feed + `/ctrader` chart + Edge Function sync/backfill |
| 09 | [`agent-report/09-gold-intensity.md`](agent-report/09-gold-intensity.md) | 4-venue intensity (`/gold-intensity`): COMEX, spot ticks, GLD, LBMA windows |
| 10 | [`agent-report/10-intelligence.md`](agent-report/10-intelligence.md) | `/intelligence` hierarchy engine (H4→H1→M15), alerts, stale-model warnings |
| 11 | [`agent-report/11-python-service-and-research.md`](agent-report/11-python-service-and-research.md) | Python service `POST /api/analyze` SMC + causal research audit (no-promotion) |
| 12 | [`agent-report/12-supabase-schema-and-migrations.md`](agent-report/12-supabase-schema-and-migrations.md) | All 19 migrations, 26 tables, RPCs, RLS/Realtime notes |
| 13 | [`agent-report/13-crons-workflows-scripts.md`](agent-report/13-crons-workflows-scripts.md) | Schedules, GitHub workflows, helper scripts |
| 14 | [`agent-report/14-file-index.md`](agent-report/14-file-index.md) | Every source file: one-line purpose + key exports |
| 15 | [`agent-report/15-tests-and-verification.md`](agent-report/15-tests-and-verification.md) | Test map (48 JS files / 13 Python files), run commands, recipes |

## Repo at a glance

Cloud-native **XAU/USD Smart Money Concepts dashboard + compute service** on
Vercel + Supabase. It never places brokerage orders and never represents
real-money positions. Three deployables:

```text
1) Next.js dashboard (Vercel project, repo root)
     app/  pages + API routes · lib/ engines · components in app/components/
     Browser → Next server routes → (a) Python service over HTTP
                                    (b) Supabase (anon read / service-role write)
2) Python compute service (separate Vercel project, root = service/)
     service/api/*  4 HTTP handlers · service/lib/*  feeds/SMC/backtests
     Compute-only: NEVER writes to Supabase. Single configured entrypoint
     api/analyze.py:handler delegates /api/quotes, /api/live_candle,
     /api/module2 by path suffix (see report 11).
3) Supabase (project ref in PR_REPORT: znkaokppjiwqnkhsxuav)
     19 migrations · tables + atomic RPCs · Edge Function xauusd-sync
     (cTrader transport bundled inside the function directory)
```

Stack: Next.js 15.5.31 + React 19 + TypeScript + Tailwind 4 +
`lightweight-charts` 5.4 · Python ≥3.12<3.13 (`smartmoneyconcepts==0.0.27`,
pandas, numpy, yfinance, requests) · Supabase Postgres + Realtime + Edge (Deno).

## The one doctrine every agent must obey: market identity

**Never mix instruments or feeds.** Every candle/scan/quote carries an explicit
`(symbol, source)` pair and the pair must match end-to-end (feed → service →
scanner validation → RPC → cache read → UI badge). There is **no fallback** in
either direction for explicit requests:

| Symbol | Source | Meaning | Provider | Used for |
|---|---|---|---|---|
| `GC=F` | `futures` | CME gold futures (continuous) | Yahoo Finance via yfinance | Futures scan, Strategy Lab, paper journal, futures quote |
| `XAU/USD` | `spot` | OTC spot gold | **cTrader API** (Edge-synced to Supabase `xauusd_candles`/`xauusd_analysis_candles`; provider label `ctrader`) | Spot dashboard panes, PO3, live candle, Module 2 5m — all read database history via `lib/ctraderSpot.ts`; Twelve Data remains only for the price quote card, the provisional-analysis endpoint, and Module 2 emergency fallback; compute-only spot backtest (Strategy Lab spot tab, stored nowhere) |
| `GC=F` | `cache` | Cached futures candles for backtest only | Supabase `candles` (must be futures-labeled) | Authorized Strategy Lab backtest (`backtest:true` + admin key) |
| `XAUUSD` (M1) | cTrader demo/live | Broker spot minutes | cTrader Open API | `/ctrader` chart, Intelligence history |
| `GC=F` | `comex` (venue) | COMEX futures activity, 1 contract = 100 oz | Yahoo (venue adapters) | Gold Intensity + venue history |
| `GLD` | `gld` (venue) | SPDR Gold ETF shares | Yahoo | Gold Intensity + venue history |
| LBMA AM/PM | benchmark | London fixes (USD/oz, licensed) | World Gold Council feed (public card) / ICE-IBA licensed table (DB) | Extras card, venue windows, licensed benchmarks table |

Rules that follow from this (enforced in code, not just convention):

- Sending only one of `symbol`/`source` is rejected (`400`) before any feed call.
- A legacy no-identity request keeps the original futures default and *may*
  return a verified spot fallback labeled with its actual identity — the atomic
  scanners still reject it because they requested explicit futures.
- Cached candle closes are **never** presented as live quotes; a quote failure
  is reported per-instrument, never substituted with the other instrument.
- Spot/PO3 data can never authorize a futures entry/stop/target, and vice versa.
- `public.candles` identity is enforced by migration
  `20261220000014_enforce_market_identity.sql` (1692 lines; triggers +
  `assert_*` helpers + `analysis_results`). cTrader lives in its own tables
  precisely so this check stays untouched.

Canonical constants: `lib/market.ts` (`MARKET_SYMBOL="XAU/USD"`,
`MARKET_SOURCE="spot"`), `lib/feed.ts` (`FUTURES_SYMBOL`, `SPOT_SYMBOL`,
`feedLabel`), `lib/candle-store.ts` (`FUTURES_SOURCE`, `SPOT_SOURCE`),
`lib/fetch.ts` (`DashboardMarket = "spot" | "futures"`).

## Pages (routes)

| Route | File | What |
|---|---|---|
| `/` | `app/page.tsx` (760 lines) | Main desk: Charts (4 panes) · Power of 3 (1H) · Module 2 (5m) · Strategy Lab tabs; live prices, extras, GLD/LBMA cards |
| `/ctrader` | `app/ctrader/page.tsx` | cTrader M1 live chart via Realtime |
| `/gold-intensity` | `app/gold-intensity/page.tsx` | 4-venue volume/intensity |
| `/intelligence` | `app/intelligence/page.tsx` | Experimental hierarchy decision-support (in development) |
| `/ninja-test` | `app/ninja-test/page.tsx` | API Ninjas futures-history status probe (no key rendering) |
| `/strategy-blueprint` | `app/strategy-blueprint/page.tsx` + `app/components/StrategyBlueprint*.tsx` | Standalone strategy page: live cTrader H1 signal map (`Brk10_Slope_Spread_2R`), Confluence V1 checklist, risk/cost calculator, Kelly simulator, audit table, roadmap |

## API surface (full tables in reports 01/06/07/11/13)

Next.js (`app/api/**`, all `runtime="nodejs"`, `force-dynamic`):
`POST /api/scan` · `GET /api/cron/scan-xauusd` · `POST /api/backtest` ·
`GET /api/quotes` · `GET /api/market-extras` · `GET /api/live-candle` ·
`GET /api/module2` · `GET /api/gold-intensity/latest` ·
`POST /api/gold-intensity/ingest` · `POST /api/gold-intensity/sync` ·
`POST|GET /api/cron/ctrader-sync` · `POST /api/cron/venue-history` ·
`GET /api/strategy-blueprint/series` (no-store live H1+forming series) ·
`POST|GET /api/cron/rollup-analysis` (M1 → M5/M15/H1/H4 repair).

Python (`service/api/*`): `POST /api/analyze` (+`GET` health) ·
`GET /api/quotes` · `GET /api/live_candle` · `GET /api/module2`.
Supabase Edge: `xauusd-sync?action=sync|discover|accounts|backfill`.

## Environment variables (complete)

**Next.js / Vercel dashboard** (`lib/supabase.ts`, `lib/service.ts`,
`lib/admin-auth.ts`, route files):

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Browser/anon read client |
| `SUPABASE_URL` (fallback: public URL) | Server-side Supabase URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only writer; never browser-exposed |
| `PYTHON_SERVICE_URL` | Python service base URL |
| `PYTHON_SERVICE_URL_PREVIEW` | Preview-env override (`VERCEL_ENV==="preview"` only) |
| `MODULE2_PYTHON_SERVICE_URL` | Optional Module-2-scoped preview override; falls back to `getPythonServiceUrl()` |
| `SERVICE_BYPASS_SECRET` | Optional `x-vercel-protection-bypass` header (server-to-server only) |
| `CRON_SECRET` | `Authorization: Bearer …` for cron routes (timing-safe compare) |
| `STRATEGY_ADMIN_KEY` | Manual scan/backtest/sync auth via `x-strategy-admin-key` header |
| `CTRADER_ENV` (`demo`\|`live`) | Intelligence page environment label only |

**Python service:** `TWELVE_DATA_API_KEY` (spot candles/quotes; consumes
credits) · `STRATEGY_ADMIN_KEY` (cached-backtest gate) · `SMC_CREDIT`
(default `0`, hides package banner). **Supabase Edge secrets:**
`CTRADER_CLIENT_ID/SECRET`, `CTRADER_ACCESS_TOKEN` (~30-day playground token),
optional `CTRADER_ACCOUNT_ID`, `CTRADER_HOST`, `CTRADER_SYMBOL_NAME`;
`SUPABASE_URL`/`SUPABASE_SERVICE_ROLE_KEY` are platform-provided.
**GitHub Actions secrets:** `SUPABASE_PROJECT_REF`, `SUPABASE_SERVICE_ROLE_KEY`
(workflow invocation only). **`API_NINJAS_KEY`** is read by exactly one script
from the process environment — never commit, log, or put it in a URL.

## Auth model (quick reference)

- **Cron:** `Bearer CRON_SECRET`, timing-safe (`app/api/cron/*`,
  `gold-intensity/ingest`). Missing secret ⇒ route fails closed (`500`).
- **Admin actions:** `x-strategy-admin-key` header == `STRATEGY_ADMIN_KEY`
  (`lib/admin-auth.ts: authorizeStrategyAdmin`). Browser helper
  `lib/admin-client.ts` keeps the key in module memory only (never storage/URL)
  and prompts once. Cross-origin admin ⇒ `403`; bad/missing ⇒ `401`.
- **Supabase:** anon = read-only public market data (RLS select policies);
  service-role = all writers/RPCs. **Caveat:** Edge Function `verify_jwt=true`
  only proves *a* valid JWT, not the service role — see report 08/10; the
  in-repo service-role POST guard is **not deployed**.
- **Python backtest (`source=cache`):** `h-strategy-admin-key` must match
  `STRATEGY_ADMIN_KEY` on the service (`401` wrong, `503` unconfigured).

## Schedules

`vercel.json`: `*/15 * * * *` GET `/api/cron/scan-xauusd` (both markets, 1H+4H).
External cron-job.org (manual setup, see report 13): every-minute POST
`/api/cron/ctrader-sync`; 5-minute POST `/api/gold-intensity/ingest`.
DB claims + candle-phase checks prevent duplicate writes despite the
15-minute scan-sampled cadence (not tick-continuous; missed closes are never
reconstructed as fills).

### Live H1 path (`/strategy-blueprint`)

Stored H1 history in `public.xauusd_analysis_candles` is written **only** by the
paginated broker backfill; the per-minute sync writes M1 into
`public.xauusd_candles` and nothing else. The backfill stalled over the
2026-12-24 → 12-27 break (H1 stopped at 24 Dec 18:00 while M1 kept writing), so
any page that read H1 alone looked dead. `lib/strategyH1.ts` fixes the class of
bug, not just the instance:

1. stored H1 rows (broker, authoritative) **+**
2. H1 bars rolled up from real stored M1 minutes — a bucket only closes when
   the hour has elapsed **and** ≥54/60 real minutes exist (per-bar coverage is
   displayed; sparse hours are dropped, never filled) **+**
3. the still-forming hour, rendered separately and **never** used for signal
   evaluation (no repainting).

Stored broker rows always win over a rolled-up duplicate; missing hours are
reported as `market` (weekend/Christmas closure) or `data` (real gap) in the UI.
The client polls `GET /api/strategy-blueprint/series` every 20s and immediately
when the UTC hour rolls, and the countdown is the real time to the next H1
close — not a decorative timer. `POST|GET /api/cron/rollup-analysis` repairs the
stored table from M1 (complete buckets only, `ignoreDuplicates`, `CRON_SECRET`
fail-closed). Point the existing external scheduler at it every 10 minutes;
`vercel.json` stays daily-only on Hobby.

## Status & hard constraints (do not rediscover these the hard way)

0. **3-way confluence engine bug, fixed 2026-12-29** (see
   `docs/ENGINE_INVESTIGATION.md`): lights are 20-bar lookback state, so one break + one sweep were
   re-traded 7 times on 22 Dec (10 of 14 journal losses). Lights now carry `age_bars` and a setup
   requires every lit light to be ≤ `SIGNAL_FRESH_BARS` (default 2) old.
1. **Research no-promotion verdict stands** (`docs/QUANT_AUDIT.md`): no causal
   SMC config is promoted for live use; operational SMC is not represented as
   validated trading advice. Research engine (`service/lib/backtest.py` +
   `causal_smc.py`) is separate from the operational Strategy Lab backtester
   (`strategy_backtest.py`) — never confuse them.
2. **Production sign-off was withheld** for the PR #6 consolidation
   (`PR_REPORT.md`): migrations 012/013 applied; no scan/backtest/deploy was
   run under that scope. Migration `...014` (market identity) was statused
   "unapplied remotely" in PR_REPORT but **is present in-repo** — verify remote
   state before assuming; report 12 flags every such ambiguity.
3. **Legacy polluted rows exist in prod `candles`** (`GC=F`/`spot` mislabeled
   copies of XAU/USD, audit in `PR_REPORT.md`). No correction/deletion was
   authorized. Snapshot tables have no `source` column — symbol alone cannot
   prove ownership of historical rows.
4. **Intelligence page is experimental**; its old M15/M5 walk-forward measures a
   superseded model — never cite it as performance for the current
   H4→H1→M15 hierarchy (report 10). No quote ⇒ `NO VALID SETUP`, always.
5. **Never invoke the old deployed Edge backfill with H1/M15/M5** — it writes
   every period into the M1 table. Period-separated storage exists
   (`xauusd_analysis_candles`, migration `20261225012215`) but the corrected
   function deployment needs the multi-file deploy path (report 08).
6. **LBMA licensed values are not in Git** (public repo would redistribute
   ICE/IBA data): `lbma_gold_benchmarks` has RLS on with **no public select
   policy** — the site cannot show those rows yet (`docs/FUTURES_LBMA_SOURCE_VALIDATION.md`).

## Verify before you claim anything

```bash
npm ci && npm run typecheck && npm test && npm run build
python -m venv .venv && .venv/bin/pip install -r service/requirements.txt pytest
.venv/bin/python -m pytest service/tests -q
```

48 JS/TSX test files (`lib/*.test.*` 31 + `tests/*.test.*` 17, ~307 test
cases) and 13 Python test files (129 `test_*` functions). Mocked provider/DB
tests prove contracts, **not** live-market behavior. Detail + per-area test
mapping: report 15.

## How agents should use this pack

1. Start here, then open **only** the report(s) for your area (table above).
2. Follow the report's "entry points / key files" table — do not grep blindly.
3. Respect the identity doctrine and the gotchas list in your report before
   editing; several traps are silent-data-corruption bugs, not crashes.
4. Run the mapped tests (report 15) and `npm run typecheck` after changes.
5. Update the affected report file in the same PR when behavior changes.
