import assert from "node:assert/strict"
import test from "node:test"
import { MARKET_SOURCE, MARKET_SYMBOL } from "./market"
import { runScan, validateSpotPayload } from "./scan"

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
        candles: [{ time: "2026-12-18T00:00:00Z", open: 1, high: 2, low: 0, close: 1.5, volume: 10 }],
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
    const results = await runScan(supabase)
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
