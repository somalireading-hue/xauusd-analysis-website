import test from "node:test"
import assert from "node:assert/strict"
import { renderToStaticMarkup } from "react-dom/server"

import {
  LABEL_GUIDE_ENTRIES,
  PO3_CHART_LABEL_GUIDE,
  M2_CHART_LABEL_GUIDE,
  SPOT_PANE_LABEL_GUIDES,
  isLabelGuideKey,
  legendLabelOf,
  markerGuideKey,
  priceLineGuideKey,
  type LabelGuideKey,
} from "./chartLabelGlossary"
import {
  LabelGlossaryProvider,
  LabelInfoTriggerButton,
} from "@/app/components/LabelInfoPopup"
import {
  MicrostructurePanel,
  ConfluenceTable,
  MtfTrend,
  ContourStats,
  ContourLegend,
  RiskMap,
} from "@/app/components/panels"
import PowerOf3Panel from "@/app/components/PowerOf3Panel"
import Module2Panel from "@/app/components/Module2Panel"
import DeskShell, { type DeskChartSubId, type DeskTabId } from "@/app/components/DeskShell"
import { summarize, rsiOfLast } from "./summary"
import { analyzePowerOf3 } from "./powerOf3"
import { powerOf3Fixture } from "./powerOf3.fixtures"
import { resolveModule2Options } from "./module2"
import type { DashboardData, LiquidityRow, SignalRow } from "./types"

const NEW_KEYS: LabelGuideKey[] = [
  "ms-anchor-flow", "ms-struct", "ms-wave", "ms-liquid", "ms-divergent", "rsi-14",
  "liq-zones", "liq-high-low", "liq-swept-count", "liq-unswept", "liq-newest", "liq-scale",
  "mtf-3m", "mtf-wave",
  "cf-ema-align", "cf-momentum", "cf-structure", "cf-score", "cf-trade-plan",
  "risk-atr", "risk-ref", "risk-dist", "risk-entry", "risk-tp",
  "po3-open", "po3-bias", "po3-status", "po3-a", "po3-m", "po3-r", "po3-d",
  "po3-entry", "po3-stop", "po3-target", "po3-risk", "po3-candles",
  "m2-timezones", "m2-phase", "m2-windows", "m2-ar", "m2-mido", "m2-daily-bias", "m2-pools",
  "m2-stophunt", "m2-st-trigger", "m2-quiet", "m2-judas",
  "m2-fvg-zone", "m2-fvg-entry", "m2-ce", "m2-fvg-pools", "m2-premidnight",
  "m2-sl", "m2-targets", "m2-lunch", "m2-cost", "m2-net-r", "m2-entry", "m2-day-trade", "m2-backtest",
  "sl-winrate", "sl-pf", "sl-maxdd", "sl-pnl",
]

test("all 64 new side-panel, PO3, Module 2, Risk and Strategy Lab keys are registered with rich explanations", () => {
  assert.equal(NEW_KEYS.length, 64)
  for (const key of NEW_KEYS) {
    assert.equal(isLabelGuideKey(key), true, `${key} passes isLabelGuideKey`)
    const entry = LABEL_GUIDE_ENTRIES[key]
    assert.ok(entry, `${key} exists in LABEL_GUIDE_ENTRIES`)
    assert.equal(entry.key, key)
    assert.ok(entry.badge.length >= 1)
    assert.ok(legendLabelOf(key).length >= 1)
    assert.ok(entry.meaning.length >= 1)
    assert.ok(entry.onThisChart.length >= 1)
    assert.ok(!(entry.related ?? []).includes(key), `${key} does not link itself in related`)
    for (const rel of entry.related ?? []) {
      assert.ok(isLabelGuideKey(rel), `${key} related ${rel} is a real guide key`)
    }
  }
  // PO3 legend and guide bullets must never show characters banned by PO3 plain-text honesty checks.
  for (const key of PO3_CHART_LABEL_GUIDE) {
    const e = LABEL_GUIDE_ENTRIES[key]
    assert.doesNotMatch(`${e.badge} ${e.chipLabel ?? ""}`, /→|▲|▼/, `${key} legend chip has no arrow glyphs`)
  }
  for (const key of NEW_KEYS.filter((k) => k.startsWith("po3-"))) {
    const e = LABEL_GUIDE_ENTRIES[key]
    for (const s of [...e.meaning, ...e.onThisChart, e.note ?? "", e.title]) {
      assert.doesNotMatch(s, /→|▲|▼/, `${key} copy stays free of → ▲ ▼`)
    }
  }
})

function fixtureData(): DashboardData {
  const liq: LiquidityRow[] = [
    { symbol: "XAU/USD", interval: "1h", time: "2026-12-24T17:00:00Z", level: 3720, direction: "high", strength: 2, swept: false },
    { symbol: "XAU/USD", interval: "1h", time: "2026-12-24T14:00:00Z", level: 3680, direction: "low", strength: 1, swept: true },
  ] as unknown as LiquidityRow[]
  const row: SignalRow = {
    symbol: "XAU/USD",
    interval: "1h",
    time: "2026-12-24T17:00:00Z",
    type: "SCAN",
    direction: "bullish",
    message: "fixture",
    confluence: { scan: true, sweep: true, signal: true },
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
    liquidity: liq,
    waves: [],
    signals: [row],
    previousHighLow: [],
    scan: null,
    backtests: [],
    paperPositions: [],
    paperAccounts: [],
    error: null,
  } as unknown as DashboardData
}

test("side-panel stat cards render tappable label buttons for all of their labels", () => {
  const data = fixtureData()
  const micro = renderToStaticMarkup(<MicrostructurePanel summary={summarize(data)} rsi={rsiOfLast(data)} />)
  for (const k of ["ms-anchor-flow", "ms-struct", "ms-wave", "ms-liquid", "ms-divergent", "rsi-14"]) {
    assert.match(micro, new RegExp(`data-label-key="${k}"`), `micro panel has ${k}`)
  }

  const cf = renderToStaticMarkup(<ConfluenceTable data={data} />)
  for (const k of ["cf-ema-align", "rsi-14", "cf-momentum", "cf-structure", "cf-score", "cf-trade-plan"]) {
    assert.match(cf, new RegExp(`data-label-key="${k}"`), `confluence card has ${k}`)
  }

  const mtf = renderToStaticMarkup(<MtfTrend data={data} />)
  assert.match(mtf, /data-label-key="mtf-3m"/)
  assert.match(mtf, /data-label-key="mtf-wave"/)
  assert.match(mtf, /Not separate 3M\/1M\/1H charts/)

  const cs = renderToStaticMarkup(<ContourStats data={data} />)
  for (const k of ["liq-zones", "liq-high-low", "liq-swept-count", "liq-unswept", "liq-newest"]) {
    assert.match(cs, new RegExp(`data-label-key="${k}"`), `contour stats has ${k}`)
  }

  const legend = renderToStaticMarkup(<ContourLegend sweptCount={1} />)
  assert.doesNotMatch(legend, /class="contour-legend"[^>]*aria-hidden/, "contour legend container is not aria-hidden")
  assert.match(legend, /data-label-key="liq-scale"/)
  assert.match(legend, />SWEPT<\/button>/)
})

test("LabelInfoTriggerButton supports custom visible label while preserving accessible dialog button", () => {
  const html = renderToStaticMarkup(
    <LabelGlossaryProvider>
      <LabelInfoTriggerButton labelKey="liq-unswept" label="Unswept" context="2 unswept zones" cachedSource />
    </LabelGlossaryProvider>,
  )
  assert.match(html, /data-label-key="liq-unswept"/)
  assert.match(html, /aria-haspopup="dialog"/)
  assert.match(html, />Unswept<\/button>/)
  assert.doesNotMatch(html, /role="dialog"/, "dialog stays closed until tapped")
})

test("PO3 and Module 2 chart markers, lines and zones map to keys included in their labelGuide", () => {
  const po3Guide = new Set<LabelGuideKey>(PO3_CHART_LABEL_GUIDE)
  for (const m of [
    { shape: "circle", text: "O" },
    { shape: "square", text: "A" },
    { shape: "circle", text: "M · L" },
    { shape: "circle", text: "M? · H" },
    { shape: "circle", text: "M?" },
    { shape: "square", text: "R?" },
    { shape: "square", text: "R" },
    { shape: "circle", text: "D" },
    { shape: "arrowUp", text: "LONG" },
    { shape: "arrowDown", text: "SHORT" },
    { shape: "arrowUp", text: "LONG · D" },
  ]) {
    const k = markerGuideKey(m)
    assert.ok(k && po3Guide.has(k), `PO3 marker ${m.text} maps to ${k} in PO3_CHART_LABEL_GUIDE`)
  }
  // Waves 'R' on the spot waves pane stays wave-r.
  assert.equal(markerGuideKey({ text: "R", shape: "circle", color: "#ef4444" }), "wave-r")

  for (const t of ["PO3 LONG", "PO3 SHORT", "PO3 STOP", "RANGE TARGET"]) {
    const k = priceLineGuideKey({ title: t })
    assert.ok(k && po3Guide.has(k), `PO3 line ${t} -> ${k} is in PO3 guide`)
  }

  const m2Guide = new Set<LabelGuideKey>(M2_CHART_LABEL_GUIDE)
  for (const m of [
    { text: "Entry 3652.47", shape: "arrowUp" },
    { text: "SL", shape: "square" },
    { text: "Lunch flat", shape: "circle" },
    { text: "25%", shape: "circle" },
    { text: "75%", shape: "circle" },
  ]) {
    const k = markerGuideKey(m)
    assert.ok(k && m2Guide.has(k), `M2 marker ${m.text} -> ${k} in M2 guide`)
  }

  const m2Lines = [
    { title: "ARH" },
    { title: "ARL" },
    { title: "O (00:00 NY)" },
    { title: "PDH", guideKey: "m2-pools" as LabelGuideKey },
    { title: "Prior Wk L", guideKey: "m2-pools" as LabelGuideKey },
    { title: "FVG 5m CE" },
    { title: "FVG 15m CE" },
    { title: "Entry 3652.47" },
    { title: "SL 3644.10" },
    { title: "Resting limit 3650.00" },
    { title: "Planned SL" },
  ]
  for (const line of m2Lines) {
    const k = priceLineGuideKey(line)
    assert.ok(k && m2Guide.has(k), `M2 line ${line.title} -> ${k} in M2 guide`)
  }

  // NY weekday pool lines must NOT open the UTC-day PDH explainer on Module 2.
  assert.equal(priceLineGuideKey({ title: "PDH" }), "pdh")
  assert.equal(priceLineGuideKey({ title: "ENTRY" }), null)
  assert.equal(priceLineGuideKey({}), null)
  assert.equal(markerGuideKey({ shape: "square", color: "#123456" }), null)
})

test("PO3 expanded panel renders tappable phase/fact/level labels, keeps default false, and avoids arrow glyphs", () => {
  const { bars, asOf } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf })

  const collapsed = renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" />)
  assert.doesNotMatch(collapsed, /data-label-key="po3-bias"/, "collapsed PO3 mounts no body PO3 triggers")
  assert.doesNotMatch(collapsed, /class="po3-body"/)

  const expanded = renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" defaultExpanded />)
  assert.match(expanded, /data-label-key="po3-bias"/)
  assert.match(expanded, /data-label-key="po3-status"/)
  assert.match(expanded, /data-label-key="po3-candles"/)
  assert.match(expanded, /data-label-key="po3-open"/)
  assert.match(expanded, /chart-label-guide/)
  const plain = expanded.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]*>/g, "").replace(/&[^;]+;/g, "")
  assert.doesNotMatch(plain, /→|▲|▼/, "expanded PO3 plain text has zero arrows")
})

test("Module 2 expanded panel renders tappable labels and keeps tested table-wrap adjacency and phrases", () => {
  const m2Defaults = resolveModule2Options({})
  const bars = Array.from({ length: 220 }, (_, i) => {
    const t = 1766532000 + i * 300
    const p = 3650 + Math.sin(i / 9) * 6 + i * 0.08
    return { time: t, open: p, high: p + 1.6, low: p - 1.5, close: p + 0.3 }
  })
  const html = renderToStaticMarkup(<Module2Panel initialBars={bars} initialAsOf={bars[bars.length - 1].time + 300} initialFetchedAt={null} initialDataQuality={null} initialError={null} initialOptions={m2Defaults} initialDayKey={null} defaultExpanded />)
  for (const k of ["m2-timezones", "m2-phase", "m2-ar", "m2-mido", "m2-daily-bias", "m2-pools"]) {
    assert.match(html, new RegExp(`data-label-key="${k}"`), `M2 expanded has ${k} trigger`)
  }
  const plain = html.replace(/<[^>]*>/g, "")
  assert.match(plain, /InsideTheCircle Module 2/)
  assert.match(plain, /Closed 5m candles only/)
  assert.doesNotMatch(plain, /LIVE FORMING CANDLE/)
  const tableCount = (html.match(/<table\b/g) ?? []).length
  const wrappedCount = (html.match(/<div class="[^"]*\bm2-table-wrap\b[^"]*">\s*<table\b/g) ?? []).length
  assert.equal(wrappedCount, tableCount)
  assert.match(html, /<div class="m2-table-wrap">\s*<table class="m2-table m2-pool-table">/)
})

test("RiskMap tappable cells respect invalid vs valid plan restrictions", () => {
  const invalid = {
    valid: false,
    symbol: "XAU/USD",
    direction: "neutral",
    entry: null,
    atr: 6.4,
    atrPct: 0.18,
    risk: 9.6,
    riskPct: 0.27,
    stop: null,
    targets: [],
    reasons: [],
  } as unknown as Parameters<typeof RiskMap>[0]["plan"]
  const invHtml = renderToStaticMarkup(<RiskMap plan={invalid} />)
  const invText = invHtml.replace(/<[^>]*>/g, "")
  assert.match(invHtml, /data-label-key="risk-atr"/)
  assert.match(invHtml, /data-label-key="risk-ref"/)
  assert.match(invHtml, /data-label-key="risk-dist"/)
  assert.doesNotMatch(invText, /BEARISH|TP1|TP2|TP3/)
  assert.doesNotMatch(invHtml, /risk-cell-stop|risk-cell-tp/)
  assert.doesNotMatch(invHtml, /data-label-key="risk-tp"/)

  const valid = {
    valid: true,
    symbol: "GC=F",
    direction: "bullish",
    entry: 3650,
    atr: 6.4,
    atrPct: 0.18,
    risk: 9.6,
    riskPct: 0.27,
    stop: { price: 3640.4, dist: 9.6 },
    targets: [
      { price: 3659.6, rr: 1 },
      { price: 3669.2, rr: 2 },
      { price: 3678.8, rr: 3 },
    ],
  } as unknown as Parameters<typeof RiskMap>[0]["plan"]
  const valHtml = renderToStaticMarkup(<RiskMap plan={valid} />)
  assert.match(valHtml, /data-label-key="risk-entry"/)
  assert.match(valHtml, /data-label-key="risk-tp"/)
  assert.match(valHtml, /TP1/)
})

test("DeskShell renders mobile-first tabs: Charts visible by default, PO3/M2/FPT/Lab lazy-mounted and hidden until visited", () => {
  const slots = {
    refreshSlot: <button type="button">Run scan</button>,
    feedBadgesSlot: <span data-testid="feed-badges">FEED</span>,
    livePricesSlot: <div>QUOTES</div>,
    statusDetailsSlot: <div>STATUS</div>,
    setupBannerSlot: null,
    errorBannerSlot: null,
    riskSlot: <div className="risk-stub">RISK</div>,
    hmsPane: <section id="hms">HMS_CHART</section>,
    liqPane: <section id="liquidity">LIQ_CHART</section>,
    wavesPane: <section id="waves">WAVE_CHART</section>,
    signalsPane: <section id="signals">SIGNALS_CHART</section>,
    po3Slot: <section id="power-of-3">PO3_SLOT</section>,
    m2Slot: <section id="inside-the-circle-module-2">M2_SLOT</section>,
    fptSlot: <section id="fair-price-theory">FPT_SLOT</section>,
    strategyLabSlot: <section id="strategy-lab">LAB_SLOT</section>,
  }

  const html = renderToStaticMarkup(
    <DeskShell
      interval="1h"
      initialTab="charts"
      initialSub="hms"
      intervalHrefs={{ "1h": "/?interval=1h", "4h": "/?interval=4h&po3tz=UTC&m2day=1" }}
      {...slots}
    />,
  )
  assert.match(html, /role="tablist" aria-label="Desk sections"/)
  assert.equal((html.match(/id="desk-tab-btn-(charts|po3|m2|fpt|lab)"/g) ?? []).length, 5)
  assert.match(html, /id="desk-tab-btn-charts"[^>]*aria-selected="true"/)
  assert.doesNotMatch(html, /id="desk-panel-charts"[^>]*hidden/)
  assert.match(html, /id="desk-panel-po3"[^>]*hidden/)
  assert.match(html, /id="desk-panel-m2"[^>]*hidden/)
  assert.match(html, /id="desk-panel-fpt"[^>]*hidden/)
  assert.match(html, /id="desk-panel-lab"[^>]*hidden/)
  // Lazy slots for inactive tabs are NOT mounted yet.
  assert.doesNotMatch(html, /PO3_SLOT/)
  assert.doesNotMatch(html, /M2_SLOT/)
  assert.doesNotMatch(html, /FPT_SLOT/)
  assert.doesNotMatch(html, /LAB_SLOT/)
  // All 4 spot panes stay mounted in DOM; only non-selected subpanes have hidden.
  for (const id of ["hms", "liquidity", "waves", "signals"]) assert.match(html, new RegExp(`id="${id}"`))
  assert.doesNotMatch(html, /id="desk-subpanel-hms"[^>]*hidden/)
  assert.match(html, /id="desk-subpanel-liquidity"[^>]*hidden/)
  assert.match(html, /id="desk-subpanel-waves"[^>]*hidden/)
  assert.match(html, /id="desk-subpanel-signals"[^>]*hidden/)
  assert.match(html, /RISK/)
  // Interval links use Next Link and keep full query params passed by server.
  assert.match(html, /href="\/\?interval=4h&amp;po3tz=UTC&amp;m2day=1"/)

  // Deep-link initialTab=po3 mounts PO3 expanded immediately and leaves others unmounted.
  const po3Html = renderToStaticMarkup(
    <DeskShell
      interval="4h"
      initialTab={"po3" as DeskTabId}
      initialSub={"liquidity" as DeskChartSubId}
      intervalHrefs={{ "1h": "/?interval=1h", "4h": "/?interval=4h" }}
      {...slots}
    />,
  )
  assert.doesNotMatch(po3Html, /id="desk-panel-po3"[^>]*hidden/)
  assert.match(po3Html, /PO3_SLOT/)
  assert.doesNotMatch(po3Html, /M2_SLOT/)
  assert.match(po3Html, /id="desk-panel-charts"[^>]*hidden/)

  // Dedicated tab Slot nodes can carry actual panel components cleanly.
  const labHtml = renderToStaticMarkup(
    <DeskShell
      interval="1h"
      initialTab="lab"
      initialSub="hms"
      intervalHrefs={{ "1h": "/?interval=1h", "4h": "/?interval=4h" }}
      {...slots}
    />,
  )
  assert.equal((labHtml.match(/id="strategy-lab"/g) ?? []).length, 1, "exactly one strategy-lab id — from StrategyLab itself")
  assert.match(labHtml, /LAB_SLOT/)
})

test("SPOT_PANE_LABEL_GUIDES is still the exact 4 spot pane guides (untouched by PO3/M2 keys)", () => {
  assert.deepEqual(SPOT_PANE_LABEL_GUIDES, {
    hms: ["bos", "choch", "swing", "ob", "fvg"],
    liquidity: ["pdh", "pdl", "eqh", "eql", "swept", "liq-band"],
    waves: ["wave-bull", "wave-bear", "ema20", "ema50"],
    signals: ["sig-bull", "sig-bear", "ema20", "ema50"],
  })
})
