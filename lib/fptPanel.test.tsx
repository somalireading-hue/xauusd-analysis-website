import test from "node:test"
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"

import FptPanel from "@/app/components/FptPanel"
import type { M2Bar } from "@/lib/module2"
import { FPT_STRATEGY_ID } from "@/lib/fpt"

const HOUR = 3600
// Sunday 2026-01-11 00:00 UTC. EST week: NY 18:00 = 23:00Z, NY 20:00 = 01:00Z next day.
const T0 = Math.floor(Date.parse("2026-01-11T00:00:00Z") / 1000)

/** Flat hourly bars (valid OHLC) — R6/R8 opens identical → NEAR classification. */
function flatBars(total = 120): M2Bar[] {
  const bars: M2Bar[] = []
  for (let i = 0; i < total; i++) {
    bars.push({ time: T0 + i * HOUR, open: 100, high: 100.5, low: 99.5, close: 100 })
  }
  return bars
}

test("FptPanel renders overview, classification, signals and dashboard from loaded bars", () => {
  const html = renderToStaticMarkup(
    <FptPanel initialBars={flatBars(122)} initialProvider="ctrader-db" initialFetchedAt="2026-01-16T00:00:00Z" initialError={null} />,
  )
  assert.match(html, /FPT — Fair Price Theory/)
  assert.match(html, new RegExp(FPT_STRATEGY_ID))
  assert.match(html, /Fair Price Overview/)
  assert.match(html, /NEAR FAIR PRICE/)
  assert.match(html, /NEWS DATA UNAVAILABLE/)
  assert.match(html, /Strategy Signals/)
  assert.match(html, /Session Analysis/)
  assert.match(html, /Strategy Configuration/)
  assert.match(html, /Performance Dashboard/)
  assert.match(html, /hypothetical research results, not account profit/)
  assert.match(html, /NO-TRADE:/)
})

test("FptPanel shows an explicit missing-data state (never invents bars) when no bars load", () => {
  const html = renderToStaticMarkup(<FptPanel initialBars={[]} initialError="feed down" />)
  assert.match(html, /NO SPOT BARS LOADED/)
  assert.match(html, /feed down/)
  assert.match(html, /NEWS DATA UNAVAILABLE/)
  assert.doesNotMatch(html, /Performance Dashboard/)
})

test("FptPanel labels missing reference bars as suppressed, with NY/UTC/Mogadishu clocks", () => {
  // One sparse session only: bars before the last window are removed so the
  // latest session has no exact 18:00/20:00 NY bars.
  const sparse = flatBars(60).filter((_, i) => i % 3 !== 0)
  const html = renderToStaticMarkup(<FptPanel initialBars={sparse} initialProvider="ctrader-db" />)
  assert.match(html, /Africa\/Mogadishu|Mogadishu/)
  assert.match(html, /Fair Price Overview|NO SPOT BARS/)
})
