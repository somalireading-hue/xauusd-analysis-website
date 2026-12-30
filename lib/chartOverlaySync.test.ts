import assert from "node:assert/strict"
import test from "node:test"
import {
  alignMarkersToBars,
  alignTrendLinesToBars,
  alignZonesToBars,
  computeEmasForBars,
  computeRibbonForBars,
  medianBarStep,
  nearestBarTime,
  resolveDisplayedOverlays,
} from "./chartOverlaySync"
import { emaOf } from "./indicators"
import { resolveLiveChartHistory } from "./liveChart"
import type { LiveCandleHistoryBar, LiveCandlePayload } from "./liveCandleModel"
import { LineStyle } from "lightweight-charts"
import type {
  ChartCandle,
  ChartEMA,
  ChartPriceLine,
  ChartVerticalLine,
  ContourSpec,
  RibbonSpec,
  TrendLineSpec,
  ZoneSpec,
} from "../app/components/CandleChart"
import type { ChartMarker } from "./chartMarkers"

function makeBars(startSec: number, count: number, stepSec = 3600, basePrice = 3600): ChartCandle[] {
  const bars: ChartCandle[] = []
  let price = basePrice
  for (let i = 0; i < count; i++) {
    price += Math.sin(i / 5) * 8
    const open = Number(price.toFixed(2))
    const close = Number((open + Math.cos(i / 3) * 4).toFixed(2))
    const high = Number((Math.max(open, close) + 2.5).toFixed(2))
    const low = Number((Math.min(open, close) - 2.5).toFixed(2))
    bars.push({ time: startSec + i * stepSec, open, high, low, close })
  }
  return bars
}

function providerPayloadFromBars(closedBars: ChartCandle[], nowMs: number): LiveCandlePayload {
  const lastClosed = closedBars[closedBars.length - 1]
  const formingOpenMs = lastClosed.time * 1000 + 3_600_000
  const fetchedAt = new Date(nowMs).toISOString()
  const history: LiveCandleHistoryBar[] = closedBars.map((b) => ({
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    time: new Date(b.time * 1000).toISOString(),
    open: b.open,
    high: b.high,
    low: b.low,
    close: b.close,
    volume: 12,
    status: "closed",
    closed: true,
  }))
  const formingBar: LiveCandleHistoryBar = {
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    time: new Date(formingOpenMs).toISOString(),
    open: lastClosed.close,
    high: lastClosed.close + 9,
    low: lastClosed.close - 7,
    close: lastClosed.close + 5,
    volume: 4,
    status: "forming",
    closed: false,
  }
  history.push(formingBar)
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candle: {
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      time: new Date(formingOpenMs).toISOString(),
      open: formingBar.open,
      high: formingBar.high,
      low: formingBar.low,
      close: formingBar.close,
      volume: formingBar.volume,
      status: "forming",
      closed: false,
      checkedAt: fetchedAt,
    },
    history,
    historyFresh: true,
    error: null,
  }
}

/** Reproduce the user's live 1h situation: fresh provider closed bars + current forming bar, cached scan ~5h older. */
function liveScenario() {
  const nowMs = Date.now()
  const formingOpenSec = Math.floor(nowMs / 3_600_000) * 3600
  // 180 closed provider 1h bars ending 1 hour before the forming bar.
  const firstProviderTime = formingOpenSec - 180 * 3600
  const providerClosed = makeBars(firstProviderTime, 180, 3600, 3580)
  const formingBar: ChartCandle = {
    time: formingOpenSec,
    open: providerClosed[providerClosed.length - 1].close,
    high: providerClosed[providerClosed.length - 1].close + 6,
    low: providerClosed[providerClosed.length - 1].close - 5,
    close: providerClosed[providerClosed.length - 1].close + 2,
  }
  // Cached scan candles ended 5 closed bars earlier.
  const lastCachedClosed = firstProviderTime + 5 * 3600
  const cachedCandles = makeBars(lastCachedClosed - 109 * 3600, 110, 3600, 3572)
  const payload = providerPayloadFromBars(providerClosed, nowMs)
  const history = resolveLiveChartHistory(cachedCandles, payload, "1h", nowMs)
  return { history, providerClosed, formingBar, cachedCandles, lastCachedClosed }
}

test("cached scan overlays are NOT hidden in provider mode", () => {
  const { history, formingBar, lastCachedClosed } = liveScenario()
  assert.equal(history.mode, "provider")

  const markers: ChartMarker[] = [
    { time: lastCachedClosed - 3600, position: "belowBar", shape: "circle", color: "#c4b5fd", text: "×" },
    { time: lastCachedClosed - 7200, position: "aboveBar", shape: "circle", color: "#ffffff", text: "×" },
    { time: lastCachedClosed - 3 * 3600, position: "aboveBar", shape: "circle", color: "#ff2a6d", text: "SWEPT" },
  ]
  const lines: ChartPriceLine[] = [
    { price: 3644, color: "#eab308", title: "PDH", lineStyle: LineStyle.Dashed },
    { price: 3628.5, color: "#38bdf8", title: "PDL", lineStyle: LineStyle.Dashed },
    { price: 3652, color: "#d9d0ff", title: "BOS", lineStyle: LineStyle.Dashed },
  ]
  const zones: ZoneSpec[] = [
    { from: lastCachedClosed - 5 * 3600, top: 3642, bottom: 3638, color: "rgba(167, 139, 250, 0.38)", layers: 3 },
  ]
  const contours: ContourSpec[] = [
    { top: 3568.18 + 5, bottom: 3568.18 - 5, color: "#14b8a6", strength: 2 },
  ]

  const resolved = resolveDisplayedOverlays(
    { markers, lines, zones, contours },
    history.candles,
    formingBar.time,
    true,
  )

  assert.equal(resolved.markers.length, 3)
  assert.equal(resolved.lines.length, 3)
  assert.ok(resolved.lines.every((line) => line.axisLabelVisible === false), "cached axis tags must not overprint")
  assert.deepEqual(resolved.lines.map((line) => line.price), [3644, 3628.5, 3652])
  assert.equal(resolved.zones.length, 1)
  assert.equal(resolved.contours.length, 1)
})

test("cached level labels move to a readout without changing PO3 or Module 2 lines", () => {
  const closed = makeBars(1_700_000_000, 30)
  const lines: ChartPriceLine[] = [
    { price: 3600, title: "BOS", axisLabelVisible: true },
    { price: 3545, title: "CHoCH" },
  ]
  const cached = resolveDisplayedOverlays({ lines }, closed, null, true)
  assert.deepEqual(cached.lines.map((line) => line.axisLabelVisible), [false, false])
  assert.deepEqual(cached.lines.map((line) => line.title), ["BOS", "CHoCH"])

  const nonCached = resolveDisplayedOverlays({ lines }, closed, null, false)
  assert.deepEqual(nonCached.lines, lines)
  assert.equal(nonCached.lines[0].axisLabelVisible, true)
  assert.equal(nonCached.lines[1].axisLabelVisible, undefined)
})

test("markers align to exact drawn closed bar times and never to missing or forming timestamps", () => {
  const closed = makeBars(1_700_000_000, 60, 3600, 3600)
  const formingTime = closed[closed.length - 1].time + 3600
  const exactBarTime = closed[20].time
  const offGridTime = closed[30].time + 125 // scan row seconds/minutes slightly off bar open
  const cachedFutureTime = closed[closed.length - 1].time + 1800 // cached row slightly ahead of provider closed edge
  const ancientTime = closed[0].time - 50 * 3600 // outside drawn window -> omit, don't pile on first bar
  const markers: ChartMarker[] = [
    { time: exactBarTime, position: "belowBar", shape: "circle", color: "#fff", text: "×" },
    { time: offGridTime, position: "aboveBar", shape: "circle", color: "#fff", text: "×" },
    { time: cachedFutureTime, position: "belowBar", shape: "arrowUp", color: "#22d3ee", text: "Bull" },
    { time: ancientTime, position: "belowBar", shape: "circle", color: "#fff", text: "×" },
    { time: formingTime, position: "aboveBar", shape: "circle", color: "#ef4444", text: "R" },
  ]

  const aligned = alignMarkersToBars(markers, closed)
  const closedTimes = new Set(closed.map((b) => b.time))
  assert.ok(aligned.length >= 4)
  for (const m of aligned) {
    assert.ok(closedTimes.has(m.time), `marker time ${m.time} must exist on the main candlestick series`)
    assert.notEqual(m.time, formingTime)
  }
  assert.ok(aligned.some((m) => m.time === exactBarTime), "exact bar timestamp is preserved")

  // Never overlaps forming bar even when marker sat on forming timestamp.
  assert.ok(aligned.every((m) => m.time < formingTime || closedTimes.has(m.time)))
})

test("markers land on closed bars even when cached bars are missing from provider history (gaps)", () => {
  // Provider skips a 4-hour outage window.
  const partA = makeBars(1_700_000_000, 20, 3600, 3600)
  const partB = makeBars(partA[partA.length - 1].time + 5 * 3600, 40, 3600, 3630)
  const closed = [...partA, ...partB]
  const gapMarkerTime = partA[partA.length - 1].time + 2 * 3600 // inside missing 4h outage
  const aligned = alignMarkersToBars(
    [{ time: gapMarkerTime, position: "belowBar", shape: "circle", color: "#fff", text: "×" }],
    closed,
  )
  assert.equal(aligned.length, 1)
  assert.ok(closed.some((b) => b.time === aligned[0].time))
})

test("zones snap in-window bounds to drawn bars while keeping pre-window origins and open right edges", () => {
  const closed = makeBars(1_700_000_000, 50, 3600, 3600)
  const times = new Set(closed.map((b) => b.time))
  const firstTime = closed[0].time
  const lastTime = closed[closed.length - 1].time
  const zones: ZoneSpec[] = [
    { from: firstTime - 40 * 3600, top: 3630, bottom: 3625, color: "rgba(1,2,3,0.4)", layers: 3 },
    { from: closed[10].time + 700, to: closed[30].time + 400, top: 3615, bottom: 3610, color: "rgba(1,2,3,0.4)" },
    { from: closed[20].time, top: 3640, bottom: 3635, color: "rgba(1,2,3,0.4)", layers: 3 },
  ]
  const aligned = alignZonesToBars(zones, closed)
  // Pre-window origin keeps original `from` so drawing code starts it at canvas left edge (x1 = 0).
  assert.equal(aligned[0].from, firstTime - 40 * 3600)
  assert.equal(aligned[0].to, undefined)
  // Off-grid in-window bounds snap to exact bar times.
  assert.ok(times.has(aligned[1].from!))
  assert.ok(times.has(aligned[1].to!))
  assert.notEqual(aligned[1].from, closed[10].time + 700)
  // Exact from and open to stay unchanged.
  assert.equal(aligned[2].from, closed[20].time)
  assert.equal(aligned[2].to, undefined)
  assert.ok(lastTime >= closed[0].time)
})

test("trend lines snap endpoints to time scale points (including forming bar when drawn)", () => {
  const closed = makeBars(1_700_000_000, 40, 3600, 3600)
  const formingTime = closed[closed.length - 1].time + 3600
  const pointSet = new Set([...closed.map((b) => b.time), formingTime])
  const lines: TrendLineSpec[] = [
    {
      fromTime: closed[5].time - 900,
      fromPrice: 3650,
      toTime: closed[closed.length - 1].time + 600, // cached lastTime, off grid relative to provider
      toPrice: 3665,
    },
  ]
  const aligned = alignTrendLinesToBars(lines, closed, formingTime)
  assert.equal(aligned.length, 1)
  assert.ok(pointSet.has(aligned[0].fromTime))
  assert.ok(pointSet.has(aligned[0].toTime))
  assert.equal(aligned[0].fromPrice, 3650)
  assert.equal(aligned[0].toPrice, 3665)
})

test("EMA20 / EMA50 and ribbon recompute on drawn provider closed bars, not stale cached end or forming bar", () => {
  const { history, formingBar, lastCachedClosed } = liveScenario()
  assert.equal(history.mode, "provider")
  const cleanBars = history.candles
  const lastDrawnClosedTime = cleanBars[cleanBars.length - 1].time
  assert.ok(lastDrawnClosedTime > lastCachedClosed, "provider closed bars are fresher than cached candles")
  assert.notEqual(lastDrawnClosedTime, formingBar.time, "forming bar must not be in closed series")

  const ema20Input = emaOf(cleanBars.slice(0, -5), 20) // simulates stale EMAs stopping before live edge
  const ema50Input = emaOf(cleanBars.slice(0, -5), 50)
  const emas: ChartEMA[] = [
    { color: "#22d3ee", data: ema20Input, width: 1.6, period: 20 },
    { color: "#a78bfa", data: ema50Input, width: 1.6, period: 50 },
  ]
  const ribbon: RibbonSpec = {
    top: ema20Input,
    bottom: ema50Input,
    topColor: "rgba(34, 211, 238, 0.34)",
    bottomColor: "rgba(99, 102, 241, 0.30)",
    topPeriod: 20,
    bottomPeriod: 50,
  }

  const outEmas = computeEmasForBars(emas, cleanBars)
  assert.equal(outEmas.length, 2)
  assert.deepEqual(outEmas[0].data, emaOf(cleanBars, 20))
  assert.deepEqual(outEmas[1].data, emaOf(cleanBars, 50))
  assert.equal(outEmas[0].data[outEmas[0].data.length - 1].time, lastDrawnClosedTime)
  assert.equal(outEmas[1].data[outEmas[1].data.length - 1].time, lastDrawnClosedTime)

  const outRibbon = computeRibbonForBars(ribbon, cleanBars)!
  assert.ok(outRibbon)
  assert.deepEqual(outRibbon.top, emaOf(cleanBars, 20))
  assert.deepEqual(outRibbon.bottom, emaOf(cleanBars, 50))
  assert.equal(outRibbon.top.length, outRibbon.bottom.length)
  const barTimesSet = new Set(cleanBars.map((b) => b.time))
  assert.ok(outRibbon.top.every((p) => barTimesSet.has(p.time)))

  // EMAs only contain closed bar timestamps, never the forming bar's timestamp.
  assert.ok(outEmas[0].data.every((p) => p.time !== formingBar.time))
})

test("EMAs without period pass through unchanged and cachedOverlays=false never alters PO3/Module2 inputs", () => {
  const closed = makeBars(1_700_000_000, 30)
  const preset: ChartEMA = { color: "#fff", data: [{ time: 1, value: 100 }], width: 1 }
  assert.deepEqual(computeEmasForBars([preset], closed), [preset])
  const presetRibbon: RibbonSpec = { top: [{ time: 1, value: 2 }], bottom: [{ time: 1, value: 1 }] }
  assert.equal(computeRibbonForBars(presetRibbon, closed), presetRibbon)

  const markers: ChartMarker[] = [{ time: 12345, position: "inBar", shape: "square", color: "#fff", text: "O" }]
  const trendLines: TrendLineSpec[] = [{ fromTime: 100, fromPrice: 1, toTime: 200, toPrice: 2 }]
  const verticalLines: ChartVerticalLine[] = [{ time: 999, title: "00:00" }]
  const resolved = resolveDisplayedOverlays(
    { markers, trendLines, verticalLines, emas: [preset], ribbon: presetRibbon },
    closed,
    closed[closed.length - 1].time + 3600,
    false,
  )
  assert.equal(resolved.markers[0].time, 12345)
  assert.equal(resolved.trendLines[0].fromTime, 100)
  assert.equal(resolved.verticalLines[0].time, 999)
  assert.deepEqual(resolved.emas, [preset])
  assert.equal(resolved.ribbon, presetRibbon)
})

test("nearestBarTime and medianBarStep handle binary-search boundaries and weekend-sized gaps", () => {
  const times = [10, 20, 30]
  assert.equal(nearestBarTime(times, -5), 10)
  assert.equal(nearestBarTime(times, 999), 30)
  assert.equal(nearestBarTime(times, 15), 10)
  assert.equal(nearestBarTime(times, 16), 20)

  // 24 weekday hourly bars separated by one 56-hour weekend gap: median spacing is still 1h.
  const weekdayA = makeBars(1_700_000_000, 12, 3600).map((b) => b.time)
  const weekdayB = weekdayA.map((t) => t + 56 * 3600)
  const stepTimes = [...weekdayA, ...weekdayB]
  assert.equal(medianBarStep(stepTimes), 3600)
})
