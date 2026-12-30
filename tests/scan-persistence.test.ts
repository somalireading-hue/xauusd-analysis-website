import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import { runSpotInterval } from "../lib/scan.ts"
import { syncPaperPositions } from "../lib/paper.ts"
import { resolveServiceIdentity, validateServiceTimestamps } from "../lib/scanValidation.ts"
import { STRATEGIES } from "../lib/strategies.ts"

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

function mockSupabase(analysisRows: any[] = [], m1Rows: any[] = [], claimStatus = "claimed") {
  const writes: Write[] = []
  const filters: Filter[] = []
  const rpcCalls: Array<{ name: string; args: any }> = []

  function builder(table: string, result: any = { data: null, error: null }) {
    let page: any[] | null = null
    const chain: any = {
      select: () => chain,
      in: () => chain,
      eq: (column: string, value: unknown) => {
        filters.push({ table, column, value })
        return chain
      },
      order: () => chain,
      limit: () => chain,
      range: (from: number, to: number) => {
        page = Array.isArray(result?.data) ? result.data.slice(from, to + 1) : result?.data
        return chain
      },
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
        Promise.resolve(page != null && result && typeof result === "object" ? { ...result, data: page } : result).then(onFulfilled, onRejected),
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
        return Promise.resolve({ data: [{ status: claimStatus, retry_after: 30, reason: claimStatus }], error: null })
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
      const result = table === "xauusd_analysis_candles"
        ? { data: analysisRows, error: null }
        : table === "xauusd_candles"
          ? { data: m1Rows, error: null }
          : { data: [], error: null }
      return builder(table, result)
    },
  }
}

/** StoredH1-style cTrader rows: `count` closed hourly bars ending at the last completed hour. */
function ctraderH1Rows(count = 70) {
  const lastClosedHour = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000
  return Array.from({ length: count }, (_, i) => {
    const ts = lastClosedHour - (count - 1 - i) * 3_600_000
    return {
      ts: new Date(ts).toISOString(),
      o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i,
      activity: 10 + i,
      environment: "demo",
      fetched_at: new Date().toISOString(),
    }
  })
}

function servicePayload() {
  const rows = ctraderH1Rows(70)
  const time = rows[rows.length - 1].ts
  const strategySetups = STRATEGIES.map((spec) => ({
    strategy_id: spec.id,
    strategy_name: spec.name,
    account: spec.account,
    valid: false,
    reason: "fixture has no valid setup",
    direction: null,
    signal_time: time,
    setup_key: `${spec.id}-fixture`,
    signal_fingerprint: "fixture-fingerprint",
    confluence: { scan: false, sweep: false, signal: false },
    confluence_score: 0,
    momentum: "NEUTRAL",
    rsi: null,
    ema20: null,
    ema50: null,
    atr: 1,
    entry_reference: rows[rows.length - 1].c,
    stop_atrs: 1.5,
    target_r: 2,
    rules: spec,
  }))
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "ctrader",
    candles: rows.map((row) => ({
      symbol: "XAU/USD", interval: "1h", source: "spot", provider: "ctrader",
      time: row.ts, open: row.o, high: row.h, low: row.l, close: row.c, volume: row.activity,
    })),
    signals: [{
      time,
      type: "SIGNAL",
      direction: "bearish",
      message: "test confluence",
      confluence: { scan: true, sweep: true, signal: true },
    }],
    strategy_setups: strategySetups,
    meta: {
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "ctrader",
      latest_close: rows[rows.length - 1].c,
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
  const db = mockSupabase(ctraderH1Rows())
  const requests = mockService(t, servicePayload())

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "ok")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(result.source, "spot")
  assert.match(result.note ?? "", /cTrader spot candles/)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].body.symbol, "XAU/USD")
  assert.equal(requests[0].body.source, "cache")
  assert.equal(requests[0].body.provider, "ctrader")
  assert.ok(requests[0].body.candles.every((row: any) => row.source === "ctrader" && row.provider === "ctrader"))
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
  const db = mockSupabase(ctraderH1Rows())
  const payload = servicePayload()
  payload.candles[0].time = new Date(Date.now() + 60 * 60 * 1000).toISOString()
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /rejected future candles bar-open/)
  assert.equal(db.writes.filter((write) => write.table !== "scan_runs").length, 0)
  assert.ok(!db.rpcCalls.some((call) => call.name === "save_spot_scan"))
})

test("symbol/source mismatch is rejected before any persistence write", async (t) => {
  const db = mockSupabase(ctraderH1Rows())
  const payload = { ...servicePayload(), symbol: "GC=F", source: "spot" }
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /identity mismatch/)
  assert.equal(db.writes.filter((write) => write.table !== "scan_runs").length, 0)
  assert.ok(!db.rpcCalls.some((call) => call.name === "save_spot_scan"))
})

test("provider mismatch is rejected before any persistence write", async (t) => {
  const db = mockSupabase(ctraderH1Rows())
  const payload = servicePayload()
  payload.provider = "yfinance"
  payload.meta.provider = "yfinance"
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /provider/)
  assert.equal(db.writes.filter((write) => write.table !== "scan_runs").length, 0)
  assert.ok(!db.rpcCalls.some((call) => call.name === "save_spot_scan"))
})

test("spot snapshot identity conflicts are rejected before claim or persistence", async (t) => {
  const db = mockSupabase(ctraderH1Rows())
  const payload = servicePayload()
  Object.assign(payload.signals[0], { symbol: "GC=F" })
  mockService(t, payload)

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "error")
  assert.match(result.error ?? "", /conflicting symbol/)
  assert.ok(!db.rpcCalls.some((call) => call.name === "save_spot_scan"))
  assert.equal(db.writes.filter((write) => write.table !== "scan_runs").length, 0)
})

test("scan claim cooldown skips the service request and records only a ping", async (t) => {
  const db = mockSupabase(ctraderH1Rows(), [], "cooldown")
  const requests = mockService(t, servicePayload())

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "skipped")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(result.retryAfter, 30)
  assert.equal(requests.length, 0)
  // No journal/save writes on a skip — exactly one best-effort cadence ping.
  assert.equal(db.writes.length, 1)
  assert.equal(db.writes[0].table, "scan_runs")
  assert.equal(db.writes[0].rows.status, "skipped")
  assert.equal(db.writes[0].rows.symbol, "XAU/USD")
  assert.equal(db.writes[0].rows.interval, "1h")
  assert.equal(db.writes[0].rows.source, "spot")
  assert.equal(db.writes.filter((write) => write.table !== "scan_runs").length, 0)
  assert.ok(!db.rpcCalls.some((call) => call.name === "save_spot_scan"))
})

test("closed cTrader database history scans regardless of legacy cache metadata", async (t) => {
  const db = mockSupabase(ctraderH1Rows())
  const requests = mockService(t, servicePayload())

  const result = await runSpotInterval(db, "1h")

  assert.equal(result.status, "ok")
  assert.equal(requests.length, 1)
  assert.ok(db.rpcCalls.some((call) => call.name === "save_spot_scan"))
})

test("preview scans use the preview service override", async (t) => {
  const previewDb = mockSupabase(ctraderH1Rows())
  const previewRequests = mockService(t, servicePayload())
  process.env.VERCEL_ENV = "preview"
  process.env.PYTHON_SERVICE_URL_PREVIEW = "https://preview-service.invalid"

  const previewResult = await runSpotInterval(previewDb, "1h")
  assert.equal(previewResult.status, "ok")
  assert.equal(previewRequests[0].input, "https://preview-service.invalid/api/analyze")
})

test("production scans ignore the preview service override", async (t) => {
  const db = mockSupabase(ctraderH1Rows())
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
  const valid = servicePayload()
  valid.candles = valid.candles.slice(0, 1)
  valid.candles[0].time = "2026-12-18T16:00:00.000Z"
  valid.signals[0].time = "2026-12-18T16:00:00.000Z"
  assert.equal(validateServiceTimestamps(valid, now), null)
  const future = servicePayload()
  future.candles = future.candles.slice(0, 1)
  future.candles[0].time = "2026-12-19 04:00:00+00"
  assert.match(validateServiceTimestamps(future, now) ?? "", /rejected future candles/)
})
test("spot scan forwards nine setups to its atomic save RPC", async (t) => {
  const db = mockSupabase(ctraderH1Rows())
  const payload = servicePayload()
  mockService(t, payload)
  const result = await runSpotInterval(db, "1h", true)
  assert.equal(result.status, "ok", result.error)
  const save = db.rpcCalls.find((call) => call.name === "save_spot_scan")
  assert.ok(save)
  assert.equal(save.args.p_payload.strategy_setups.length, 9)
  assert.ok(save.args.p_payload.strategy_setups.every((setup: any) =>
    Date.parse(setup.signal_time) === Date.parse(payload.candles[payload.candles.length - 1].time)))
})

test("spot journal rejects incomplete setups before the atomic RPC", async () => {
  const calls: any[] = []
  const db = { rpc: async (name: string, args: any) => {
    calls.push({ name, args })
    return { data: { ok: true }, error: null }
  } }
  const payload = servicePayload()
  const now = Date.parse(payload.candles[payload.candles.length - 1].time) + 3600000
  const valid = await syncPaperPositions(db, "XAU/USD", "1h", payload.candles, payload.strategy_setups, now)
  assert.equal(valid.ok, true)
  const mismatch = await syncPaperPositions(db, "XAU/USD", "1h", payload.candles, payload.strategy_setups.slice(1), now)
  assert.equal(mismatch.ok, false)
  assert.equal(calls.length, 1)
  assert.ok(calls[0].args.p_candles.every((candle: any) => candle.symbol === "XAU/USD" && candle.source === "spot"))
})
