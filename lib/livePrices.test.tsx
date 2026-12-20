import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import LivePrices from "../app/components/LivePrices"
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
  assert.match(html, /LIVE QUOTES · CACHED CHARTS/)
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
