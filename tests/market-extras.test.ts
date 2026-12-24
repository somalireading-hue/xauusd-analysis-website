import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"

import {
  WGC_LBMA_URL,
  clearMarketExtrasCache,
  getEtfQuote,
  getMarketExtras,
  parseBenchmarkFromGoldhub,
  parseGldQuoteFromYahoo,
} from "../lib/marketExtras"
import { normalizeMarketExtras } from "../lib/marketExtrasModel"
import { GET } from "../app/api/market-extras/route"

function gldYahooPayload(overrides: Record<string, unknown> = {}) {
  return {
    chart: {
      error: null,
      result: [
        {
          meta: {
            symbol: "GLD",
            instrumentType: "ETF",
            shortName: "SPDR Gold Shares",
            longName: "SPDR Gold Shares",
            currency: "USD",
            exchangeName: "PCX",
            fullExchangeName: "NYSEArca",
            regularMarketPrice: 332.44,
            regularMarketTime: 1798135200,
            ...overrides,
          },
          // Candle arrays intentionally present with wrong-looking close so tests prove they are never used.
          timestamp: [1798135200],
          indicators: { quote: [{ close: [999.99] }] },
        },
      ],
    },
  }
}

function goldhubPayload() {
  return {
    chartData: {
      lbma_am_usd: [
        [1797811200000, 3643.85],
        [1797897600000, 3585.9],
        [1797984000000, 3603.1],
      ],
      lbma_pm_usd: [
        [1797811200000, 3619.1],
        [1797897600000, 3607.6],
        [1797984000000, 3581.75],
      ],
      asOfDate: "2026-12-23",
    },
  }
}

function mockTwoFeeds(
  t: TestContext,
  opts: { failGld?: boolean; failBenchmark?: boolean } = {},
) {
  clearMarketExtrasCache()
  t.after(() => clearMarketExtrasCache())
  const urls: string[] = []
  const inits: Array<RequestInit | undefined> = []
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input)
    urls.push(url)
    inits.push(init)
    if (url.includes("finance.yahoo.com")) {
      if (opts.failGld) return new Response("Service Unavailable", { status: 503 })
      return new Response(JSON.stringify(gldYahooPayload()), { status: 200, headers: { "Content-Type": "application/json" } })
    }
    if (url === WGC_LBMA_URL) {
      if (opts.failBenchmark) throw new Error("network offline")
      return new Response(JSON.stringify(goldhubPayload()), { status: 200, headers: { "Content-Type": "application/json" } })
    }
    throw new Error(`unexpected fetch url ${url}`)
  }) as typeof fetch
  t.after(() => {
    globalThis.fetch = previousFetch
  })
  return { urls, inits }
}

test("GLD parser uses Yahoo regularMarketPrice (never candle close), verifies ETF identity, keeps quote time and unit", () => {
  const q = parseGldQuoteFromYahoo(gldYahooPayload(), "2026-12-24T21:23:15.353Z")
  assert.equal(q.kind, "etf")
  assert.equal(q.symbol, "GLD")
  assert.equal(q.price, 332.44)
  assert.equal(q.unit, "USD/share")
  assert.equal(q.currency, "USD")
  assert.equal(q.provider, "Yahoo Finance")
  assert.equal(q.venue, "NYSEArca")
  assert.equal(q.quotedAt, "2026-12-24T18:00:00.000Z")

  assert.throws(() => parseGldQuoteFromYahoo(gldYahooPayload({ instrumentType: "FUTURE" }), "2026-12-24T21:23:15Z"))
  assert.throws(() => parseGldQuoteFromYahoo(gldYahooPayload({ symbol: "GC=F" }), "2026-12-24T21:23:15Z"))
  assert.throws(() => parseGldQuoteFromYahoo(gldYahooPayload({ symbol: "XAU/USD" }), "2026-12-24T21:23:15Z"))
  assert.throws(() => parseGldQuoteFromYahoo(gldYahooPayload({ currency: "GBP" }), "2026-12-24T21:23:15Z"))
})

test("GLD missing regularMarketPrice never falls back to candle Close (even though candle close exists)", async (t) => {
  clearMarketExtrasCache()
  t.after(() => clearMarketExtrasCache())
  const previousFetch = globalThis.fetch
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify(
        {
          chart: {
            error: null,
            result: [{ meta: { symbol: "GLD", instrumentType: "ETF", currency: "USD", exchangeName: "PCX" }, indicators: { quote: [{ close: [888.88] }] } }],
          },
        },
      ),
      { status: 200 },
    )) as typeof fetch
  t.after(() => {
    globalThis.fetch = previousFetch
  })
  const q = await getEtfQuote({ force: true })
  assert.equal(q.price, null)
  assert.ok(q.error && !q.error.includes("888.88"))
})

test("LBMA benchmark parser picks latest PM fix for fixDate with both AM and PM for that same date, quotedAt always null", () => {
  const b = parseBenchmarkFromGoldhub(goldhubPayload(), "2026-12-24T21:23:40.000Z")
  assert.equal(b.kind, "benchmark")
  assert.equal(b.symbol, "LBMA")
  assert.equal(b.label, "LBMA Gold Price")
  assert.equal(b.price, 3581.75)
  assert.equal(b.session, "PM")
  assert.equal(b.sessionLabel, "PM fix (15:00 London)")
  assert.equal(b.fixDate, "2026-12-23")
  assert.equal(b.amPrice, 3603.1)
  assert.equal(b.pmPrice, 3581.75)
  assert.equal(b.asOfDate, "2026-12-23")
  assert.equal(b.quotedAt, null, "never turns midnight fix-date markers into fake tick timestamps")
  assert.equal(b.provider, "World Gold Council")
  assert.equal(b.unit, "USD/oz")
})

test("when AM of a newer date exists before PM publishes, benchmark uses new AM date and drops old-date PM rather than mixing dates", () => {
  const payload = goldhubPayload() as any
  payload.chartData.lbma_am_usd.push([1798070400000, 3622.4]) // 2026-12-24 AM = 3622.40 (ms of midnight UTC)
  assert.equal(new Date(1798070400000).toISOString().slice(0, 10), "2026-12-24")
  const b = parseBenchmarkFromGoldhub(payload, "2026-12-24T11:30:00.000Z")
  assert.equal(b.fixDate, "2026-12-24")
  assert.equal(b.session, "AM")
  assert.equal(b.price, 3622.4)
  assert.equal(b.amPrice, 3622.4)
  assert.equal(b.pmPrice, null, "does not pair yesterday's PM price as today's PM")
  assert.equal(b.quotedAt, null)
})

test("benchmark parser rejects stub/non-list or string prices without substituting spot", () => {
  assert.throws(() => parseBenchmarkFromGoldhub({ message: "unauthorized" }, "2026-12-24T00:00:00Z"))
  assert.throws(() => parseBenchmarkFromGoldhub({ chartData: { lbma_am_usd: [["2026-12-23", "3603.10"]] } }, "2026-12-24T00:00:00Z"))
})

test("getMarketExtras fetches Yahoo GLD + Goldhub LBMA with no-store, never calls Twelve Data or /api/quotes (zero extra spot credit spend)", async (t) => {
  const { urls, inits } = mockTwoFeeds(t)
  const result = await getMarketExtras({ force: true })

  assert.equal(result.ok, true)
  assert.equal(result.etf.price, 332.44)
  assert.equal(result.benchmark.price, 3581.75)
  assert.ok(urls.some((u) => u.includes("query1.finance.yahoo.com/v8/finance/chart/GLD")))
  assert.ok(urls.includes(WGC_LBMA_URL))
  assert.ok(!urls.some((u) => u.toLowerCase().includes("twelvedata")), "must never add extra Twelve Data calls")
  assert.ok(!urls.some((u) => u.endsWith("/api/quotes") || u.includes("/api/quotes?")), "reuses existing spot/futures context, not /api/quotes")
  for (const init of inits) assert.equal(init?.cache, "no-store")
})

test("provider failures are isolated: GLD outage does not kill benchmark and benchmark outage never copies spot into benchmark", async (t) => {
  mockTwoFeeds(t, { failGld: true })
  const onlyBm = await getMarketExtras({ force: true })
  assert.equal(onlyBm.etf.price, null)
  assert.ok(onlyBm.etf.error)
  assert.equal(onlyBm.benchmark.price, 3581.75)
  assert.equal(onlyBm.ok, false)

  mockTwoFeeds(t, { failBenchmark: true })
  const onlyEtf = await getMarketExtras({ force: true })
  assert.equal(onlyEtf.etf.price, 332.44)
  assert.equal(onlyEtf.benchmark.price, null)
  assert.ok(onlyEtf.benchmark.error?.includes("never replaced with spot"))
})

test("normalizeMarketExtras rejects mismatched benchmark price/session/date and never passes non-null quotedAt for benchmark", () => {
  const raw = {
    fetchedAt: "2026-12-24T21:23:40Z",
    etf: { kind: "etf", symbol: "GLD", provider: "Yahoo Finance", price: 332.44, quotedAt: "2026-12-24T18:00:00Z", checkedAt: "2026-12-24T21:23:40Z" },
    benchmark: {
      kind: "benchmark",
      symbol: "LBMA",
      label: "LBMA Gold Price",
      price: 3581.75,
      session: "PM",
      fixDate: "2026-12-23",
      amPrice: 3603.1,
      pmPrice: 3581.75,
      checkedAt: "2026-12-24T21:23:40Z",
      quotedAt: "2026-12-23T00:00:00Z",
    },
  }
  const clean = normalizeMarketExtras(raw)
  assert.equal(clean.benchmark.quotedAt, null)

  // Price not equal to pmPrice (like a spot price slipped into benchmark slot) is rejected.
  const spoof = structuredClone(raw)
  spoof.benchmark.price = 3636.5
  const rejected = normalizeMarketExtras(spoof)
  assert.equal(rejected.benchmark.price, null)
  assert.ok(rejected.benchmark.error)
})

test("GET /api/market-extras returns 200 JSON with no-store headers", async (t) => {
  mockTwoFeeds(t)
  const res = await GET()
  assert.equal(res.status, 200)
  assert.ok((res.headers.get("Cache-Control") ?? "").includes("no-store"))
  const json = await res.json()
  assert.equal(json.etf.symbol, "GLD")
  assert.equal(json.benchmark.label, "LBMA Gold Price")
})
