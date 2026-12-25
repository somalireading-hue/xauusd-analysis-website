# XAU/USD Smart Money Concepts Scanner

Cloud-native dashboard and analysis service for gold market structure. The
repository contains a Next.js dashboard, a compute-only Python service, and
Supabase migrations. It does not place brokerage orders or represent real-money
positions.

## Consolidated architecture

```text
Vercel schedule / manual scan
        │
        ▼
Next.js server route ──HTTP POST──▶ Python /api/analyze
        │                              │
        │                              ├─ GC=F / futures (yfinance)
        │                              └─ XAU/USD / spot (cTrader API → Supabase history)
        ▼
Supabase: separate symbol + interval + source snapshots
        │
        ▼
Server-rendered dashboard, PO3 panel, Strategy Lab, current quotes
```

- **Spot dashboard and Power of 3:** verified `XAU/USD` / `spot` candles, causal
  session analysis, chart markers, timezone controls, and responsive labels.
- **Futures Strategy Lab:** `GC=F` / `futures` candles, nine virtual strategy
  accounts, authorized cached backtests, and the paper journal. Futures
  authorization never comes from a spot snapshot.
- **Current quotes:** independent current-only `XAU/USD` and `GC=F` cards. A
  cached candle close is never presented as a live quote.
- **Research audit:** causal backtest, walk-forward, feed-alignment, and
  reproducibility tools remain separate from the operational scanner. See
  [`docs/QUANT_AUDIT.md`](docs/QUANT_AUDIT.md); no research candidate is promoted
  by this integration.

The Python service is deployed as its own Vercel project with root directory
`service/` (the Vercel Services pattern). It computes over HTTP and never writes
to Supabase. Next.js server routes perform validated persistence.

## Dashboard behavior

- Four market-structure panes: HMS, Liquidity Contour Map, Market Waves Pro, and
  Signal Engine. PO3 has its own 1H analysis and session table.
- Signal rows show full UTC bar-open and scan timestamps. Distinct SCAN, SWEEP,
  and SIGNAL events on the same bar remain visible; exact visual duplicates are
  removed and labels are collapsed only when they would overlap.
- Feed badges require the stored symbol, source, and successful scan status to
  agree. Unknown or mixed identities are shown as unverified.
- The ATR strip is volatility-only unless the futures strategy plan is explicitly
  valid. Spot/PO3 data cannot authorize a futures entry, stop, or target.
- The header includes a 15-minute Vercel schedule configuration in `vercel.json`;
  database claims and candle-phase checks prevent duplicate writes. Manual scans
  use the same authorized server-side path.

## Market and API contract

`POST /api/analyze` accepts `1h`, `4h`, `1d`, and `1wk` intervals. The operational
calls always send both `symbol` and `source`:

| Symbol | Source | Use |
|---|---|---|
| `GC=F` | `futures` | Futures analysis and strategy snapshots |
| `XAU/USD` | `spot` | Verified spot analysis and PO3 dashboard |
| `GC=F` | `cache` | Admin-authorized cached futures backtest only |

Explicit spot requests never fall back to futures. Explicit futures requests
never fall back to spot. A legacy request that omits both identity fields retains
the original futures default and may return a verified spot fallback with its
actual symbol/source; scanners reject that response because they requested an
explicit futures identity. Cached backtests require `backtest: true`, an admin
key, and futures-labeled candles. The service never persists anything.

`GET /api/quotes` returns exactly two current-price records with provider and
check timestamps. Provider failure is reported per instrument; no historical
series or substitute price is returned.

## Strategy lab and paper history

The Strategy Lab compares nine virtual accounts on the same cached futures
window. Walk-forward setups use only the prefix available at each signal close
and enter at the next candle open. Forming, future, invalid, duplicate, and
analysis-error inputs are rejected or disclosed before persistence.

Actionable plans require a latest successful `GC=F` / `futures` scan, matching
futures candles and cache metadata, nine matching setup identities, and a
consistent closed-candle window. Backtests revalidate that evidence before and
after claiming and before saving. Backtest positions are append-only hypothetical
runs; the ongoing paper journal records pending → open → closed transitions.
Neither is a brokerage execution history.

## Database migrations

Apply the migrations in filename order through Supabase:

- `20261218000001_init.sql` through `20261218000002_scan_runs_indicator_columns.sql`
  establish the original cache and indicator metadata.
- `20261218000003_strategy_lab.sql` through `20261218000011_scan_phase_and_cache_cleanup.sql`
  add strategy, paper-journal, atomic operation, reconciliation, and cadence
  protections.
- `20261218000012_explicit_source_identity.sql` removes implicit source defaults
  so a legacy writer cannot silently label `GC=F` as spot (or vice versa).
  Existing rows are not rewritten; consolidated writers send identities explicitly.
- `20261218000013_spot_scan_atomic.sql` adds the service-role-only
  `save_spot_scan` RPC. It requires an active `XAU/USD` claim and `source=spot`,
  validates unique closed candles, and writes the complete spot snapshot in one
  transaction. It does not create synthetic strategy setups or paper positions.
- `20261224000016_ctrader_xauusd_feed.sql` adds the data-only cTrader feed:
  `xauusd_candles` (M1 OHLC, separate from `candles` so the `GC=F/futures` or
  `XAU/USD/spot` market-identity checks stay untouched), the non-sensitive
  `ctrader_meta` key/value store (broker symbol id, digits, sync status),
  read-only anon policies, and the `supabase_realtime` publication that feeds
  the `/ctrader` live chart.

The original init migration is unchanged, so already-applied migration history
is not rewritten. Applying migrations and running a live scan are separate,
authorization-requiring runtime steps.

## Environment

| Variable | Location | Purpose |
|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | dashboard | Public Supabase URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | dashboard | Read-only anon key |
| `SUPABASE_URL` | dashboard server | Server-side writer connection |
| `SUPABASE_SERVICE_ROLE_KEY` | dashboard server | Sensitive service-role key; never browser-exposed |
| `CRON_SECRET` | dashboard server | Schedule authentication |
| `STRATEGY_ADMIN_KEY` | dashboard + Python service | Dedicated manual scan/backtest credential |
| `PYTHON_SERVICE_URL` | dashboard server | Python service base URL |
| `PYTHON_SERVICE_URL_PREVIEW` | dashboard preview only | Optional preview service override |
| `SERVICE_BYPASS_SECRET` | dashboard server, optional | Vercel service-to-service protection bypass |
| `TWELVE_DATA_API_KEY` | Python service, optional | Current spot quotes and legacy Python live/provisional endpoints only; spot candles/charts now come from cTrader database history (requests consume provider credits) |

Supabase-side secrets for the cTrader minute feed (Edge Function secrets, set
with `supabase secrets set` — never on Vercel and never in the database):

| Variable | Purpose |
|---|---|
| `CTRADER_CLIENT_ID` / `CTRADER_CLIENT_SECRET` | Open API application credentials (view-only `accounts` scope) |
| `CTRADER_ACCESS_TOKEN` | Playground access token (~30 days) for account authorization |
| `CTRADER_ACCOUNT_ID` | Optional pin when the token grants several same-environment accounts |
| `CTRADER_HOST` / `CTRADER_SYMBOL_NAME` | Optional overrides (demo/live host, broker symbol name) |

## cTrader minute feed (data-only)

A separate, stateless pipeline syncs XAUUSD M1 candles from the cTrader Open
API JSON transport (port 5036) into `public.xauusd_candles` every minute and
streams them to the `/ctrader` chart via Supabase Realtime. The minute tick
comes from cron-job.org (the repo's existing external scheduler, same pattern
as `/api/gold-intensity/ingest`) hitting `POST /api/cron/ctrader-sync` with
`CRON_SECRET`, which invokes the Supabase Edge Function server-side so the
service-role key never leaves Vercel. The transport whitelists only read-only
payload types — order messages cannot be sent — and the OAuth grant uses the
view-only `accounts` scope. Setup, scheduler SQL, backfill, and token
refresh: [`docs/CTRADER_SETUP.md`](docs/CTRADER_SETUP.md).

## Development and verification

```bash
npm ci
npm run typecheck
npm test
npm run build

python -m venv .venv
.venv/bin/pip install -r service/requirements.txt pytest
.venv/bin/python -m pytest service/tests -q
```

The JavaScript suite covers PO3, chart labels, feed identity, current quotes,
scanner validation, atomic persistence mocks, strategy authorization, paper
journal behavior, and backtest reconciliation. The Python suite covers feed
parsing, closed-candle quality, API boundaries, current quotes, causal research,
walk-forward analysis, and operational strategy backtests.

## Limitations

- Mocked provider and database tests are not proof of live-market behavior or an
  authenticated Preview runtime.
- The research audit's no-promotion decision remains in force; operational SMC
  output is not represented as causally validated trading advice.
- A 15-minute schedule is scan-sampled, not tick-continuous. Missed closes are
  not reconstructed as executed fills.
- No production deployment, migration application, cache cleanup, or original
  PR closure is performed by the integration branch itself.

## InsideTheCircle Module 2 (separate NY-midnight 5m engine)

The dashboard also mounts **InsideTheCircle Module 2** right below the existing Power of 3 panel. It is its own engine (`lib/module2.ts`), completely separate from `lib/powerOf3.ts` (whose UTC session defaults, close-only rules and tests are unchanged).

- **Clocks:** all windows use IANA `America/New_York` (`Intl.DateTimeFormat`, DST-safe — `00:00` NY is `05:00` UTC in winter EST and `04:00` UTC in summer EDT, never hardcoded `UTC-4`), with UTC and Borama (`Africa/Mogadishu`, fixed `UTC+3`, `NY+8h` winter / `NY+7h` summer) clocks shown live. Asian = `19:00 → 00:00` NY, Daily Open `midO` = open of the `00:00` NY 5m candle, Judas = `00:00–05:00` NY counter to bias, Ch 11 lunch flat by `12:00` NY.
- **Feed:** read-only `GET /api/module2` on Next (`app/api/module2/route.ts`) proxies the Python service's dedicated `GET /api/module2` (`symbol=XAU/USD&source=spot&interval=5m&outputsize=5000`, closed 5m spot only, never futures, no SMC scanner run, no Supabase writes). `lib/module2Server.ts` caches for 45s and shares in-flight requests; the browser never sees `TWELVE_DATA_API_KEY`, never auto-fetches on mount or tab visibility, and only refreshes 5m data when the user clicks **Refresh 5m spot** (its 1-second clock is local React state only).
- **Bias & branches:** selectable Daily Bias proxies (`D` prior Mon–Fri `00–24` NY `c` vs `o` — Monday uses Friday; last closed NY-aligned `4H` vs prior `4H`; `D & 4H agree`; `Manual`). Branch 1 Stophunt (quiet Asian vs toggled pools → Judas sweep of opposite Asian extreme + 5m MSS or Turtle Soup close back inside AR). Branch 2 FVG (`5m`/`15m`/`30m`, exact 3-bar inequalities, selected bias FVG from `19:00–00:00` NY near `midO`, `MSS` after touch or `Limit at CE` armed after counter-bias `midO` cross and cancelled at Judas cutoff). Pre-midnight wick taps are flagged with an optional skip toggle because the PDF has no pre-midnight touch rule. Max 1 entered trade per NY day; SL-first per bar; original SL kept; flat before `12:00` NY.
- **Targets & honesty:** Ch 11 partial ladder (`25%` then remaining `75%`) with explicit XAU pip-scale presets (`1 pip = $0.10` → `+$2.5/+$4.5` per oz vs `1 pip = $1.00` → `+$25/+$45` per oz), liquidity pools (`Asia H/L, PDH, PDL` and prior Mon–Sun NY weekly H/L as Weekly H/L proxy), and an explicitly labeled `5 ADR` approximation (`midO ± ADR(5)`), never claiming TradingView's purple band formula. JPG-only diagram entry mechanics, PDF-unwritten Daily Bias/pool hour cutoffs, the truncated FVG SL clause (`"placing our sl below/above"`) and undefined XAU pip size are labeled as proxies on the panel. On-panel notes credit `@silkyXBT`'s community PDF (not official ICT, PrimeXBT `marketmaker` promo, dangerous `1:1000` leverage warning) and report the earlier MT5 backtest result (`N=346`: `0/90` PO3 combos with `N≥10` had 95% CI > 0 at `$0.30`/oz cost). URL params `m2*` round-trip all panel settings (`parseModule2Params`).
- **Server-only env:** set `MODULE2_PYTHON_SERVICE_URL` (branch-scoped preview override, optional) on the Next project to a Python deployment that includes `/api/module2`; otherwise it falls back to `getPythonServiceUrl()`. Server-to-server requests reuse `getPythonServiceHeaders()` (`SERVICE_BYPASS_SECRET`).

## Agent handoff report

Start at [`docs/AGENT_REPORT.md`](docs/AGENT_REPORT.md) — a complete,
per-feature report pack (`docs/agent-report/01`–`15`, with `01` covering all
`GC=F` futures paths) so agents don't need to re-search the repo. Update the
affected report file whenever behavior changes.
