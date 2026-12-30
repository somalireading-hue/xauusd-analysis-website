import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import LivePrices from "../app/components/LivePrices"
import CandleChart from "../app/components/CandleChart"
import { CurrentQuoteProvider } from "../app/components/CurrentQuotes"
import { liveSpotChartPresentation } from "./liveChart"
import type { CurrentQuotesPayload } from "./quoteModel"

const fetchedAt = "2026-12-21T02:43:31Z"

function quotesPayload(): CurrentQuotesPayload {
  return {
    ok: true,
    fetchedAt,
    quotes: [
      {
        kind: "spot",
        symbol: "XAU/USD",
        price: 3668.38,
        currency: "USD",
        provider: "Twelve Data",
        contract: null,
        marketState: null,
        quotedAt: null,
        checkedAt: fetchedAt,
        delayMinutes: null,
        error: null,
      },
      {
        kind: "futures",
        symbol: "GC=F",
        price: 3685,
        currency: "USD",
        provider: "Yahoo Finance",
        contract: "Gold Feb 27",
        marketState: null,
        quotedAt: "2026-12-21T02:33:09Z",
        checkedAt: fetchedAt,
        delayMinutes: null,
        error: null,
      },
    ],
  }
}

test("live ticker and XAU/USD card share the current quote", () => {
  const html = renderToStaticMarkup(<LivePrices initialData={quotesPayload()} />)

  assert.match(html, /XAU\/USD · LIVE/)
  assert.match(html, /\$3,668\.38/)
  assert.match(html, /CHECKED 02:43:31 UTC/)
  assert.ok(html.includes("FETCHED LAST"))
  assert.ok(html.includes("21 Dec 2026 · 02:43:31 UTC"))
  assert.ok(html.includes("PRICE TIME"))
  assert.ok(html.includes("NOT SUPPLIED"))
  assert.ok(html.includes("21 Dec 2026 · 02:33:09 UTC"))
  assert.match(html, /LIVE QUOTES · CLOSED-CANDLE ANALYSIS/)
  assert.doesNotMatch(html, /XAU\/USD · CHART/)
})

test("an unavailable live spot quote never shows a cached price", () => {
  const payload = quotesPayload()
  payload.ok = false
  payload.quotes[0] = {
    ...payload.quotes[0],
    price: null,
    error: "Quote identity unavailable",
  }

  const html = renderToStaticMarkup(<LivePrices initialData={payload} />)

  assert.match(html, /Quote identity unavailable/)
  assert.match(html, /— —/)
  assert.doesNotMatch(html, /\$3,668\.38/)
})

const chartCandles = [{ time: 1766000000, open: 3650, high: 3660, low: 3648, close: 3657.47 }]

function renderSharedPrices(payload: CurrentQuotesPayload) {
  return renderToStaticMarkup(
    <CurrentQuoteProvider initialData={payload}>
      <LivePrices initialData={payload} />
      <CandleChart data={chartCandles} liveSpot />
    </CurrentQuoteProvider>,
  )
}

test("shared ticker and chart update to successive spot quotes", () => {
  const first = renderSharedPrices(quotesPayload())
  assert.match(first, /LIVE XAU\/USD/)
  assert.match(first, /CLOSED XAU\/USD CANDLES/)
  assert.match(first, /\$3,668\.38/)

  const next = quotesPayload()
  next.quotes[0].price = 3670.12
  next.quotes[0].checkedAt = "2026-12-21T02:44:31Z"
  const second = renderSharedPrices(next)
  assert.match(second, /\$3,670\.12/)
  assert.match(second, /CHECKED 02:44:31 UTC/)
  assert.doesNotMatch(second, /\$3,668\.38/)
})

test("chart reference uses spot rather than futures and labels a failed refresh", () => {
  const payload = quotesPayload()
  payload.quotes[1].price = 9999
  const clock = (value: string) => `clock:${value}`
  const current = liveSpotChartPresentation(payload, false, clock)
  assert.equal(current.price, 3668.38)
  assert.equal(current.status, `CHECKED clock:${fetchedAt}`)

  const stale = liveSpotChartPresentation(payload, true, clock)
  assert.equal(stale.price, 3668.38)
  assert.equal(stale.label, "LAST XAU/USD QUOTE")
  assert.equal(stale.status, "REFRESH FAILED · LAST QUOTE SHOWN")
  assert.equal(stale.stale, true)
})

test("an unavailable spot quote leaves the chart reference empty", () => {
  const payload = quotesPayload()
  payload.ok = false
  payload.quotes[0] = { ...payload.quotes[0], price: null, error: "Quote identity unavailable" }
  const html = renderSharedPrices(payload)

  assert.match(html, /LIVE XAU\/USD/)
  assert.match(html, /Quote identity unavailable/)
  assert.match(html, /— —/)
  assert.doesNotMatch(html, /\$3,668\.38/)
})
