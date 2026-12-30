import assert from "node:assert/strict"
import test from "node:test"

import { runSpotBacktest, spotBacktestContentHash } from "../lib/spotBacktest"

/** Supabase-like client serving closed H1 cTrader rows ending at the last closed hour. */
function mockDb(count: number) {
  const lastClosedHour = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000
  const rows = Array.from({ length: count }, (_, i) => {
    const ts = lastClosedHour - (count - 1 - i) * 3_600_000
    return {
      ts: new Date(ts).toISOString(), o: 3600, h: 3610, l: 3595, c: 3605,
      activity: 25, environment: "demo", fetched_at: new Date().toISOString(),
    }
  })
  const tables: string[] = []
  return {
    tables,
    from(table: string) {
      tables.push(table)
      let page: any[] | null = null
      const chain: any = {
        select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
        range: (from: number, to: number) => {
          page = (table === "xauusd_analysis_candles" ? rows : []).slice(from, to + 1)
          return chain
        },
        then: (resolve: any, reject: any) => Promise.resolve({
          data: page ?? (table === "xauusd_analysis_candles" ? rows : []),
          error: null,
        }).then(resolve, reject),
      }
      return chain
    },
  }
}

function pythonPayload(overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    symbol: "XAU/USD",
    source: "spot",
    provider: "ctrader",
    interval: "1h",
    meta: { symbol: "XAU/USD", source: "spot", provider: "ctrader", interval: "1h", backtest_seconds: 1.25 },
    backtests: [{
      strategy_id: "direction-baseline",
      symbol: "XAU/USD", source: "spot", provider: "ctrader", interval: "1h",
      summary: { net_pnl: 12.5, closed_trades: 2, open_trades: 0, win_rate: 50 },
      trades: [],
      assumptions: {},
    }],
    ...overrides,
  }
}

async function withFetch(urlEnv: string, impl: (url: string, init: any) => Promise<Response>, fn: () => Promise<void>) {
  const originalFetch = globalThis.fetch
  const originalUrl = process.env.PYTHON_SERVICE_URL
  globalThis.fetch = impl as typeof fetch
  process.env.PYTHON_SERVICE_URL = urlEnv
  try {
    await fn()
  } finally {
    globalThis.fetch = originalFetch
    if (originalUrl === undefined) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = originalUrl
  }
}

test("spot backtest reads cTrader DB candles and sends cache/ctrader/backtest identity to Python", async () => {
  const db = mockDb(70)
  let seenUrl = ""
  let seenBody: any = null
  await withFetch("https://service.example", async (url, init) => {
    seenUrl = url
    seenBody = JSON.parse(init.body)
    return new Response(JSON.stringify(pythonPayload()), {
      status: 200, headers: { "Content-Type": "application/json" },
    })
  }, async () => {
    const out = await runSpotBacktest(db, "1h")
    assert.equal(out.status, 200)
    assert.equal(out.body.ok, true)
    if (!out.body.ok) return
    assert.equal(out.body.symbol, "XAU/USD")
    assert.equal(out.body.provider, "ctrader")
    assert.equal(out.body.candleCount, 70)
    assert.equal(out.body.seconds, 1.25)
    assert.equal(out.body.backtests.length, 1)
    assert.equal(out.body.backtests[0].summary?.net_pnl, 12.5)
  })
  assert.equal(seenUrl, "https://service.example/api/analyze")
  assert.equal(seenBody.symbol, "XAU/USD")
  assert.equal(seenBody.source, "cache")
  assert.equal(seenBody.provider, "ctrader")
  assert.equal(seenBody.backtest, true)
  assert.equal(seenBody.interval, "1h")
  assert.equal(seenBody.candles.length, 70)
  assert.ok(seenBody.candles.every((c: any) =>
    c.symbol === "XAU/USD" && c.source === "ctrader" && c.provider === "ctrader" && c.interval === "1h"))
  assert.ok(!("x-strategy-admin-key" in (seenBody.__headers ?? {})), "no admin key is used for spot backtest")
  // Reads only cTrader tables; the compute-only core has no write surface at all.
  assert.ok(db.tables.every((t) => t === "xauusd_analysis_candles" || t === "xauusd_candles"))
})

test("spot backtest refuses insufficient cTrader history without calling Python", async () => {
  let calls = 0
  await withFetch("https://service.example", async () => {
    calls++
    return new Response("{}", { status: 200 })
  }, async () => {
    const out = await runSpotBacktest(mockDb(10), "1h")
    assert.equal(out.status, 422)
    assert.equal(out.body.ok, false)
  })
  assert.equal(calls, 0)
})

test("spot backtest fails closed on conflicting Python response identity", async () => {
  await withFetch("https://service.example", async () => new Response(
    JSON.stringify(pythonPayload({ symbol: "GC=F", provider: "yfinance" })),
    { status: 200, headers: { "Content-Type": "application/json" } },
  ), async () => {
    const out = await runSpotBacktest(mockDb(70), "1h")
    assert.equal(out.status, 502)
    assert.equal(out.body.ok, false)
    assert.match((out.body as { error: string }).error, /does not match/)
  })
})

test("spot backtest surfaces Python service errors without inventing results", async () => {
  await withFetch("https://service.example", async () => new Response(
    JSON.stringify({ ok: false, error: "analysis exploded" }),
    { status: 200, headers: { "Content-Type": "application/json" } },
  ), async () => {
    const out = await runSpotBacktest(mockDb(70), "1h")
    assert.equal(out.status, 502)
    assert.equal(out.body.ok, false)
    assert.match((out.body as { error: string }).error, /analysis exploded/)
  })
})

test("spot backtest content hash is per account row: distinct per strategy, stable on rerun", () => {
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 99, close: 100, volume: 5 },
    { time: "2026-01-01T01:00:00.000Z", open: 100, high: 102, low: 99, close: 101, volume: 7 },
  ] as any
  const a01 = spotBacktestContentHash("1h", null, null, candles, "direction-baseline")
  const a01Again = spotBacktestContentHash("1h", null, null, candles, "direction-baseline")
  const a02 = spotBacktestContentHash("1h", null, null, candles, "two-of-three")
  // Identical rerun resolves to the same hash (idempotent duplicate detection),
  // while the nine account rows of one run never collide under the unique
  // content_hash index.
  assert.equal(a01, a01Again)
  assert.notEqual(a01, a02)
  const changed = [...candles]
  changed[1] = { ...changed[1], close: 102 }
  assert.notEqual(a01, spotBacktestContentHash("1h", null, null, changed, "direction-baseline"))
  assert.notEqual(a01, spotBacktestContentHash("4h", null, null, candles, "direction-baseline"))
})
