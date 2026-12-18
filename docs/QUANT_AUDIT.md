# XAU/USD SMC causal audit and walk-forward optimization

**Decision: NO STRATEGY PROMOTION / NO PRODUCTION CONFIGURATION CHANGE.**
The research engine and backtester are new, but no candidate met the protocol's sample, outer-OOS, bootstrap, and external gates. No strategy configuration, risk engine, or Supabase schema was promoted. Changes are limited to research/audit tooling, API request validation, explicit-UTC feed parsing, and source-aware display labels; the legacy signal engine remains unchanged and its dashboard signals are not causally validated executions.

- Audit date: 2026-12-18 (UTC). Branch: `arena/d62cbb3f-xauusd-analysis-website`; base: `cfd80bf73b42c4321d48820ff2550c916258be7a`.
- Validation: `47 passed` in the Python suite; `npm run typecheck` and `npm run build` passed after `npm ci`. Python compilation and `git diff --check` passed. npm reported 2 dependency vulnerabilities (1 moderate, 1 high); no dependency upgrade was made.
- Python verification used the available Python 3.11.2 environment. The project declares Python 3.12 (`service/pyproject.toml`), so a 3.12 runtime check remains required before deployment.
- Derived machine-readable exports are in [`audit/summary.json`](audit/summary.json) and the accompanying CSV/JSON files under `docs/audit/` (metrics, folds, factors, cost/path sensitivity, freeze hashes, causality, reconciliation, and null review). Raw candles and full trade-history artifacts remain ignored under `.cache/`.

## 1. Executive interpretation

1. The pinned `smartmoneyconcepts==0.0.27` implementation is not event-time causal. The new research path timestamps confirmation separately from the pivot/origin and executes only at the next bar open.
2. The first exploratory leaderboard was rejected: it ranked on validation folds and selected tiny samples. The final internal protocol re-selects independently inside each training window; it does not read that fold's test period during selection.
3. Calendar 2024 had already been inspected in earlier exploratory runs. It is **not** claimed as a fresh holdout. Development was truncated at 2024-01-01 for the final nested run. A separate explicit-UTC GetData sample was evaluated only after development freeze files were written; it has **now been touched** and must not be reused for tuning or described as a fresh/untouched OOS holdout.
4. The external 1H result is positive for the frozen config but has only 9 trades and a bootstrap interval crossing zero. The external baseline has only 3 trades. Neither supports a statistically significant improvement. External 4H has zero trades.
5. Accordingly there is no honest exact `swing_length`/MTF/stop/TP/session setting that satisfies the requested ‘maximize OOS without an insignificant sample’ criterion. The exact frozen research hypotheses are recorded below, explicitly **not recommended for deployment**.

## 2. Data, provenance, and protocol

### Development data

- File: `.cache/audit/XAU_15m_data.csv`; SHA-256 `9a924d80f620059d704238e2feb541454436a90595a521ce0fd30cef6a788c8c`.
- Used rows: 47,211, 2022-01-02T23:00:00+00:00 through 2023-12-29T21:30:00+00:00; development end exclusive `2024-01-01`.
- Quality: 0 duplicate timestamps, 0 null cells, 0 invalid OHLC envelopes, 0 zero-volume rows; maximum gap 73.25h.
- BaseMax repository MIT licensing does not establish rights in the linked Kaggle/MetaTrader upstream data. The fixed UTC+2 conversion is inferred from reopen behavior, **not broker-confirmed**. Results are therefore exploratory research, not a certified spot/futures benchmark.
- Completed fixed-width bars only: 1H = 11,792 bars; 4H = 2,558 bars. MTF: 1H→4H uses 2,558 completed 4H bars; 4H→daily uses 513 completed UTC sessions (endpoint days dropped; observed source-bar counts 75–92 per day).

### External evaluation data — already touched; no fresh holdout remains

- File: `.cache/audit/XAUUSD_1h.csv`; SHA-256 `c07f77d725a925a26246653f7fd050ff87c88d3ebc47d9de4f10784b4a6c42f0`; source declares ISO UTC bar-open timestamps and tick volume (price updates), with repository MIT license. Underlying broker/tick-volume provenance still needs cross-validation. [3](https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data)
- Quality: 3,006 rows, 2026-03-26T03:00:00+00:00 through 2026-09-25T20:00:00+00:00; 0 duplicates, 0 invalid envelopes, 0 zero-volume rows; maximum gap 55.0h (weekly reopens dominate).
- External base bars: 1H = 3,006; 4H = 652 completed aggregates; daily MTF = 129 sessions. The first 100 base bars are excluded from evaluation. External periods are 2026-04-01 11:00 UTC–2026-09-25 21:00 UTC for 1H and 2026-04-24 04:00 UTC–2026-09-25 20:00 UTC for 4H.
- This is a separate source/instrument proxy, not a matched same-broker futures-versus-spot holdout. Price level, session calendar, tick-volume meaning, and basis can differ from development data. **The sample has already been evaluated; do not retune on it or reuse it for a fresh-OOS claim.** A future validation requires a new, previously unexamined period/source frozen before inspection.

### Fold and selection rules

- Outer development folds: WF1 train 2022-01-01–2022-07-01 / test 2022-07-01–2023-01-01; WF2 train 2022-01-01–2023-01-01 / test 2023-01-01–2023-07-01; WF3 train 2022-01-01–2023-07-01 / test 2023-07-01–2024-01-01. All intervals are start-inclusive/end-exclusive by entry timestamp; open trades are liquidated at the fold boundary.
- Each fold evaluates 686 unique staged configs (96 signal/MTF, 450 stop/TP, 150 session/quality including overlaps/deduplication). The selector sees training metrics only (`AuditWorkspace.select_on_training()`, `service/lib/walk_forward.py:365-429`). Top-k=4 parents are used at each stage; this is a staged grid, not an exhaustive factorial over every interaction.
- Training shortlist: at least 30 trades, positive expectancy and PF>1. Development promotion screen: at least 60 aggregate OOS trades, at least 5 in every fold, at least 2 positive folds, positive expectancy/PF, and month-block bootstrap expectancy CI lower bound >0. External screen: at least 30 trades plus positive expectancy/PF and bootstrap lower bound >0. These are gates, not proof of statistical significance.
- `selected` means the gated fold-local series; its config can change by fold. `research` is a separately labelled training-only, ungated exploratory series and is never promotable under this protocol. `baseline` is swing=5, lookback=20, exhaustion, MTF off, ATR 1.5×, fixed 2R, 24h, with 120/60 maximum holding bars for 1H/4H.

### Freeze hashes

| Timeframe | Recorded legacy freeze SHA-256 | Canonical saved-JSON SHA-256 | Recorded = canonical | External used recorded hash |
|---|---|---|---|---|
| 1h | `816a7b70fbc0e88fb3f0b574b2710312119de061073a9a91541f42abd172d1e3` | `816a7b70fbc0e88fb3f0b574b2710312119de061073a9a91541f42abd172d1e3` | yes | yes |
| 4h | `ad0617fa1996e23c4ef15faeaae8fec970705087eeab0d660dc6b88cd40a8073` | `44b2200a29932dadb6ec71042810969a65645deddf74c8ef10acfe1e3b2a762e` | no | yes |

The original 4H hash was computed before non-finite PF values were normalized for JSON, so it is **not reproducible from the saved artifact**. The canonical value above is reported separately; the old value is preserved for provenance, not silently replaced. Current `freeze_hash_version=2` code hashes canonical JSON and fails closed on a mismatch. The 1H legacy hash verifies; the 4H external series had zero trades and is not promotable in any case. Machine-readable verification: `.cache/walk_forward/freeze_hash_verification.json`.

## 3. Phase 1 — causality, execution, feeds, and costs

### 3.1 Bug and fix register

| Location | Finding | Fix / status |
|---|---|---|
| `.venv/lib/python3.11/site-packages/smartmoneyconcepts/smc.py:151-205` (`swing_highs_lows`) | Centered `shift(-...)` windows and global cleanup use later candles and rewrite earlier pivots. | New `service/lib/causal_smc.py:271-307`: pivot at `i` is emitted only at `known_index=i+swing_length`; no global future cleanup. |
| Same package `smc.py:222-373` (`bos_choch`) | BOS/CHoCH is written to earlier swing positions (`:258-331`) and later breaks are searched at `:335-360`; event time is not confirmation time. | New structure events are stamped on the actual close-confirmed break bar (`causal_smc.py:460-484`). |
| Same package `smc.py:72-124` (`fvg`) | `shift(-1)` uses the next candle; mitigation scans later rows. | New three-candle FVG is known at the right confirming candle (`causal_smc.py:434-458`); bullish bounds are left-high/right-low and bearish bounds are right-high/left-low. Regression tests cover both directions. |
| Same package `smc.py:376-570` (`ob`) | Full-frame swing state and subsequent mitigation are calculated before an event-time consumer can know them. | New OB events carry `known_index`, origin, structure index, volume/percentage and as-of mitigation (`causal_smc.py:332-360`). |
| Same package `smc.py:573-698` (`liquidity`) | Full-sample high/low range at `:595`, future grouping and future sweep searches at `:622-690`. | New active zones use ATR tolerance known at confirmation, explicit `known_index`, and close-back-rejection sweeps (`causal_smc.py:376-432`, `:486-505`). |
| `service/lib/analysis.py:243-249`; `service/lib/signals.py:54-56,92-125` | Production calls the legacy full-frame functions and builds latest-row/tail alerts, with no historical `known_at` or next-open execution contract. | New research signal builder: `causal_smc.py:514-650`; executor: `backtest.py:287-317`. **Not yet wired into the live endpoint.** |
| `lib/risk.ts:60-88` | Reference entry is `last.close` (`:69`), fixed 1.5×ATR stop and 1R/2R/3R targets, with no transaction costs. | Kept as a UI reference only; it is not used as backtest evidence. New simulator uses next open and fill-based costs. |
| `service/api/analyze.py` request boundary | Non-object JSON and invalid integer/enum fields could fail before the analysis `try` block; limits were unbounded. | Added a 64-KiB body cap and bounded type/range/enum validation with HTTP 400 before feed calls. Mocked valid/fallback/fail-soft contract tests pass; the legacy engine is unchanged. |
| `service/lib/feeds.py` / dashboard feed labels | TwelveData omitted explicit UTC and naive timestamps were not normalized; cTrader/spot/futures labels could be wrong. | Request now pins UTC/ascending order and parsing normalizes to aware UTC. `lib/feed.ts` provides source-aware last-scan labels; footer warns history is not feed-aligned. Basis/storage identity remain unresolved. |
| `service/lib/waves.py:13-20` | One-sided RSI gains/losses can collapse to the `fillna(50)` fallback. | New `wilder_rsi` handles zero gain/loss explicitly (`causal_smc.py:190-213`). |

Earlier pinned-package diagnostics on a 2022 1H `head(1000)` sample found 106 swings and 38 BOS/CHoCH, with all 38 stamped before `BrokenIndex`; PDH/PDL non-null counts were 0 with RangeIndex versus 998 with DatetimeIndex. These are leak diagnostics, not a profitable before/after benchmark.

### 3.2 Causality verification

- Real-data prefix audit: **15/15 checks passed**. At three cuts per timeframe, full-history and truncated-history signal dictionaries and trade-level entry/exit/P&L records matched for the tested baseline, frozen, research, and MTF configs. The saved driver is `service/scripts/run_causality_audit.py`; canonical payload hashes and boundary liquidation are recorded in `.cache/walk_forward/causality_prefix.json`.
- Synthetic/mocked tests cover bullish/bearish FVG bounds, prefix invariance, next-open entry, stop/target collision branches, partial/breakeven and opening gaps, adverse gaps, weighted triple-Wednesday swap, fold liquidation, non-overlap, MTF close mapping, liquidity confirmation/rejection/reuse boundaries, incomplete bar/session coverage, feed timezone/basis, fold-local selector isolation, freeze tampering, empty CSV schemas, metric labels, and API request/fallback boundaries.
- This is evidence for the tested research path, not a proof that every possible legacy payload or future production integration is causal. The live endpoint remains a separate integration blocker.

### 3.3 Execution and cost model

- Entry is `signal_index + 1` at that bar's **open**, never the signal close (`backtest.py:296-317`). Stops/targets are fixed from information available at the signal close. Trades are non-overlapping; another entry on the exit bar is disallowed.
- Base scenario: $0.40/oz full spread ($0.20 each side), $0.05/oz slippage per side, $0.10 session-open extra, $0.25 gap extra, $0.10 stop extra, zero commission. Low/stress spreads are $0.30/$0.50 with corresponding slippage and swap stresses (`backtest.py:25-76`). These are scenarios, not broker quotes.
- Swap is charged on the remaining weighted position at 22:00 UTC weekdays, with triple Wednesday; base annualized assumptions are 4% long / 2% short (`backtest.py:259-285`). This models multi-day 4H holding costs but is not a specific broker's swap table.
- Opening-gap exits use bar-open timestamps; ambiguous intrabar exits use bar-close timestamps and are labelled `bar_close_unknown_intrabar` (`backtest.py:412-445`). OHLC bars cannot establish path order. Default is conservative stop-first; `target_first` is only a sensitivity (`backtest.py:506-536`). Partial fills consume the remainder of an ambiguous bar.
- Session filters are fixed-UTC **opening-window proxies**, not full DST-aware sessions: `london_ny` 07:00–09:00 and 13:00–16:00; `overlap` 13:00–16:00; `london` 07:00–09:00; `ny` 13:00–15:00 (`backtest.py:167-179`). Session-open cost proxies are 07:00, 08:00, 13:30 and 14:30 UTC (`:182-190`).
- No verified economic-news calendar was available. Therefore news-specific slippage is **not estimated**; session/gap stresses must not be relabelled as news-adjusted results. Max drawdown is closed-trade equity drawdown in R, not intrabar MAE. Net USD/oz assumes an initial one-ounce position, no compounding, and includes spread, slippage, commission and swap.

### 3.4 GC=F versus TwelveData/cTrader spot

A real paired-feed measurement could not be completed in this sandbox: the GC=F/yfinance request failed at the Yahoo SSL/network boundary and returned zero rows; `TWELVE_DATA_API_KEY` is not configured; no cTrader integration/module is present. No numerical basis or volume-correlation claim is made.

The contractual differences are material:

- CME GC is 100 troy ounces per contract, quoted in USD/oz, with exchange-traded volume and CME Globex hours/a daily break. [1](https://www.cmegroup.com/markets/metals/precious/gold.contractSpecs.html) GC=F is also a continuous futures series, so contract roll/basis must be identified before comparing levels.
- TwelveData documents `timezone=Exchange` as the default and supports explicit `UTC` for intraday data; its volume is provider/instrument-defined. [2](https://twelvedata.com/docs/market-data/time-series) `fetch_spot_candles()` now sends `timezone=UTC` and `order=asc`, then normalizes naive/aware values to aware UTC under that explicit request contract. Mocked regressions cover the request and parsing; no authenticated live response or empirical alignment was obtained.
- GetData explicitly calls its volume tick volume/number of price updates. [3](https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data) CME contracts, broker tick counts and cTrader spot volume cannot be thresholded as if they were one unit.
- `fetch_dual_feed()` still returns dual frames without intersection, common-calendar validation, basis adjustment or volume metadata. `lib/fetch.ts` hard-codes GC=F queries, and `lib/scan.ts` persists a spot fallback under the GC=F symbol/key. Display labels are now source-aware through `lib/feed.ts` (`cTrader` is no longer mislabeled TwelveData), and the footer says the last-scan history is not feed-aligned and legacy signals are not validated executions. These display fixes do not repair storage identity or prove alignment.
- New read-only diagnostic: `service/lib/feed_alignment.py:19-154`. It rejects undocumented naive timestamps, reports lag/coverage/basis/volume Spearman diagnostics, and computes trailing basis only from pairs at or before `asof`. Under a constant basis `b=F−S`, spot-equivalent levels are `F−b`; actual entry must still be the next spot open. A changing basis changes Entry/SL/TP distances and R, so no automatic basis correction was applied to the audit results.

## 4. Phase 2 — results

All tables below are generated from the saved JSON artifacts. `—` means undefined/no trades or not stored in the legacy aggregate, not zero performance. Net win rate is `net_r > 0`; net loss rate is separately `net_r < 0`. “Any stop exit” includes a partial-profit trade that later stops out, so it is **not** the loss rate. PF is positive net R divided by absolute negative net R; ∞ means no losing trade and is not stable. Pre-cost P&L R can be negative. Aggregate R sums each trade's `net_pnl / initial_risk`, while USD/oz sums `net_pnl`; different per-trade risk sizes can therefore make their signs or rankings diverge. Bootstrap intervals from few trades/months can be degenerate and are not significance proof.

### 1h — nested outer-OOS (fold-local selection)

| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline | 13 | 38.5% | 61.5% | 1.180 | 0.113 | 5.221 | 1.472 | 22.32 | — |
| Gated fold-selected | 24 | 45.8% | 66.7% | 1.333 | 0.184 | 5.451 | 4.416 | 35.74 | [-0.317, 0.595] |
| Ungated research (exploratory) | 18 | 27.8% | 72.2% | 0.900 | -0.074 | 6.604 | -1.332 | -10.29 | [-0.710, 0.628] |

| Series | Pre-cost P&L R (can be negative) | Spread R | Slippage R | Commission R | Swap R | Net R | Net USD/oz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 2.925 | 0.735 | 0.401 | 0.000 | 0.318 | 1.472 | 22.32 |
| Gated fold-selected | 6.922 | 1.382 | 0.764 | 0.000 | 0.360 | 4.416 | 35.74 |
| Ungated research (exploratory) | 0.879 | 1.061 | 0.641 | 0.000 | 0.510 | -1.332 | -10.29 |

Development promotion screen passed: **no**. This aggregate is a walk-forward series, not one fixed config. Full fold detail is in Appendix A and `.cache/walk_forward/nested_1h.json`.

### 1h — final development in-sample fit (2022-01-01–2024-01-01)

| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline | 16 | 31.2% | 68.8% | 0.860 | -0.098 | 5.221 | -1.571 | 0.67 | [-0.663, 0.545] |
| Frozen gated choice | 34 | 67.6% | 64.7% | 3.031 | 0.670 | 3.014 | 22.782 | 182.72 | [0.237, 1.117] |
| Frozen research hypothesis | 17 | 82.4% | 64.7% | 6.161 | 0.924 | 1.030 | 15.716 | 113.98 | [0.405, 1.426] |

These are in-sample/resubstitution figures and are not evidence of OOS generalization. The frozen gated choice and research hypothesis are:

- **Gated:** `swing=3, lookback=40, wave=exhaustion, MTF=structure, ATR 1.5×, 0.5 at 1.5R → 3.0R; BE=True, session=24h`; reason: training shortlist gate passed; outer OOS and external gates still required.
- **Research only:** `swing=3, lookback=40, wave=exhaustion, MTF=structure, ATR 1.5×, 0.5 at 1.5R → 3.0R; BE=True, session=london_ny`.

### 1h — post-freeze external evaluation (already evaluated; not a fresh holdout)

| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline | 3 | 66.7% | 33.3% | 3.972 | 0.994 | 1.003 | 2.981 | 90.04 | [0.494, 1.993] |
| Frozen gated choice | 9 | 44.4% | 66.7% | 1.479 | 0.268 | 3.026 | 2.412 | 87.96 | [-1.009, 0.906] |
| Frozen research hypothesis | 3 | 66.7% | 66.7% | 2.969 | 0.659 | 1.003 | 1.976 | 72.57 | [0.659, 0.659] |

| Series | Pre-cost P&L R (can be negative) | Spread R | Slippage R | Commission R | Swap R | Net R | Net USD/oz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 3.038 | 0.038 | 0.019 | 0.000 | 0.000 | 2.981 | 90.04 |
| Frozen gated | 2.645 | 0.122 | 0.060 | 0.000 | 0.052 | 2.412 | 87.96 |
| Frozen research | 2.050 | 0.038 | 0.028 | 0.000 | 0.007 | 1.976 | 72.57 |

External gate passed: **no**. Period: `2026-04-01 11:00:00+00:00` to `2026-09-25 21:00:00+00:00`; warm-up excluded: 100 base bars. No parameters were changed after this evaluation. This sample is now touched and is not available for retuning or a subsequent fresh-OOS claim.

### 4h — nested outer-OOS (fold-local selection)

| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline | 0 | — | — | — | — | — | 0.000 | 0.00 | — |
| Gated fold-selected | 0 | — | — | — | — | — | 0.000 | 0.00 | — |
| Ungated research (exploratory) | 6 | 0.0% | 100.0% | 0.000 | -1.022 | 6.132 | -6.132 | -70.43 | [-1.038, -1.007] |

| Series | Pre-cost P&L R (can be negative) | Spread R | Slippage R | Commission R | Swap R | Net R | Net USD/oz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.00 |
| Gated fold-selected | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.00 |
| Ungated research (exploratory) | -5.594 | 0.226 | 0.226 | 0.000 | 0.086 | -6.132 | -70.43 |

Development promotion screen passed: **no**. This aggregate is a walk-forward series, not one fixed config. Full fold detail is in Appendix A and `.cache/walk_forward/nested_4h.json`.

### 4h — final development in-sample fit (2022-01-01–2024-01-01)

| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline | 0 | — | — | — | — | — | 0.000 | 0.00 | — |
| Frozen gated choice | 0 | — | — | — | — | — | 0.000 | 0.00 | — |
| Frozen research hypothesis | 2 | 100.0% | 0.0% | ∞ | 2.510 | 0.000 | 5.020 | 64.80 | [2.313, 2.707] |

These are in-sample/resubstitution figures and are not evidence of OOS generalization. The frozen gated choice and research hypothesis are:

- **Gated:** `swing=5, lookback=20, wave=exhaustion, MTF=off, ATR 1.5×, fixed 2.0R, session=24h`; reason: no training config reached 30 trades with positive expectancy/PF; baseline retained.
- **Research only:** `swing=2, lookback=40, wave=exhaustion, MTF=structure_ema, ATR 1.5×, liquidity, session=24h`.

### 4h — post-freeze external evaluation (already evaluated; not a fresh holdout)

| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---|
| Baseline | 0 | — | — | — | — | — | 0.000 | 0.00 | — |
| Frozen gated choice | 0 | — | — | — | — | — | 0.000 | 0.00 | — |
| Frozen research hypothesis | 0 | — | — | — | — | — | 0.000 | 0.00 | — |

| Series | Pre-cost P&L R (can be negative) | Spread R | Slippage R | Commission R | Swap R | Net R | Net USD/oz |
|---|---:|---:|---:|---:|---:|---:|---:|
| Baseline | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.00 |
| Frozen gated | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.00 |
| Frozen research | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.000 | 0.00 |

External gate passed: **no**. Period: `2026-04-24 04:00:00+00:00` to `2026-09-25 20:00:00+00:00`; warm-up excluded: 100 base bars. No parameters were changed after this evaluation. This sample is now touched and is not available for retuning or a subsequent fresh-OOS claim.

### Requested factor sensitivity (fixed configs, same outer folds)

These rows are one-factor/fixed-config sensitivities, not the nested selector's fold-changing aggregate. They are descriptive and subject to multiple-comparison risk. Every factor row has now been inspected, so these development folds are touched and cannot be reused as untouched validation for a chosen factor. `Sample/CI screen` is only a screen; it is not a promotion decision. Full configs and trade records are in `.cache/factor_audit/factors_{1h,4h}.json` and compact CSVs.

#### 1h factor table

| Factor | IS trades | IS PF | IS Exp R | OOS trades | OOS net WR | OOS PF | OOS Exp R | OOS Max DD R | OOS Net R | OOS Net USD/oz | OOS bootstrap Exp 95% | Sample/CI screen |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| baseline | 16 | 0.860 | -0.098 | 13 | 38.5% | 1.180 | 0.113 | 5.221 | 1.472 | 22.32 | [-0.541, 0.789] | no |
| swing_2 | 53 | 0.984 | -0.011 | 40 | 40.0% | 1.272 | 0.166 | 7.930 | 6.657 | 56.69 | [-0.210, 0.580] | no |
| swing_3 | 30 | 0.816 | -0.131 | 22 | 36.4% | 1.089 | 0.057 | 5.452 | 1.263 | 15.87 | [-0.450, 0.562] | no |
| swing_8 | 4 | 1.898 | 0.456 | 4 | 50.0% | 1.898 | 0.456 | 1.030 | 1.822 | 17.92 | [-1.015, 1.926] | no |
| lookback_40 | 34 | 1.333 | 0.199 | 27 | 44.4% | 1.523 | 0.295 | 6.115 | 7.977 | 96.19 | [-0.175, 0.747] | no |
| lookback_60 | 46 | 1.123 | 0.079 | 38 | 39.5% | 1.250 | 0.153 | 10.139 | 5.806 | 61.87 | [-0.345, 0.689] | no |
| wave_ema | 25 | 0.595 | -0.312 | 21 | 23.8% | 0.591 | -0.316 | 8.427 | -6.634 | -26.51 | [-0.767, 0.248] | no |
| mtf_structure | 10 | 1.257 | 0.158 | 10 | 40.0% | 1.257 | 0.158 | 4.104 | 1.583 | 20.47 | [-0.701, 1.029] | no |
| mtf_ema | 8 | 1.122 | 0.079 | 8 | 37.5% | 1.122 | 0.079 | 3.104 | 0.633 | 15.97 | [-0.680, 1.051] | no |
| mtf_structure_ema | 8 | 1.122 | 0.079 | 8 | 37.5% | 1.122 | 0.079 | 3.104 | 0.633 | 15.97 | [-0.680, 1.051] | no |
| stop_0_atr_1.0 | 16 | 0.632 | -0.280 | 13 | 30.8% | 0.844 | -0.109 | 6.095 | -1.422 | -0.67 | [-0.759, 0.453] | no |
| stop_2_atr_2.0 | 16 | 1.144 | 0.092 | 13 | 46.2% | 1.633 | 0.349 | 3.092 | 4.536 | 58.16 | [-0.554, 1.256] | no |
| stop_3_sweep_0.1 | 9 | 0.659 | -0.234 | 6 | 33.3% | 0.523 | -0.331 | 3.929 | -1.985 | -20.96 | [-1.051, 0.670] | no |
| stop_4_sweep_0.25 | 9 | 1.155 | 0.089 | 6 | 50.0% | 1.292 | 0.153 | 3.130 | 0.915 | 4.44 | [-0.839, 1.361] | no |
| stop_5_sweep_0.5 | 9 | 0.992 | -0.004 | 6 | 50.0% | 1.300 | 0.156 | 3.115 | 0.934 | 5.95 | [-0.836, 1.361] | no |
| stop_6_ob_0.1 | 14 | 0.871 | -0.084 | 11 | 36.4% | 0.852 | -0.094 | 5.000 | -1.038 | -14.14 | [-0.778, 0.753] | no |
| stop_7_ob_0.25 | 14 | 0.593 | -0.293 | 11 | 27.3% | 0.505 | -0.362 | 5.924 | -3.987 | -32.50 | [-1.006, 0.434] | no |
| stop_8_ob_0.5 | 12 | 0.633 | -0.246 | 9 | 33.3% | 0.672 | -0.220 | 4.814 | -1.980 | 16.09 | [-1.000, 0.614] | no |
| stop_9_structural_0.25 | 9 | 1.155 | 0.089 | 6 | 50.0% | 1.292 | 0.153 | 3.130 | 0.915 | 4.44 | [-0.839, 1.361] | no |
| tp_0_fixed | 16 | 0.938 | -0.032 | 13 | 53.8% | 1.094 | 0.044 | 3.181 | 0.575 | 8.89 | [-0.446, 0.470] | no |
| tp_2_fixed | 16 | 0.953 | -0.036 | 13 | 30.8% | 1.269 | 0.190 | 5.120 | 2.471 | 33.41 | [-0.716, 1.268] | no |
| tp_3_partial | 16 | 0.897 | -0.065 | 13 | 46.2% | 1.279 | 0.153 | 5.120 | 1.995 | 24.98 | [-0.452, 0.847] | no |
| tp_4_partial | 16 | 0.993 | -0.004 | 13 | 46.2% | 1.415 | 0.229 | 5.120 | 2.971 | 33.02 | [-0.428, 0.990] | no |
| tp_5_partial | 16 | 0.897 | -0.066 | 13 | 46.2% | 1.279 | 0.153 | 5.120 | 1.993 | 26.25 | [-0.497, 0.942] | no |
| tp_6_liquidity | 16 | 0.792 | -0.159 | 13 | 30.8% | 1.054 | 0.039 | 6.565 | 0.501 | 13.29 | [-0.783, 1.190] | no |
| tp_7_liquidity | 15 | 0.864 | -0.102 | 12 | 33.3% | 1.185 | 0.126 | 6.565 | 1.513 | 20.64 | [-0.763, 1.242] | no |
| tp_8_liquidity_partial | 16 | 0.966 | -0.021 | 13 | 46.2% | 1.378 | 0.208 | 5.120 | 2.700 | 28.61 | [-0.471, 1.059] | no |
| session_london_ny | 5 | 2.850 | 0.763 | 5 | 60.0% | 2.850 | 0.763 | 1.030 | 3.813 | 31.00 | [-0.285, 1.954] | no |
| session_overlap | 2 | 0.000 | -1.020 | 2 | 0.0% | 0.000 | -1.020 | 2.040 | -2.040 | -16.10 | [-1.030, -1.010] | no |
| session_london | 4 | 5.701 | 1.211 | 4 | 75.0% | 5.701 | 1.211 | 1.030 | 4.844 | 37.96 | [0.468, 1.958] | no |
| session_ny | 1 | 0.000 | -1.030 | 1 | 0.0% | 0.000 | -1.030 | 1.030 | -1.030 | -6.95 | — | no |
| quality_1 | 15 | 0.944 | -0.038 | 13 | 38.5% | 1.180 | 0.113 | 5.221 | 1.472 | 22.32 | [-0.541, 0.789] | no |
| quality_2 | 6 | 0.954 | -0.031 | 4 | 50.0% | 1.918 | 0.459 | 2.000 | 1.835 | 19.00 | [-1.000, 1.918] | no |
| quality_3 | 15 | 0.944 | -0.038 | 13 | 38.5% | 1.180 | 0.113 | 5.218 | 1.470 | 22.95 | [-0.541, 0.788] | no |
| quality_4 | 13 | 1.176 | 0.111 | 12 | 41.7% | 1.344 | 0.206 | 4.218 | 2.470 | 28.40 | [-0.494, 0.937] | no |
| quality_5 | 15 | 0.944 | -0.038 | 13 | 38.5% | 1.180 | 0.113 | 5.218 | 1.470 | 22.95 | [-0.541, 0.788] | no |
| hold_to_250 | 16 | 0.794 | -0.158 | 13 | 30.8% | 1.057 | 0.040 | 5.120 | 0.521 | 17.35 | [-0.753, 0.982] | no |

#### 4h factor table

| Factor | IS trades | IS PF | IS Exp R | OOS trades | OOS net WR | OOS PF | OOS Exp R | OOS Max DD R | OOS Net R | OOS Net USD/oz | OOS bootstrap Exp 95% | Sample/CI screen |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| baseline | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| swing_2 | 8 | 1.901 | 0.456 | 5 | 60.0% | 2.842 | 0.746 | 2.024 | 3.728 | 60.33 | [-0.595, 1.949] | no |
| swing_3 | 5 | 1.290 | 0.176 | 3 | 66.7% | 3.866 | 0.966 | 1.012 | 2.899 | 53.99 | [-1.012, 1.975] | no |
| swing_8 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| lookback_40 | 2 | 1.945 | 0.475 | 2 | 50.0% | 1.945 | 0.475 | 1.006 | 0.951 | 17.57 | [-1.006, 1.957] | no |
| lookback_60 | 2 | 1.945 | 0.475 | 2 | 50.0% | 1.945 | 0.475 | 1.006 | 0.951 | 17.57 | [-1.006, 1.957] | no |
| wave_ema | 2 | 0.000 | -1.017 | 2 | 0.0% | 0.000 | -1.017 | 2.034 | -2.034 | -37.47 | [-1.027, -1.007] | no |
| mtf_structure | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| mtf_ema | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| mtf_structure_ema | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_0_atr_1.0 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_2_atr_2.0 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_3_sweep_0.1 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_4_sweep_0.25 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_5_sweep_0.5 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_6_ob_0.1 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_7_ob_0.25 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_8_ob_0.5 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| stop_9_structural_0.25 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_0_fixed | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_2_fixed | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_3_partial | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_4_partial | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_5_partial | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_6_liquidity | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_7_liquidity | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| tp_8_liquidity_partial | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| session_london_ny | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| session_overlap | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| session_london | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| session_ny | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| quality_1 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| quality_2 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| quality_3 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| quality_4 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| quality_5 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |
| hold_to_250 | 0 | — | — | 0 | — | — | — | — | 0.000 | 0.00 | — | no |

### Cost and intraday-path sensitivity

The following uses **development fold slices after the full-development freeze**. For the frozen selected/research configs, those slices were included in the final training selection, so this is resubstitution sensitivity—not independent outer-OOS evidence, even though the driver iterates the fold test intervals. It is not a new selection. Low/base/stress costs are shown with stop-first path handling. Target-first was also run; all nine stop-first/target-first pairs per timeframe (18 across both) had identical metrics in these samples. An earlier inline screen found zero initial-level same-bar collisions in the inspected real trades, but it was not a lower-timeframe path reconstruction or an independent executable fill validation. The synthetic collision test verifies that the branches differ when a collision exists; identical real-data results are a null result, not validated path robustness.

#### 1h

| Config | Cost | Path | Trades | PF | Exp R | Max DD R | Net R | Net USD/oz |
|---|---|---|---:|---:|---:|---:|---:|---:|
| baseline | low | stop_first | 13 | 1.210 | 0.131 | 5.119 | 1.698 | 23.51 |
| baseline | base | stop_first | 13 | 1.180 | 0.113 | 5.221 | 1.472 | 22.32 |
| baseline | stress | stop_first | 13 | 1.124 | 0.080 | 5.436 | 1.039 | 19.79 |
| frozen_selected | low | stop_first | 26 | 2.833 | 0.641 | 3.007 | 16.659 | 124.28 |
| frozen_selected | base | stop_first | 26 | 2.761 | 0.621 | 3.014 | 16.155 | 124.56 |
| frozen_selected | stress | stop_first | 26 | 2.183 | 0.472 | 3.034 | 12.272 | 98.56 |
| frozen_research | low | stop_first | 14 | 5.103 | 0.886 | 1.016 | 12.404 | 86.22 |
| frozen_research | base | stop_first | 14 | 5.002 | 0.870 | 1.030 | 12.187 | 87.86 |
| frozen_research | stress | stop_first | 14 | 3.445 | 0.721 | 1.057 | 10.091 | 77.17 |

#### 4h

| Config | Cost | Path | Trades | PF | Exp R | Max DD R | Net R | Net USD/oz |
|---|---|---|---:|---:|---:|---:|---:|---:|
| baseline | low | stop_first | 0 | — | — | — | 0.000 | 0.00 |
| baseline | base | stop_first | 0 | — | — | — | 0.000 | 0.00 |
| baseline | stress | stop_first | 0 | — | — | — | 0.000 | 0.00 |
| frozen_selected | low | stop_first | 0 | — | — | — | 0.000 | 0.00 |
| frozen_selected | base | stop_first | 0 | — | — | — | 0.000 | 0.00 |
| frozen_selected | stress | stop_first | 0 | — | — | — | 0.000 | 0.00 |
| frozen_research | low | stop_first | 1 | ∞ | 2.449 | 0.000 | 2.449 | 21.15 |
| frozen_research | base | stop_first | 1 | ∞ | 2.313 | 0.000 | 2.313 | 20.58 |
| frozen_research | stress | stop_first | 1 | ∞ | 2.046 | 0.000 | 2.046 | 19.13 |

### Null, infinity, and legacy-schema review

This review does not alter saved results. Null `cooldown` means “inherit lookback”; null `liquidity_fallback_r` means “reject when no target exists.” Zero-trade rates/expectancy are undefined rather than zero. One-sided blocks can legitimately have no average win or loss. Infinite PF means no losing net-R trade in that block and is unstable. Legacy aggregates use the old `gross_profit_r`/`stop_out_rate` labels; the report maps them to the explicit meanings above, while new code writes `pre_cost_pnl_r`, `net_loss_rate`, and `trades_with_any_stop_exit_rate`.

| Artifact | Metric blocks | Zero-trade blocks | Null metric values | Infinite PF cells | Degenerate bootstrap intervals | Unexpected required nulls |
|---|---:|---:|---:|---:|---:|---:|
| `.cache/walk_forward/nested_1h.json` | 66 | 0 | 4 | 2 | 0 | 0 |
| `.cache/walk_forward/nested_4h.json` | 66 | 14 | 107 | 19 | 1 | 0 |
| `.cache/walk_forward/freeze_1h.json` | 18 | 0 | 0 | 0 | 0 | 0 |
| `.cache/walk_forward/freeze_4h.json` | 18 | 2 | 24 | 12 | 0 | 0 |
| `.cache/walk_forward_external/external_1h.json` | 3 | 0 | 0 | 0 | 1 | 0 |
| `.cache/walk_forward_external/external_4h.json` | 3 | 3 | 18 | 0 | 0 | 0 |
| `.cache/factor_audit/factors_1h.json` | 185 | 8 | 69 | 4 | 0 | 0 |
| `.cache/factor_audit/factors_4h.json` | 185 | 163 | 992 | 6 | 0 | 0 |
| `.cache/factor_audit/sensitivity_1h.json` | 72 | 0 | 4 | 4 | 0 | 0 |
| `.cache/factor_audit/sensitivity_4h.json` | 72 | 60 | 372 | 12 | 0 | 0 |
| **Total** | **688** | **250** | **1590** | **59** | **2** | **0** |

The two degenerate intervals are the 4H WF1 research OOS block and the external 1H research block; neither can support a significance claim. No unexpected null occurred in a required numeric field of a non-empty metric block. Most nulls are expected zero-trade/one-sided-block values. The large legacy-field counts are schema relabeling, not newly missing performance data. Full machine-readable detail: `.cache/factor_audit/artifact_null_review.json`.

## 5. Phase 3 — exact recommendation and integration status

### Recommendation

**No setting is recommended for live deployment.** In particular, do not promote the positive external 1H result: 9 trades, PF 1.479, expectancy +0.268R, bootstrap expectancy 95% [-1.009, +0.906], versus a 3-trade baseline. Do not promote any 4H setting: the frozen external config made zero trades and the internal research series had only 6 losing trades.

If another research iteration is authorized, the **hypothesis only** to carry forward is the frozen 1H gated config:

```text
swing_length=3; lookback/cooldown=40/40; wave=exhaustion; MTF=4H structure;
stop=ATR 1.5× signal-close ATR (min/max risk 0.2/6.0 ATR);
TP=50% at 1.5R, move stop to breakeven, remaining 50% at 3.0R;
session=24h; OB volume/percentage=FVG displacement filters=off; max holding=120 bars; path=stop-first.
```

This is not a winning recommendation: its external sample is underpowered and its internal nested aggregate is only 24 trades with bootstrap CI crossing zero. For 4H, retain the baseline as a **no-trade/unevaluated reference**, not as a validated strategy: swing=5, lookback=20, exhaustion, MTF off, ATR=1.5×, fixed 2R, 24h, max holding=60.

### Python/engine changes present

- `service/lib/causal_smc.py`: new causal event engine, completed-bar/session resampling, ATR/RSI/EMA/PDH/PDL features, MTF mapping and 3/3 signal generation.
- `service/lib/backtest.py`: next-open event-time simulator, structural/ATR stops, fixed/liquidity/partial targets, sessions, gaps, swaps, cost decomposition, fold liquidation, metrics and month-block bootstrap.
- `service/lib/walk_forward.py`: fold-local nested selector, freeze and external gates.
- `service/lib/feed_alignment.py`: read-only timestamp/basis/volume diagnostic.
- `service/scripts/run_walk_forward.py`, `run_factor_audit.py`, `run_causality_audit.py`, `reconcile_trades.py`, `review_artifacts.py`, `build_audit_report.py`: reproducible drivers, verification, and reporting. `run_quant_audit.py` remains an earlier exploratory driver and must not be used as promotion evidence.
- `service/tests/`: 47 baseline, causal/backtest, walk-forward, feed, and mocked API boundary tests (`test_analysis.py`, `test_causal_backtest.py`, `test_walk_forward.py`, `test_feeds.py`, `test_api_boundaries.py`).

### Supabase and Vercel UI

No migration was applied and no remote Supabase mutation was performed because there is no winning configuration to promote. The current schema (`supabase/migrations/20261218000001_init.sql:8-149`) stores candles/events/signals but has no causal `known_at`/`known_index`, engine version, executable signal ID, next-open entry, fold/OOS label, config hash, fill-level spread/slippage/swap, or net-R fields. `candles` uniqueness at `:20` also lacks source/feed identity, so matched futures/spot histories need an explicit feed key before storage.

A future migration should add immutable `strategy_configs`, `backtest_runs`, `backtest_trades`, and `feed_alignments` tables (or equivalent columns), with `known_at`, `entry_time`, `exit_time`, `fold_id`, `is_oos`, `config_hash`, `engine_version`, `source`, `basis`, cost components and raw/fill prices. It should be written only after a config passes the gates and should be deployed with a backward-compatible API adapter. No such migration is represented as applied here.

No strategy/risk UI was promoted. Source-aware feed labels and an explicit legacy-signal footer were added; `npm run typecheck` and `npm run build` pass. `lib/risk.ts` still shows reference levels from `last.close`, and spot-fallback persistence still needs a source-aware symbol/key migration before live causal signals are exposed as executable advice.

## 6. Reconciliation and reproducibility

Independent saved-trade reconciliation checked fill-based P&L, cost decomposition, exit weights, swap, aggregate counts/R/USD, CSV readability and non-overlap. **0 errors** across 12 series. Driver: `service/scripts/reconcile_trades.py`; artifact: `.cache/walk_forward/reconciliation.json`. All 12 CSVs parse, including zero-trade files with stable 33-column headers. This is accounting consistency, not independent reconstruction from raw candles or proof of executable fills/profitability.

```bash
PYTHONPATH=service .venv/bin/python -m pytest service/tests -q
PYTHONPATH=service .venv/bin/python service/scripts/run_walk_forward.py develop \
  --data .cache/audit/XAU_15m_data.csv --data-format basemax \
  --timeframes 1h 4h --top-k 4 --output-dir .cache/walk_forward
# Historical reproduction only: GetData is ALREADY TOUCHED. Do not retune on it
# or claim another run is fresh OOS; new validation needs a new frozen sample.
PYTHONPATH=service .venv/bin/python service/scripts/run_walk_forward.py external \
  --data .cache/audit/XAUUSD_1h.csv --data-format getdata \
  --timeframes 1h 4h --freeze-dir .cache/walk_forward \
  --output-dir .cache/walk_forward_external --warmup-bars 100
PYTHONPATH=service .venv/bin/python service/scripts/run_factor_audit.py \
  --data .cache/audit/XAU_15m_data.csv --timeframes 1h 4h \
  --freeze-dir .cache/walk_forward --output-dir .cache/factor_audit
PYTHONPATH=service .venv/bin/python service/scripts/run_causality_audit.py \
  --data .cache/audit/XAU_15m_data.csv --timeframes 1h 4h \
  --freeze-dir .cache/walk_forward --external-dir .cache/walk_forward_external \
  --output-dir .cache/walk_forward
PYTHONPATH=service .venv/bin/python service/scripts/reconcile_trades.py
PYTHONPATH=service .venv/bin/python service/scripts/review_artifacts.py
PYTHONPATH=service .venv/bin/python service/scripts/build_audit_report.py
npm run typecheck && npm run build
```

Raw data CSVs and full trade-level artifacts remain under ignored `.cache/`. Compact derived CSV/JSON exports are under `docs/audit/`; neither the report nor those exports contains raw market history.

## Appendix A — fold-level nested detail

### 1h

| Fold | Series | IS trades | IS PF | IS Exp R | OOS trades | OOS net WR | OOS PF | OOS Exp R | OOS Max DD R | OOS Net R |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| WF1 | gated | 3 | 0.000 | -1.014 | 4 | 75.0% | 5.647 | 1.197 | 1.030 | 4.788 |
| WF1 | research | 8 | 4.754 | 1.434 | 7 | 28.6% | 1.108 | 0.079 | 2.069 | 0.555 |
| WF1 | baseline | 3 | 0.000 | -1.014 | 4 | 75.0% | 5.647 | 1.197 | 1.030 | 4.788 |
| WF2 | gated | 7 | 1.428 | 0.249 | 6 | 16.7% | 0.383 | -0.519 | 3.116 | -3.116 |
| WF2 | research | 4 | 10.847 | 2.623 | 4 | 25.0% | 0.514 | -0.365 | 2.000 | -1.458 |
| WF2 | baseline | 7 | 1.428 | 0.249 | 6 | 16.7% | 0.383 | -0.519 | 3.116 | -3.116 |
| WF3 | gated | 35 | 2.415 | 0.532 | 14 | 50.0% | 1.382 | 0.196 | 2.335 | 2.745 |
| WF3 | research | 24 | 3.067 | 0.750 | 7 | 28.6% | 0.916 | -0.061 | 3.107 | -0.429 |
| WF3 | baseline | 13 | 0.850 | -0.105 | 3 | 33.3% | 0.905 | -0.067 | 2.104 | -0.200 |

### 4h

| Fold | Series | IS trades | IS PF | IS Exp R | OOS trades | OOS net WR | OOS PF | OOS Exp R | OOS Max DD R | OOS Net R |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| WF1 | gated | 0 | — | — | 0 | — | — | — | — | 0.000 |
| WF1 | research | 4 | 9.347 | 2.137 | 2 | 0.0% | 0.000 | -1.023 | 2.046 | -2.046 |
| WF1 | baseline | 0 | — | — | 0 | — | — | — | — | 0.000 |
| WF2 | gated | 0 | — | — | 0 | — | — | — | — | 0.000 |
| WF2 | research | 6 | 4.797 | 1.305 | 2 | 0.0% | 0.000 | -1.013 | 2.027 | -2.027 |
| WF2 | baseline | 0 | — | — | 0 | — | — | — | — | 0.000 |
| WF3 | gated | 0 | — | — | 0 | — | — | — | — | 0.000 |
| WF3 | research | 4 | ∞ | 1.919 | 2 | 0.0% | 0.000 | -1.030 | 2.059 | -2.059 |
| WF3 | baseline | 0 | — | — | 0 | — | — | — | — | 0.000 |

## Appendix B — source references

1. [CME Group — Gold Futures Contract Specifications](https://www.cmegroup.com/markets/metals/precious/gold.contractSpecs.html): 100 troy ounces, USD/oz, Globex hours and contract volume context.
2. [Twelve Data — Time Series API](https://twelvedata.com/docs/market-data/time-series): intraday timezone parameter/default and provider volume semantics.
3. [GetData — XAUUSD 1H OHLCV](https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data): explicit UTC bar-open schema, tick-volume definition, sample coverage and MIT repository license.
4. [BaseMax — XAUUSD-LSTM](https://github.com/BaseMax/XAUUSD-LSTM): development CSV source; upstream Kaggle/MetaTrader provenance and timezone remain unverified.

---

**Bottom line:** the causal research implementation is testable and the accounting reconciles, but the evidence is underpowered and externally inconsistent across sources. No live strategy, risk-level, causal-signal UI, or Supabase schema promotion is justified by this audit.
