# xauusd-smc-service

Vercel Python serverless service — compute-only Smart Money Concepts engine.

This service lives at the `service/` subdirectory of the `xauusd-analysis-website`
repo and is deployed as its own Vercel project (root directory `service/`), so
it keeps the Python stack separate from the Next.js dashboard (one repo, two
projects — the Vercel "Services" pattern).

## Contract

`POST /api/analyze`

```json
{
  "symbol": "GC=F",
  "interval": "1h",
  "period": "1mo",
  "swing_length": 5,
  "source": "futures"
}
```

Accepted intervals are `1h`, `4h`, `1d`, and `1wk`; sources are `futures` and
`spot`; symbols are `GC=F` and `XAU/USD`. `swing_length` is bounded to 1–50,
`candle_limit` to 1–5000, and `swing_limit` to 1–1000. Request bodies are limited
to 64 KiB. Malformed JSON and invalid parameters return HTTP 400 before any
feed call. TwelveData intraday requests explicitly use `timezone=UTC` and
`order=asc`; returned timestamps are normalized to aware UTC. Daily/weekly
responses ignore that parameter, so their naive datetimes are localized with
the response's `meta.exchange_timezone`; missing metadata is rejected. Provider
`datetime` is treated as the bar open, and future opens beyond five minutes of
clock skew are rejected for both spot and futures feeds.

Returns a full analysis payload: candles, swings, BOS/CHOCH, order blocks, FVG,
liquidity zones, previous high/low, wave records, confluence signals, momentum,
exhaustion, and metadata. `GET /api/analyze` returns a health check.

### Current-only quotes

`GET /api/quotes` returns exactly two independent current-price records:
`XAU/USD` spot from Twelve Data `/price` and `GC=F` gold futures from Yahoo
Finance. The futures request uses a one-second `period1`/`period2` window and
reads only Yahoo's current contract metadata (`regularMarketPrice`, identity,
and `regularMarketTime`); it does not request a historical range or use candle
arrays, `Ticker.info`, or `fast_info` fallbacks. The browser receives no candles,
previous closes, deltas, or chart series. Each record distinguishes `checkedAt`
(our retrieval time) from `quotedAt` (provider time when supplied), and an
unavailable provider is reported as unavailable rather than substituted with
another instrument. “Latest available” is not a claim of a real-time tick.
This endpoint performs no analysis and no Supabase persistence. Twelve Data
`/price` requests consume provider API credits.

Analysis fails soft — network/data failures return HTTP 200 with a top-level `error`
and `ok: false` (plus metadata when available), never a silent hang. Quote failures
are isolated to the affected current-price record. This validity/fail-soft boundary does not make
the legacy full-frame analysis causal or backtest-validated.

## Environment

- `TWELVE_DATA_API_KEY` (optional) — enables spot `XAU/USD` candles and the current `/price` quote; without it those spot requests report unavailable
- `SMC_CREDIT` — printed credit banner (default: hidden)

## Not wired to persistence

This service computes and returns data over HTTP only. The Next.js cron route
(`app/api/cron/scan-xauusd`) calls it and persists to Supabase — the service
itself never writes to the database.

## Research audit

The causal research engine, backtester, walk-forward selector, feed-alignment
diagnostics, and verification drivers are under `lib/` and `scripts/`. They are
not wired to this production endpoint. See [`../docs/QUANT_AUDIT.md`](../docs/QUANT_AUDIT.md)
for the no-promotion decision, exact results, touched-holdout warning, and
reproduction commands.
