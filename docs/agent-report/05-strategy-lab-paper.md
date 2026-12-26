# 05 — Strategy Lab & paper journal report

Futures-only (`GC=F`/`futures`, report 01) virtual trading. **No brokerage
execution, no real-money positions** — backtest rows are append-only
hypothetical runs; the paper journal records `pending → open → closed`
transitions on the same cached window.

## The nine accounts

Defined identically in `lib/strategies.ts:STRATEGIES` (TS) and
`service/lib/strategy_rules.py` (Python — keep both in sync; shared exit model
so comparisons isolate entry filters). Constants: equity $10,000, risk 1%,
stop 1.5×ATR, target 2R, slippage 0.02% (`SLIPPAGE_PCT`), min rank trades 5.

| # | ID | Rule |
|---|---|---|
| 1 | `direction-baseline` | Any directional SCAN/SWEEP/SIGNAL (legacy comparison) |
| 2 | `two-of-three` | ≥2 confluence lights, all active directions agree |
| 3 | `full-confluence` | 3/3 lights agree |
| 4 | **`full-momentum` (default)** | 3/3 + matching BULLISH/BEARISH momentum |
| 5 | `two-momentum` | ≥2 lights + momentum |
| 6 | `full-ema` | 3/3 + EMA20/50 alignment |
| 7 | `full-rsi` | 3/3 + RSI(14) ∈ [35,65] |
| 8 | `two-ema-rsi` | ≥2 + momentum + EMA + RSI∈[35,65] |
| 9 | `strict-all` | 3/3 + momentum + EMA + RSI + ≤1 ATR from EMA20 (pullback) |

## Backtest path

`POST /api/backtest` (admin key, `maxDuration 300`) → `lib/backtest.ts`
(665 lines, `runStrategyBacktest`) → Python `POST /api/analyze`
(`source=cache`, admin-authenticated, report 01 §4) →
`service/lib/strategy_backtest.py` computes each setup from the prefix ending
at its signal close and enters at the **next candle open** (walk-forward,
prefix-only; forming/future/invalid/duplicate/error inputs rejected or
disclosed pre-persistence). Results claimed via `claim_strategy_backtest`,
saved via `save_strategy_backtest` (append-only trigger
`reject_append_only_mutation`), revalidated before/after claim and before save.
`validateCachedCandles`/`accountError` gate ranking (`invalidBacktestReason`:
analysis errors, future candles, quality failures cannot rank).

**Spot backtest (cTrader, compute-only — separate).** The Strategy Lab
"Spot backtest (cTrader)" tab runs the same nine walk-forward rules over
cTrader *spot* history: `POST /api/backtest-spot` (no admin key; 30s
in-memory cooldown) → `lib/spotBacktest.ts` reads closed candles via
`lib/ctraderSpot.ts` → Python `POST /api/analyze` with
`source=cache, provider=ctrader, backtest=true` → `run_backtest`, results
identity-stamped `XAU/USD/spot/ctrader`. Nothing is persisted — no
claim/save RPCs, no paper tables — so the ongoing paper journal (live,
scan-driven) and persisted futures backtest rows are structurally
untouched; spot results are ephemeral page state. Python spot-backtest
mode needs no admin key (compute-only over server-supplied strictly
ctrader-identified candles); every other backtest remains
admin-authorized GC=F futures only.

**Do not confuse** this operational backtester with the research backtester
`service/lib/backtest.py` (+ `causal_smc.py`) in report 11 — different code,
different verdicts, different purposes.

## Paper journal

`lib/paper.ts` (pure helpers: `entryFill`/`exitFill` slippage fills,
`activatePaperPosition`, …) + DB `sync_paper_positions` (migrations 006→009
correctness fixes) driven inside `save_strategy_scan`. Tables:
`paper_positions`, `paper_position_events`, `paper_accounts` (report 12).
UI: `app/components/StrategyLab.tsx` (298 lines, `?tab=lab`) + futures
explainer fold (`GoldFuturesExplainer variant="lab"`).

## Authorization recap

Live plans/backtests need a successful `GC=F/futures` scan + matching candles/
metadata + 9 setup identities + closed window (report 01 §3). Spot snapshots
never authorize. Both `STRATEGY_ADMIN_KEY` values (Next + Python) must be set
for backtests; browser key lives in module memory only (`lib/admin-client.ts`).

**Tests:** `tests/strategy.test.ts` (1415 lines — the biggest JS suite),
`service/tests/test_strategies.py` (19), fixtures
`tests/fixtures/backtest-accounts.json`.
