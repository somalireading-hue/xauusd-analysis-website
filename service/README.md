# xauusd-smc-service

Compute-only Python serverless service for the consolidated XAU/USD dashboard.
It lives in this repository's `service/` directory and can be deployed as a
separate Vercel project with `service/` as its root directory.

## Analysis contract

`POST /api/analyze` accepts JSON with:

```json
{
  "symbol": "GC=F",
  "interval": "1h",
  "period": "1mo",
  "swing_length": 5,
  "source": "futures"
}
```

Accepted intervals are `1h`, `4h`, `1d`, and `1wk`. Operational requests must
pair `GC=F` with `futures` or `XAU/USD` with `spot`; `symbol` and `source` must
be supplied together, and a partial identity is rejected before a feed call.
`source=cache` is reserved for an authorized futures backtest and requires
`backtest: true`, a `candles` array, and the `x-strategy-admin-key` header
matching `STRATEGY_ADMIN_KEY`. Legacy cache OHLCV rows may omit row identity,
but any present symbol, source, interval, or provider must exactly match the
authorized GC=F/futures/yfinance request.
Request bodies are limited to 2,000,000 bytes. `swing_length` is bounded to
1–50, `candle_limit` to 1–5000, and `swing_limit` to 1–1000. Invalid parameters
return HTTP 400 before a feed call; oversized bodies return HTTP 413.

The response contains candles, swings, BOS/CHoCH, order blocks, FVGs, liquidity
zones, previous high/low, waves, signals, momentum, exhaustion, and metadata.
Live response candles carry the actual symbol, interval, source, and provider;
the scanner requires those identities again before persistence. Futures
analysis includes the operational strategy setups; spot analysis is for
the PO3/dashboard path and does not authorize futures execution. Analysis
failures return `ok: false` with an honest error rather than substituting a
silent or mislabeled feed.

Explicit spot requests never fall back to futures, and explicit futures requests
never fall back to spot. The original no-identity request retains a futures
default and can return a verified spot fallback labeled with its actual identity;
the atomic scanners reject that fallback when they requested explicit futures.

### Feeds and time

- Futures candles use yfinance and are validated as `GC=F` / `futures`.
- Spot candles use Twelve Data and require a verified `XAU/USD` / `spot`
  response identity. Missing or mismatched provider identity rejects the batch.
- Intraday spot requests use `timezone=UTC` and `order=asc`. Daily/weekly naive
  datetimes require `meta.exchange_timezone`; missing timezone metadata is
  rejected.
- Provider `datetime` is a bar-open timestamp, normalized to aware UTC. A small
  provider-clock skew allowance is handled at the feed boundary; closed-candle
  selection and the scanner reject forming/future rows before persistence.
- `select_closed_candles` reports invalid times/OHLC, duplicates, future rows,
  and forming rows separately. The 30-candle minimum is checked before an
  optional response truncation limit.

`GET /api/analyze` is a health check. The service never writes to Supabase;
Next.js routes call the validated atomic persistence RPCs.

### Provisional forming-candle preview

`GET /api/live_candle?symbol=XAU/USD&source=spot&interval=1h|4h&analysis=1`
returns the validated forming candle plus a separate nested `provisional`
payload. It uses one bounded 200-row Twelve Data history request and runs the
existing indicator/SMC engine only on the latest contiguous closed-candle
segment plus the forming bar. Older gaps are reported and never bridged.
Indicators and `provisionalSignals` are explicitly `status: "provisional"`,
`official: false`, and `candleStatus: "forming"`.

This read-only option does not return or evaluate strategy setups, scans,
persistence, backtests, paper positions, or official signal rows. The default
`analysis=0` live-candle response and closed-candle `POST /api/analyze` remain
unchanged. A provisional row can become official only through a later
closed-candle scan that still validates it.

## Current-only quotes

`GET /api/quotes` returns exactly two independent current-price records:
`XAU/USD` spot from Twelve Data `/price` and `GC=F` futures from Yahoo Finance.
The futures request uses a one-second current-metadata window and does not use
historical candles as a price substitute. Each record distinguishes `checkedAt`
from `quotedAt`; unavailable providers remain unavailable. No candles, chart
series, deltas, or previous closes are returned. Twelve Data price requests
consume provider API credits. This endpoint performs no analysis or persistence.

## Research tools

`lib/backtest.py`, `lib/causal_smc.py`, `lib/feed_alignment.py`,
`lib/walk_forward.py`, and `scripts/` contain the independent causal research
and reproducibility tools. They are not wired to the operational endpoint. See
[`../docs/QUANT_AUDIT.md`](../docs/QUANT_AUDIT.md) for the no-promotion decision
and audit limitations. The operational strategy backtester is separately named
`lib/strategy_backtest.py` so the two implementations cannot be confused.

## Environment

- `TWELVE_DATA_API_KEY` (optional) — enables verified spot candles and current
  spot quotes; without it those requests report unavailable.
- `SMC_CREDIT` — controls the package credit banner (default hidden).
- `STRATEGY_ADMIN_KEY` — required for authorized cached backtests.
- `PYTHON_SERVICE_URL` / `PYTHON_SERVICE_URL_PREVIEW` — configured by the
  dashboard, not needed by the compute-only service itself.

## Tests

```bash
.venv/bin/pip install -r service/requirements.txt pytest
.venv/bin/python -m pytest service/tests -q
```

Tests use synthetic data and mocked HTTP/provider boundaries; they do not prove
live provider availability or authenticated deployment behavior.

## Module 2 5m spot candles (`GET /api/module2`)

Read-only endpoint (`service/api/module2.py`, shared lib `service/lib/m2_feed.py`, spot fetch support for `5m` via `M2_SPOT_INTERVALS` in `service/lib/feeds.py`) for the dashboard's separate InsideTheCircle Module 2 engine:

- `GET /api/module2?symbol=XAU/USD&source=spot&interval=5m&outputsize=5000` (`outputsize` clamped/required integer `600–5000`, default `5000`).
- Returns `{ ok, symbol: "XAU/USD", interval: "5m", intervalSeconds: 300, source: "spot", provider: "twelvedata", asOf, fetchedAt, candles, count, dataQuality, error }` where `candles` have numeric Unix-second `time` (`% 300 == 0`) and OHLC numbers (`{time, open, high, low, close}`).
- Closed-only (`time + 300 <= now`), rejects unaligned, duplicate or incoherent OHLC rows (`dataQuality` report included; hard failures return `ok: false, candles: []`). Feed/identity/quality failures return HTTP 200 `ok: false` with a sanitized reason; bad query params return HTTP 400; `POST` returns HTTP 405.
- Never falls back to futures, never runs the SMC scanner, and never writes to Supabase. `INTERVAL_SECONDS` (`1h, 4h, 1d, 1wk`) is unchanged, so `POST /api/analyze` with `interval: "5m"` still returns HTTP 400.
- `api/analyze.py` delegates paths ending in `/api/module2` to `api.module2.handler` for Vercel Python's configured `entrypoint="api.analyze:handler"` single-function deployment, and `service/vercel.json` declares `api/module2.py` (`maxDuration: 60`, `memory: 512`).
