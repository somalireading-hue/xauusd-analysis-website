# xauusd-smc-service

Vercel Python serverless service — compute-only Smart Money Concepts engine for
**spot gold (XAU/USD)**.

This service lives at the `service/` subdirectory of the `xauusd-analysis-website`
repo and is deployed as its own Vercel project (root directory `service/`), so
it keeps the Python stack separate from the Next.js dashboard (one repo, two
projects — the Vercel "Services" pattern).

## Contract

`POST /api/analyze`

```json
{
  "symbol": "XAU/USD",
  "interval": "1h",
  "period": "1mo",
  "swing_length": 5,
  "source": "spot"
}
```

Both `symbol` and `source` default to `XAU/USD` and `spot`. A successful response
repeats that identity at the top level and in `meta`, alongside candles, swings,
BOS/CHOCH, order blocks, FVG, liquidity zones, previous high/low, wave records,
confluence signals, momentum, and exhaustion. `GET /api/analyze` returns a health
check.

The service accepts only Twelve Data's verified `XAU/USD` spot response. It
rejects futures requests with HTTP 400 and returns `ok: false` when spot data is
unavailable or the provider/frame identity cannot be verified. **It never falls
back to GC=F or another futures instrument.**

## Environment

- `TWELVE_DATA_API_KEY` (**required**) — authenticates the spot `XAU/USD` feed.
- `SMC_CREDIT` — printed credit banner (default: hidden).

## Not wired to persistence

This service computes and returns data over HTTP only. The Next.js cron route
(`app/api/cron/scan-xauusd`) calls it and persists to Supabase. Before any write,
the dashboard scanner independently requires the response to contain exactly
`symbol: "XAU/USD"` and `source: "spot"`; a mismatch returns an error and writes
no candle or analysis rows. Historical futures rows are not migrated or relabeled.
