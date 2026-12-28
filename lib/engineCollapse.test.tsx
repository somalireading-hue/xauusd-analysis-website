import assert from "node:assert/strict"
import test from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import PowerOf3Panel from "../app/components/PowerOf3Panel"
import Module2Panel from "../app/components/Module2Panel"
import { DEFAULT_MODULE2_OPTIONS } from "./module2"
import { analyzePowerOf3 } from "./powerOf3"
import { powerOf3Fixture } from "./powerOf3.fixtures"

function po3Result() {
  const { bars, asOf } = powerOf3Fixture()
  return analyzePowerOf3(bars, { asOf })
}

const m2BaseProps = {
  initialBars: [],
  initialAsOf: null,
  initialFetchedAt: null,
  initialDataQuality: null,
  initialError: null,
  initialOptions: DEFAULT_MODULE2_OPTIONS,
  initialDayKey: null,
}

test("Power of 3 engine panel is collapsed by default and only mounts chart/body when expanded", () => {
  const result = po3Result()
  const html = renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" />)

  // Header + title + toggle button stay mounted.
  assert.match(html, /id="power-of-3"/)
  assert.match(html, /10 AM Power of 3 · Trade Map/)
  assert.match(html, /aria-expanded="false"/)
  assert.match(html, /Show Power of 3/)
  assert.match(html, /po3-engine-badge/)

  // Body, controls, cards, table and chart are NOT mounted while collapsed.
  assert.doesNotMatch(html, /class="po3-body"/)
  assert.doesNotMatch(html, /po3-controls/)
  assert.doesNotMatch(html, /po3-state-card/)
  assert.doesNotMatch(html, /po3-trade-card/)
  assert.doesNotMatch(html, /po3-session-table/)
  assert.doesNotMatch(html, /chart-container/)

  // Deterministic SSR output (no hydration mismatch from random/time state).
  assert.equal(html, renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" />))

  // Expanded render keeps the compact candle-only PO3 chart and closed-candle honesty notes.
  const expandedHtml = renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" defaultExpanded />)
  assert.match(expandedHtml, /aria-expanded="true"/)
  assert.match(expandedHtml, /Hide Power of 3/)
  assert.match(expandedHtml, /class="po3-body"/)
  assert.match(expandedHtml, /class="po3-side"/)
  assert.match(expandedHtml, /chart-container/)
  assert.match(expandedHtml, /height:250px/)
  assert.match(expandedHtml, /Closed-candle signals and next-open entries/)
  assert.match(expandedHtml, /LATEST CLOSED-CANDLE ENTRY/)
})

test("Power of 3 historical fallback panel collapses too and keeps honesty banners inside expanded view", () => {
  const result = po3Result()
  const collapsed = renderToStaticMarkup(
    <PowerOf3Panel
      result={result}
      selectedInterval="1h"
      historicalOnly
      unavailableReason="Twelve Data 1h history unavailable"
    />,
  )
  assert.match(collapsed, /HISTORICAL 1H CACHE/)
  assert.match(collapsed, /aria-expanded="false"/)
  assert.doesNotMatch(collapsed, /CURRENT PO3 UNAVAILABLE/)
  assert.doesNotMatch(collapsed, /HISTORICAL CACHED SUPABASE SNAPSHOT/)

  const expanded = renderToStaticMarkup(
    <PowerOf3Panel
      result={result}
      selectedInterval="1h"
      historicalOnly
      unavailableReason="Twelve Data 1h history unavailable"
      defaultExpanded
    />,
  )
  assert.match(expanded, /CURRENT PO3 UNAVAILABLE/)
  assert.match(expanded, /Twelve Data 1h history unavailable/)
  assert.match(expanded, /HISTORICAL CACHED SUPABASE SNAPSHOT/)
  assert.match(expanded, /Forming candles cannot confirm any phase, entry, signal, backtest, position, or trade/)
})

test("Module 2 engine panel is collapsed by default and keeps clocks, controls and notes when expanded", () => {
  const collapsed = renderToStaticMarkup(<Module2Panel {...m2BaseProps} />)
  assert.match(collapsed, /id="inside-the-circle-module-2"/)
  assert.match(collapsed, /InsideTheCircle Module 2/)
  assert.match(collapsed, /aria-expanded="false"/)
  assert.match(collapsed, /Show Module 2/)
  assert.doesNotMatch(collapsed, /m2-clocks/)
  assert.doesNotMatch(collapsed, /m2-combo-controls/)
  assert.doesNotMatch(collapsed, /m2-overview-grid/)

  assert.equal(collapsed, renderToStaticMarkup(<Module2Panel {...m2BaseProps} />))

  const expanded = renderToStaticMarkup(<Module2Panel {...m2BaseProps} defaultExpanded />)
  assert.match(expanded, /aria-expanded="true"/)
  assert.match(expanded, /Hide Module 2/)
  assert.match(expanded, /m2-clocks/)
  assert.match(expanded, /m2-combo-controls/)
  assert.match(expanded, /m2-overview-grid/)
  assert.match(expanded, /Closed 5m candles only/)
})
