import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { NextRequest } from "next/server"
import { GET } from "../app/api/live-candle/route"
import { getLiveCandle, getLiveCandleHistory } from "../lib/liveCandles"

function servicePayload() {
  const now = Date.now()
  const open = Math.floor(now / 3_600_000) * 3_600_000
  const fetchedAt = new Date(now).toISOString()
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candle: {
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      time: new Date(open).toISOString(),
      open: 3660,
      high: 3670,
      low: 3655,
      close: 3668.38,
      volume: 12,
      status: "forming",
      closed: false,
      checkedAt: fetchedAt,
    },
    error: null,
  }
}

function historyServicePayload() {
  const payload = servicePayload()
  const forming = payload.candle
  const closed = {
    ...forming,
    time: new Date(Date.parse(forming.time) - 3_600_000).toISOString(),
    status: "closed",
    closed: true,
  }
  delete (closed as any).checkedAt
  const formingRow = { ...forming, status: "forming", closed: false }
  delete (formingRow as any).checkedAt
  return {
    ...payload,
    candle: forming,
    history: [closed, formingRow],
    historyTruncated: false,
    historyFresh: true,
  }
}

function mockService(t: TestContext, payload: unknown, fail = false) {
  const keys = ["PYTHON_SERVICE_URL", "PYTHON_SERVICE_URL_PREVIEW", "VERCEL_ENV", "SERVICE_BYPASS_SECRET"] as const
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const previousFetch = globalThis.fetch
  const requests: string[] = []
  process.env.PYTHON_SERVICE_URL = "https://service.invalid/"
  process.env.VERCEL_ENV = "production"
  delete process.env.SERVICE_BYPASS_SECRET
  globalThis.fetch = (async (input: any) => {
    requests.push(String(input))
    if (fail) throw new Error("offline")
    return new Response(JSON.stringify(payload), { status: 200 })
  }) as typeof fetch
  t.after(() => {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key]
      else process.env[key] = previous[key]
    }
    globalThis.fetch = previousFetch
  })
  return requests
}

/** Minimal Supabase-like client serving cTrader database rows (H1 + M1). */
function mockCtraderDb(closedHours = 3) {
  const now = Date.now()
  const currentHour = Math.floor(now / 3_600_000) * 3_600_000
  const h1Rows = Array.from({ length: closedHours }, (_, i) => {
    const ts = currentHour - (closedHours - i) * 3_600_000
    return {
      ts: new Date(ts).toISOString(), o: 3660, h: 3670, l: 3655, c: 3668,
      activity: 12, environment: "demo", fetched_at: new Date(now).toISOString(),
    }
  })
  const m1Rows: any[] = []
  for (let ts = currentHour; closedHours > 0 && ts <= now; ts += 60_000) {
    m1Rows.push({
      ts: new Date(ts).toISOString(), o: 3660, h: 3670, l: 3655, c: 3668.38,
      volume: 1, fetched_at: new Date(now).toISOString(),
    })
  }
  const rows: Record<string, any[]> = { xauusd_analysis_candles: h1Rows, xauusd_candles: m1Rows }
  return {
    from(table: string) {
      let page: any[] | null = null
      const chain: any = {
        select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
        range: (from: number, to: number) => { page = (rows[table] ?? []).slice(from, to + 1); return chain },
        then: (resolve: any, reject: any) =>
          Promise.resolve({ data: page ?? (rows[table] ?? []), error: null }).then(resolve, reject),
      }
      return chain
    },
  }
}

test("live candle fixes XAU/USD spot identity from cTrader database history", async (t) => {
  const requests = mockService(t, servicePayload())
  const result = await getLiveCandle("1h", false, mockCtraderDb())
  assert.equal(result.ok, true)
  assert.equal(result.provider, "ctrader")
  assert.equal(result.symbol, "XAU/USD")
  assert.equal(result.interval, "1h")
  assert.equal(result.candle?.status, "forming")
  assert.equal(requests.length, 0, "primary live path must not call the Python/Twelve Data service")
})

test("website live-candle proxy requests provisional analysis only when explicitly asked", async (t) => {
  const requests = mockService(t, servicePayload())
  const result = await getLiveCandle("1h", true)
  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  const url = new URL(requests[0])
  assert.equal(url.searchParams.get("analysis"), "1")
})

test("live candle returns no candle when cTrader database history is empty", async () => {
  const emptyDb = mockCtraderDb(0)
  const result = await getLiveCandle("4h", false, emptyDb)
  assert.equal(result.ok, false)
  assert.equal(result.candle, null)
  assert.equal(result.provider, "ctrader")
  assert.match(result.error ?? "", /empty|cTrader/)
})

test("explicit futures requests are rejected by the website route", async () => {
  const response = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1h&symbol=GC=F&source=futures",
  ))
  assert.equal(response.status, 400)
  const body = await response.json()
  assert.equal(body.ok, false)
  assert.equal(body.candle, null)
  assert.match(body.error, /futures are not supported/)
})

test("invalid optional analysis flags are rejected instead of being ignored", async () => {
  const response = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1h&analysis=yes",
  ))
  assert.equal(response.status, 400)
  assert.match((await response.json()).error, /analysis/)
})

test("unsupported live-candle intervals are rejected", async () => {
  const response = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1d",
  ))
  assert.equal(response.status, 400)
  assert.equal((await response.json()).candle, null)
})

test("history reads validated cTrader database history without provisional analysis", async (t) => {
  const requests = mockService(t, historyServicePayload())
  const result = await getLiveCandleHistory("1h", mockCtraderDb())
  assert.equal(result.ok, true)
  assert.equal(result.provider, "ctrader")
  assert.equal(result.history?.length, 4) // 3 closed H1 bars + 1 forming M1 bucket
  assert.equal(result.provisional, undefined)
  assert.equal(requests.length, 0)
})

test("history route rejects conflicting flags (database-backed path needs no provider call)", async () => {
  // Without Supabase env configured in tests the route honestly reports the
  // cTrader history as unavailable (HTTP 200 payload) instead of calling
  // Twelve Data; payload-shape coverage lives in the direct tests above.
  const response = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1h&history=1",
  ))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.ok, false)
  assert.equal(body.provider, "ctrader")

  const conflict = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1h&history=1&analysis=1",
  ))
  assert.equal(conflict.status, 400)
  assert.match((await conflict.json()).error, /cannot be requested together/)
})
