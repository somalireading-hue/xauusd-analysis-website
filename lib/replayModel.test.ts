import assert from "node:assert/strict"
import test from "node:test"

import {
  PHASE_INTRO_END,
  PHASE_REVEAL_END,
  analyzeBestExit,
  analyzeWorstExit,
  buildReplayWindow,
  computeTradeMath,
  formatHoldDuration,
  formatPct,
  formatUsd,
  finalTradeMath,
  intervalMsOf,
  phaseAt,
  phaseProgress,
  priceRange,
  replayIntervalOf,
  revealedBars,
  seriesCoversWindow,
  seriesRangeLabel,
  type ReplayBar,
} from "./replayModel"

const HOUR = 3_600_000
const T0 = Date.parse("2026-12-22T00:00:00Z")

function series(count: number, startMs = T0, stepMs = HOUR, from = 3600): ReplayBar[] {
  return Array.from({ length: count }, (_, i) => ({
    t: startMs + i * stepMs,
    o: from + i,
    h: from + i + 1.5,
    l: from + i - 1.5,
    c: from + i + 0.5,
  }))
}

test("window keeps 12 lead bars before entry and stops at exit", () => {
  const bars = series(60)
  const win = buildReplayWindow(bars, {
    entryMs: T0 + 30 * HOUR,
    exitMs: T0 + 36 * HOUR,
    intervalMs: HOUR,
  })
  assert.equal(win.bars.length, 12 + 7)
  assert.equal(win.bars[0].t, T0 + 18 * HOUR)
  assert.equal(win.entryIndex, 12)
  assert.equal(win.exitIndex, 18)
  assert.equal(win.contiguous, true)
  assert.deepEqual(win.gaps, [])
})

test("open trades end on the latest bar instead of a missing exit", () => {
  const bars = series(40)
  const win = buildReplayWindow(bars, { entryMs: T0 + 20 * HOUR, exitMs: null, intervalMs: HOUR })
  assert.equal(win.bars[win.bars.length - 1].t, T0 + 39 * HOUR)
  assert.equal(win.exitIndex, win.bars.length - 1)
})

test("missing bars are skipped and reported, never interpolated", () => {
  const bars = [...series(20), ...series(10, T0 + 26 * HOUR, HOUR, 3700)]
  const win = buildReplayWindow(bars, { entryMs: T0 + 5 * HOUR, exitMs: T0 + 30 * HOUR, intervalMs: HOUR })
  assert.equal(win.contiguous, false)
  assert.equal(win.gaps.length, 1)
  assert.equal(win.gaps[0].missingBars, 6)
  // No fabricated candles: the gap is visible as a timestamp jump.
  assert.equal(win.bars.some((bar) => bar.t === T0 + 21 * HOUR), false)
})

test("duplicate and invalid bars are dropped", () => {
  const bars = [...series(5), ...series(5), { t: T0 + 6 * HOUR, o: 0, h: 0, l: 0, c: 0 }]
  const win = buildReplayWindow(bars, { entryMs: T0 + 2 * HOUR, exitMs: T0 + 4 * HOUR, intervalMs: HOUR })
  assert.equal(win.bars.length, 5)
})

test("empty series is reported instead of throwing", () => {
  const win = buildReplayWindow([], { entryMs: T0, exitMs: null, intervalMs: HOUR })
  assert.equal(win.bars.length, 0)
  assert.equal(win.entryIndex, null)
})

test("long math: pnl, pct and multiple", () => {
  const math = computeTradeMath({
    direction: "bullish",
    entryPrice: 3600,
    markPrice: 3640,
    quantity: 2.5,
    stakeUsd: 100,
    riskPerUnit: 40,
  })
  assert.ok(math)
  assert.equal(math.pnl, 100) // 40 * 2.5
  assert.equal(math.pct, 100)
  assert.equal(math.multiple, 2)
  assert.equal(math.rMultiple, 1)
})

test("short math profits when price falls", () => {
  const math = computeTradeMath({
    direction: "bearish",
    entryPrice: 3648.07,
    markPrice: 3602,
    quantity: 2.32,
    stakeUsd: 100,
  })
  assert.ok(math)
  assert.ok(Math.abs(math.pnl - 106.9) < 0.05)
  assert.ok(math.multiple > 2)
  assert.equal(math.rMultiple, null)
})

test("bad inputs return null rather than NaN on screen", () => {
  assert.equal(computeTradeMath({ direction: "bullish", entryPrice: NaN, markPrice: 1, quantity: 1, stakeUsd: 1 }), null)
  assert.equal(computeTradeMath({ direction: "bullish", entryPrice: 1, markPrice: 1, quantity: 0, stakeUsd: 1 }), null)
  assert.equal(computeTradeMath({ direction: "bullish", entryPrice: 1, markPrice: 1, quantity: 1, stakeUsd: 0 }), null)
})

test("hold duration formatting", () => {
  assert.equal(formatHoldDuration(36 * HOUR), "1d 12h")
  assert.equal(formatHoldDuration(3 * HOUR + 5 * 60_000), "3h 05m")
  assert.equal(formatHoldDuration(12 * 60_000), "12m")
  assert.equal(formatHoldDuration(-5), "0m")
})

test("money and percent formatting use the desk's sign conventions", () => {
  assert.equal(formatUsd(107.01, { sign: true }), "+$107.01")
  assert.equal(formatUsd(-101.9), "−$101.90")
  assert.equal(formatPct(2.4, { sign: true }), "+2.40%")
  assert.equal(formatPct(-1.03), "−1.03%")
  assert.equal(formatUsd(Number.NaN), "—")
})

test("phases split at 0.18 and 0.85", () => {
  assert.equal(phaseAt(0), "intro")
  assert.equal(phaseAt(PHASE_INTRO_END - 0.001), "intro")
  assert.equal(phaseAt(PHASE_INTRO_END), "reveal")
  assert.equal(phaseAt(PHASE_REVEAL_END - 0.001), "reveal")
  assert.equal(phaseAt(PHASE_REVEAL_END), "outro")
  assert.equal(phaseAt(1), "outro")
  assert.equal(phaseProgress(PHASE_INTRO_END), 0)
  assert.ok(Math.abs(phaseProgress(1) - 1) < 1e-9)
})

test("revealed bar count is monotonic and lands on totals", () => {
  assert.equal(revealedBars(0, 20), 0)
  assert.equal(revealedBars(PHASE_INTRO_END, 20), 0)
  assert.equal(revealedBars(1, 20), 20)
  let previous = -1
  for (let p = 0; p <= 1; p += 0.05) {
    const count = revealedBars(p, 20)
    assert.ok(count >= previous, "reveal must never go backwards")
    previous = count
  }
})

test("price range pads the axis and survives a flat market", () => {
  const bars = series(5)
  const range = priceRange(bars, [3600, 3700])
  assert.ok(range.min < 3599)
  assert.ok(range.max > 3701)
  const flat = priceRange([{ t: 1, o: 10, h: 10, l: 10, c: 10 }])
  assert.ok(flat.max > flat.min)
})

test("interval map covers the desk's timeframes", () => {
  assert.equal(intervalMsOf("1m"), 60_000)
  assert.equal(intervalMsOf("1h"), HOUR)
  assert.equal(intervalMsOf("4h"), 4 * HOUR)
  assert.equal(intervalMsOf("nonsense"), HOUR)
})

test("the closing card uses the journal's own pnl, not a fee-free recompute", () => {
  // Paper row: 3606.72 -> 3618.28 would be +$44.16 fee-free; the journal says 44.19.
  const math = finalTradeMath({
    direction: "bullish",
    entryPrice: 3606.72,
    exitPrice: 3618.28,
    markPrice: null,
    quantity: 3.82,
    stakeUsd: 99,
    pnl: 44.19,
    pnlR: 0.46,
  })
  assert.ok(math)
  assert.equal(math.pnl, 44.19)
  assert.equal(math.rMultiple, 0.46)
  assert.ok(Math.abs(math.pct - 44.6363) < 0.001)
  assert.equal(math.markPrice, 3618.28)
})

test("a stored pnl with no exit price still marks the exit level", () => {
  const math = finalTradeMath({
    direction: "bullish",
    entryPrice: 3600,
    exitPrice: null,
    markPrice: null,
    quantity: 2,
    stakeUsd: 100,
    pnl: 40,
    pnlR: 1.2,
  })
  assert.ok(math)
  assert.equal(math.pnl, 40)
  assert.equal(math.markPrice, 3620)
  assert.equal(math.multiple, 1.4)
})

test("a short backs its exit price out of the pnl with the right sign", () => {
  const math = finalTradeMath({
    direction: "bearish",
    entryPrice: 3600,
    exitPrice: null,
    markPrice: null,
    quantity: 2,
    stakeUsd: 100,
    pnl: -60,
    pnlR: null,
  })
  assert.ok(math)
  assert.equal(math.markPrice, 3630)
  assert.equal(math.pnl, -60)
})

test("an open replay settles on the exit price, never on the entry", () => {
  // Regression: passing entryPrice as the mark made every closed trade read $0.00.
  const math = finalTradeMath({
    direction: "bullish",
    entryPrice: 3606.72,
    exitPrice: 3664.45,
    markPrice: 3660,
    quantity: 3.82,
    stakeUsd: 99,
    pnl: null,
    pnlR: null,
  })
  assert.ok(math)
  assert.ok(math.pnl > 200, `expected a real profit, got ${math.pnl}`)
  assert.equal(math.markPrice, 3664.45)
})

test("closing math refuses rows that cannot be priced", () => {
  assert.equal(
    finalTradeMath({
      direction: "bullish",
      entryPrice: null,
      exitPrice: 3600,
      markPrice: null,
      quantity: 1,
      stakeUsd: 100,
      pnl: 10,
      pnlR: 1,
    }),
    null,
  )
  assert.equal(
    finalTradeMath({
      direction: "bullish",
      entryPrice: 3600,
      exitPrice: 3610,
      markPrice: null,
      quantity: 0,
      stakeUsd: 100,
      pnl: 10,
      pnlR: 1,
    }),
    null,
  )
})

test("only 1H and 4H can be replayed; anything else is refused", () => {
  assert.equal(replayIntervalOf(null), "1h")
  assert.equal(replayIntervalOf(""), "1h")
  assert.equal(replayIntervalOf("1H"), "1h")
  assert.equal(replayIntervalOf("4h"), "4h")
  assert.equal(replayIntervalOf("4H"), "4h")
  assert.equal(replayIntervalOf("5m"), null)
  assert.equal(replayIntervalOf("1d"), null)
})

test("best exit for a short uses the lowest low inside the resolved trade only", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 110, l: 50, c: 100 }, // context is outside the trade
    { t: T0 + HOUR, o: 100, h: 101, l: 99, c: 100 },
    { t: T0 + 2 * HOUR, o: 100, h: 102, l: 90, c: 95 },
    { t: T0 + 3 * HOUR, o: 95, h: 96, l: 80, c: 90 }, // coarse exit wick is excluded
    { t: T0 + 4 * HOUR, o: 90, h: 91, l: 70, c: 80 }, // after exit is excluded
  ]
  const result = analyzeBestExit({
    bars, entryIndex: 1, exitIndex: 3, entryPrice: 100, direction: "bearish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, entryTimeMs: bars[1].t, resolution: "1h",
  })
  assert.equal(result.exitBarExcluded, true)
  assert.equal(result.searched, true)
  assert.equal(result.neverInProfit, false)
  assert.equal(result.bestExit?.barIndex, 2)
  assert.equal(result.bestExit?.price, 90)
  assert.equal(result.bestExit?.pnl, 20)
  assert.equal(result.bestExit?.r, 1)
  assert.equal(result.bestExit?.afterEntryMs, HOUR)
  assert.equal(result.bestExit?.time, new Date(bars[2].t).toISOString())
})

test("best exit for a long uses the highest high and lower-timeframe exit bars are eligible", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 101, l: 99, c: 100 },
    { t: T0 + 300_000, o: 100, h: 105, l: 99, c: 104 },
    { t: T0 + 600_000, o: 104, h: 110, l: 103, c: 106 },
    { t: T0 + 900_000, o: 106, h: 999, l: 105, c: 106 },
  ]
  const result = analyzeBestExit({
    bars, entryIndex: 0, exitIndex: 2, entryPrice: 100, direction: "bullish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, entryTimeMs: bars[0].t, resolution: "5m",
  })
  assert.equal(result.exitBarExcluded, false)
  assert.equal(result.searched, true)
  assert.equal(result.bestExit?.barIndex, 2)
  assert.equal(result.bestExit?.price, 110)
  assert.equal(result.bestExit?.pnl, 20)
})

test("best exit reports Never in profit when no extreme is strictly favourable", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 100, l: 100, c: 100 },
    { t: T0 + HOUR, o: 100, h: 101, l: 100, c: 101 },
  ]
  const short = analyzeBestExit({
    bars, entryIndex: 0, exitIndex: 1, entryPrice: 100, direction: "bearish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, resolution: "1h",
  })
  assert.equal(short.bestExit, null)
  assert.equal(short.searched, true)
  assert.equal(short.neverInProfit, true)
  const long = analyzeBestExit({
    bars: bars.map((bar) => ({ ...bar, h: 100, l: 99 })), entryIndex: 0, exitIndex: 1,
    entryPrice: 100, direction: "bullish", quantity: 2, stakeUsd: 100, riskPerUnit: 10,
    resolution: "1h",
  })
  assert.equal(long.bestExit, null)
  assert.equal(long.searched, true)
  assert.equal(long.neverInProfit, true)
})

test("a coarse one-bar loss cannot borrow the exit bar extreme", () => {
  const result = analyzeBestExit({
    bars: [{ t: T0, o: 100, h: 110, l: 90, c: 95 }], entryIndex: 0, exitIndex: 0,
    entryPrice: 100, direction: "bearish", quantity: 2, stakeUsd: 100, riskPerUnit: 10,
    resolution: "1h",
  })
  assert.equal(result.bestExit, null)
  assert.equal(result.searched, false)
  assert.equal(result.neverInProfit, false)
  assert.equal(result.exitBarExcluded, true)
})

test("an invalid eligible bar cannot turn an incomplete search into Never in profit", () => {
  const result = analyzeBestExit({
    bars: [
      { t: T0, o: 100, h: Number.NaN, l: 99, c: 100 },
      { t: T0 + HOUR, o: 100, h: 101, l: 100, c: 101 },
    ],
    entryIndex: 0, exitIndex: 1, entryPrice: 100, direction: "bullish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, resolution: "1h",
  })
  assert.equal(result.bestExit, null)
  assert.equal(result.searched, false)
  assert.equal(result.neverInProfit, false)
})

test("recorded boundaries must match exact bars so an off-grid trade cannot use a whole candle", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 101, l: 99, c: 100 },
    { t: T0 + HOUR, o: 100, h: 105, l: 90, c: 95 },
    { t: T0 + 2 * HOUR, o: 95, h: 96, l: 94, c: 95 },
  ]
  const offGridEntry = analyzeBestExit({
    bars, entryIndex: 1, exitIndex: 2, entryPrice: 100, direction: "bearish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10,
    entryTimeMs: T0 + 30 * 60_000, exitTimeMs: bars[2].t, resolution: "5m",
  })
  assert.equal(offGridEntry.searched, false)
  assert.equal(offGridEntry.bestExit, null)
  assert.equal(offGridEntry.neverInProfit, false)

  const offGridExit = analyzeBestExit({
    bars, entryIndex: 0, exitIndex: 1, entryPrice: 100, direction: "bearish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10,
    entryTimeMs: bars[0].t, exitTimeMs: T0 + 90 * 60_000, resolution: "5m",
  })
  assert.equal(offGridExit.searched, false)
  assert.equal(offGridExit.bestExit, null)
  assert.equal(offGridExit.neverInProfit, false)
})

test("invalid execution risk cannot produce a best-exit result", () => {
  const result = analyzeBestExit({
    bars: [
      { t: T0, o: 100, h: 101, l: 99, c: 100 },
      { t: T0 + HOUR, o: 100, h: 105, l: 90, c: 95 },
    ],
    entryIndex: 0, exitIndex: 1, entryPrice: 100, direction: "bearish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 0, resolution: "1h",
  })
  assert.equal(result.searched, false)
  assert.equal(result.bestExit, null)
  assert.equal(result.neverInProfit, false)
})

test("worst exit for a short uses the highest high inside the trade only, winners included", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 150, l: 99, c: 100 }, // context is outside the trade
    { t: T0 + HOUR, o: 100, h: 101, l: 99, c: 100 },
    { t: T0 + 2 * HOUR, o: 100, h: 110, l: 90, c: 95 },
    { t: T0 + 3 * HOUR, o: 95, h: 999, l: 80, c: 90 }, // coarse exit wick is excluded
    { t: T0 + 4 * HOUR, o: 90, h: 120, l: 70, c: 80 }, // after exit is excluded
  ]
  const result = analyzeWorstExit({
    bars, entryIndex: 1, exitIndex: 3, entryPrice: 100, direction: "bearish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, entryTimeMs: bars[1].t, resolution: "1h",
  })
  assert.equal(result.exitBarExcluded, true)
  assert.equal(result.searched, true)
  assert.equal(result.neverInLoss, false)
  assert.equal(result.worstExit?.barIndex, 2)
  assert.equal(result.worstExit?.price, 110)
  assert.equal(result.worstExit?.pnl, -20)
  assert.equal(result.worstExit?.r, -1)
  assert.equal(result.worstExit?.afterEntryMs, HOUR)
  assert.equal(result.worstExit?.time, new Date(bars[2].t).toISOString())
})

test("worst exit for a long uses the lowest low and reports Never in loss when never underwater", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 101, l: 100, c: 101 },
    { t: T0 + 300_000, o: 101, h: 105, l: 95, c: 104 },
    { t: T0 + 600_000, o: 104, h: 110, l: 103, c: 106 },
  ]
  const result = analyzeWorstExit({
    bars, entryIndex: 0, exitIndex: 2, entryPrice: 100, direction: "bullish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, entryTimeMs: bars[0].t, resolution: "5m",
  })
  assert.equal(result.exitBarExcluded, false)
  assert.equal(result.searched, true)
  assert.equal(result.worstExit?.barIndex, 1)
  assert.equal(result.worstExit?.price, 95)
  assert.equal(result.worstExit?.pnl, -10)

  const never = analyzeWorstExit({
    bars: bars.map((bar) => ({ ...bar, l: 100 })),
    entryIndex: 0, exitIndex: 2, entryPrice: 100, direction: "bullish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, resolution: "1h",
  })
  assert.equal(never.worstExit, null)
  assert.equal(never.searched, true)
  assert.equal(never.neverInLoss, true)
})

test("worst exit cannot borrow a coarse exit bar nor survive an invalid eligible bar", () => {
  const oneBar = analyzeWorstExit({
    bars: [{ t: T0, o: 100, h: 110, l: 90, c: 95 }], entryIndex: 0, exitIndex: 0,
    entryPrice: 100, direction: "bearish", quantity: 2, stakeUsd: 100, riskPerUnit: 10,
    resolution: "1h",
  })
  assert.equal(oneBar.worstExit, null)
  assert.equal(oneBar.searched, false)
  assert.equal(oneBar.neverInLoss, false)

  const invalid = analyzeWorstExit({
    bars: [
      { t: T0, o: 100, h: 101, l: Number.NaN, c: 100 },
      { t: T0 + HOUR, o: 100, h: 105, l: 90, c: 95 },
    ],
    entryIndex: 0, exitIndex: 1, entryPrice: 100, direction: "bullish",
    quantity: 2, stakeUsd: 100, riskPerUnit: 10, resolution: "1h",
  })
  assert.equal(invalid.worstExit, null)
  assert.equal(invalid.searched, false)
  assert.equal(invalid.neverInLoss, false)
})

test("native spot replay identity is canonical and cannot select futures fallback", async () => {
  const { isNativeSpotReplay } = await import("./replayModel.ts")
  assert.equal(isNativeSpotReplay("XAU/USD"), true)
  assert.equal(isNativeSpotReplay(" XAU/USD "), true)
  assert.equal(isNativeSpotReplay("GC=F"), false)
  assert.equal(isNativeSpotReplay("xau/usd"), false)
  assert.equal(isNativeSpotReplay(null), false)
})


test("seriesCoversWindow requires the entry bar inside the series", () => {
  const bars = series(60) // hourly from T0
  const step = HOUR
  assert.equal(seriesCoversWindow(bars, T0 + 30 * HOUR, T0 + 36 * HOUR, step), true)
  // Entry before the series starts (the aged-out M1 cache case): no coverage.
  assert.equal(seriesCoversWindow(bars, T0 - HOUR, T0 + 2 * HOUR, step), false)
  // Entry after the series ends: no coverage.
  assert.equal(seriesCoversWindow(bars, T0 + 90 * HOUR, null, step), false)
})

test("seriesCoversWindow requires the exit bar for closed trades, not for open ones", () => {
  const bars = series(60)
  assert.equal(seriesCoversWindow(bars, T0 + 30 * HOUR, T0 + 36 * HOUR, HOUR), true)
  assert.equal(seriesCoversWindow(bars, T0 + 30 * HOUR, T0 + 90 * HOUR, HOUR), false)
  assert.equal(seriesCoversWindow(bars, T0 + 30 * HOUR, null, HOUR), true)
})

test("seriesCoversWindow accepts sub-resolution bars containing the entry instant", () => {
  const bars = series(600, T0, 60_000) // 1m bars for 10 hours
  assert.equal(seriesCoversWindow(bars, T0 + 30 * 60_000, T0 + 90 * 60_000, 60_000), true)
  assert.equal(seriesCoversWindow(bars, T0 - 60_000, null, 60_000), false)
  assert.equal(seriesCoversWindow([], T0, null, 60_000), false)
  assert.equal(seriesCoversWindow(bars, null, null, 60_000), true)
})

test("seriesRangeLabel renders an honest UTC range", () => {
  assert.equal(seriesRangeLabel([]), "no bars")
  const label = seriesRangeLabel(series(3))
  assert.match(label, /2026-12-22 00:00 → 2026-12-22 02:00 UTC \(3 bars\)/)
})
