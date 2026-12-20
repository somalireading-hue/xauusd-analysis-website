import assert from "node:assert/strict"
import test from "node:test"
import { MARKET_SOURCE, MARKET_SYMBOL } from "./market"
import { normalizeSpotCandles, runScan, scanSummary, validateSpotPayload } from "./scan"

test("scan summary accepts complete combined skipped results and rejects partial markets", () => {
  const futures = [
    { interval: "1h", status: "skipped" as const },
    { interval: "4h", status: "skipped" as const },
  ]
  const spot = [
    { interval: "1h", status: "skipped" as const, symbol: MARKET_SYMBOL, source: MARKET_SOURCE },
    { interval: "4h", status: "skipped" as const, symbol: MARKET_SYMBOL, source: MARKET_SOURCE },
  ]
  const combined = [...futures.map((row) => ({ ...row, source: "futures" as const })), ...spot]
  assert.equal(scanSummary(combined).ok, true)
  assert.equal(scanSummary(futures).ok, true, "legacy futures-only summaries remain supported")
  assert.equal(scanSummary([...futures, ...spot.slice(0, 1)]).ok, false)
  assert.equal(scanSummary([]).ok, false)
})

test("spot cache validation accepts only canonical XAU/USD spot identity", () => {
  assert.equal(validateSpotPayload({ symbol: MARKET_SYMBOL, source: MARKET_SOURCE }), null)
  for (const payload of [
    { symbol: "GC=F", source: "futures" },
    { symbol: "GC=F", source: "spot" },
    { symbol: "XAU/USD", source: "futures" },
    { symbol: "XAU/USD", source: "yfinance" },
    {},
  ]) {
    assert.match(validateSpotPayload(payload) ?? "", /spot verification failed/)
  }
})

test("spot candle validation normalizes explicit offsets and rejects naive or future opens", () => {
  const now = Date.parse("2026-12-18T19:02:04Z")
  const valid = normalizeSpotCandles([
    { time: "2026-12-18T14:00:00-05:00", open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 },
  ], now)
  assert.equal(valid.error, null)
  assert.equal(valid.candles[0].time, "2026-12-18T19:00:00.000Z")

  const expectedIdentity = {
    symbol: MARKET_SYMBOL,
    interval: "1h",
    source: MARKET_SOURCE,
    provider: "twelvedata",
  }
  const identified = normalizeSpotCandles([{
    symbol: MARKET_SYMBOL,
    interval: "1h",
    source: MARKET_SOURCE,
    provider: "twelvedata",
    time: "2026-12-18T19:00:00Z",
    open: 1,
    high: 2,
    low: 0.5,
    close: 1.5,
    volume: 10,
  }], now, expectedIdentity)
  assert.equal(identified.error, null)
  for (const provider of ["yfinance", null]) {
    const conflict = normalizeSpotCandles([{
      symbol: MARKET_SYMBOL,
      interval: "1h",
      source: MARKET_SOURCE,
      provider,
      time: "2026-12-18T19:00:00Z",
      open: 1,
      high: 2,
      low: 0.5,
      close: 1.5,
      volume: 10,
    }], now, expectedIdentity)
    assert.match(conflict.error ?? "", /provider/)
    assert.deepEqual(conflict.candles, [])
  }

  for (const [candle, pattern] of [
    [{ time: "2026-12-18 18:00:00", open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }, /explicit Z|numeric UTC offset/],
    [{ time: "2026-12-19T06:00:00Z", open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }, /opens in the future/],
    [{ time: "2026-12-18T19:02:04.001Z", open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }, /opens in the future/],
    [{ time: "2026-12-18T18:00:00Z", open: 2, high: 1, low: 0.5, close: 1.5, volume: 10 }, /inconsistent/],
  ] as const) {
    const result = normalizeSpotCandles([candle], now)
    assert.match(result.error ?? "", pattern)
    assert.match(result.error ?? "", /no rows written/)
    assert.deepEqual(result.candles, [])
  }
})

test("a misidentified service response cannot write futures rows as spot", async () => {
  const originalFetch = globalThis.fetch
  const originalServiceUrl = process.env.PYTHON_SERVICE_URL
  const requests: Array<{ url: string; body: any }> = []
  const tables: string[] = []
  const writes: string[] = []

  globalThis.fetch = async (input: any, init?: any) => {
    requests.push({ url: String(input), body: JSON.parse(init.body) })
    return new Response(
      JSON.stringify({
        ok: true,
        symbol: "GC=F",
        source: "spot",
        candles: [{ symbol: "XAU/USD", interval: "1h", source: "spot", time: "2026-12-18T00:00:00Z", open: 1, high: 2, low: 0, close: 1.5, volume: 10 }],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    )
  }

  const supabase = {
    from(table: string) {
      tables.push(table)
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: null }),
        insert: () => { writes.push(`${table}:insert`); return Promise.resolve({ error: null }) },
        upsert: () => { writes.push(`${table}:upsert`); return Promise.resolve({ error: null }) },
        delete: () => { writes.push(`${table}:delete`); return builder },
      }
      return builder
    },
  }

  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    const results = await runScan(supabase, { market: "spot" })
    assert.equal(results.length, 2)
    assert.ok(results.every((result) => result.status === "error" && result.error?.includes("no rows written")))
    assert.ok(requests.every((request) => request.body.symbol === "XAU/USD" && request.body.source === "spot"))
    assert.deepEqual(writes, [])
    assert.ok(tables.every((table) => table === "cache_meta" || table === "scan_runs"))
  } finally {
    globalThis.fetch = originalFetch
    if (originalServiceUrl === undefined) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = originalServiceUrl
  }
})

test("a naive service candle cannot reach any Supabase write", async () => {
  const originalFetch = globalThis.fetch
  const originalServiceUrl = process.env.PYTHON_SERVICE_URL
  const writes: string[] = []
  globalThis.fetch = async () => new Response(JSON.stringify({
    ok: true,
    symbol: MARKET_SYMBOL,
    source: MARKET_SOURCE,
    candles: [{ symbol: "XAU/USD", interval: "1h", source: "spot", time: "2020-01-02 00:00:00", open: 1, high: 2, low: 0.5, close: 1.5, volume: 10 }],
  }), { status: 200, headers: { "Content-Type": "application/json" } })
  const supabase = {
    from(table: string) {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        maybeSingle: async () => ({ data: null }),
        insert: () => { writes.push(`${table}:insert`); return Promise.resolve({ error: null }) },
        upsert: () => { writes.push(`${table}:upsert`); return Promise.resolve({ error: null }) },
        delete: () => { writes.push(`${table}:delete`); return builder },
      }
      return builder
    },
  }

  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    const results = await runScan(supabase, { market: "spot" })
    assert.ok(results.every((result) => result.status === "error" && result.error?.includes("no rows written")))
    assert.deepEqual(writes, [])
  } finally {
    globalThis.fetch = originalFetch
    if (originalServiceUrl === undefined) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = originalServiceUrl
  }
})

test("invalid explicit scanner markets fail without database I/O", async () => {
  const supabase = {
    from() { throw new Error("database must not be called") },
    rpc() { throw new Error("RPC must not be called") },
  }
  const results = await runScan(supabase, { market: "other" } as any)
  assert.equal(results.length, 2)
  assert.ok(results.every((result) => result.status === "error" && /unsupported market/.test(result.error ?? "")))
})
