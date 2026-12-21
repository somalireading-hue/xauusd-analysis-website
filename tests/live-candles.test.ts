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

test("website live-candle proxy fixes XAU/USD spot identity and uses no-store", async (t) => {
  const requests = mockService(t, servicePayload())
  const result = await getLiveCandle("1h")
  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  const url = new URL(requests[0])
  assert.equal(url.pathname, "/api/live_candle")
  assert.equal(url.searchParams.get("symbol"), "XAU/USD")
  assert.equal(url.searchParams.get("source"), "spot")
  assert.equal(url.searchParams.get("interval"), "1h")
})

test("website live-candle proxy requests provisional analysis only when explicitly asked", async (t) => {
  const requests = mockService(t, servicePayload())
  const result = await getLiveCandle("1h", true)
  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  const url = new URL(requests[0])
  assert.equal(url.searchParams.get("analysis"), "1")
})

test("website live-candle proxy returns no candle on service failure", async (t) => {
  mockService(t, servicePayload(), true)
  const result = await getLiveCandle("4h")
  assert.equal(result.ok, false)
  assert.equal(result.candle, null)
  assert.match(result.error ?? "", /unavailable/)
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

test("history proxy requests validated history without provisional analysis", async (t) => {
  const requests = mockService(t, historyServicePayload())
  const result = await getLiveCandleHistory("1h")
  assert.equal(result.ok, true)
  assert.equal(result.history?.length, 2)
  const url = new URL(requests[0])
  assert.equal(url.searchParams.get("history"), "1")
  assert.equal(url.searchParams.has("analysis"), false)
})

test("history route uses the history path and rejects conflicting flags", async (t) => {
  const requests = mockService(t, historyServicePayload())
  const response = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1h&history=1",
  ))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).history.length, 2)
  const url = new URL(requests[0])
  assert.equal(url.searchParams.get("history"), "1")
  assert.equal(url.searchParams.has("analysis"), false)

  const conflict = await GET(new NextRequest(
    "https://dashboard.invalid/api/live-candle?interval=1h&history=1&analysis=1",
  ))
  assert.equal(conflict.status, 400)
  assert.match((await conflict.json()).error, /cannot be requested together/)
})
