import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { runSpotInterval } from "../lib/scan.ts"
import { resolveServiceIdentity, validateServiceTimestamps } from "../lib/scanValidation.ts"

interface Write {
  table: string
  operation: string
  rows?: any
}

interface Filter {
  table: string
  column: string
  value: unknown
}

function mockSupabase(cacheRows: any[] = [], candleRows: any[] = []) {
  const writes: Write[] = []
  const filters: Filter[] = []
  const rpcCalls: Array<{ name: string; args: any }> = []

  function builder(table: string, result: any = { data: null, error: null }) {
    const chain: any = {
      select: () => chain,
      in: () => chain,
      eq: (column: string, value: unknown) => {
        filters.push({ table, column, value })
        return chain
      },
      order: () => chain,
      limit: () => chain,
      maybeSingle: () => Promise.resolve(result),
      delete: () => {
        writes.push({ table, operation: "delete" })
        return chain
      },
      insert: (rows: any) => {
        writes.push({ table, operation: "insert", rows })
        return Promise.resolve({ data: null, error: null })
      },
      upsert: (rows: any) => {
        writes.push({ table, operation: "upsert", rows })
        return Promise.resolve({ data: null, error: null })
      },
      then: (onFulfilled: any, onRejected: any) =>
        Promise.resolve(result).then(onFulfilled, onRejected),
    }
    return chain
  }

  return {
    writes,
    filters,
    rpcCalls,
    rpc(name: string, args: any) {
      rpcCalls.push({ name, args })
      if (name === "claim_strategy_scan") {
        return Promise.resolve({ data: [{ status: "claimed", retry_after: 0, reason: "claimed" }], error: null })
      }
      if (name === "save_spot_scan") {
        return Promise.resolve({ data: { ok: true, rows: args.p_payload.candles.length }, error: null })
      }
      if (name === "finish_strategy_operation") {
        return Promise.resolve({ data: null, error: null })
      }
      return Promise.reject(new Error(`unexpected RPC ${name}`))
    },
    from(table: string) {
      const result = table === "cache_meta"
        ? { data: cacheRows, error: null }
        : table === "candles"
          ? { data: candleRows, error: null }
          : undefined
      return builder(table, result)
    },
  }
}

function servicePayload(now = Date.now()) {
  const time = new Date(now - 60 * 60 * 1000).toISOString()
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    candles: [{ symbol: "XAU/USD", interval: "1h", source: "spot", time, open: 100, high: 102, low: 99, close: 101, volume: 0 }],
    signals: [{
      time,
      type: "SIGNAL",
      direction: "bearish",
      message: "test confluence",
      confluence: { scan: true, sweep: true, signal: true },
    }],
    meta: {
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      latest_close: 101,
    },
  }
}

function mockService(t: TestContext, payload: any) {
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const previousPreviewUrl = process.env.PYTHON_SERVICE_URL_PREVIEW
  const previousVercelEnv = process.env.VERCEL_ENV
  const previousBypass = process.env.SERVICE_BYPASS_SECRET
  const previousFetch = globalThis.fetch
  const requests: any[] = []

  process.env.PYTHON_SERVICE_URL = "https://service.invalid"
  delete process.env.PYTHON_SERVICE_URL_PREVIEW
  delete process.env.VERCEL_ENV
  delete process.env.SERVICE_BYPASS_SECRET
  globalThis.fetch = (async (input: any, init: any) => {
    requests.push({ input: String(input), body: JSON.parse(String(init?.body ?? "{}")) })
    return {
      ok: true,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    } as Response
  }) as typeof fetch

  t.after(() => {
    if (previousUrl === undefined) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
    if (previousPreviewUrl === undefined) delete process.env.PYTHON_SERVICE_URL_PREVIEW
    else process.env.PYTHON_SERVICE_URL_PREVIEW = previousPreviewUrl
    if (previousVercelEnv === undefined) delete process.env.VERCEL_ENV
    else process.env.VERCEL_ENV = previousVercelEnv
    if (previousBypass === undefined) delete process.env.SERVICE_BYPASS_SECRET
    else process.env.SERVICE_BYPASS_SECRET = previousBypass
    globalThis.fetch = previousFetch
  })

  return requests
}

test("spot scan uses one atomic XAU/USD snapshot, not GC=F", async (t) => {
  const db = mockSupabase([{
    symbol: "GC=F",
    source: "spot",
    rows: 200,
    last_fetched_at: new Date().toISOString(),
  }])
  const requests = mockService(t, servicePayload())

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "ok")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(result.source, "spot")
  assert.equal(requests.length, 1, "legacy mislabeled cache must not skip the scan")
  assert.equal(requests[0].body.symbol, "XAU/USD")
  assert.equal(requests[0].body.source, "spot")
  const save = db.rpcCalls.find((call) => call.name === "save_spot_scan")
  assert.ok(save, "spot snapshot must use the atomic RPC")
  assert.equal(save.args.p_symbol, "XAU/USD")
  assert.equal(save.args.p_payload.source, "spot")
  assert.ok(save.args.p_payload.candles.length > 0)
  assert.ok(save.args.p_payload.candles.every((row: any) =>
    row.symbol === "XAU/USD" && row.interval === "1h" && row.source === "spot"))
  assert.equal(db.writes.filter((write) => write.operation === "delete").length, 0)
  assert.equal(db.writes.filter((write) => write.operation === "upsert").length, 0)
})

test("future provider bar is rejected before any persistence write", async (t) => {
  const db = mockSupabase()
  const payload = servicePayload()
  payload.candles[0].time = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /rejected future candles bar-open/)
  assert.equal(db.writes.length, 0)
})

test("symbol/source mismatch is rejected before any persistence write", async (t) => {
  const db = mockSupabase()
  const payload = { ...servicePayload(), symbol: "GC=F", source: "spot" }
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /identity mismatch/)
  assert.equal(db.writes.length, 0)
})

test("provider mismatch is rejected before any persistence write", async (t) => {
  const db = mockSupabase()
  const payload = servicePayload()
  payload.provider = "yfinance"
  payload.meta.provider = "yfinance"
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /provider/)
  assert.equal(db.writes.length, 0)
  assert.equal(db.rpcCalls.length, 0)
})

test("spot snapshot identity conflicts are rejected before claim or persistence", async (t) => {
  const db = mockSupabase()
  const payload = servicePayload()
  Object.assign(payload.signals[0], { symbol: "GC=F" })
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /conflicting symbol/)
  assert.equal(db.rpcCalls.length, 0)
  assert.equal(db.writes.length, 0)
})

test("fresh correctly identified spot cache can skip the service request", async (t) => {
  const now = Date.now()
  const db = mockSupabase([{
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    rows: 1,
    last_fetched_at: new Date(now).toISOString(),
  }], [{
    symbol: "XAU/USD",
    interval: "1h",
    time: new Date(now - 2 * 60 * 60 * 1000).toISOString(),
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 0,
    source: "spot",
    fetched_at: new Date(now).toISOString(),
  }])
  const requests = mockService(t, servicePayload(now))

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "skipped")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(requests.length, 0)
  assert.equal(db.writes.length, 0)
})

test("fresh metadata with forming spot candles cannot suppress a verified refresh", async (t) => {
  const now = Date.now()
  const db = mockSupabase([{
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    rows: 1,
    last_fetched_at: new Date(now).toISOString(),
  }], [{
    symbol: "XAU/USD",
    interval: "1h",
    time: new Date(now - 30 * 60 * 1000).toISOString(),
    open: 100,
    high: 102,
    low: 99,
    close: 101,
    volume: 0,
    source: "spot",
  }])
  const requests = mockService(t, servicePayload(now))

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "ok")
  assert.equal(requests.length, 1)
  assert.ok(db.rpcCalls.some((call) => call.name === "save_spot_scan"))
})

test("preview scans use the preview service override", async (t) => {
  const previewDb = mockSupabase()
  const previewRequests = mockService(t, servicePayload())
  process.env.VERCEL_ENV = "preview"
  process.env.PYTHON_SERVICE_URL_PREVIEW = "https://preview-service.invalid"

  const previewResult = await runSpotInterval(previewDb, "1h")
  assert.equal(previewResult.status, "ok")
  assert.equal(previewRequests[0].input, "https://preview-service.invalid/api/analyze")
})

test("production scans ignore the preview service override", async (t) => {
  const db = mockSupabase()
  const requests = mockService(t, servicePayload())
  process.env.VERCEL_ENV = "production"
  process.env.PYTHON_SERVICE_URL_PREVIEW = "https://preview-service.invalid"

  const result = await runSpotInterval(db, "1h")
  assert.equal(result.status, "ok")
  assert.equal(requests[0].input, "https://service.invalid/api/analyze")
})

test("identity and timestamp helpers accept valid data and reject naive future bars", () => {
  assert.deepEqual(
    resolveServiceIdentity({ symbol: "XAU/USD", source: "spot" }),
    { symbol: "XAU/USD", source: "spot" },
  )
  assert.throws(() => resolveServiceIdentity({ symbol: "GC=F", source: "spot" }), /identity mismatch/)

  const now = Date.UTC(2026, 11, 18, 17, 48)
  const valid = servicePayload(now)
  assert.equal(validateServiceTimestamps(valid, now), null)
  const future = servicePayload(now)
  future.candles[0].time = "2026-12-19 04:00:00+00"
  assert.match(validateServiceTimestamps(future, now) ?? "", /rejected future candles/)
})
