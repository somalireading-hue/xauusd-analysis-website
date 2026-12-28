import test from "node:test"
import assert from "node:assert/strict"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import Module2Panel from "@/app/components/Module2Panel"
import { DEFAULT_MODULE2_OPTIONS, nyEpoch, type M2Bar } from "./module2"

function buildPanelBars(): M2Bar[] {
  const map = new Map<number, M2Bar>()
  const put = (t: number, o: number, h: number, l: number, c: number) => map.set(t, { time: t, open: o, high: h, low: l, close: c })
  // Prior Mon-Fri 00–17 NY daily bars for two weeks
  for (const d of ["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]) {
    const s = nyEpoch(d, 0)
    for (let k = 0; k < 204; k++) put(s + k * 300, 3654, 3654, 3654, 3654)
    put(s, 3670, 3670, 3670, 3670)
    put(s + 144 * 300, 3654, 3679.72, 3654, 3654)
    put(s + 145 * 300, 3654, 3654, 3628.54, 3654)
    put(s + 203 * 300, 3654.04, 3654.04, 3654.04, 3654.04)
  }
  const aS = nyEpoch("2026-12-20", 19)
  for (let k = 0; k < 60; k++) put(aS + k * 300, 3655, 3655.5, 3654.5, 3655)
  put(aS + 1 * 300, 3660, 3687.86, 3659, 3662) // ARH sweeps PDH
  const b1 = aS + 12 * 300
  put(b1, 3672, 3673, 3669, 3671)
  put(b1 + 300, 3671, 3672, 3668.38, 3670)
  put(b1 + 600, 3670, 3671.5, 3668.5, 3669)
  put(b1 + 900, 3668, 3668, 3658, 3659)
  put(b1 + 1200, 3659, 3660, 3650, 3651)
  put(b1 + 1500, 3651, 3652, 3643.70, 3645)
  put(b1 + 1800, 3645, 3650, 3644, 3649)
  put(b1 + 2100, 3649, 3657.70, 3648, 3652)
  put(b1 + 2400, 3652, 3655, 3646, 3647)
  // Pre-midnight 23:00 NY wick into FVG 3670.13 (Dec 21 1H reference!) then midO 3666 at 00:00
  put(nyEpoch("2026-12-20", 23), 3656.75, 3670.13, 3652.47, 3666.89)
  const mid = nyEpoch("2026-12-21", 0)
  put(mid, 3666, 3668.65, 3663, 3665)
  put(mid + 300, 3665, 3666, 3658, 3659)
  put(mid + 600, 3659, 3660, 3653, 3654)
  for (let k = 3; k < 144; k++) put(mid + k * 300, 3645, 3646, 3644, 3645)
  return [...map.values()].sort((a, b) => a.time - b.time)
}

function plain(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&[^;]+;/g, " ").replace(/\s+/g, " ")
}

test("Module2Panel renders engine title, clocks, branches, pre-midnight touch warning and honesty notes without crashing", () => {
  const bars = buildPanelBars()
  const html = renderToStaticMarkup(
    React.createElement(Module2Panel, {
      defaultExpanded: true,
      initialBars: bars,
      initialAsOf: nyEpoch("2026-12-21", 12),
      initialFetchedAt: "2026-12-21T17:00:01Z",
      initialDataQuality: { input_rows: bars.length, excluded_incomplete_candles: 0, gap_count: 3 },
      initialError: null,
      initialOptions: { ...DEFAULT_MODULE2_OPTIONS, models: "fvg", fvgEntry: "limit-ce" },
      initialDayKey: "2026-12-21",
    }),
  )
  const txt = plain(html)
  assert.match(txt, /InsideTheCircle Module 2/)
  assert.match(txt, /America\/New_York/)
  assert.match(txt, /Borama/)
  assert.match(txt, /Africa\/Mogadishu/)
  assert.match(txt, /Combination Signal Engine/)
  assert.match(txt, /1,872 valid combinations/)
  assert.match(txt, /1,872 curated combinations/)
  assert.match(txt, /no shared base configuration/i)
  assert.match(txt, /Show historical trade counts/)
  assert.match(txt, /Stophunt/)
  assert.match(txt, /FVG/)
  assert.match(txt, /not official ICT/)
  assert.match(txt, /marketmaker/)
  assert.match(txt, /1:1000/)
  assert.match(txt, /0 out of 90/)
  assert.match(html, /id="inside-the-circle-module-2"/)
  // Manual refresh only: no liveCandleInterval badge injected (we did not pass that prop)
  assert.doesNotMatch(txt, /LIVE FORMING CANDLE/)
})

test("Module2Panel degrades gracefully when 5m feed failed (keeps honesty notes, never crashes)", () => {
  const html = renderToStaticMarkup(
    React.createElement(Module2Panel, {
      defaultExpanded: true,
      initialBars: [],
      initialAsOf: null,
      initialFetchedAt: null,
      initialDataQuality: null,
      initialError: "Twelve Data spot 5m candles unavailable",
      initialOptions: DEFAULT_MODULE2_OPTIONS,
      initialDayKey: null,
    }),
  )
  const txt = plain(html)
  assert.match(txt, /InsideTheCircle Module 2/)
  assert.match(txt, /Twelve Data spot 5m candles unavailable/)
  assert.doesNotMatch(txt, /TWELVE_DATA_API_KEY=/)
})


test("every Module 2 table sits inside an overflow-x auto wrapper so mobile cards never spill", () => {
  const bars = buildPanelBars()
  const html = renderToStaticMarkup(
    React.createElement(Module2Panel, {
      defaultExpanded: true,
      initialBars: bars,
      initialAsOf: nyEpoch("2026-12-21", 12),
      initialFetchedAt: "2026-12-21T17:00:01Z",
      initialDataQuality: { input_rows: bars.length, excluded_incomplete_candles: 0, gap_count: 3 },
      initialError: null,
      initialOptions: { ...DEFAULT_MODULE2_OPTIONS, models: "fvg", fvgEntry: "limit-ce" },
      initialDayKey: "2026-12-21",
    }),
  )
  const tableCount = (html.match(/<table\b/g) ?? []).length
  assert.ok(tableCount >= 3, `expected Module 2 tables, got ${tableCount}`)
  const wrappedCount = (html.match(/<div class="[^"]*\bm2-table-wrap\b[^"]*">\s*<table\b/g) ?? []).length
  assert.equal(wrappedCount, tableCount, "every m2 table must be wrapped in m2-table-wrap (overflow-x: auto)")
  assert.match(html, /<div class="m2-table-wrap">\s*<table class="m2-table m2-pool-table">/)
})

test("Module2Panel Combination Engine renders the full 10.8M space as a lazy first page, with honest connection status", () => {
  const bars = buildPanelBars()
  const html = renderToStaticMarkup(
    React.createElement(Module2Panel, {
      defaultExpanded: true,
      initialBars: bars,
      initialAsOf: nyEpoch("2026-12-21", 12),
      initialFetchedAt: "2026-12-21T17:00:01Z",
      initialDataQuality: { input_rows: bars.length, excluded_incomplete_candles: 0, gap_count: 3 },
      initialError: null,
      initialOptions: { ...DEFAULT_MODULE2_OPTIONS },
      initialDayKey: "2026-12-21",
      initialProvider: "ctrader-db",
    }),
  )
  const txt = plain(html)
  assert.match(txt, /Combination Signal Engine/)
  // Full dependency-aware space, computed dynamically — never the old 40.
  assert.match(txt, /1,872 valid combinations/)
  assert.match(txt, /VALID COMBINATIONS/)
  assert.match(txt, /Stophunt 576 · FVG-MSS 864 · Limit CE 432/) // tile breakdown under the 1,872 total
  assert.match(txt, /EVALUATED \(THIS SESSION\)/)
  assert.match(txt, /curated combinations/)
  assert.match(txt, /historical trade count/)
  assert.match(txt, /no shared base configuration/i)
  // Lazy pagination: exactly one 25-row page renders up front.
  const rowCount = (html.match(/m2-combo-row m2-light-/g) ?? []).length
  assert.equal(rowCount, 25, `expected first lazy page of 25 rows, got ${rowCount}`)
  assert.match(txt, /Page 1 of/)
  assert.match(txt, /1,872 valid combinations in this/)
  // Page-0 rows are Stophunt defaults-first configurations with complete labels.
  assert.match(html, /m2-combo-eval\">#0/)
  assert.match(txt, /Bias D · prior day · MSS · O-cross required · Quiet pools PDH\/PDL/)
  // Connection status names the instrument, timeframe and real provider,
  // and describes the feed honestly as database polling (no tick language).
  assert.match(txt, /XAU\/USD · 5m spot · Provider: cTrader database/)
  assert.match(txt, /Latest completed 5m:/)
  assert.match(txt, /Latest source M1:/)
  assert.match(txt, /not a tick-by-tick socket feed/)
  assert.match(txt, /Data age:/)
  // No Base Configuration panel and no manual setting controls anywhere.
  assert.doesNotMatch(txt, /Base Configuration/)
  assert.doesNotMatch(txt, /Shared Base Configuration/)
  assert.doesNotMatch(html, /id="m2-bias-select"/)
  assert.doesNotMatch(html, /id="m2-models-select"/)
  assert.doesNotMatch(txt, /Branches enabled/)
  assert.doesNotMatch(txt, /Entry trigger \(proxy/)
  // The single global cost assumption is labelled as labelling-only.
  assert.match(txt, /Cost \$\/oz \(all rows, labelling only\)/)
})

test("Module2Panel renders the per-configuration why-no-signal diagnostic button", () => {
  const bars = buildPanelBars()
  const html = renderToStaticMarkup(
    React.createElement(Module2Panel, {
      defaultExpanded: true,
      initialBars: bars,
      initialAsOf: nyEpoch("2026-12-21", 12),
      initialFetchedAt: "2026-12-21T17:00:01Z",
      initialDataQuality: { input_rows: bars.length, excluded_incomplete_candles: 0, gap_count: 3 },
      initialError: null,
      initialOptions: { ...DEFAULT_MODULE2_OPTIONS, models: "fvg", fvgEntry: "limit-ce" },
      initialDayKey: "2026-12-21",
    }),
  )
  const txt = plain(html)
  assert.match(txt, /Why no signal\? \(day-by-day\)/)
})
