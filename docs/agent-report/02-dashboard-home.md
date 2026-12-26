# 02 — Dashboard home (`/`) report

**Entry:** `app/page.tsx` (760 lines, server component) inside
`app/components/DeskShell.tsx` (463 lines). Layout: `app/layout.tsx`
(fonts JetBrains Mono + Fira Code, globals.css).

## Data loading (one `Promise.all`, 9 sources)

`app/page.tsx:420ff` loads in parallel: spot dashboard (`interval`),
spot 1H (PO3 always 1H, exact entry hour), futures dashboard (`interval`) for
the risk plan, current quote snapshot, live-candle history 1H + 4H (report 07),
Module 2 5m feed (non-fatal catch → empty bars, report 04), market extras
(report 06), gold-intensity latest 120 venues (report 09). Interval param:
`?interval=1h|4h` (default 1h); all other params (`po3*`, `m2*`, `tab`, `pane`)
are preserved across the 1H/4H toggle (`intervalHref`).

## DeskShell tabs &subtabs

Tabs (`DeskTabId`, URL `?tab=`): `charts` (default) · `po3` ("Power of 3",
1H) · `m2` ("Module 2", 5m) · `lab` ("Strategy Lab"). Chart sub-views
(`?pane=`): `hms` Microstructure · `liquidity` · `waves` · `signals`.
Header slots: refresh button (`RefreshButton` → `POST /api/scan` with admin
key, feedback via `lib/runFeedback.ts`), interval toggle, feed badges + scan
meta, live prices strip, status bar with the "OFFICIAL SCAN / SIGNAL ROWS ·
CACHED SUPABASE CLOSED-CANDLE SNAPSHOT" disclaimer (charts/PO3 may use fresher
cTrader database spot history; cached rows are historical records, not live signals).

## The four chart panes

All rendered by `app/components/CandleChart.tsx` (1377 lines,
`lightweight-charts` v5) from the spot dataset + cached scan overlays aligned
by `lib/chartOverlaySync.ts` (markers/zones/lines snapped to rendered bars;
EMA/ribbon recomputed on drawn **closed** candles only):

1. **HMS / Microstructure** — swings, BOS/CHoCH, order blocks, FVGs zones.
2. **Liquidity Contour Map** — `liquidity_zones` bands + swept markers + levels.
3. **Market Waves Pro** — wave swings, EMA20/50, ribbon, RSI context
   (`service/lib/waves.py` upstream; `lib/summary.ts` Wilder RSI mirror).
4. **Signal Engine** — SCAN/SWEEP/SIGNAL markers (`lib/signalMarkers.ts`:
   full-confluence SIGNAL ranked highest; distinct same-bar events preserved,
   exact duplicates deduped in `lib/chartMarkers.ts:dedupeMarkers`).

Side panels (`app/components/panels.tsx`, 549 lines): HMS floating indicator
table (EMA/RSI/ATR summary from `lib/summary.ts:summarize`), confluence lights
(STRUCT/LIQ/WAVES from latest row with a confluence object), strategy risk
reference (futures-gated, report 01 §3), signal log (`SignalLog.tsx` — full
UTC bar-open + scan timestamps; `AlertToast` on new full-confluence rows).

## Chart label system (do not reinvent)

- `lib/chartLabelGlossary.ts` (1799 lines): `LABEL_GUIDE_ENTRIES` copy matched
  to *this* dashboard's drawing code, `LabelGuideKey` union, `markerGuideKey` /
  `priceLineGuideKey` / `emaPeriodGuideKey` mappers, legend builders.
- `lib/chartLabels.ts`: collision layout (`layoutChartLabels`,
  `collapseMarkerLabels`, `collapseLabelCollisions` — priority-ordered,
  secondary labels collapse, never distinct events dropped).
- `lib/labelHitTest.ts`: tap geometry (markers, price-line titles, axis tags,
  zones, EMAs, pane regions) — pure functions, touch-testable.
- `app/components/LabelInfoPopup.tsx` (359 lines): glossary context+reducer;
  every label/marker/chip routes here. `chartFitRange.ts` +
  `recentCandleLogicalRange`: integer logical start so autoscale never pulls
  the bar left of the viewport into the price axis.

## Data layer

`lib/fetch.ts:getDashboardData(interval, market)` (+ `getDashboardDataWithClient`
for tests) reads candles via `lib/candle-store.ts` (`readSpotCandles` /
`readFuturesCandles`, validated+closed), scan run, all snapshot tables,
strategy tables and paper accounts for the requested market/interval.
`dashboardSnapshotMs` anchors "as of" to the snapshot, not `Date.now()`, so
PO3/live overlays never use future data. Types: `lib/types.ts` (321 lines —
`DashboardData`, `CandleRow`, `SignalRow`, `StrategySetup`, …).

**Tests:** `lib/simpleDesk.test.tsx`, `lib/engineCollapse.test.tsx`,
`lib/feedBadge.test.tsx`, `lib/chartLabels.test.ts`, `lib/chartOverlaySync.test.ts`,
`lib/labelHitTest.test.ts`, `lib/labelInfoPopup.test.tsx`, `lib/chartLabelGlossary.test.ts`,
`lib/liveCandleChart.test.tsx`, `tests/signal-visibility.test.ts`, `lib/fetch.test.ts`.

**Gotchas:** overlays come from the last *cached* scan while candles may be
fresher live spot history — alignment is `chartOverlaySync`'s job, never blank
them. Feed badges must agree on symbol+source+status or render unverified.
