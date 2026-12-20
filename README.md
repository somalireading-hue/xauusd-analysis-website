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
        │                              └─ XAU/USD / spot (Twelve Data)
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
| `TWELVE_DATA_API_KEY` | Python service, optional | Spot candles and current spot quotes; requests consume provider credits |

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
