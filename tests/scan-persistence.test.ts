import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { runInterval } from "../lib/scan.ts"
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

function mockSupabase(cacheRows: any[] = []) {
  const writes: Write[] = []
  const filters: Filter[] = []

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
    from(table: string) {
      return builder(table, table === "cache_meta" ? { data: cacheRows, error: null } : undefined)
    },
  }
}

function servicePayload(now = Date.now()) {
  const time = new Date(now - 60 * 60 * 1000).toISOString()
  return {
    ok: true,
    symbol: "XAU/USD",
    source: "spot",
    candles: [{ time, open: 100, high: 102, low: 99, close: 101, volume: 0 }],
    signals: [{
      time,
      type: "SIGNAL",
      direction: "bearish",
      message: "test confluence",
      confluence: { scan: true, sweep: true, signal: true },
    }],
    meta: { latest_close: 101 },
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

test("spot fallback persists every snapshot row under XAU/USD, not GC=F", async (t) => {
  const db = mockSupabase([{
    symbol: "GC=F",
    source: "spot",
    rows: 200,
    last_fetched_at: new Date().toISOString(),
  }])
  const requests = mockService(t, servicePayload())

  const result = await runInterval(db, "1h")

  assert.equal(result.status, "ok")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(result.source, "spot")
  assert.equal(requests.length, 1, "legacy mislabeled cache must not skip the scan")
  assert.equal(requests[0].body.symbol, "GC=F")
  assert.equal(requests[0].body.source, "futures")
  assert.ok(db.writes.length > 0)

  for (const write of db.writes) {
    if (!write.rows) continue
    const rows = Array.isArray(write.rows) ? write.rows : [write.rows]
    assert.ok(rows.every((row) => row.symbol === "XAU/USD"), `${write.table} used the wrong symbol`)
  }
  const deletes = db.writes.filter((write) => write.operation === "delete")
  assert.equal(deletes.length, 8)
  for (const write of deletes) {
    assert.ok(db.filters.some((filter) =>
      filter.table === write.table && filter.column === "symbol" && filter.value === "XAU/USD"
    ))
  }
})

test("future provider bar is rejected before any persistence write", async (t) => {
  const db = mockSupabase()
  const payload = servicePayload()
  payload.candles[0].time = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  mockService(t, payload)

  const result = await runInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /rejected future candles bar-open/)
  assert.equal(db.writes.length, 0)
})

test("symbol/source mismatch is rejected before any persistence write", async (t) => {
  const db = mockSupabase()
  const payload = { ...servicePayload(), symbol: "GC=F", source: "spot" }
  mockService(t, payload)

  const result = await runInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /identity mismatch/)
  assert.equal(db.writes.length, 0)
})

test("fresh correctly identified spot cache can skip the service request", async (t) => {
  const db = mockSupabase([{
    symbol: "XAU/USD",
    source: "spot",
    rows: 200,
    last_fetched_at: new Date().toISOString(),
  }])
  const requests = mockService(t, servicePayload())

  const result = await runInterval(db, "1h")

  assert.equal(result.status, "skipped")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(requests.length, 0)
  assert.equal(db.writes.length, 0)
})

test("preview scans use the preview service override", async (t) => {
  const previewDb = mockSupabase()
  const previewRequests = mockService(t, servicePayload())
  process.env.VERCEL_ENV = "preview"
  process.env.PYTHON_SERVICE_URL_PREVIEW = "https://preview-service.invalid"

  const previewResult = await runInterval(previewDb, "1h")
  assert.equal(previewResult.status, "ok")
  assert.equal(previewRequests[0].input, "https://preview-service.invalid/api/analyze")
})

test("production scans ignore the preview service override", async (t) => {
  const db = mockSupabase()
  const requests = mockService(t, servicePayload())
  process.env.VERCEL_ENV = "production"
  process.env.PYTHON_SERVICE_URL_PREVIEW = "https://preview-service.invalid"

  const result = await runInterval(db, "1h")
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
