# 15 — Tests & verification report

## Run everything

```bash
npm ci --no-audit --no-fund
npm run typecheck        # tsc --noEmit
npm test                 # tsx --test lib/*.test.{ts,tsx} tests/*.test.ts
npm run build            # next build (15.5.x)
python -m venv .venv && .venv/bin/pip install -r service/requirements.txt pytest
.venv/bin/python -m pytest service/tests -q
```

Inventory at baseline: **48 JS/TSX test files** (31 in `lib/`, 17 in `tests/`,
~307 `test/it` cases) + **13 Python files / 129 `test_*` functions**
(models: mocked providers/DB — they prove contracts, not live behavior).

## Test map by area (run the mapped file(s) after touching that area)

| Area | JS/TSX | Python |
|---|---|---|
| Futures scan/identity/persistence | `lib/scan.test.ts`, `tests/scan-persistence.test.ts`, `lib/fetch.test.ts`, `lib/feedBadge.test.tsx` | `test_feeds.py`, `test_api_boundaries.py`, `test_spot_feed.py` |
| Strategy Lab/paper/backtest | `tests/strategy.test.ts` (1415 lines), `lib/snapshot.test.ts` | `test_strategies.py` (19) |
| Dashboard/charts/labels | `lib/simpleDesk.test.tsx`, `lib/engineCollapse.test.tsx`, `chartLabels`, `chartOverlaySync`, `chartLabelGlossary`, `chartFitRange`, `labelHitTest`, `labelInfoPopup`, `cachedOverlayChart`, `liveCandleChart`, `signalLogEmpty`, `runScanMobileLayout` (all `lib/*.test.*`) | — |
| PO3 | `lib/powerOf3.test.ts`, `lib/powerOf3Panel.test.tsx`, `lib/livePo3.test.ts` | — |
| Module 2 | `lib/module2.test.ts`, `lib/module2Panel.test.tsx` | `test_module2.py` (6) |
| Quotes/extras | `tests/current-quotes.test.ts`, `tests/market-extras.test.ts`, `lib/livePrices.test.tsx`, `lib/goldExtraQuotes.test.tsx`, `lib/goldFuturesExplainer.test.tsx` | `test_quotes_api.py` (5) |
| Live/provisional/forming | `tests/live-candles.test.ts`, `lib/liveCandleModel`, `liveHistory`, `formingSignals`, `formingCandlePanel`, `provisionalModel` | `test_live_candle.py`, `test_live_history.py`, `test_live_errors.py`, `test_provisional_analysis.py` |
| cTrader | `tests/ctrader.test.ts`, `tests/ctrader-cron.test.ts` | — |
| Gold Intensity | `tests/gold-intensity.test.ts`, `tests/gold-intensity-defect.test.ts`, `lib/goldIntensityPanel.test.tsx` | — |
| Intelligence | `tests/intelligence.test.ts`, `intelligence-hierarchy*`, `intelligence-backfill-guard`, `intelligence-edge-auth` | — |
| Venue history | `tests/venue-history.test.ts` | — (script untested; bounded/env-gated) |
| Signals visibility/time | `tests/signal-visibility.test.ts`, `tests/time.test.ts` | `test_analysis.py` (7) |
| Research/causal/WF | — | `test_causal_backtest.py` (16), `test_walk_forward.py` (9) |

Fixtures: `tests/fixtures/valid-dashboard.json`, `backtest-accounts.json`;
synthetic PO3 bars in `lib/powerOf3.fixtures.ts`. **Never add real captured
market history or credentials as fixtures.**

## Recipes

- **Touched scan/identity:** `npm test -- lib/scan.test.ts tests/scan-persistence.test.ts`
  + `pytest service/tests/test_feeds.py service/tests/test_api_boundaries.py`, then full suites.
- **Touched a chart/label:** component tests above + `npm run typecheck && npm run build`.
- **Touched migrations:** SQL syntax-check each file (PR #6 used `pglast` 14/14)
  and re-read the identity guards (014). Applying migrations / running live
  scans are separate authorized runtime steps — never in CI-by-default.
- **Touched Python feeds:** pytest spot+futures suites; confirm no-secret
  behavior (missing `TWELVE_DATA_API_KEY` ⇒ honest unavailable, futures unaffected).

## Known verification gaps (state them, don't paper over)

Mocked tests ≠ live provider/DB proof. Still open per source docs:
authenticated Preview runtime check · live RPC invocation under 012/013/014 ·
cron-job.org recurring-job verification (Test Run ≠ enabled schedule) ·
cTrader live-account verification · new-model untouched OOS evaluation ·
LBMA licensed-feed scheduling + public-read policy review · COMEX/GLD 6-month
5m availability (Yahoo limits) · calendar-aware gap audit for intelligence
history. See `PR_REPORT.md` validation table + `docs/INTELLIGENCE_*.md`.
