# 11 — Python service & research audit report

Deployable: separate Vercel project, root `service/`
(`service/vercel.json`: analyze 60s/1024MB, quotes/live/module2 60s/512MB;
`pyproject.toml` `[tool.vercel] entrypoint="api.analyze:handler"`).
**Compute-only — never writes Supabase.** Deps: `smartmoneyconcepts==0.0.27`,
pandas, numpy, yfinance, requests. Python ≥3.12,<3.13.

## Routing trap (read first)

The single configured entrypoint `service/api/analyze.py:handler` receives
**every** path and delegates by suffix: `/api/module2` → `api.module2.handler`,
`/api/live_candle` → `api.live_candle.handler`, `/api/quotes` →
`api.quotes.handler` (both GET and POST). Adding a Python endpoint means:
new `service/api/<name>.py` handler **plus** a delegation branch in
`analyze.py` **plus** a `service/vercel.json` function entry. `GET /api/analyze`
is health-only. Logs suppress headers/keys (`log_message` no-op).

## `POST /api/analyze` (operational SMC)

Request: `{symbol, source, interval∈1h|4h|1d|1wk, period, swing_length}`
(+`backtest:true, candles:[…]` only for the authorized cache path, report 01 §4).
Both-or-neither identity; partial ⇒ `400` pre-feed; body >2MB ⇒ `413`;
bounds swing 1–50 / candle_limit 1–5000 / swing_limit 1–1000.

Pipeline: `lib/feeds.py` (report 01) → `lib/analysis.py` (387, wraps pinned
SMC package: swings, BOS/CHoCH, OBs, FVGs, liquidity, PDH/PDL) +
`lib/signals.py` (point-in-time SCAN/SWEEP/SIGNAL using *occurrence* indices —
`BrokenIndex`/`Swept` — not origin rows) + `lib/waves.py` (Wilder RSI/EMA,
wave swings) + `lib/strategy_rules.py` (nine setups, futures only).
Response carries actual symbol/source/provider per candle; Next re-validates
(report 01 §2). Failures ⇒ `{ok:false, error}` — never a silent feed swap.

⚠️ **Known legacy-engine limitation (by design, documented):** the pinned
package confirms pivots with future candles but stamps events on the origin
row, and `analysis.py` output is latest-row/tail based with no `known_at` /
next-open contract. That is exactly why the research engine below exists —
and why operational output must not be sold as causally validated.

## Research stack (separate, verdict: DO NOT PROMOTE)

`docs/QUANT_AUDIT.md` (435 lines) is the controlling document; artifacts in
`docs/audit/*.csv|json` (committed summaries; raw data stays in ignored
`.cache/`). No research candidate is promoted; no live strategy/risk UI or
schema promotion is justified.

| File | Role |
|---|---|
| `service/lib/causal_smc.py` (760) | Causal events with explicit `known_index` (knowable at that close); entry only at `i+1` open |
| `service/lib/backtest.py` (814) | Event-time simulator: next-open entries, stop-first collisions (`target_first` = sensitivity only), gap/swap/cost decomposition (base $0.40/oz spread etc.), fold liquidation, bootstrap CIs |
| `service/lib/walk_forward.py` (612) | Nested fold-local selector (selector never sees the test fold) + freeze/external gates |
| `service/lib/feed_alignment.py` (154) | Read-only lag/basis/volume diagnostics (`F−b` spot-equivalent; no auto-correction) |
| `service/scripts/run_walk_forward.py`, `run_factor_audit.py`, `run_causality_audit.py`, `reconcile_trades.py`, `review_artifacts.py`, `build_audit_report.py` | Reproducible drivers (reconciliation: 0 errors / 12 series; causality prefix: 15/15) |
| `service/scripts/run_quant_audit.py` (517) | ⚠️ Earlier **exploratory** driver — must not be used as promotion evidence |

Headline results (QUANT_AUDIT §4–5): external 1H gated = 9 trades, PF 1.479,
expectancy +0.268R, bootstrap 95% CI [−1.009, +0.906] (crosses zero,
underpowered); 4H frozen external = **0 trades**. Only hypothesis carried
forward (not a recommendation): frozen 1H gated
`swing=3, lookback/cooldown=40/40, wave=exhaustion, MTF 4H, stop 1.5×ATR
(0.2–6.0 clamp), TP 50%@1.5R→BE + 50%@3R, 24h, maxhold 120, stop-first`.
Re-running on the already-touched GetData external sample is **not** fresh
OOS — new validation needs a new pristine sample.

**Tests:** `service/tests/` — `test_analysis.py` (7), `test_api_boundaries.py` (12),
`test_causal_backtest.py` (16), `test_feed*`/`test_spot_feed.py` (14+11),
`test_walk_forward.py` (9), `test_strategies.py` (19, operational),
plus live/quotes/module2 suites (reports 04/06/07). Run:
`PYTHONPATH=service .venv/bin/python -m pytest service/tests -q`.
