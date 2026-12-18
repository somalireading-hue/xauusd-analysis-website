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

Returns a full analysis payload: candles, swings, BOS/CHOCH, order blocks, FVG,
liquidity zones, previous high/low, wave records, confluence signals, momentum,
exhaustion, and metadata. `GET /api/analyze` returns a health check.

Fails soft — network/data failures return HTTP 200 with `meta.error` /
`ok: false`, never a silent hang.

## Environment

- `TWELVE_DATA_API_KEY` (optional) — enables the spot `XAU/USD` feed (source: "spot")
- `SMC_CREDIT` — printed credit banner (default: hidden)

## Not wired to persistence

This service computes and returns data over HTTP only. The Next.js cron route
(`app/api/cron/scan-xauusd`) calls it and persists to Supabase — the service
itself never writes to the database.
