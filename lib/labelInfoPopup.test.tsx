import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import CandleChart from "../app/components/CandleChart"
import {
  LabelGuideBar,
  LabelGlossaryProvider,
  LabelInfoCard,
} from "../app/components/LabelInfoPopup"
import { ConfluenceLights } from "../app/components/panels"
import {
  LABEL_GUIDE_ENTRIES,
  SPOT_PANE_LABEL_GUIDES,
  legendLabelOf,
  type LabelGuideKey,
} from "./chartLabelGlossary"
import type { DashboardData, SignalRow } from "./types"

function bars(n = 40) {
  return Array.from({ length: n }, (_, i) => ({
    time: 1_700_000_000 + i * 3600,
    open: 3600 + i,
    high: 3608 + i,
    low: 3594 + i,
    close: 3604 + i,
  }))
}

function dashboardWithConfluence(flags: { scan: boolean; sweep: boolean; signal: boolean }): DashboardData {
  const row: SignalRow = {
    symbol: "XAU/USD",
    interval: "1h",
    time: "2026-12-24T17:00:00Z",
    type: "SCAN",
    direction: "bullish",
    message: "fixture",
    confluence: flags,
  }
  return {
    configured: true,
    symbol: "XAU/USD",
    interval: "1h",
    candles: [],
    swings: [],
    bos: [],
    orderBlocks: [],
    fvgs: [],
    liquidity: [],
    waves: [],
    signals: [row],
    previousHighLow: [],
    scan: null,
    backtests: [],
    paperPositions: [],
    paperAccounts: [],
    error: null,
  }
}

test("every label in the glossary renders a complete, readable dialog card", () => {
  for (const key of Object.keys(LABEL_GUIDE_ENTRIES) as LabelGuideKey[]) {
    const entry = LABEL_GUIDE_ENTRIES[key]
    const html = renderToStaticMarkup(
      <LabelInfoCard
        selection={{ key, context: "Level 3673.23", cachedSource: true, related: ["bos", "choch", key] }}
        onClose={() => {}}
        onSelectRelated={() => {}}
      />,
    )
    assert.match(html, /role="dialog"/, `${key} has role=dialog`)
    assert.match(html, /aria-modal="true"/)
    assert.match(html, new RegExp(`data-label-key="${key}"`))
    assert.ok(html.includes(entry.title), `${key} shows its full name ${entry.title}`)
    assert.ok(html.includes("What it means"))
    assert.ok(html.includes("On this chart"))
    assert.ok(html.includes("Level 3673.23"), "instance context shown")
    assert.ok(html.includes("From last cached scan"), "cached scan provenance shown")
    assert.match(html, /aria-label="Close label explanation"/)
    assert.match(html, />Got it</)
    // Never renders itself as its own "related" chip.
    assert.doesNotMatch(html, new RegExp(`label-info-related-chip" data-label-key="${key}"`), `${key} not listed as its own related chip`)
  }
})

test("popup card omits context/source rows cleanly for generic explanation (like legend chip tap)", () => {
  const html = renderToStaticMarkup(
    <LabelInfoCard selection={{ key: "swept" }} onClose={() => {}} onSelectRelated={() => {}} />,
  )
  assert.ok(!html.includes("label-info-context"))
  assert.ok(!html.includes("label-info-source"))
  assert.ok(html.includes("Liquidity Swept"))
})

test("LabelGuideBar renders accessible buttons for each label with swatches", () => {
  const html = renderToStaticMarkup(
    <LabelGuideBar keys={SPOT_PANE_LABEL_GUIDES.liquidity} onSelect={() => {}} />,
  )
  assert.match(html, /role="group"/)
  assert.match(html, /Tap labels:/)
  const buttonCount = (html.match(/<button /g) || []).length
  assert.equal(buttonCount, SPOT_PANE_LABEL_GUIDES.liquidity.length)
  for (const key of SPOT_PANE_LABEL_GUIDES.liquidity) {
    assert.ok(html.includes(`data-label-key="${key}"`))
  }
  assert.ok(html.includes('aria-haspopup="dialog"'))
  assert.ok(html.includes(legendLabelOf("liq-band")))
})

test("CandleChart renders legend chips only when labelGuide is provided (PO3/Module 2 unchanged)", () => {
  const withGuide = renderToStaticMarkup(
    <CandleChart data={bars()} height={300} labelGuide={SPOT_PANE_LABEL_GUIDES.hms} lines={[{ price: 3650, title: "BOS" }]} />,
  )
  assert.match(withGuide, /class="chart-label-guide"/)
  assert.ok(withGuide.includes('data-label-key="bos"'))
  assert.ok(withGuide.includes('data-label-key="choch"'))
  assert.ok(withGuide.includes('data-label-key="fvg"'))
  // Popup never starts open.
  assert.doesNotMatch(withGuide, /class="label-info-card"/)

  const withoutGuide = renderToStaticMarkup(<CandleChart data={bars()} height={250} candleRangeOnly />)
  assert.doesNotMatch(withoutGuide, /class="chart-label-guide"/)
  assert.doesNotMatch(withoutGuide, /label-label-guide/)

  // Also safe standalone when CandleChart is rendered without LabelGlossaryProvider.
  const insideProvider = renderToStaticMarkup(
    <LabelGlossaryProvider>
      <CandleChart data={bars()} labelGuide={SPOT_PANE_LABEL_GUIDES.waves} />
    </LabelGlossaryProvider>,
  )
  assert.ok(insideProvider.includes('data-label-key="wave-bull"'))
  assert.ok(insideProvider.includes('data-label-key="wave-bear"'))
})

test("cached close price levels have a wrapped readout without changing non-cached charts", () => {
  const lines = [
    { price: 3600, title: "BOS", color: "#d9d0ff" },
    { price: 3545, title: "CHoCH", color: "#c792ea" },
  ]
  const cachedHtml = renderToStaticMarkup(
    <CandleChart data={bars()} cachedOverlays lines={lines} />,
  )
  assert.match(cachedHtml, /chart-level-readout/)
  assert.match(cachedHtml, /Cached scan price levels/)
  assert.ok(cachedHtml.includes("BOS"))
  assert.ok(cachedHtml.includes("$3,600.00"))
  assert.ok(cachedHtml.includes("CHoCH"))
  assert.ok(cachedHtml.includes("$3,545.00"))

  const plainHtml = renderToStaticMarkup(<CandleChart data={bars()} lines={lines} />)
  assert.doesNotMatch(plainHtml, /chart-level-readout/)
})

test("Signal Engine legend includes signal markers like SCAN/3/3 when drawn on chart, otherwise stays compact", () => {
  const baseMarkers = [{ time: bars(40)[20].time, position: "belowBar" as const, shape: "circle" as const, color: "#2dd4bf", text: "BULL" }]
  const basic = renderToStaticMarkup(
    <CandleChart data={bars()} markers={baseMarkers} labelGuide={SPOT_PANE_LABEL_GUIDES.signals} />,
  )
  assert.ok(basic.includes('data-label-key="sig-bull"'))
  assert.ok(!basic.includes('data-label-key="sig-3-3"'))

  const withSignals = renderToStaticMarkup(
    <CandleChart
      data={bars()}
      labelGuide={SPOT_PANE_LABEL_GUIDES.signals}
      markers={[
        ...baseMarkers,
        { time: bars(40)[15].time, position: "aboveBar", shape: "square", color: "#60a5fa", text: "SCAN" },
        { time: bars(40)[25].time, position: "belowBar", shape: "arrowUp", color: "#2dd4bf", text: "3/3" },
      ]}
    />,
  )
  assert.ok(withSignals.includes('data-label-key="sig-scan"'))
  assert.ok(withSignals.includes('data-label-key="sig-3-3"'))
})

test("ConfluenceLights renders tappable [STRUCT], [LIQ], [WAVES] buttons preserving lit/dim status", () => {
  const dimHtml = renderToStaticMarkup(
    <ConfluenceLights data={dashboardWithConfluence({ scan: false, sweep: false, signal: false })} />,
  )
  const litHtml = renderToStaticMarkup(
    <ConfluenceLights data={dashboardWithConfluence({ scan: true, sweep: true, signal: false })} />,
  )

  for (const k of ["light-struct", "light-liq", "light-waves"]) {
    assert.ok(dimHtml.includes(`data-label-key="${k}"`), `${k} button present`)
  }
  assert.ok((dimHtml.match(/class="light is-dim"/g) || []).length === 3)
  assert.ok(dimHtml.includes("[STRUCT]") && dimHtml.includes("[LIQ]") && dimHtml.includes("[WAVES]"))
  assert.ok(dimHtml.includes('aria-haspopup="dialog"'))

  assert.match(litHtml, /class="light is-lit" data-kind="struct"/)
  assert.match(litHtml, /class="light is-lit" data-kind="liq"/)
  assert.match(litHtml, /class="light is-dim" data-kind="waves"/)

  // Also renders without LabelGlossaryProvider (local fallback works).
  assert.ok(litHtml.includes('data-label-key="light-struct"'))
})
