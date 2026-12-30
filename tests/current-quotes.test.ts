import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import {
  normalizeCurrentQuotes,
  unavailableCurrentQuotes,
} from "../lib/quoteModel.ts"
import { getCurrentQuotes } from "../lib/quotes.ts"

const fetchedAt = "2026-12-18T18:00:00Z"

function servicePayload(): any {
  return {
    ok: true,
    fetchedAt,
    quotes: [
      {
        kind: "spot",
        symbol: "XAU/USD",
        provider: "Twelve Data",
        price: 3658.12,
        currency: "USD",
        checkedAt: fetchedAt,
        quotedAt: null,
        marketState: null,
        delayMinutes: null,
        error: null,
        // These must never cross the browser contract.
        candles: [{ time: fetchedAt, close: 1 }],
        previousClose: 1,
      },
      {
        kind: "futures",
        symbol: "GC=F",
        provider: "Yahoo Finance",
        price: 3660.5,
        currency: "USD",
        contract: "Gold Feb 27",
        checkedAt: fetchedAt,
        quotedAt: "2026-12-18T17:59:00Z",
        marketState: "regular",
        delayMinutes: 15,
        error: null,
        previousClose: 1,
      },
    ],
  }
}

test("current quote normalization keeps two identities and drops historical fields", () => {
  const result = normalizeCurrentQuotes(servicePayload())

  assert.equal(result.ok, true)
  assert.deepEqual(result.quotes.map((quote) => [quote.kind, quote.symbol, quote.price]), [
    ["spot", "XAU/USD", 3658.12],
    ["futures", "GC=F", 3660.5],
  ])
  assert.equal(result.quotes[1].marketState, "REGULAR")
  assert.equal(result.quotes[1].delayMinutes, 15)
  for (const quote of result.quotes) {
    assert.equal("candles" in quote, false)
    assert.equal("previousClose" in quote, false)
    assert.equal("delta" in quote, false)
  }
})

test("a spot response cannot be relabeled as futures and historical closes are not prices", () => {
  const payload = servicePayload()
  payload.quotes[1] = {
    ...payload.quotes[1],
    symbol: "XAU/USD",
    provider: "Twelve Data",
    price: null,
    previousClose: 9999,
  }
  const result = normalizeCurrentQuotes(payload)

  assert.equal(result.ok, false)
  assert.equal(result.quotes[1].symbol, "GC=F")
  assert.equal(result.quotes[1].provider, "Yahoo Finance")
  assert.equal(result.quotes[1].price, null)
  assert.match(result.quotes[1].error ?? "", /identity/i)
})

test("invalid and missing prices remain honestly unavailable", () => {
  const payload = servicePayload()
  payload.quotes[0].price = Number.NaN
  payload.quotes[1].price = -1
  const result = normalizeCurrentQuotes(payload)

  assert.equal(result.ok, false)
  assert.ok(result.quotes.every((quote) => quote.price === null && quote.error))
  assert.ok(unavailableCurrentQuotes("offline").quotes.every((quote) => quote.price === null))
})

function mockQuoteService(t: TestContext, payload: unknown, vercelEnv = "production", fail = false) {
  const keys = ["PYTHON_SERVICE_URL", "PYTHON_SERVICE_URL_PREVIEW", "VERCEL_ENV", "SERVICE_BYPASS_SECRET"] as const
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  const previousFetch = globalThis.fetch
  const requests: Array<{ url: string; init?: RequestInit }> = []
  process.env.PYTHON_SERVICE_URL = "https://service.invalid/"
  process.env.PYTHON_SERVICE_URL_PREVIEW = "https://preview-service.invalid/"
  process.env.VERCEL_ENV = vercelEnv
  delete process.env.SERVICE_BYPASS_SECRET
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    requests.push({ url: String(input), init })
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

test("server quote retrieval uses the current-only endpoint with no-store", async (t) => {
  const requests = mockQuoteService(t, servicePayload())
  const result = await getCurrentQuotes()

  assert.equal(result.ok, true)
  assert.equal(requests.length, 1)
  assert.equal(requests[0].url, "https://service.invalid/api/quotes")
  assert.equal(requests[0].init?.method, "GET")
  assert.equal(requests[0].init?.cache, "no-store")
  assert.equal(requests[0].init?.body, undefined)
})

test("preview quotes use the preview service override", async (t) => {
  const previewRequests = mockQuoteService(t, servicePayload(), "preview")
  await getCurrentQuotes()
  assert.equal(previewRequests[0].url, "https://preview-service.invalid/api/quotes")
})

test("production quotes ignore the preview service override", async (t) => {
  const productionRequests = mockQuoteService(t, servicePayload(), "production")
  await getCurrentQuotes()
  assert.equal(productionRequests[0].url, "https://service.invalid/api/quotes")
})

test("quote service failure returns two honest unavailable cards without throwing", async (t) => {
  mockQuoteService(t, servicePayload(), "production", true)
  const result = await getCurrentQuotes()

  assert.equal(result.ok, false)
  assert.equal(result.quotes.length, 2)
  assert.ok(result.quotes.every((quote) => quote.price === null && quote.error === "Quote service unavailable"))
})

function fakeM1Db(rows: Array<{ ts: string; c: number }>) {
  let page: Array<{ ts: string; c: number }> | null = null
  const builder: any = {
    select() { return builder },
    order() { return builder },
    limit() { return builder },
    range(from: number, to: number) { page = rows.slice(from, to + 1); return builder },
    then(onFulfilled: any) {
      return Promise.resolve({
        data: (page ?? rows).map((row) => ({ ts: row.ts, o: row.c, h: row.c, l: row.c, c: row.c, volume: 1 })),
        error: null,
      }).then(onFulfilled)
    },
  }
  return { from() { return builder } }
}

test("fresh cTrader database tail becomes the headline spot quote", async (t) => {
  mockQuoteService(t, servicePayload())
  const result = await getCurrentQuotes({
    supabase: fakeM1Db([{ ts: "2026-12-18T18:00:00Z", c: 3657.0 }]),
    nowMs: Date.parse("2026-12-18T18:02:00Z"),
  })

  assert.equal(result.quotes[0].provider, "cTrader (database)")
  assert.equal(result.quotes[0].price, 3657.0)
  assert.equal(result.quotes[0].quotedAt, "2026-12-18T18:01:00.000Z")
  assert.equal(result.quotes[1].provider, "Yahoo Finance")
  assert.equal(result.quotes[1].price, 3660.5)
})

test("when both feeds are stale (market closed) the cTrader tail wins for consistency", async (t) => {
  const payload = servicePayload()
  payload.fetchedAt = "2026-12-26T12:00:00Z"
  payload.quotes[0].checkedAt = "2026-12-26T12:00:00Z"
  payload.quotes[0].quotedAt = "2026-12-24T21:00:00Z"
  payload.quotes[0].price = 3639.67
  mockQuoteService(t, payload)
  const result = await getCurrentQuotes({
    supabase: fakeM1Db([{ ts: "2026-12-24T18:44:00Z", c: 3636.95 }]),
    nowMs: Date.parse("2026-12-26T12:00:00Z"),
  })

  assert.equal(result.quotes[0].provider, "cTrader (database)")
  assert.equal(result.quotes[0].price, 3636.95)
})

test("stale cTrader tail never overrides a fresh Twelve Data quote", async (t) => {
  const payload = servicePayload()
  payload.quotes[0].quotedAt = "2026-12-18T18:01:30Z"
  mockQuoteService(t, payload)
  const result = await getCurrentQuotes({
    supabase: fakeM1Db([{ ts: "2026-12-18T17:30:00Z", c: 3650 }]),
    nowMs: Date.parse("2026-12-18T18:02:00Z"),
  })

  assert.equal(result.quotes[0].provider, "Twelve Data")
  assert.equal(result.quotes[0].price, 3658.12)
})
