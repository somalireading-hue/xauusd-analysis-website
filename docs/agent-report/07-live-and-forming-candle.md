# 07 — Live candle, provisional & forming candle report

Read-only **spot-only** (`XAU/USD`/`spot`, provider `ctrader`; cTrader database history — see `lib/ctraderSpot.ts`) live surfaces. Futures
has no live-candle path — by design (identity doctrine).

## Endpoint chain

`GET /api/live-candle?interval=1h|4h[&history=1][&analysis=1]`
(`app/api/live-candle/route.ts`) → `lib/liveCandles.ts:getLiveCandle` /
`getLiveCandleHistory` (15s; 45s only for provisional analysis) →
**primary: cTrader database history** via `lib/ctraderSpot.ts` — stored H1
(closed) + M1 tail aggregated into complete 1h/4h buckets + current-bucket
forming bar (`lib/liveCandles.ts:getCtraderLiveHistory`).

Response/model layer: `lib/liveCandleModel.ts` (`LIVE_CANDLE_INTERVALS`,
`normalizeLiveCandle`, `selectLiveHistory` with `LIVE_HISTORY_MAX_AGE_MS`
5 min, quality/staleness handling; provider is now `ctrader`, or legacy
`twelvedata` on the provisional path) and `lib/provisionalModel.ts`
(`status:"provisional"`, `official:false`, `candleStatus:"forming"` —
enforced types, not just labels).

## Modes (never blur them)

1. **Live candle (default):** one validated *forming* candle from cTrader
   database history (current-bucket M1 tail; closed-only when no current
   minutes exist — never fabricated). Display-only.
2. **History (`history=1`):** validated closed+forming bars for charting
   from cTrader database tables (`LiveCandles.tsx` context,
   `lib/liveChart.ts:resolveLiveChartHistory`). Feeds the fresher spot
   chart bars over cached scan overlays (report 02). The Python/Twelve Data
   history path is no longer used here.
3. **Provisional analysis (`analysis=1`):** legacy path — one bounded
   200-row Twelve Data request via the Python service
   (`fetch_spot_provisional_payload`); the SMC engine runs only on the
   latest contiguous closed segment
   + forming bar (gaps reported, never bridged). Output nested under
   `provisional` with EMA/RSI/ATR + `provisionalSignals` — explicitly
   non-official. **No** strategy setups, scans, persistence, backtests, or
   paper positions are produced/evaluated here.
4. **Forming previews (client):** `lib/formingSignals.ts` +
   `FormingCandlePanel.tsx` — price alerts (high/low/range touches),
   `formingStructureRead`, PO3 pending-reclaim preview (report 03). Pure
   client math over the live payload; nothing is confirmed.

A forming/provisional reading becomes official **only** when a later closed
`POST /api/analyze` scan still validates it. Official signal rows
(`signals` table) are never written by this surface.

**Tests:** `tests/live-candles.test.ts`, `lib/liveCandleModel.test.ts`,
`lib/liveHistory.test.ts`, `lib/formingSignals.test.ts`,
`lib/formingCandlePanel.test.tsx`, `lib/provisionalModel.test.ts`,
`lib/livePo3.test.ts`, `service/tests/test_live_candle.py` (10),
`test_live_history.py` (5), `test_live_errors.py` (5),
`test_provisional_analysis.py` (10).

**Gotchas:** staleness is judged from candle timestamps, not HTTP success
(weekends return old candles successfully). History older than 5 min must
not be presented as live. Never fall back to futures here.
