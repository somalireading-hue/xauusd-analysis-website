# 06 — Quotes & market extras report

Two independent, current-only price surfaces on `/`. Neither persists history;
neither substitutes a cached close for a live price.

## Current quotes (spot + futures)

- **Route:** `GET /api/quotes` (`app/api/quotes/route.ts`, 15s timeout) →
  `lib/quotes.ts:getCurrentQuotes` → Python `GET /api/quotes`
  (`service/api/quotes.py`) → `feeds.fetch_current_quotes()`:
  XAU/USD from Twelve Data `/price` (consumes credits), GC=F from Yahoo
  Finance current `meta` (~1s window, no historical range).
- **Payload** (`lib/quoteModel.ts`): exactly `[spot, futures]` records with
  `price, currency, provider, contract, marketState, quotedAt, checkedAt,
  delayMinutes, error`. `quotedAt` (provider) ≠ `checkedAt` (our fetch) —
  always render both honestly. Unavailable ⇒ `price:null` + error, per record.
- **UI:** `CurrentQuotes.tsx` (context provider, 60s refresh) →
  `LivePrices.tsx` (both cards) + `SpotTicker.tsx`. Initial snapshot is
  server-rendered on `/`; client refresh must not flash stale-as-live.
- **Nothing else may call Twelve Data `/price` repeatedly** — Module 2 and
  live-candle paths have their own budgets (reports 04/07).

**Tests:** `tests/current-quotes.test.ts`, `lib/livePrices.test.tsx`,
`service/tests/test_quotes_api.py`.

## Market extras (LBMA benchmark + GLD ETF)

- **Route:** `GET /api/market-extras` → `lib/marketExtras.ts` (server-only,
  nothing persisted):
  - **GLD**: Yahoo chart `meta.regularMarketPrice` (USD/**share**, never per-oz,
    never a candle close; query1→query2 fallback).
  - **LBMA Gold Price AM/PM USD/oz**: World Gold Council Goldhub public daily
    series (`lib/marketExtrasModel.ts` types: `MarketBenchmarkQuote`,
    `MarketEtfQuote`). This public card is **separate** from the licensed
    `lbma_gold_benchmarks` DB table (report 01 §8) — do not conflate sources.
- **UI:** `GoldExtraQuotes.tsx` (120s refresh) + `GoldFuturesExplainer.tsx`
  "Why prices differ?" (futures vs spot vs GLD vs LBMA bases/units/hours).
- Spot/futures deliberately reuse `/api/quotes` so extras never double
  Twelve Data credit usage.

**Tests:** `tests/market-extras.test.ts`, `lib/goldExtraQuotes.test.tsx`.

**Gotcha:** GLD trades NYSE hours only; LBMA publishes twice daily (London);
GC=F trades Globex with a daily break; XAU/USD is near-24h OTC. "Different
prices" between cards is usually basis+hours+unit, not an error — the
explainer exists to say so. Never align these series as one candle history.
