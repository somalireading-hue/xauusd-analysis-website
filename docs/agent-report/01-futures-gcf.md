# 01 — Futures (`GC=F`) complete report

Everything futures in this repo, in one place. There is exactly **one** futures
instrument: **`GC=F` / `source=futures`** (Yahoo Finance continuous futures via
yfinance). Venue-level COMEX activity (`source=comex`, report 09) and the
Strategy Lab (report 05) build on it but keep separate identities. Spot
(`XAU/USD`/`spot`, provider `ctrader`, cTrader database history) is a different instrument — see the identity
doctrine in `../AGENT_REPORT.md`.

## 1. Futures feed (Python)

**File:** `service/lib/feeds.py` (1227 lines) — the only place live futures
candles/prices are fetched.

| Function | Role |
|---|---|
| `fetch_futures_candles(symbol="GC=F", interval="1h", period="1mo")` | yfinance download → validated frame; hard-labeled `GC=F/futures` |
| `futures_frame_time_error(...)` | Rejects non-UTC/misaligned/future timestamps for the futures identity |
| `select_closed_candles(df, interval, now)` / `drop_future_candles` | Closed-only selection; reports invalid times/OHLC, duplicates, future and forming rows separately; 30-candle minimum checked *before* any truncation |
| `fetch_futures_price(symbol="GC=F")` | Current-only quote from Yahoo `meta` with a ~1s window; **never** a historical close |
| `fetch_current_quotes()` | Returns exactly two records (spot via Twelve Data `/price`, futures via Yahoo); per-instrument failure reporting |
| `fetch_candles(...)` / `fetch_dual_feed(...)` | Dispatchers. **Warning:** `fetch_dual_feed` still returns unaligned dual frames with no common-calendar/basis validation — diagnostics only (`feed_alignment.py`), never an execution source |

Contract details agents trip over:

- Accepted analyze intervals: `1h, 4h, 1d, 1wk` only (`5m` is Module 2's
  separate path, report 04). Provider `datetime` is a **bar-open** timestamp,
  normalized to aware UTC; a small provider-clock skew allowance
  (`PROVIDER_CLOCK_SKEW`) is applied at the feed boundary, then closed-candle
  selection + scanner reject forming/future rows.
- GC=F is a **continuous/rolled** series: levels embed roll/basis vs physical
  spot. Never compare GC=F levels to XAU/USD levels without an explicit basis
  (`service/lib/feed_alignment.py` computes trailing basis from pairs at/before
  `asof` only). CME GC contract = 100 troy oz, USD/oz, Globex hours.
- Volume = exchange-traded futures volume. It is **not** comparable to Twelve
  Data provider volume, cTrader tick volume, or GLD shares (reports 08/09).
- `TWELVE_DATA_API_KEY` absence does not affect futures; futures failures
  return honest `ok:false`, never a spot substitution.

**Tests:** `service/tests/test_feeds.py` (14), `test_quotes_api.py` (5),
`test_analysis.py` (7).

## 2. Futures scan path (Next.js → Python → Supabase)

**Files:** `lib/scan.ts` (879 lines, `runFuturesInterval` L403,
`runScan`/`runAllScans` L812–858), `lib/scanValidation.ts`,
`lib/candle-quality.ts`, `lib/candle-store.ts`, RPCs in migrations 007/010/011/014.

Flow for one interval (`1h`|`4h`):

1. `claim_strategy_scan` RPC claims the operation (lease 70s, force cooldown
   20s — `lib/scan.ts` constants); duplicate cron/manual runs skip cleanly.
2. Next POSTs `{symbol:"GC=F", source:"futures", interval}` to Python
   `POST /api/analyze` (`getPythonServiceUrl()` + bypass header, 45s timeout).
3. Response identity is re-validated (`resolveServiceIdentity` +
   `validateServiceTimestamps`, 5-min future tolerance): symbol/source/interval
   must be exactly `GC=F/futures/<interval>`; candles validated by
   `validateCachedCandles` (closed, unique, coherent OHLC, compatible source).
4. Atomic `save_strategy_scan` RPC writes candles + all snapshot tables
   (swings, BOS/CHoCH, OBs, FVGs, liquidity, waves, signals, `previous_high_low`,
   `analysis_results`, `cache_meta`) + strategy setups + paper sync in **one
   transaction**, confirmed by run ID. Python never writes to the DB.

Entry points: `POST /api/scan` (admin key, manual) and
`GET /api/cron/scan-xauusd` (`CRON_SECRET`, Vercel `*/15` schedule) —
`runAllScans` refreshes futures+spot at 1H+4H; legacy `runScan` defaults to
futures-only. `runInterval` is the deprecated-compatible single-interval shim.

**Gotcha preserved from PR_REPORT:** pre-014 `save_strategy_scan` defaulted a
missing payload source to `yfinance`; TS validation enforces futures identity
before the call, and migration 014 adds DB-side identity guards. Do not loosen
the TS check — it is load-bearing for legacy rows.

**Tests:** `lib/scan.test.ts`, `tests/scan-persistence.test.ts`.

## 3. Futures authorization (what may act on a futures plan)

An actionable futures plan (`computeRiskPlan`, `lib/risk.ts`) requires **all**
of: latest successful `GC=F/futures` scan · matching futures candles + cache
metadata · nine matching setup identities · consistent closed-candle window.
Missing/failing any ⇒ volatility-only ATR strip, no entry/stop/target.
**Spot data can never authorize a futures plan** (and futures can never
authorize the spot PO3/dashboard path). `currentStrategySetup`
(`lib/strategies.ts`, default `full-momentum`) is validity-gated the same way.

## 4. Cached futures backtest identity (`source=cache`)

The *only* legal `cache` use: Strategy Lab backtest over already-stored
futures candles (report 05). Requires `backtest:true`, `x-strategy-admin-key`
matching `STRATEGY_ADMIN_KEY` on **both** Next and Python, and rows whose any
present symbol/source/interval/provider exactly matches `GC=F/futures/yfinance`
(legacy rows may omit row identity). Revalidated before claim, after claim,
and before save. Body cap 2,000,000 bytes; `swing_length` 1–50,
`candle_limit` 1–5000, `swing_limit` 1–1000; invalid ⇒ `400` before any feed
call, oversized ⇒ `413`.

## 5. Futures quotes

`GET /api/quotes` (Next `app/api/quotes/route.ts` → `lib/quotes.ts`) proxies
Python `service/api/quotes.py` → `fetch_current_quotes()`. Payload is exactly
two records (`XAU/USD` spot, `GC=F` futures) with `provider`, `quotedAt` vs
`checkedAt`, `contract`, `marketState`, `delayMinutes`, `error`. No candles,
no deltas, no previous closes. UI: `app/components/CurrentQuotes.tsx` +
`LivePrices.tsx` (60s refresh), `lib/quoteModel.ts`. **Never** show a cached
close as the futures quote. Tests: `tests/current-quotes.test.ts`,
`service/tests/test_quotes_api.py`, `lib/goldFuturesExplainer.test.tsx`.

## 6. Futures in the UI

- **Feed badges** (`app/page.tsx` `FeedBadge`/`FuturesFeedBadge`): require
  stored symbol+source+scan status to agree; anything else renders
  "unverified". Helpers in `lib/feed.ts` (`isSpotSource` also matches
  `twelvedata`/`ctrader` substrings — futures is the strict `GC=F` check).
- **`GoldFuturesExplainer.tsx`** (178 lines): "Why prices differ?" explainer
  (futures vs spot vs GLD vs LBMA), variants `sources` (Feed & source status)
  and `lab` (Strategy Lab fold). Uses live quote context when present.
- **Dashboard data:** `lib/fetch.ts:getDashboardData(interval, "futures")`
  reads via `lib/candle-store.ts:readFuturesCandles` (validated closed candles
  only); the home page loads spot + futures datasets in parallel (report 02).
- **ATR strip** is futures-plan-gated per §3.

## 7. COMEX venue futures (activity, not candles for SMC)

Gold Intensity treats COMEX exchange volume as its own venue
(`lib/gold-intensity/*`, report 09): `GC=F` 5m bars, activity = contracts
converted ×100 to troy oz, never merged with spot tick counts. Venue history
(`lib/venueHistory.ts` + `POST /api/cron/venue-history` + `scripts/venue_backfill.py`)
builds `comex` M5/M15/H1 bars from Yahoo and derives NY-aligned H4 from H1
(`buildGcH4`, aligned to 17/21/01/05/09/13 NY). Yahoo intraday lookback is
limited (M5/M15 ≈ 60d, H1 ≈ 729d) — report actual availability, never invent
a 6-month 5m baseline. Stored in `xauusd_analysis_candles` +
`comparison_history_sync` (migration `20261225044949`).

**Backfill completed 2026-12-25** (6-month four-price alignment window):
`comex` GC=F H1 3,000 bars (2026-06-18→12-24) + H4 645; M5 11,259 /
M15 3,763 (Yahoo 60d cap, from 2026-10-26). `gld` GLD H1 911
(2026-06-22→12-24, US-session bars anchored :30) + H4 256; M5 3,202 /
M15 1,070 (from 2026-10-27). `comparison_history_sync` rows recorded for
comex/gld (M5/M15/H1/H4) and lbma (AM/PM, the licensed import).
Operational notes: the GitHub Actions direct path is currently blocked —
Yahoo 401s GH-hosted runners without a cookie+crumb (script now retries
query2 + crumb) and the repo's stored `SUPABASE_SERVICE_ROLE_KEY` secret
returns HTTP 401 from PostgREST (refresh it in repo secrets before
relying on `venue_direct_*` modes). The 2026-12-25 run therefore used a
temporary token-guarded Supabase Edge Function (same parse/H4 logic,
service key injected by the platform), deleted immediately after use.
Spot cTrader rows, the paper journal, and LBMA rows were verified
unchanged after the backfill.

## 8. Futures source-validation gate (API Ninjas / LBMA)

`docs/FUTURES_LBMA_SOURCE_VALIDATION.md` + scripts:

- API Ninjas `goldpricehistorical` (5m/15m/1h/4h) is premium-only and its
  contract identity/roll methodology is **unproven**. `scripts/check_api_ninjas_history.py`
  makes one bounded closed-window probe reading `API_NINJAS_KEY` from the
  environment only; it imports nothing. **A key pasted in chat must never be
  copied to Git/logs/URLs/commands.** Do not label its bars `GC=F` without a
  documented roll mapping.
- Status surface: `/ninja-test` (`app/ninja-test/page.tsx`) classifies errors
  (`premium_required`, `invalid_key`, `quota_exceeded`, …) without rendering
  upstream text. No authenticated request has been made from this repo.
- LBMA: the user's first PM-only list was rejected (included 2026-12-24, when
  LBMA confirms **no PM auction** — never synthesize AM/PM from daily prices).
  The licensed GoldSilver AM/PM table (260 obs, 2026-06-24→2026-12-23, missing
  only 2026-08-31 UK holiday) was imported via connector as
  `source=ice_iba_licensed` into `lbma_gold_benchmarks` (RLS on, **no public
  read policy** — site cannot display it yet; see report 12).

## 9. Futures tables & RPCs (summary; detail in report 12)

`candles` · `cache_meta` · `scan_runs` (all `(symbol, source, interval)`-keyed)
· snapshot tables (`smc_swings`, `bos_choch_events`, `order_blocks`, `fvgs`,
`liquidity_zones`, `wave_swings`, `signals`, `previous_high_low`,
`analysis_results`) · `strategy_backtests` · `paper_positions` /
`paper_position_events` / `paper_accounts` · `strategy_operation_control`.
RPCs: `claim_strategy_scan`, `save_strategy_scan`, `claim_strategy_backtest`,
`save_strategy_backtest`, `finish_strategy_operation`, `sync_paper_positions`,
`strategy_candles_json`, `strategy_setups_json`, plus 014's `assert_*` /
`guard_market_identity_row`.

**Prod-data warning (PR_REPORT, 2026-12-20 audit):** `candles` contained
mislabeled `GC=F`/`spot` rows (245×1H time-shifted copies, 214×4H same-time
copies of XAU/USD) with no correction authorized. Treat any `GC=F`+`spot`
(row) you meet as suspect legacy pollution, never as a valid feed.

## 10. Agent checklist for futures work

- [ ] New code sends **both** `symbol` and `source`; never relies on defaults.
- [ ] Reads use `readFuturesCandles` (or `source='futures'` filter) — never
      unfiltered `candles`, never the spot helpers.
- [ ] Writes go through the atomic RPCs with a claimed run ID.
- [ ] No spot fallback, no cached-close-as-quote, no GC=F↔XAU/USD level mixing
      without basis handling.
- [ ] Tests: `lib/scan.test.ts`, `tests/scan-persistence.test.ts`,
      `tests/strategy.test.ts`, `service/tests/test_feeds.py` as applicable.
