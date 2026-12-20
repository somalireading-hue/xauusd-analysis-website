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
liquidity zones, previous high/low, wave records, confluence signals, nine
`strategy_setups`, momentum, exhaustion, and metadata. `GET /api/analyze` returns
a health check.

For a cached walk-forward backtest, POST `"source": "cache"`, a `"candles"` array
of OHLCV records, and `"backtest": true`. The response adds nine hypothetical
account results. This expensive operation requires the dedicated
`x-strategy-admin-key` header matching `STRATEGY_ADMIN_KEY`. Future-opening
candles are excluded and reported in `meta.data_quality`; the dashboard runner
rejects future/invalid cache input and refuses to persist error results. The
service still never writes to Supabase.

Fails soft — network/data failures return HTTP 200 with `meta.error` /
`ok: false`, never a silent hang.

## Environment

- `TWELVE_DATA_API_KEY` (optional) — enables the spot `XAU/USD` feed (source: "spot")
- `SMC_CREDIT` — printed credit banner (default: hidden)
- `STRATEGY_ADMIN_KEY` — required for authorized cached walk-forward backtests

## Not wired to persistence

This service computes and returns data over HTTP only. The Next.js Schedule/manual
routes (`app/api/cron/scan-xauusd`, `app/api/scan`, and `app/api/backtest`) call
it and persist validated results to Supabase — the service itself never writes
to the database.
