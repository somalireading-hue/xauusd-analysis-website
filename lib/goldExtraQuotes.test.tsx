import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"

import { GoldExtraQuotesView } from "../app/components/GoldExtraQuotes"
import { normalizeMarketExtras, type MarketExtrasPayload } from "../lib/marketExtrasModel"

function fixturePayload(): MarketExtrasPayload {
  return normalizeMarketExtras({
    fetchedAt: "2026-12-24T21:23:40.000Z",
    etf: {
      kind: "etf",
      symbol: "GLD",
      name: "SPDR Gold Shares",
      price: 332.44,
      currency: "USD",
      unit: "USD/share",
      provider: "Yahoo Finance",
      venue: "NYSEArca",
      marketState: null,
      quotedAt: "2026-12-24T18:00:00.000Z",
      checkedAt: "2026-12-24T21:23:15.000Z",
      delayMinutes: null,
      error: null,
    },
    benchmark: {
      kind: "benchmark",
      symbol: "LBMA",
      label: "LBMA Gold Price",
      price: 3581.75,
      session: "PM",
      sessionLabel: "PM fix (15:00 London)",
      fixDate: "2026-12-23",
      amPrice: 3603.1,
      pmPrice: 3581.75,
      asOfDate: "2026-12-23",
      currency: "USD",
      unit: "USD/oz",
      provider: "World Gold Council",
      quotedAt: null,
      checkedAt: "2026-12-24T21:23:40.000Z",
      error: null,
    },
  })
}

test("renders separate fetch and price/fix times on LBMA and GLD cards", () => {
  const html = renderToStaticMarkup(<GoldExtraQuotesView data={fixturePayload()} refreshFailed={false} />)
  assert.ok(html.includes('aria-label="Benchmark and ETF gold prices"'))
  assert.ok(html.includes('aria-label="LBMA Gold Price benchmark"'))
  assert.ok(html.includes('aria-label="GLD gold ETF price"'))

  // Benchmark slice isolated so we verify a scheduled fix, never a fake intraday QUOTE timestamp.
  const bmStart = html.indexOf('aria-label="LBMA Gold Price benchmark"')
  const bmEnd = html.indexOf("</article>", bmStart)
  const bmHtml = html.slice(bmStart, bmEnd)
  assert.ok(bmHtml.includes("BENCHMARK"))
  assert.ok(bmHtml.includes("$3,581.75"))
  assert.ok(bmHtml.includes("PM fix (15:00 London)"))
  assert.ok(bmHtml.includes("AM $3,603.10"))
  assert.ok(bmHtml.includes("PM $3,581.75"))
  assert.ok(bmHtml.includes("USD/oz"))
  assert.ok(bmHtml.includes("DAILY BENCHMARK · NOT A LIVE TICK"))
  assert.ok(bmHtml.includes("FETCHED LAST"))
  assert.ok(bmHtml.includes("24 Dec 2026 · 21:23:40 UTC"))
  assert.ok(bmHtml.includes("PRICE FIX"))
  assert.ok(bmHtml.includes("23 Dec 2026 · 15:00:00 UTC"))
  assert.ok(bmHtml.includes("Via World Gold Council · LBMA / ICE (IBA)"))
  assert.ok(!bmHtml.includes("QUOTE "), "benchmark card must never imply a live tick time")

  // ETF slice
  const etfStart = html.indexOf('aria-label="GLD gold ETF price"')
  const etfEnd = html.indexOf("</article>", etfStart)
  const etfHtml = html.slice(etfStart, etfEnd)
  assert.ok(etfHtml.includes("GOLD ETF"))
  assert.ok(etfHtml.includes("GLD"))
  assert.ok(etfHtml.includes("$332.44"))
  assert.ok(etfHtml.includes("SPDR Gold Shares"))
  assert.ok(etfHtml.includes("PER SHARE · NOT PER OZ"))
  assert.ok(etfHtml.includes("FETCHED LAST"))
  assert.ok(etfHtml.includes("24 Dec 2026 · 21:23:15 UTC"))
  assert.ok(etfHtml.includes("PRICE TIME"))
  assert.ok(etfHtml.includes("24 Dec 2026 · 18:00:00 UTC"))
  assert.ok(etfHtml.includes("Yahoo Finance · NYSEArca"))

  // Clear unit explanation so nobody mistakes GLD's share price for an oz price gap.
  assert.ok(html.includes("0.09 troy oz"))
  assert.ok(html.includes("near 1/10 of XAU/USD is normal"))
  assert.ok(html.includes("SPOT · FUTURES · BENCHMARK · ETF"))
})

test("a missing provider price time stays explicitly unknown", () => {
  const payload = fixturePayload()
  payload.etf.quotedAt = null
  const html = renderToStaticMarkup(<GoldExtraQuotesView data={payload} refreshFailed={false} />)
  const etfStart = html.indexOf('aria-label="GLD gold ETF price"')
  const etfHtml = html.slice(etfStart, html.indexOf("</article>", etfStart))
  assert.ok(etfHtml.includes("PRICE TIME"))
  assert.ok(etfHtml.includes("NOT SUPPLIED"))
  assert.equal((etfHtml.match(/24 Dec 2026 · 21:23:15 UTC/g) ?? []).length, 1, "fetch time must not be reused as price time")
})

test("unavailable benchmark or GLD renders UNAVAILABLE without borrowing spot prices, and flags refresh failure", () => {
  const failed = fixturePayload()
  failed.etf = { ...failed.etf, price: null, error: "GLD feed down" }
  failed.benchmark = { ...failed.benchmark, price: null, session: null, sessionLabel: null, fixDate: null, amPrice: null, pmPrice: null, error: "LBMA feed down" }
  failed.ok = false
  const html = renderToStaticMarkup(<GoldExtraQuotesView data={failed} refreshFailed />)
  // One unavailable price value and one unavailable price-time row per card.
  assert.equal((html.match(/UNAVAILABLE/g) ?? []).length, 4)
  assert.ok(html.includes("REFRESH FAILED · LAST CHECK SHOWN"))
  assert.ok(!html.includes("$3,636.50") && !html.includes("$3,581.75") && !html.includes("$332.44"))
})

test("globals.css keeps all core layout, desk, price-card, explainer and honesty styles alongside the new benchmark/ETF cards", () => {
  const css = readFileSync("app/globals.css", "utf8")
  assert.ok(css.length > 80_000, `globals.css must contain full app styles, got ${css.length} bytes`)
  for (const selector of [
    ".current-quotes-grid",
    ".current-quote-value",
    ".current-quote-futures",
    ".official-cache-note",
    ".desk-tab-btn",
    ".gf-explainer",
    ".po3-panel",
    ".m2-panel",
    ".strategy-lab",
    ".gold-quote-benchmark",
    ".gold-quote-etf",
  ]) {
    assert.ok(css.includes(selector), `missing stylesheet rule for ${selector}`)
  }
})
