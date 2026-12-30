import assert from "node:assert/strict"
import test from "node:test"

import { normalizeCurrentQuotes, SPOT_CTRADER_PROVIDER } from "./quoteModel"

const fetchedAt = "2026-12-30T19:00:00.000Z"

function payload(spotOverrides: Record<string, unknown> = {}, futuresOverrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    fetchedAt,
    quotes: [
      {
        kind: "spot", symbol: "XAU/USD", provider: "Twelve Data", price: 3514.47,
        currency: "USD", contract: null, marketState: "open", quotedAt: null,
        checkedAt: fetchedAt, delayMinutes: null, error: null,
        ...spotOverrides,
      },
      {
        kind: "futures", symbol: "GC=F", provider: "Yahoo Finance", price: 3540.1,
        currency: "USD", contract: "Gold Feb 27", marketState: "open", quotedAt: fetchedAt,
        checkedAt: fetchedAt, delayMinutes: 10, error: null,
        ...futuresOverrides,
      },
    ],
  }
}

test("quoteModel accepts the Twelve Data spot provider and preserves its label", () => {
  const out = normalizeCurrentQuotes(payload())
  assert.equal(out.quotes[0].price, 3514.47)
  assert.equal(out.quotes[0].provider, "Twelve Data")
  assert.equal(out.ok, true)
})

test("quoteModel accepts the cTrader database spot provider instead of blanking it", () => {
  const out = normalizeCurrentQuotes(payload({ provider: SPOT_CTRADER_PROVIDER, price: 3520.95 }))
  assert.equal(out.quotes[0].price, 3520.95)
  assert.equal(out.quotes[0].provider, SPOT_CTRADER_PROVIDER)
})

test("quoteModel rejects a spot row carrying a futures provider", () => {
  const out = normalizeCurrentQuotes(payload({ provider: "Yahoo Finance" }))
  assert.equal(out.quotes[0].price, null)
  assert.equal(out.ok, false)
})

test("quoteModel rejects a futures row carrying a spot provider", () => {
  const out = normalizeCurrentQuotes(payload({}, { provider: SPOT_CTRADER_PROVIDER }))
  assert.equal(out.quotes[1].price, null)
  assert.equal(out.ok, false)
})

test("quoteModel rejects unknown providers for both kinds", () => {
  const out = normalizeCurrentQuotes(payload({ provider: "Somewhere Else" }, { provider: "Nowhere" }))
  assert.equal(out.quotes[0].price, null)
  assert.equal(out.quotes[1].price, null)
})
