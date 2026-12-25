# 14 — File index (every source file, one line each)

Line counts at baseline `82eda82`. "Key exports" = start there; anything not
listed is internal. Test files are mapped in report 15, not repeated here.

## Pages & layout

| File | Lines | Purpose / key exports |
|---|---:|---|
| `app/page.tsx` | 760 | `/` server page: parallel data load, 4 panes + PO3/M2/Lab composition, interval/param plumbing |
| `app/layout.tsx` | 25 | Root layout, fonts, metadata |
| `app/ctrader/page.tsx` | 18 | `/ctrader` shell → `XauusdLiveChart` |
| `app/intelligence/page.tsx` | 23 | `/intelligence` shell; env label from `ctrader_meta`/`CTRADER_ENV` |
| `app/gold-intensity/page.tsx` | 27 | `/gold-intensity` shell → `GoldIntensityPanel` |
| `app/ninja-test/page.tsx` | 65 | API Ninjas status probe; error classifier, no key handling |
| `app/globals.css` | — | Tailwind 4 theme + desk styles (`.ops-shell`, `.desk-*`, panes) |

## Next API routes (all `runtime=nodejs`, `force-dynamic`)

| File | Method | Auth / role |
|---|---|---|
| `app/api/scan/route.ts` (31) | POST | Admin. Manual `runAllScans` |
| `app/api/backtest/route.ts` (25) | POST | Admin, 300s. Strategy Lab backtest |
| `app/api/cron/scan-xauusd/route.ts` (43) | GET | `CRON_SECRET`. Vercel */15 schedule |
| `app/api/cron/ctrader-sync/route.ts` (106) | POST+GET | `CRON_SECRET` → Edge Function (25s abort) |
| `app/api/cron/venue-history/route.ts` (46) | POST | Cron secret or service-role key. One bounded page |
| `app/api/gold-intensity/ingest/route.ts` (59) | POST | `CRON_SECRET`. q5min external cron |
| `app/api/gold-intensity/sync/route.ts` (35) | POST | Admin. Manual ingest |
| `app/api/gold-intensity/latest/route.ts` (29) | GET | Anon. Supabase-only read, `?limit=` clamped |
| `app/api/live-candle/route.ts` (50) | GET | Public. `?interval=&history=&analysis=` |
| `app/api/module2/route.ts` (27) | GET | Public. `?refresh=1` busts 45s cache |
| `app/api/quotes/route.ts` (15) | GET | Public proxy → Python `/api/quotes` |
| `app/api/market-extras/route.ts` (15) | GET | Public. LBMA + GLD cards |

## Components (`app/components/`)

| File | Lines | Purpose |
|---|---:|---|
| `CandleChart.tsx` | 1377 | lightweight-charts renderer: candles, markers, zones, lines, EMAs, contours, label collision display. Exports chart spec types |
| `DeskShell.tsx` | 463 | Tab/subtab shell, interval toggle, keyboard tablist nav, slots (badges/prices/refresh) |
| `panels.tsx` | 549 | HMS summary table, confluence lights, risk reference, status bars |
| `PowerOf3Panel.tsx` | 717 | PO3 chart + phase/session table (report 03) |
| `LivePowerOf3Panel.tsx` | 92 | PO3 over live history w/ labeled cached fallback |
| `Module2Panel.tsx` | 1201 | Module 2 controls/chart/day picker (report 04) |
| `StrategyLab.tsx` | 298 | 9-account table/ranking, paper positions, explainer fold |
| `CurrentQuotes.tsx` | 154 | Quote context provider (60s), `utcClock`, view components |
| `LivePrices.tsx` | 60 | Spot+futures cards composition |
| `SpotTicker.tsx` | 58 | Compact spot price ticker |
| `GoldExtraQuotes.tsx` | 175 | LBMA/GLD cards (120s refresh) |
| `GoldFuturesExplainer.tsx` | 178 | "Why prices differ?" (`sources`/`lab` variants) |
| `LiveCandles.tsx` | 96 | Live-candle context provider (1H/4H payloads) |
| `FormingCandlePanel.tsx` | 251 | Forming structure/alerts/PO3-preview display |
| `SignalLog.tsx` | 129 | Timestamped signal table + `AlertToast` trigger |
| `AlertToast.tsx` | 41 | New-confluence toast |
| `RefreshButton.tsx` | 72 | Admin scan button + `runFeedback` summary |
| `LabelInfoPopup.tsx` | 359 | Glossary provider/popup/trigger buttons (report 02) |
| `GoldIntensityPanel.tsx` | 418 | Venue controls (admin sync) + charts host |
| `GoldIntensityCharts.tsx` | 345 | Per-venue activity/regime charts |
| `IntelligencePanel.tsx` | 66 | Hierarchy snapshot + optional PO3 card (report 10) |
| `XauusdLiveChart.tsx` | 256 | cTrader M1 Realtime chart (report 08) |

## `lib/` core

| File | Lines | Key exports / role |
|---|---:|---|
| `types.ts` | 321 | `CandleRow, SignalRow, DashboardData, StrategySetup, BacktestTrade, PaperPositionRow, ScanRunRow, …` |
| `market.ts` | 4 | `MARKET_SYMBOL/SOURCE, SPOT_FEED_LABEL` constants |
| `feed.ts` | 34 | `FUTURES_SYMBOL, SPOT_SYMBOL, isSpotSource, feedLabel` |
| `supabase.ts` | 36 | `getAnonClient, getServiceClient, supabaseUrl, isConfigured` |
| `service.ts` | 17 | `getPythonServiceUrl, getPythonServiceHeaders` (preview override + bypass) |
| `candle-store.ts` | 74 | `readMarketCandles/readFuturesCandles/readSpotCandles` (validated reads) |
| `candle-quality.ts` | 117 | `validateCachedCandles, hasCompatibleCandleSources/Identity` |
| `fetch.ts` | 354 | `getDashboardData(interval, market), selectLatestBacktestRun, dashboardSnapshotMs` |
| `scan.ts` | 879 | `runFuturesInterval, runSpotInterval, runScan, runAllScans, scanSummary` |
| `scanValidation.ts` | 73 | `resolveServiceIdentity, validateServiceTimestamps` (5-min tolerance) |
| `strategies.ts` | 336 | `STRATEGIES` (9), `currentStrategySetup`, constants (equity/risk/ATR/slippage) |
| `backtest.ts` | 665 | `runStrategyBacktest, accountError` (operational, report 05) |
| `paper.ts` | 212 | `entryFill/exitFill, activatePaperPosition, directionSign` |
| `risk.ts` | 92 | `computeRiskPlan` (futures-gated ATR plan) |
| `summary.ts` | 100 | `summarize` (HMS table), `wilderRsiSeries, rsiOfLast` |
| `indicators.ts` | 133 | `emaOf, wilderAtrSeries/currentAtr, parseTimestamp, utcDateTime, tailBars` |
| `powerOf3.ts` | 990 | `analyzePowerOf3` + PO3 types (report 03); `powerOf3.fixtures.ts` (60) test bars |
| `module2.ts` | 1807 | M2 engine + `parseModule2Params` (report 04) |
| `module2Server.ts` | 156 | `getModule2SpotHistory` (45s cache, in-flight dedupe) |
| `liveCandleModel.ts` | 446 | `normalizeLiveCandle, selectLiveHistory, LIVE_*` constants |
| `liveCandles.ts` | 65 | `getLiveCandle, getLiveCandleHistory` (server fetchers) |
| `liveChart.ts` | 216 | `resolveLiveChartHistory`, live presentation helpers |
| `livePo3.ts` | 124 | `analyzeLivePowerOf3` |
| `formingSignals.ts` | 299 | `selectFormingCandle, formingPriceAlerts, formingPo3Preview, formingStructureRead` |
| `provisionalModel.ts` | 254 | Provisional payload normalizers/types (non-official) |
| `quotes.ts` | 27 | `getCurrentQuotes` (server) |
| `quoteModel.ts` | 123 | `CurrentQuote(s)Payload, normalizeCurrentQuotes, unavailableCurrentQuotes` |
| `marketExtras.ts` | 287 | `getMarketExtras` (GLD Yahoo meta + LBMA Goldhub, server-only) |
| `marketExtrasModel.ts` | 190 | Extras types + normalizers (`MarketEtfQuote, MarketBenchmarkQuote`) |
| `ctraderFeed.ts` | 85 | `fetchXauusdCandles, subscribeXauusdCandles` (Realtime) |
| `venueHistory.ts` | 99 | `parseYahooVenue, buildGcH4/buildGldH4, comexFuturesOz, estimatedGldOz` |
| `admin-auth.ts` | 36 | `authorizeStrategyAdmin` (timing-safe header check) |
| `admin-client.ts` | 28 | `fetchWithStrategyAdmin` (memory-only key), `AdminKeyCancelledError` |
| `runFeedback.ts` | 110 | `buildScanFeedback` (honest scan result summary) |
| `signalMarkers.ts` | 107 | `buildSignalMarkers` (SCAN/SWEEP/SIGNAL → chart markers) |
| `chartMarkers.ts` | 54 | `ChartMarker, dedupeMarkers` |
| `chartOverlaySync.ts` | 234 | `resolveDisplayedOverlays` + alignment helpers (report 02) |
| `chartLabels.ts` | 192 | `layoutChartLabels, collapseMarkerLabels/collisions` |
| `chartLabelGlossary.ts` | 1799 | `LABEL_GUIDE_ENTRIES`, guide-key mappers, legend builders |
| `labelHitTest.ts` | 288 | `hitCandidatesAt, buildPaneHitRegions, buildAxisTagHitRegions` |
| `chartFitRange.ts` | 36 | `recentCandleLogicalRange` (integer-start autoscale guard) |

## `lib/intelligence/` & `lib/gold-intensity/`

| File | Lines | Role |
|---|---:|---|
| `intelligence/hierarchy.ts` | 113 | **Main model**: `evaluateHierarchy, buildNyH4, trend` (report 10) |
| `intelligence/hierarchyBacktest.ts` | 102 | `replayHierarchy` (offline replay, assumed spreads) |
| `intelligence/analysis.ts` | 199 | Legacy `analyzeXauusd` (superseded model glue) |
| `intelligence/bias15m.ts` | 290 | Legacy M15 bias score (`computeBias15m, findSwings`) |
| `intelligence/confirm5m.ts` | 260 | Legacy M5 confirmation lifecycle (`computeConfirmation5m, signalExpiry`) |
| `intelligence/po3.ts` | 179 | NY-10:00 PO3 wrapper (`computePo3`) |
| `intelligence/targets.ts` | 219 | `computeTargets` (structure targets, confirmed-only) |
| `intelligence/dataQuality.ts` | 125 | `classifyFreshness, allowsAnalysis, isSpotMarketClosed` |
| `intelligence/resample.ts` | 153 | `resampleM1/M5/M15` (complete buckets only) |
| `intelligence/nyTime.ts` | 103 | DST-safe NY helpers (`nyParts, nyDayStartMs, prevNyDateKey, …`) |
| `intelligence/sessions.ts` | 18 | `marketSessions, timesUtcEat` (labels only) |
| `intelligence/alerts.ts` | 31 | `detectAlerts` (median/ATR triggers) |
| `intelligence/walkforward.ts` | 108 | ⚠️ Legacy-model replay — do not cite for hierarchy |
| `intelligence/types.ts` | 252 | Unified intelligence result types, `CALCULATION_VERSION` |
| `gold-intensity/math.ts` | 902 | `computeGoldVenueBars` + venue unit conversions (report 09) |
| `gold-intensity/providers.ts` | 501 | `fetchAllVenueBars` HTTP adapters (4s timeouts) |
| `gold-intensity/store.ts` | 415 | `fetchLatestGoldVenueBars, ingestGoldVenueBars, clampLimit` |
| `gold-intensity/types.ts` | 161 | Venue bar/response types, `SizeMode, GoldRegime` |

## Python service

| File | Lines | Role |
|---|---:|---|
| `service/api/analyze.py` | 423 | `POST /api/analyze` + delegating `handler` entrypoint; backtest admin gate |
| `service/api/quotes.py` | 41 | `GET /api/quotes` (exactly 2 records) |
| `service/api/live_candle.py` | 81 | `GET /api/live_candle` (forming/history/provisional modes) |
| `service/api/module2.py` | 155 | `GET /api/module2` (closed 5m spot, quality report) |
| `service/lib/feeds.py` | 1227 | All providers: `fetch_futures_candles/price, fetch_spot_*, select_closed_candles, fetch_current_quotes` |
| `service/lib/analysis.py` | 387 | Operational SMC wrap of pinned package (swings/BOS/OB/FVG/liq/PDH-PDL) |
| `service/lib/signals.py` | 209 | Occurrence-index SCAN/SWEEP/SIGNAL builder |
| `service/lib/waves.py` | 132 | Wilder RSI/EMA + wave swings |
| `service/lib/strategy_rules.py` | 369 | 9-rule shared definitions (mirror of `lib/strategies.ts`) |
| `service/lib/strategy_backtest.py` | 473 | Operational prefix-only backtester (report 05) |
| `service/lib/m2_feed.py` | 121 | `select_closed_m2_bars` + quality (report 04) |
| `service/lib/causal_smc.py` | 760 | Research causal events w/ `known_index` (report 11) |
| `service/lib/backtest.py` | 814 | Research event-time simulator + costs (report 11) |
| `service/lib/walk_forward.py` | 612 | Nested fold-local selector + freeze/external gates |
| `service/lib/feed_alignment.py` | 154 | Lag/basis/volume diagnostics |
| `service/scripts/*.py` (7) | — | Audit drivers (report 13) |
| `service/pyproject.toml`, `requirements.txt`, `vercel.json` | — | Packaging + per-function limits |
| `service/README.md` | 127 | Service-local contract notes (keep in sync with report 11) |

## Supabase & ops

| Path | Role |
|---|---|
| `supabase/migrations/*.sql` (19) | Schema history (report 12) |
| `supabase/functions/xauusd-sync/index.ts` (539) | Edge actions sync/discover/accounts/backfill |
| `supabase/functions/xauusd-sync/ctrader.ts` (678) | Read-only cTrader JSON transport + decoders |
| `.github/workflows/deploy-xauusd-sync.yml` | Manual Edge deploy/rollback |
| `.github/workflows/xauusd-sync-backfill.yml` | Manual backfill invoker |
| `scripts/intelligence-backtest.ts` (20) | Offline hierarchy replay CLI |
| `scripts/venue_backfill.py` (106) | Yahoo venue history ingestion |
| `scripts/check_api_ninjas_history.py` (53) | Bounded futures-history probe (env key only) |
| `docs/audit/*` (14 files) | Committed quant-audit summaries (no raw market data) |
| `docs/sql/intelligence_history_proposal.sql` | Reviewed proposal record for migration `…12215` |
| `vercel.json` (root) | Next project + `*/15` scan schedule |
| `package.json` / `tsconfig*.json` / `next.config.mjs` / `postcss.config.mjs` | Tooling; scripts: `dev/build/start/typecheck/test` |
