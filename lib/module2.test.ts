import test from "node:test"
import assert from "node:assert/strict"

import {
  addDaysDate,
  analyzeModule2Day,
  analyzePreparedDay,
  backtestModule2,
  diagnoseModule2History,
  formatClockBorama,
  formatClockNy,
  isValidDateKey,
  listModule2Days,
  module2OptionsToSearchParams,
  nyEpoch,
  nyWallParts,
  parseModule2Params,
  priorWeekdayDate,
  resolveModule2Options,
  tradeNetR,
  type M2Bar,
  type Module2Options,
} from "./module2.ts"

const DAY = "2026-12-21" // Monday (EST, UTC-5)
const PREV_DAY = "2026-12-18" // Friday
const PREV_CIVIL = addDaysDate(DAY, -1) // Sunday Dec 20 (Asian 19:00 starts on Sunday!)
const ASIAN_START = nyEpoch(PREV_CIVIL, 19, 0) // Sun 19:00 EST = Mon 2026-12-21 00:00 UTC
const MID = nyEpoch(DAY, 0, 0) // Mon 00:00 EST = Mon 05:00 UTC
const EXIT = nyEpoch(DAY, 12, 0) // Mon 12:00 EST = Mon 17:00 UTC

function put(map: Map<number, M2Bar>, t: number, o: number, h: number, l: number, c: number) {
  map.set(t, { time: t, open: o, high: h, low: l, close: c })
}

/**
 * Mon–Fri daily candle 00:00–17:00 NY (204 five-minute bars, like Friday close):
 * [00:00, 17:00) ends two hours BEFORE Asian 19:00 starts, so it never overlaps
 * Asian hours. Bar 0 sets open; slot 144 (12:00) sets high; slot 145 (12:05) sets
 * low; last bar (16:55) sets close.
 */
function putDaily174(
  map: Map<number, M2Bar>,
  dateStr: string,
  spec: { open: number; close: number; high: number; low: number },
) {
  const start = nyEpoch(dateStr, 0, 0)
  const mid = (spec.high + spec.low) / 2
  for (let k = 0; k < 204; k++) put(map, start + k * 300, mid, mid, mid, mid)
  const o = spec.open
  put(map, start, o, o, o, o) // open of day = spec.open (exact day open)
  put(map, start + 144 * 300, mid, spec.high, mid, mid) // high of day = spec.high
  put(map, start + 145 * 300, mid, mid, spec.low, mid) // low of day = spec.low
  put(map, start + 203 * 300, spec.close, spec.close, spec.close, spec.close) // last close (16:55) = spec.close
}

interface ScenarioOpts {
  priorOpen?: number
  priorClose?: number
  pdh?: number
  pdl?: number
  asianHigh?: number
  asianLow?: number
}

/**
 * Background Mon–Fri 00:00–17:00 NY days so prior daily = Friday 00:00–24:00 NY
 * window (all 204 bars inside 00–17h satisfy >=60 min bars), prior Mon–Sun week
 * H/L = (pdh, pdl), ADR(5) = pdh - pdl. Asian 19:00–00:00 NY sits inside [aL, aH].
 */
function baseScenario(over: ScenarioOpts = {}): Map<number, M2Bar> {
  const map = new Map<number, M2Bar>()
  const pdh = over.pdh ?? 3679.72
  const pdl = over.pdl ?? 3628.54
  for (const d of [
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11",
    "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17",
  ]) {
    putDaily174(map, d, { open: 3650, close: 3654, high: pdh, low: pdl })
  }
  putDaily174(map, PREV_DAY, {
    open: over.priorOpen ?? 3670,
    close: over.priorClose ?? 3654.04,
    high: pdh,
    low: pdl,
  })

  const aH = over.asianHigh ?? 3668
  const aL = over.asianLow ?? 3648
  for (let k = 0; k < 60; k++) {
    put(map, ASIAN_START + k * 300, 3658, 3658.5, 3657.5, 3658)
  }
  put(map, ASIAN_START + 5 * 300, 3658, aH, 3657.5, 3658)
  put(map, ASIAN_START + 8 * 300, 3658, 3658.5, aL, 3658)
  return map
}

function sortedVals(map: Map<number, M2Bar>): M2Bar[] {
  return [...map.values()].sort((a, b) => a.time - b.time)
}

/** Dec 21 geometry: Asian swept PDH 3679.72 (ARH 3687.86), ARL 3643.70, bearish 15m FVG [3657.70, 3668.38]. */
function makeFvgScenario(): Map<number, M2Bar> {
  const map = baseScenario({ asianHigh: 3687.86, asianLow: 3643.70 })
  for (let k = 0; k < 60; k++) {
    put(map, ASIAN_START + k * 300, 3652, 3652.5, 3651, 3652)
  }
  put(map, ASIAN_START + 1 * 300, 3660, 3687.86, 3658, 3662) // 19:05 sweeps PDH by $8.14 (H 3687.86)
  const b1t = ASIAN_START + 12 * 300 // 20:00–20:15 NY
  put(map, b1t, 3672, 3673, 3669, 3671)
  put(map, b1t + 300, 3671, 3672, 3668.38, 3670) // b1 low = 3668.38
  put(map, b1t + 600, 3670, 3671.5, 3668.5, 3669)
  const b2t = b1t + 900 // 20:15–20:30 NY: displacement down, middle bar bearish
  put(map, b2t, 3668, 3668, 3658, 3659)
  put(map, b2t + 300, 3659, 3660, 3650, 3651)
  put(map, b2t + 600, 3651, 3652, 3643.70, 3645) // b2 low = ARL 3643.70
  const b3t = b2t + 900 // 20:30–20:45 NY: b3 high = 3657.70
  put(map, b3t, 3645, 3650, 3644, 3649)
  put(map, b3t + 300, 3649, 3657.70, 3648, 3652)
  put(map, b3t + 600, 3652, 3655, 3646, 3647)
  for (let k = (b3t - ASIAN_START) / 300 + 3; k < 60; k++) {
    put(map, ASIAN_START + k * 300, 3652, 3653, 3650, 3652) // below FVG lo 3657.70, above ARL 3643.70
  }
  // Midnight 00:00 NY bar: midO = 3666 (open of 00:00 bar)
  put(map, MID, 3666, 3666.5, 3662, 3663)
  return map
}

test("NY midnight is DST-aware America/New_York (EST UTC-5 winter, EDT UTC-4 summer)", () => {
  assert.equal(new Date(MID * 1000).toISOString(), "2026-12-21T05:00:00.000Z")
  assert.equal(nyWallParts(MID).date, DAY)
  assert.equal(nyWallParts(MID).minutesOfDay, 0)
  assert.equal(formatClockNy(MID), "00:00")
  assert.equal(formatClockBorama(MID), "08:00") // Borama = UTC+3 = NY+8h in EST

  const julMid = nyEpoch("2026-07-15", 0, 0)
  assert.equal(new Date(julMid * 1000).toISOString(), "2026-07-15T04:00:00.000Z") // EDT UTC-4
  assert.equal(formatClockBorama(julMid), "07:00") // Borama = NY+7h in EDT
  assert.equal(formatClockNy(nyEpoch("2026-07-15", 12, 0)), "12:00")
  assert.equal(nyEpoch("2026-07-15", 12, 0) - julMid, 12 * 3600)
  assert.equal(new Date(nyEpoch("2026-07-15", 12, 0) * 1000).toISOString(), "2026-07-15T16:00:00.000Z")
  assert.equal(new Date(EXIT * 1000).toISOString(), "2026-12-21T17:00:00.000Z")

  for (const d of ["2026-01-05", "2026-07-06", "2026-12-21"]) {
    assert.equal(nyEpoch(addDaysDate(d, -1), 19, 0) % 1800, 0)
  }
  assert.equal(new Date(nyEpoch("2025-03-10", 0) * 1000).toISOString(), "2025-03-10T04:00:00.000Z")
  assert.equal(new Date(nyEpoch("2025-11-03", 0) * 1000).toISOString(), "2025-11-03T05:00:00.000Z")
  // Spring-forward nonexistent hour (2026-03-08 02:00 does not exist in NY):
  // maps forward to 03:00 EDT, never back to 01:00 EST.
  assert.equal(nyEpoch("2026-03-08", 2, 0), nyEpoch("2026-03-08", 3, 0))
  assert.equal(formatClockNy(nyEpoch("2026-03-08", 2, 30)), "03:30")
  // Fall-back ambiguous hour (2026-11-01 01:30 occurs twice): resolves to the
  // first (EDT) occurrence and round-trips unchanged.
  assert.equal(formatClockNy(nyEpoch("2026-11-01", 1, 30)), "01:30")
  assert.equal(new Date(nyEpoch("2026-11-01", 1, 30) * 1000).toISOString(), "2026-11-01T05:30:00.000Z")
  assert.equal(priorWeekdayDate("2026-12-21"), "2026-12-18")
  assert.equal(isValidDateKey("2026-12-21"), true)
  assert.equal(isValidDateKey("2026-02-30"), false)
})

test("Monday prior daily candle is Friday 00–24 NY (not Sunday session), O comes from 00:00 NY bar", () => {
  const map = makeFvgScenario()
  const res = analyzeModule2Day(sortedVals(map), DAY, { biasSource: "prev-daily" }, EXIT)
  assert.equal(res.context.prevDay, "2026-12-18")
  assert.equal(res.context.pools.pdh, 3679.72)
  assert.equal(res.context.pools.pdl, 3628.54)
  assert.equal(res.context.pools.pdBars, 204)
  assert.equal(res.context.bias.dailyBias, "bearish")
  assert.equal(res.context.midO, 3666)
  assert.equal(res.context.asian.high, 3687.86)
  assert.equal(res.context.asian.low, 3643.70)
  assert.equal(res.context.asian.count, 60)
  assert.ok(Math.abs(res.context.asian.width! - 44.16) < 1e-9)
  assert.ok(res.context.adr5 != null && Math.abs(res.context.adr5 - (3679.72 - 3628.54)) < 1e-6)
})

test("prior-day walk-back: Mon after Fri Christmas holiday uses Thu (holiday Fri has <60 bars)", () => {
  const map = new Map<number, M2Bar>()
  // Thu 2026-12-24: full NY day, bullish (O 3630 -> C 3660), PDH/PDL 3679.72/3628.54.
  putDaily174(map, "2026-12-24", { open: 3630, close: 3660, high: 3679.72, low: 3628.54 })
  // Fri 2026-12-25 (Christmas): market closed except 4 stray bars (<60) — must be skipped.
  const xmas = nyEpoch("2026-12-25", 10, 0)
  for (let k = 0; k < 4; k++) put(map, xmas + k * 300, 3650, 3651, 3649, 3650)
  // Mon 2026-12-28: a few Asian-entry + midnight bars so the day context exists.
  const asianStart28 = nyEpoch("2026-12-27", 19, 0)
  for (let k = 0; k < 6; k++) put(map, asianStart28 + k * 300, 3650, 3650.5, 3649.5, 3650)
  put(map, nyEpoch("2026-12-28", 0, 0), 3650, 3650.5, 3649.5, 3650)
  const res = analyzeModule2Day(sortedVals(map), "2026-12-28", { biasSource: "prev-daily" }, nyEpoch("2026-12-28", 12, 0))
  assert.equal(res.context.prevDay, "2026-12-24") // walked back past holiday Friday
  assert.equal(res.context.pools.pdh, 3679.72)
  assert.equal(res.context.pools.pdl, 3628.54)
  assert.equal(res.context.pools.pdBars, 204)
  assert.equal(res.context.bias.dailyBias, "bullish")
  // Prev London / Prev NY pools come from the SAME resolved date (Thu Dec 24).
  assert.equal(res.context.pools.loHigh, 3654.13) // flat mid of Dec 24 LO window
  assert.equal(res.context.pools.nyHigh, 3679.72) // Dec 24 12:00 spike inside 07-16 NY window
  assert.match(res.context.bias.dailyText, /2026-12-24/)
})

test("prior-day walk-back: Fri after Thu New Year holiday uses Wed (Jan 1 has <60 bars)", () => {
  const map = new Map<number, M2Bar>()
  // Wed 2025-12-31: full NY day, bearish (O 3660 -> C 3630).
  putDaily174(map, "2025-12-31", { open: 3660, close: 3630, high: 3679.72, low: 3628.54 })
  // Thu 2026-01-01 (New Year): 3 stray bars only — must be skipped.
  const newYear = nyEpoch("2026-01-01", 9, 0)
  for (let k = 0; k < 3; k++) put(map, newYear + k * 300, 3650, 3651, 3649, 3650)
  // Fri 2026-01-02 context bars.
  const asianStart2 = nyEpoch("2026-01-01", 19, 0)
  for (let k = 0; k < 6; k++) put(map, asianStart2 + k * 300, 3650, 3650.5, 3649.5, 3650)
  put(map, nyEpoch("2026-01-02", 0, 0), 3650, 3650.5, 3649.5, 3650)
  const res = analyzeModule2Day(sortedVals(map), "2026-01-02", { biasSource: "prev-daily" }, nyEpoch("2026-01-02", 12, 0))
  assert.equal(res.context.prevDay, "2025-12-31") // walked back past holiday Thursday
  assert.equal(res.context.pools.pdh, 3679.72)
  assert.equal(res.context.pools.pdl, 3628.54)
  assert.equal(res.context.bias.dailyBias, "bearish")
  assert.match(res.context.bias.dailyText, /2025-12-31/)
})

test("D/4H/agree/manual bias modes and rationale work", () => {
  const sunMid = nyEpoch(PREV_CIVIL, 0, 0)
  // Build Sunday 16:00–20:00 NY (4H bucket before 20:00–24:00) cleanly with >=6 closed 5m bars.
  const map = makeFvgScenario()
  for (let k = 192; k < 240; k++) put(map, sunMid + k * 300, 3675, 3675.5, 3674.5, 3675)
  // Note: 16:00–20:00 Sunday overlaps Asian 19:00–20:00! That shifts Asian ARH low etc — acceptable for 4H bias test, only bias fields asserted.
  const bars = sortedVals(map)
  const daily = analyzeModule2Day(bars, DAY, { biasSource: "prev-daily" }, EXIT)
  const h4 = analyzeModule2Day(bars, DAY, { biasSource: "prev-4h" }, EXIT)
  assert.equal(daily.context.bias.dailyBias, "bearish")
  assert.equal(h4.context.bias.fourHourBias, "bearish") // 20–24h closes ~3652 vs 16–20h close 3675 -> bearish 4H
  assert.equal(analyzeModule2Day(bars, DAY, { biasSource: "d4h-agree" }, EXIT).context.bias.direction, "bearish")
  assert.match(daily.context.bias.detail, /Prior NY day 2026-12-18/)
  const manualBull = analyzeModule2Day(bars, DAY, { biasSource: "manual", manualBias: "bullish" }, EXIT)
  assert.equal(manualBull.context.bias.direction, "bullish")
  assert.match(manualBull.context.bias.detail, /Manual bias/)

  // Disagreement -> d4h-agree null: 16:00–20:00 bucket closes 3600, 20:00–24:00 bucket closes 3652 -> 4H bullish while D bearish.
  const map2 = makeFvgScenario()
  for (let k = 192; k < 240; k++) put(map2, sunMid + k * 300, 3600, 3600.5, 3599.5, 3600)
  const disagree = analyzeModule2Day(sortedVals(map2), DAY, { biasSource: "d4h-agree" }, EXIT)
  assert.equal(disagree.context.bias.fourHourBias, "bullish")
  assert.equal(disagree.context.bias.dailyBias, "bearish")
  assert.equal(disagree.context.bias.direction, null)
})

test("FVG exact inequalities, CE, pre-midnight touch flag & skip toggle, closed-through rejection, 15m bucket completeness", () => {
  const base = makeFvgScenario()
  const res = analyzeModule2Day(sortedVals(base), DAY, {}, EXIT)
  assert.equal(res.context.stophunt.eligible, false)
  assert.equal(res.context.fvg.eligible, true)
  const f = res.context.selectedFvg!
  assert.equal(f.direction, "bearish")
  assert.equal(f.timeframe, "15m")
  assert.equal(f.lo, 3657.70)
  assert.equal(f.hi, 3668.38)
  assert.ok(Math.abs(f.mid - 3663.04) < 1e-9)
  assert.equal(f.preMidnightWickTapped, false)
  assert.equal(f.preMidnightPiercedFar, false)

  const preBar = nyEpoch(PREV_CIVIL, 23, 0) // Sunday 23:00 NY (pre-midnight, inside Asian)
  const mapWick = new Map(base)
  put(mapWick, preBar, 3656.75, 3670.13, 3652.47, 3666.89) // H 3670.13 touches zone [3657.70, 3668.38] from below, close 3666.89 inside zone -> NOT closed below far edge 3657.70
  const wickRes = analyzeModule2Day(sortedVals(mapWick), DAY, {}, EXIT)
  assert.ok(wickRes.context.selectedFvg)
  assert.equal(wickRes.context.selectedFvg!.lo, 3657.70)
  assert.equal(wickRes.context.selectedFvg!.preMidnightWickTapped, true)
  assert.equal(wickRes.context.selectedFvg!.preMidnightPiercedFar, true)
  assert.equal(wickRes.context.selectedFvg!.preMidnightExtreme, 3670.13) // bearish FVG tracks highest wick since formation (H 3670.13)

  const skipRes = analyzeModule2Day(sortedVals(mapWick), DAY, { skipPreMidnightFvgTouch: true }, EXIT)
  assert.equal(skipRes.context.selectedFvg, null)
  assert.match(skipRes.context.fvgRejectNote, /wick-tapped pre-midnight/)

  const mapClosed = new Map(base)
  // For a bearish FVG (price retraces UP from below into [lo, hi]), far/SL side is top edge `hi` (3668.38); a close ABOVE `hi` closes through it.
  put(mapClosed, preBar, 3665, 3670.0, 3664, 3669.5) // C 3669.5 > hi 3668.38 -> closed through
  const closedRes = analyzeModule2Day(sortedVals(mapClosed), DAY, {}, EXIT)
  assert.equal(closedRes.context.selectedFvg, null)
  assert.match(closedRes.context.fvgRejectNote, /closed-through/)

  // Missing 5m bar in b1's 15m bucket -> incomplete bucket, FVG rejected
  const mapGap = new Map(base)
  mapGap.delete(ASIAN_START + 13 * 300)
  assert.equal(analyzeModule2Day(sortedVals(mapGap), DAY, { fvgTimeframe: "15m" }, EXIT).context.selectedFvg, null)

  // Exact boundary: b3.high == b1.low (strict `<` required for bearish) and b2 not closed down.
  // Bullish: b3.low == b1.high must NOT qualify.
  const eqBull = baseScenario({ priorOpen: 3630, priorClose: 3660 }) // bullish bias
  for (let k = 0; k < 60; k++) put(eqBull, ASIAN_START + k * 300, 3655, 3655.5, 3654.5, 3655)
  put(eqBull, ASIAN_START + 1 * 300, 3655, 3668, 3654.5, 3655) // sweep PDH? Not needed for manual/st filter — use fvgAnyPoolSide not needed here
  const s1 = ASIAN_START + 36 * 300 // 22:00 NY
  put(eqBull, s1, 3660, 3661, 3659, 3660) // b1 high = 3661
  put(eqBull, s1 + 300, 3660, 3666, 3660, 3665) // b2 closes up
  put(eqBull, s1 + 600, 3661, 3662, 3661, 3661.5) // b3.low = 3661 == b1.high 3661 -> NOT strictly greater
  const eqRes = analyzeModule2Day(sortedVals(eqBull), DAY, {
    biasSource: "prev-daily", fvgTimeframe: "5m", models: "fvg", fvgAnyPoolSide: true,
  }, EXIT)
  assert.equal(eqRes.context.bias.direction, "bullish")
  assert.equal(eqRes.context.selectedFvg, null)
})

test("FVG 5m MSS entry: next contiguous 5m open, SL-first, Ch 11 partials, cost & causality, max 1/day", () => {
  const map = makeFvgScenario()
  // Clean 23:55 bar so prior 3 lows before 00:10 are high enough (>=3658) while open <= midO region below 3657.70 (keep H <= 3657? no, can wick to 3661 pre-midnight — sets preMidnightWickTapped! Fine to keep 23:55 L = 3661? For bearish bias entry on MSS below lows, prior 3 lows just need > 3654).
  // Keep 23:55 below FVG lo (3657.70) so preMidnightWickTapped stays false:
  put(map, MID - 300, 3652, 3652.5, 3650, 3652) // L = 3650 (23:55 low)
  put(map, MID, 3666, 3666.5, 3655, 3660) // 00:00 bar: midO = 3666, L = 3655 (< FVG lo 3657.70? L 3655 <= hi 3668.38 & L 3655 < lo 3657.70 -> wick touches FVG in 00:00 bar which is POST-midnight! pre-midnight scan only scans < midnight so preMidnightWickTapped stays false ✓)
  put(map, MID + 300, 3660, 3661, 3658, 3659) // 00:05 bar: L 3658
  put(map, MID + 600, 3659, 3660, 3653, 3654) // 00:10 bar: close 3654 < min(prior3 L = [23:55 L3650, 00:00 L3655, 00:05 L3658] -> min 3650!) -> 3654 NOT < 3650! Fix prior3 lows:
  // Set 23:55, 00:00, 00:05 lows all >= 3658 and 00:10 closes 3654 (< min 3658) WITHOUT closing through Asian pre-midnight:
  put(map, MID - 300, 3660, 3661, 3659, 3660)
  put(map, MID, 3666, 3668.65, 3662, 3665) // 00:00 O 3666, H 3668.65 (Judas high), L 3662 -> FVG wick touched in Judas ✓, L 3662 >= 3658
  put(map, MID + 300, 3665, 3666, 3660, 3661) // 00:05 L 3660
  // Prior 3 lows for 00:10 = [23:55 L 3659, 00:00 L 3662, 00:05 L 3660] -> min = 3659! Close 3654 < 3659 ✓
  put(map, MID + 600, 3661, 3661.5, 3653, 3654) // 00:10 O 3661 H 3661.5 L 3653 C 3654
  put(map, MID + 900, 3654, 3654.5, 3640, 3641) // 00:15 next 5m open 3654 -> TP1 (3654-10=3644) hit on this bar (L 3640)
  put(map, MID + 1200, 3641, 3642, 3632, 3633) // 00:20 hits TP2 (3654-20=3634; L 3632 <= 3634)

  const opts: Partial<Module2Options> = {
    fvgTimeframe: "15m", fvgEntry: "mss", models: "fvg", targetMode: "ch11",
    tp1Usd: 10, tp2Usd: 20, slAnchor: "judas-extreme", stopBufferAtr: 0.5, costPerOz: 0.45,
  }
  const bars = sortedVals(map)
  const res = analyzeModule2Day(bars, DAY, opts, EXIT)
  const t = res.trade!
  assert.ok(t, res.summaryReason)
  assert.equal(t.direction, "bearish")
  assert.equal(t.signalTime, MID + 600)
  assert.equal(t.entryTime, MID + 900)
  assert.equal(t.entryPrice, 3654)
  assert.ok(t.stopPrice > 3668.65)
  assert.equal(t.status, "closed")
  assert.deepEqual(t.legs.map((l) => [l.price, l.fraction]), [[3644, 0.25], [3634, 0.75]])
  assert.equal(t.legs[0].time, MID + 900)
  assert.equal(t.legs[1].time, MID + 1200)
  assert.ok(Math.abs(tradeNetR(t) - 17.05 / t.riskUsd) < 1e-9)

  // Causality: bars after asOf never change result.
  const futureBars: M2Bar[] = [...bars, { time: MID + 3600, open: 3650, high: 3700, low: 3500, close: 3500 }]
  assert.deepEqual(
    analyzeModule2Day(futureBars, DAY, opts, MID + 30 * 60).trade,
    analyzeModule2Day(bars, DAY, opts, MID + 30 * 60).trade,
  )

  // Open-trade mark state at 00:20 NY (after 00:15 bar closed with TP1 hit, TP2 pending)
  const markState = analyzeModule2Day(bars, DAY, opts, MID + 20 * 60)
  assert.ok(markState.trade)
  assert.equal(markState.trade!.status, "open")
  assert.ok(Math.abs(markState.trade!.remainingFraction - 0.75) < 1e-9)
  assert.equal(markState.trade!.markPrice, 3641)
  assert.equal(markState.trade!.legs.length, 1)

  // SL-first on same bar touching SL and TP
  const mapBoth = makeFvgScenario()
  put(mapBoth, MID - 300, 3660, 3661, 3659, 3660)
  put(mapBoth, MID, 3666, 3668.65, 3662, 3665)
  put(mapBoth, MID + 300, 3665, 3666, 3660, 3661)
  put(mapBoth, MID + 600, 3661, 3661.5, 3653, 3654)
  put(mapBoth, MID + 900, 3654, 3700, 3600, 3699)
  const both = analyzeModule2Day(sortedVals(mapBoth), DAY, {
    fvgTimeframe: "15m", models: "fvg", targetMode: "ch11", tp1Usd: 54, tp2Usd: 80, costPerOz: 0,
  }, EXIT)
  assert.ok(Math.abs(tradeNetR(both.trade!) - -1) < 1e-9)
  assert.match(both.trade!.exitReason ?? "", /Stop loss/)

  // Max 1 trade per NY day even if both models are enabled and later signals would fire again.
  const bothModels = analyzeModule2Day(sortedVals(mapBoth), DAY, {
    models: "both", targetMode: "fixed-r", targetR: 2,
  }, EXIT)
  assert.ok(bothModels.trade)
  assert.equal(typeof bothModels.trade!.branch === "string", true)
})

test("Lunch flat rule closes open remainder at last closed 5m bar before exit hour (default 12:00 NY)", () => {
  const map = makeFvgScenario()
  put(map, MID - 300, 3660, 3661, 3659, 3660)
  put(map, MID, 3666, 3668.65, 3662, 3665)
  put(map, MID + 300, 3665, 3666, 3660, 3661)
  put(map, MID + 600, 3661, 3661.5, 3653, 3654)
  for (let k = 3; k < 12 * 12; k++) put(map, MID + k * 300, 3650, 3650.5, 3649.5, 3650)
  const res = analyzeModule2Day(sortedVals(map), DAY, {
    fvgTimeframe: "15m", models: "fvg", targetMode: "ch11", tp1Usd: 50, tp2Usd: 90, exitHour: 12,
  }, EXIT)
  assert.ok(res.trade)
  assert.equal(res.trade!.status, "closed")
  assert.equal(res.trade!.exitTime, nyEpoch(DAY, 11, 55))
  assert.match(res.trade!.exitReason ?? "", /Lunch close before 12:00 NY/)
  assert.equal(res.trade!.exitPrice, 3650)
  assert.ok(Math.abs(res.trade!.legs.reduce((s, l) => s + l.fraction, 0) - 1) < 1e-9)
})

function makeLongStScenario(): Map<number, M2Bar> {
  const map = baseScenario({ priorOpen: 3630, priorClose: 3660, pdh: 3679.72, pdl: 3628.54 })
  for (let k = 0; k < 60; k++) put(map, ASIAN_START + k * 300, 3650, 3650.5, 3649.5, 3650)
  put(map, ASIAN_START + 4 * 300, 3650, 3665, 3649.5, 3650) // ARH 3665 <= PDH 3679.72
  put(map, ASIAN_START + 9 * 300, 3650, 3650.5, 3645, 3650) // ARL 3645 >= PDL 3628.54
  put(map, MID, 3650, 3650.5, 3642, 3642.5) // O = 3650, Judas low 3642 < ARL 3645 and < O
  put(map, MID + 300, 3642.5, 3643, 3640, 3640.5) // Judas low 3640
  put(map, MID + 600, 3640.5, 3652.5, 3640.2, 3652) // closes 3652 > prior3 highs (max 3650.5) and > ARL 3645
  put(map, MID + 900, 3653, 3685, 3652.8, 3682) // 00:15 next 5m open 3653 -> long runs to 3682
  for (let k = 6; k < 144; k++) put(map, MID + k * 300, 3680, 3680.5, 3679.5, 3680)
  return map
}

test("Stophunt quiet Asian: MSS and Turtle Soup entries, pool toggles, counter-bias direction requirement", () => {
  const map = makeLongStScenario()
  const baseOpts: Partial<Module2Options> = {
    models: "stophunt", stTrigger: "mss", targetMode: "fixed-r", targetR: 2, costPerOz: 0,
  }
  const res = analyzeModule2Day(sortedVals(map), DAY, baseOpts, EXIT)
  assert.equal(res.context.stophunt.eligible, true, res.context.stophunt.reasons.join(" | "))
  assert.equal(res.context.bias.direction, "bullish")
  assert.equal(res.context.midO, 3650)
  const t = res.trade!
  assert.ok(t)
  assert.equal(t.direction, "bullish")
  assert.equal(t.entryTime, MID + 900)
  assert.equal(t.entryPrice, 3653)
  assert.ok(t.stopPrice < 3640)
  assert.equal(t.status, "closed")
  assert.ok(Math.abs(tradeNetR(t) - 2) < 1e-9)

  const ts = analyzeModule2Day(sortedVals(map), DAY, { ...baseOpts, stTrigger: "turtle-soup" }, EXIT)
  assert.ok(ts.trade)
  assert.match(ts.trade!.entryStyle, /Turtle Soup/)
  assert.equal(analyzeModule2Day(sortedVals(map), DAY, { ...baseOpts, requireOpenCross: false }).trade?.direction, "bullish")

  // Pool toggles: include prev NY 07–16 pool with high 3660 < ARH 3665 -> not quiet vs that pool, while still quiet vs pdhl.
  const pdStart = nyEpoch(PREV_DAY, 7, 0)
  const mapLoNy = new Map(map)
  for (let k = 0; k < 108; k++) put(mapLoNy, pdStart + k * 300, 3655, 3660, 3654, 3655)
  const pd0 = nyEpoch(PREV_DAY, 0, 0)
  put(mapLoNy, pd0 + 144 * 300, 3655, 3679.72, 3654, 3655) // preserve PDH 3679.72 on slot 144 (12:00 NY is inside 07–16 window)
  // Set L 3654 in slot 145 (12:05 also inside 07–16): PDL 3628.54 unaffected since pdhl untouched.
  assert.equal(analyzeModule2Day(sortedVals(mapLoNy), DAY, { ...baseOpts, quietPools: ["pdhl", "ny"] }, EXIT).context.stophunt.eligible, false)
  assert.equal(analyzeModule2Day(sortedVals(mapLoNy), DAY, baseOpts, EXIT).context.stophunt.eligible, true)

  // Counter-bias direction on Stophunt: bearish bias must sweep ARH (high side), never ARL (low side).
  const mapBearSt = baseScenario({ priorOpen: 3680, priorClose: 3640, pdh: 3690, pdl: 3620 })
  for (let k = 0; k < 60; k++) put(mapBearSt, ASIAN_START + k * 300, 3655, 3655.5, 3654.5, 3655)
  put(mapBearSt, ASIAN_START + 4 * 300, 3655, 3665, 3654.5, 3655) // ARH 3665
  put(mapBearSt, ASIAN_START + 9 * 300, 3655, 3655.5, 3645, 3655) // ARL 3645
  put(mapBearSt, MID, 3660, 3660.5, 3642, 3643) // drops below ARL (low side) and O
  put(mapBearSt, MID + 300, 3643, 3655, 3642, 3654.8) // closes 3654.8 back inside [3645,3665]? 3654.8 is below ARL 3645? 3654.8 > 3645 ✓
  const wrongSide = analyzeModule2Day(sortedVals(mapBearSt), DAY, { models: "stophunt", stTrigger: "turtle-soup" }, EXIT)
  assert.equal(wrongSide.context.bias.direction, "bearish")
  assert.equal(wrongSide.trade, null)

  put(mapBearSt, MID, 3660, 3668, 3659.5, 3667)
  put(mapBearSt, MID + 300, 3667, 3672, 3666, 3671) // Judas high 3672 > ARH 3665 and H > O 3660
  put(mapBearSt, MID + 600, 3671, 3671.5, 3657, 3658) // close 3658 < min prior3 L [23:55 L3654.5 -> too low! Override 23:55 first]
  put(mapBearSt, MID - 300, 3670, 3670.5, 3668, 3669) // 23:55 L = 3668
  // Now prior3 lows for 00:10 = [23:55 L 3668, 00:00 L 3659.5, 00:05 L 3666] -> min = 3659.5; close 3658 < 3659.5 ✓
  put(mapBearSt, MID + 900, 3657, 3657.5, 3600, 3605)
  for (let k = 6; k < 144; k++) put(mapBearSt, MID + k * 300, 3605, 3605.5, 3604.5, 3605)
  const bearOk = analyzeModule2Day(sortedVals(mapBearSt), DAY, { models: "stophunt", stTrigger: "mss", targetMode: "fixed-r", targetR: 1.5 }, EXIT)
  assert.ok(bearOk.trade, bearOk.summaryReason)
  assert.equal(bearOk.trade!.direction, "bearish")
  assert.equal(bearOk.trade!.entryTime, MID + 900)
})

test("FVG limit at CE arms only after counter-bias cross of midO and cancels at Judas cutoff", () => {
  const base = makeFvgScenario()
  const opts: Partial<Module2Options> = {
    models: "fvg", fvgTimeframe: "15m", fvgEntry: "limit-ce", slAnchor: "fvg-edge",
    stopBufferAtr: 0.5, targetMode: "fixed-r", targetR: 2, costPerOz: 0,
  }

  // Case A: 00:00 bar opens at O=3666 (midO=3666) and wicks to H 3668 > midO -> arms after 00:00 bar closes (00:05 NY).
  const mapA = new Map(base)
  put(mapA, MID, 3666, 3668, 3660, 3662) // crosses above O 3666, also passes CE 3663.04 on arming bar -> MUST NOT fill on arming bar
  put(mapA, MID + 300, 3662, 3662.5, 3660, 3661) // 00:05 H 3662.5 < CE 3663.04 -> still not filled
  put(mapA, MID + 600, 3661, 3663.04, 3660.5, 3663) // 00:10 H touches CE 3663.04 -> fills at CE on this bar!
  put(mapA, MID + 900, 3662, 3662.5, 3600, 3605) // drops -> hits fixed-r TP
  for (let k = 6; k < 60; k++) put(mapA, MID + k * 300, 3605, 3605.5, 3604.5, 3605)
  const resA = analyzeModule2Day(sortedVals(mapA), DAY, opts, EXIT)
  assert.ok(resA.trade, resA.summaryReason)
  assert.equal(resA.trade!.entryPrice, 3663.04)
  assert.equal(resA.trade!.entryTime, MID + 600) // later bar, not arming bar MID
  assert.ok(Math.abs(resA.trade!.stopPrice - (3668.38 + 0.5 * resA.trade!.atr5)) < 1e-6)

  // Case B: H == midO exactly (`>` strict required) -> never arms
  const mapB = new Map(base)
  put(mapB, MID, 3666, 3666, 3662, 3662.5) // H == midO
  for (let k = 1; k < 60; k++) put(mapB, MID + k * 300, 3661, 3662.5, 3660.5, 3661.5)
  const resB = analyzeModule2Day(sortedVals(mapB), DAY, opts, EXIT)
  assert.equal(resB.trade, null)
  assert.equal(resB.workingOrder ?? null, null)

  // Case C: armed on 00:05 bar -> resting limit visible before cutoff, cancelled at judasEnd.
  const mapC = new Map(base)
  put(mapC, MID, 3666, 3666, 3663.2, 3663.5)
  put(mapC, MID + 300, 3663.5, 3667, 3663.1, 3664) // H 3667 > O 3666 -> arms at 00:10
  for (let k = 2; k < 60; k++) put(mapC, MID + k * 300, 3660, 3661, 3659, 3660)
  const resting = analyzeModule2Day(sortedVals(mapC), DAY, opts, MID + 2 * 3600)
  assert.equal(resting.trade, null)
  assert.ok(resting.workingOrder)
  assert.equal(resting.workingOrder!.placedTime, MID + 600)
  assert.equal(resting.workingOrder!.cancelTime, nyEpoch(DAY, 5, 0))
  assert.equal(resting.statusLabel, "LIMIT RESTING")
  const expired = analyzeModule2Day(sortedVals(mapC), DAY, opts, EXIT)
  assert.equal(expired.trade, null)
  assert.equal(expired.workingOrder, null)
  assert.equal(expired.branches.find((b) => b.branch === "fvg")!.statusLabel, "LIMIT EXPIRED")
})

test("fvgAnyPoolSide toggle: counter-bias pool side vs either pool side", () => {
  // Bearish bias, Asian swept PDL (low side) only; PDH 3679.72 NOT swept (ARH 3670 < 3679.72), ARL 3615 < PDL 3628.54.
  const map = baseScenario({ asianHigh: 3670, asianLow: 3615, pdh: 3679.72, pdl: 3628.54, priorOpen: 3675, priorClose: 3650 })
  for (let k = 0; k < 60; k++) put(map, ASIAN_START + k * 300, 3655, 3655.5, 3654.5, 3655)
  put(map, ASIAN_START + 2 * 300, 3658, 3670, 3655, 3658) // ARH 3670
  const fvgT = ASIAN_START + 24 * 300 // 21:00 NY
  put(map, fvgT, 3669, 3669.5, 3668.5, 3669) // b1 low 3668.5
  put(map, fvgT + 300, 3669, 3669.2, 3655, 3656) // b2 bearish close
  put(map, fvgT + 600, 3656, 3658, 3655, 3657) // b3 high 3658 < b1 low 3668.5 -> bearish 5m FVG [3658, 3668.5]
  put(map, ASIAN_START + 40 * 300, 3620, 3621, 3615, 3620) // ARL 3615 sweeps PDL; close 3620 < FVG lo 3658?!!
  // CAREFUL: close 3620 < FVG lo 3658 would CLOSE THROUGH the 5m FVG before midnight! Put PDL sweep BEFORE FVG forms so FVG closes after the sweep and FVG stays untested pre-midnight.
  put(map, ASIAN_START + 40 * 300, 3655, 3655.5, 3654.5, 3655) // undo bar 40
  put(map, ASIAN_START + 12 * 300, 3635, 3636, 3615, 3634) // 20:00 bar (before 21:00 FVG) sweeps PDL to 3615! Wait ARH on that bar? H 3636 fine.
  put(map, ASIAN_START + 13 * 300, 3634, 3660, 3633, 3658) // recovery into FVG area? High 3660 stays below b1.high (21:00 H 3669.5), ok, low 3633 > PDL 3628.54? Already swept at k=12 (3615).
  // Ensure no bar between FVG confirm (21:15) and midnight closes below FVG lo 3658:
  for (let k = 27; k < 60; k++) put(map, ASIAN_START + k * 300, 3662, 3663, 3661, 3662) // above FVG hi? 3661 > hi 3668.5? No, 3661 < hi 3668.5 -> wick touches FVG pre-midnight (allowed, flag only!), never closes < lo 3658 ✓
  // Set post-FVG bars cleanly between ARL 3615 and FVG lo 3658: close at 3657.5 (< lo 3658? 3657.5 < 3658 -> closed through!). Keep close 3660 inside [lo 3658, hi 3668.5]? close == 3660 >= lo 3658 and <= hi 3668.5 -> not closed through ✓:
  for (let k = 27; k < 60; k++) put(map, ASIAN_START + k * 300, 3662, 3666, 3659, 3662)
  // Now Asian lows: min(L across Asian) = min(3654, 3655, 3654.5.., 3615 at k=12, 3633 at k=13, ...) = 3615 (ARL) ✓ < PDL 3628.54; Asian high = max(H, including k=2 H 3670 and default 3655.5 and b1 H 3669.5 and post-FVG H 3666) = 3670 (ARH) ✓ < PDH 3679.72!
  // midO = 3662 (00:00 bar open)
  put(map, MID, 3662, 3663, 3660, 3661)

  const counterOnly = analyzeModule2Day(sortedVals(map), DAY, { fvgTimeframe: "5m", models: "fvg" }, EXIT)
  assert.equal(counterOnly.context.asian.low, 3615)
  assert.equal(counterOnly.context.asian.high, 3670)
  assert.equal(counterOnly.context.bias.direction, "bearish")
  assert.equal(counterOnly.context.fvg.eligible, false, counterOnly.context.fvg.reasons.join(" | "))
  assert.match(counterOnly.context.fvg.reasons.join(" "), /counter-bias liquidity/)

  const anySide = analyzeModule2Day(sortedVals(map), DAY, { fvgTimeframe: "5m", models: "fvg", fvgAnyPoolSide: true }, EXIT)
  assert.equal(anySide.context.fvg.eligible, true, anySide.context.fvg.reasons.join(" | "))
  assert.equal(anySide.context.selectedFvg!.lo, 3658)
  assert.equal(anySide.context.selectedFvg!.hi, 3668.5)
})

test("liquidity and adr5 target modes reference real computed pools", () => {
  const liq = analyzeModule2Day(sortedVals(makeLongStScenario()), DAY, {
    models: "stophunt", targetMode: "liquidity", costPerOz: 0,
  }, EXIT)
  assert.ok(liq.trade)
  assert.equal(liq.trade!.legs[0].price, 3665) // Asian high ARH 3665 first liquidity above entry 3653
  assert.match(liq.trade!.exitReason ?? "", /Asian High \(ARH\)/)

  const mapAdr = makeLongStScenario()
  put(mapAdr, MID + 900, 3653, 3705, 3652.8, 3700) // reaches midO 3650 + ADR5 51.18 = 3701.18
  const adr = analyzeModule2Day(sortedVals(mapAdr), DAY, {
    models: "stophunt", targetMode: "adr5", costPerOz: 0,
  }, EXIT)
  assert.ok(adr.trade)
  assert.ok(adr.trade!.legs.some((l) => Math.abs(l.price - (3650 + 51.18)) < 1e-9 && Math.abs(l.fraction - 0.7) < 1e-9))
})

test("listModule2Days & URL params round-trip and validation", () => {
  const map = makeLongStScenario()
  const days = listModule2Days(sortedVals(map), 12, EXIT)
  assert.ok(days.some((d) => d.dayKey === DAY))
  assert.ok(days.every((d) => nyWallParts(d.midnight).weekday >= 1 && nyWallParts(d.midnight).weekday <= 5))

  const opts: Partial<Module2Options> = {
    biasSource: "d4h-agree", models: "fvg", fvgTimeframe: "30m", fvgEntry: "limit-ce", stTrigger: "turtle-soup",
    judasEndHour: 4, exitHour: 11, requireOpenCross: false, quietPools: ["pdhl", "ny"], fvgPools: ["lo"],
    fvgAnyPoolSide: true, skipPreMidnightFvgTouch: true, slAnchor: "fvg-edge", stopBufferAtr: 1.25,
    targetMode: "fixed-r", targetR: 3, tp1Usd: 30, tp2Usd: 60, costPerOz: 0.3,
  }
  const sp = module2OptionsToSearchParams(opts, DAY)
  const rec: Record<string, string> = {}
  sp.forEach((v, k) => { rec[k] = v })
  const parsed = parseModule2Params(rec)
  assert.deepEqual(parsed.errors, [])
  assert.equal(parsed.initialDay, DAY)
  assert.deepEqual(parsed.options, resolveModule2Options(opts))

  const bad = parseModule2Params({ m2day: "2026-12-20", m2bias: "magic", m2cut: "99", m2qpool: "pdhl,bogus" })
  assert.equal(bad.initialDay, null)
  assert.equal(bad.errors.length, 4)
})

test("Backtest uses completed Mon–Fri sessions, max 1 trade/day, SL-first, cost toggle & stats", () => {
  const map = new Map<number, M2Bar>()
  const allWeekdays: string[] = []
  for (let i = 0; i < 50; i++) {
    const d = addDaysDate("2025-11-24", i) // Monday 2025-11-24 onward
    const wd = nyWallParts(nyEpoch(d, 12, 0)).weekday
    if (wd >= 1 && wd <= 5) allWeekdays.push(d)
  }

  // Two background weeks before test window for ADR/week pools (00:00–17:00 NY daily candles, H 3675, L 3625).
  for (const d of allWeekdays.slice(0, 5)) {
    putDaily174(map, d, { open: 3650, close: 3660, high: 3675, low: 3625 })
  }

  // Deterministic trading days Dec 1 – Dec 26, 2025 (20 Mon–Fri days) + leave final weekdays of data (Dec 29+) partially unwritten so coverage rule excludes them.
  const testDates = allWeekdays.filter((d) => d >= "2025-12-01" && d <= "2025-12-26")
  for (let i = 0; i < testDates.length; i++) {
    const d = testDates[i]
    const pd = priorWeekdayDate(d)
    // Daily candles for prior Mon–Fri occupy [00:00, 17:00) NY (204 bars) so they never overlap [prevCivil 19:00, 00:00) Asian.
    const ps = nyEpoch(pd, 0, 0)
    const pdO = map.get(ps)!.open
    const pdC = map.get(ps + 203 * 300)!.close
    const wantLong = pdC > pdO
    const mid = nyEpoch(d, 0, 0)
    const aStart = nyEpoch(addDaysDate(d, -1), 19, 0)
    const todayO = i % 2 === 0 ? 3660 : 3655

    for (let k = 0; k < 60; k++) put(map, aStart + k * 300, 3655, 3655.5, 3654.5, 3655)
    const wideAsianToday = i % 5 === 4 // 20% of days Asian sweeps PDH -> Stophunt ineligible
    if (wideAsianToday) put(map, aStart + 20 * 300, 3680, 3695, 3680, 3690)

    // Slots 0..143 (00:00–12:00 NY): flat neutral baseline, then specific Judas/entry bars, and post-entry bars that neither stop nor hit crazy targets unexpectedly.
    for (let k = 0; k < 144; k++) put(map, mid + k * 300, 3655, 3655.5, 3654.5, 3655)
    if (wantLong) {
      put(map, mid, 3655, 3655.2, 3648, 3648.5)
      put(map, mid + 300, 3648.5, 3648.5, 3642, 3643) // Judas low 3642 (< ARL 3654.5, < O 3655)
      put(map, mid + 600, 3643, 3660.5, 3642.5, 3660) // MSS close 3660 > prior 3 highs (max [23:55 H3655.5, 00:00 H3655.2, 00:05 H3648.5] = 3655.5) ✓
      // Entry on 00:15 bar open. To guarantee some winners and some losers, alternate SL-hit on entry bar for i%3===2:
      if (i % 3 === 2) {
        put(map, mid + 900, 3660, 3660.5, 3630, 3632) // hits SL immediately (SL-first)
      } else {
        put(map, mid + 900, 3660, 3715, 3659.5, 3712) // runs way up (above 2R and ARH? ARH 3655.5 < entry 3660 -> liquidity target is PDH 3675 ahead!)
        for (let k = 6; k < 144; k++) put(map, mid + k * 300, 3700, 3700.5, 3699.5, 3700)
      }
    } else {
      for (let k = 0; k < 60; k++) put(map, aStart + k * 300, 3655, 3655.5, 3654.5, 3655) // ARH 3655.5, ARL 3645? Make ARL 3645 on k=15:
      put(map, aStart + 15 * 300, 3650, 3655, 3645, 3650)
      put(map, mid, 3655, 3662, 3654.8, 3661.5)
      put(map, mid + 300, 3661.5, 3666, 3661, 3665.5) // Judas high 3666 > ARH 3655.5
      put(map, mid + 600, 3665.5, 3665.8, 3650, 3650.5) // MSS down close 3650.5 < min(prior3 L = [23:55 L3654.5, 00:00 L3654.8, 00:05 L3661] = 3654.5) ✓
      if (i % 3 === 2) {
        put(map, mid + 900, 3650.5, 3690, 3650, 3688) // spikes up -> hits SL
      } else {
        put(map, mid + 900, 3650.5, 3651, 3590, 3595) // drops down past targets
        for (let k = 6; k < 144; k++) put(map, mid + k * 300, 3595, 3595.5, 3594.5, 3595)
      }
    }
    // After 12:00 NY (slots 144..203) fill flat so post-12h bars stay inside session range:
    for (let k = 144; k < 204; k++) put(map, mid + k * 300, wantLong ? 3675 : 3640, wantLong ? 3675.5 : 3640.5, wantLong ? 3674.5 : 3639.5, wantLong ? 3675 : 3640)
    // Deterministic daily open on bar 0 (`todayO`), keeping high >= todayO:
    const b0 = map.get(mid)!
    put(map, mid, todayO, Math.max(b0.high, todayO), b0.low, b0.close)
  }

  // One extra future weekday with partial session data (< coverage threshold) -> must NOT count in daysTested:
  put(map, nyEpoch("2025-12-29", 0, 0), 3655, 3660, 3650, 3658)

  const opts: Partial<Module2Options> = {
    models: "stophunt", stTrigger: "mss", targetMode: "fixed-r", targetR: 2, costPerOz: 0.3,
  }
  const bt = backtestModule2(sortedVals(map), opts)
  assert.ok(bt.daysTested >= 15 && bt.daysTested <= testDates.length, `daysTested=${bt.daysTested} expected around ${testDates.length}`)
  assert.ok(bt.tradesTaken >= 5 && bt.tradesTaken < bt.daysTested, `trades=${bt.tradesTaken}/${bt.daysTested} reasons=${JSON.stringify(bt.noTradeReasons)}`)
  assert.equal(bt.tradesTaken + bt.daysNoTrade, bt.daysTested)
  assert.equal(bt.tradesTaken, new Set(bt.trades.map((t) => t.dayKey)).size) // max 1 trade/day
  assert.ok(bt.wins >= 2) // both winners and losers exist (`i%3===2` stops)
  assert.ok(bt.trades.some((t) => tradeNetR(t) < 0))
  assert.ok(bt.trades.every((t) => t.status === "closed"))
  assert.ok(bt.medianStopUsd !== null && bt.medianStopUsd > 0)
  assert.ok(bt.maxDrawdownR > 0)
  assert.ok(bt.trades.some((t) => (t.exitTime ?? 0) <= (nyEpoch(t.dayKey, 12, 0) - 300)))

  const btFree = backtestModule2(sortedVals(map), { ...opts, costPerOz: 0 })
  assert.equal(btFree.tradesTaken, bt.tradesTaken)
  assert.ok(btFree.sumNetR > bt.sumNetR) // costs reduce performance
  assert.equal(bt.daysNoTrade, bt.daysTested - bt.tradesTaken)
  assert.ok(bt.noTradeReasons.length <= 4 && bt.noTradeReasons.length >= 1)
  assert.ok(bt.noTradeReasons.reduce((s, r) => s + r.count, 0) <= bt.daysNoTrade)

  // Fixed-R vs liquidity target modes run on backtest too:
  const btLiq = backtestModule2(sortedVals(map), { ...opts, targetMode: "liquidity" })
  assert.ok(btLiq.tradesTaken > 0)
})

function priorDailyBounds(map: Map<number, M2Bar>, pd: string): { h: number; l: number } {
  const s = nyEpoch(pd, 0, 0)
  const e = nyEpoch(addDaysDate(pd, 1), 0, 0)
  let h = -Infinity, l = Infinity
  for (const b of map.values()) {
    if (b.time < s || b.time >= e) continue
    if (b.high > h) h = b.high
    if (b.low < l) l = b.low
  }
  return { h, l }
}

/* ------------------------------------------------------------------ */
/* "Why no signal?" diagnostic (diagnoseModule2History)                */
/* ------------------------------------------------------------------ */

type DiagDay = ReturnType<typeof diagnoseModule2History>["days"][number]
type DiagFam = DiagDay["families"][number]

function diagFind(bars: M2Bar[], options: Partial<Module2Options>, dayKey = DAY) {
  const hist = diagnoseModule2History(bars, options)
  const day = hist.days.find((d) => d.dayKey === dayKey)
  assert.ok(day, `diagnostic missing day ${dayKey}: ${hist.days.map((d) => d.dayKey).join(",")}`)
  return { hist, day: day! }
}

function famOf(day: DiagDay, family: DiagFam["family"]): DiagFam {
  const f = day.families.find((x) => x.family === family)
  assert.ok(f, `missing family ${family} on ${day.dayKey}`)
  return f!
}

function putFlatDay(map: Map<number, M2Bar>, o: number, h: number, l: number, c: number, fromSlot = 0, toSlot = 144) {
  for (let k = fromSlot; k < toSlot; k++) put(map, MID + k * 300, o, h, l, c)
}

/** Bearish 15m FVG signal scenario with a full 00:00–12:00 NY day (entry MID+900 @ 3654). */
function makeFvgSignalMap(): Map<number, M2Bar> {
  const map = makeFvgScenario()
  put(map, MID - 300, 3660, 3661, 3659, 3660)
  put(map, MID, 3666, 3668.65, 3662, 3665)
  put(map, MID + 300, 3665, 3666, 3660, 3661)
  put(map, MID + 600, 3661, 3661.5, 3653, 3654)
  put(map, MID + 900, 3654, 3654.5, 3640, 3641)
  put(map, MID + 1200, 3641, 3642, 3632, 3633)
  for (let k = 5; k < 144; k++) put(map, MID + k * 300, 3650, 3650.5, 3649.5, 3650)
  return map
}

const FVG_SIGNAL_OPTS: Partial<Module2Options> = {
  fvgTimeframe: "15m", targetMode: "ch11", tp1Usd: 10, tp2Usd: 20,
  slAnchor: "judas-extreme", stopBufferAtr: 0.5, costPerOz: 0.45,
}

test("diagnose: signal day, totals identity, and backtest agreement", () => {
  const bars = sortedVals(makeFvgSignalMap())
  const { hist, day } = diagFind(bars, FVG_SIGNAL_OPTS)
  assert.equal(day.testable, true)
  assert.equal(day.dayGate, null)
  const fvg = famOf(day, "fvg-mss")
  assert.equal(fvg.outcome, "signal", fvg.detail)
  assert.equal(fvg.gate, null)
  assert.equal(fvg.trade!.entryTime, MID + 900)
  assert.equal(fvg.trade!.entryPrice, 3654)
  assert.equal(fvg.trade!.status, "closed")

  // signal days + blocked days = testable days, per family; data days separate
  assert.equal(hist.totals.weekdaysInRange, hist.totals.testableDays + hist.totals.dataBlockedDays)
  for (const fam of ["stophunt", "fvg-mss", "fvg-limitce"] as const) {
    const t = hist.totals.perFamily[fam]
    assert.equal(t.signalDays + t.blockedDays, hist.totals.testableDays, fam)
    assert.equal(t.reasons.reduce((s, r) => s + r.count, 0), t.blockedDays, fam)
  }
  // same testable-day universe and trade count as the backtest for this family
  const bt = backtestModule2(bars, { ...FVG_SIGNAL_OPTS, models: "fvg", fvgEntry: "mss" })
  assert.equal(bt.daysTested, hist.totals.testableDays)
  assert.equal(bt.tradesTaken, hist.totals.perFamily["fvg-mss"].signalDays)

  // empty input is a clean zero, not a crash
  const empty = diagnoseModule2History([], {})
  assert.equal(empty.days.length, 0)
  assert.equal(empty.totals.weekdaysInRange, 0)
})

test("diagnose: Stophunt signal (MSS and Turtle Soup) carries entry price/time", () => {
  const bars = sortedVals(makeLongStScenario())
  const mss = famOf(diagFind(bars, { stTrigger: "mss", targetMode: "fixed-r", targetR: 2, costPerOz: 0 }).day, "stophunt")
  assert.equal(mss.outcome, "signal", mss.detail)
  assert.equal(mss.trade!.entryTime, MID + 900)
  assert.equal(mss.trade!.entryPrice, 3653)

  const ts = famOf(diagFind(bars, { stTrigger: "turtle-soup", targetMode: "fixed-r", targetR: 2, costPerOz: 0 }).day, "stophunt")
  assert.equal(ts.outcome, "signal", ts.detail)
})

function longQuietBase(dayPuts: (m: Map<number, M2Bar>) => void): Map<number, M2Bar> {
  const map = baseScenario({ priorOpen: 3630, priorClose: 3660, pdh: 3679.72, pdl: 3628.54 })
  for (let k = 0; k < 60; k++) put(map, ASIAN_START + k * 300, 3650, 3650.5, 3649.5, 3650)
  put(map, ASIAN_START + 4 * 300, 3650, 3665, 3649.5, 3650) // ARH 3665
  put(map, ASIAN_START + 9 * 300, 3650, 3650.5, 3645, 3650) // ARL 3645
  dayPuts(map)
  return map
}

test("diagnose: quiet-pool gates — swept (setup, with sweeping candle) and sh-no-sweep/no-cross/no-trigger", () => {
  // Asian took out PDH pre-midnight -> Stophunt never becomes eligible
  const sweptMap = baseScenario({ asianHigh: 3700 })
  putFlatDay(sweptMap, 3658, 3658.5, 3657.5, 3658)
  const swept = famOf(diagFind(sortedVals(sweptMap), {}).day, "stophunt")
  assert.equal(swept.outcome, "blocked")
  assert.equal(swept.gate!.code, "quiet-swept")
  assert.equal(swept.gate!.category, "setup")
  assert.equal(swept.gate!.price, 3679.72)
  assert.equal(swept.gate!.time, ASIAN_START + 5 * 300)

  // eligible but Judas never sweeps the Asian low
  const noSweep = famOf(diagFind(sortedVals(longQuietBase((m) => putFlatDay(m, 3650, 3650.5, 3649.5, 3650))), {}).day, "stophunt")
  assert.equal(noSweep.gate!.code, "sh-no-sweep")
  assert.equal(noSweep.gate!.category, "setup")
  assert.equal(noSweep.gate!.price, 3645) // ARL
  assert.equal(noSweep.gate!.time, nyEpoch(DAY, 5, 0))

  // swept ARL but never crossed Daily Open (midO 3640 sits below ARL)
  const noCrossMap = longQuietBase((m) => {
    put(m, MID, 3640, 3641, 3640, 3640.5)
    put(m, MID + 300, 3644.5, 3646, 3644, 3645)
    putFlatDay(m, 3648, 3648.5, 3647.5, 3648, 2)
  })
  const noCross = famOf(diagFind(sortedVals(noCrossMap), {}).day, "stophunt")
  assert.equal(noCross.gate!.code, "sh-no-cross")
  assert.equal(noCross.gate!.price, 3640)

  // swept + crossed, but no MSS close ever confirms
  const noTrigMap = longQuietBase((m) => {
    put(m, MID, 3650, 3650.5, 3649.5, 3650)
    put(m, MID + 300, 3648, 3649, 3640, 3641)
    putFlatDay(m, 3648, 3648, 3648, 3648, 2)
  })
  const noTrig = famOf(diagFind(sortedVals(noTrigMap), {}).day, "stophunt")
  assert.equal(noTrig.gate!.code, "sh-no-trigger")
  assert.equal(noTrig.gate!.price, 3640) // Judas extreme
})

test("diagnose: bias gates separate missing data (data) from doji no-direction (setup)", () => {
  const minimal = (): Map<number, M2Bar> => {
    const map = new Map<number, M2Bar>()
    for (let k = 0; k < 60; k++) put(map, ASIAN_START + k * 300, 3658, 3658.5, 3657.5, 3658)
    for (let k = 0; k < 144; k++) put(map, MID + k * 300, 3658, 3658.5, 3657.5, 3658)
    return map
  }
  // no prior-day bars at all: walk-back exhausts 10 hops -> bias-data
  const noPrior = diagFind(sortedVals(minimal()), {}).day
  assert.equal(noPrior.testable, true)
  assert.equal(famOf(noPrior, "stophunt").gate!.code, "bias-data")
  assert.equal(famOf(noPrior, "stophunt").gate!.category, "data")
  assert.equal(famOf(noPrior, "fvg-mss").gate!.code, "bias-data")

  // prior day present (>=60 bars) but open == close (doji) -> bias-none (setup)
  const dojiMap = minimal()
  putDaily174(dojiMap, PREV_DAY, { open: 3650, close: 3650, high: 3652, low: 3648 })
  const doji = famOf(diagFind(sortedVals(dojiMap), {}).day, "stophunt")
  assert.equal(doji.gate!.code, "bias-none")
  assert.equal(doji.gate!.category, "setup")
})

test("diagnose: FVG eligibility gates — no pool sweep, no candidate, pool data, no pools", () => {
  // bearish bias, Asian stays inside PDH/PDL -> no counter-bias sweep
  const noSweepMap = baseScenario()
  putFlatDay(noSweepMap, 3658, 3658.5, 3657.5, 3658)
  const noSweepDay = diagFind(sortedVals(noSweepMap), {}).day
  assert.equal(famOf(noSweepDay, "fvg-mss").gate!.code, "fvg-no-pool-sweep")
  assert.equal(famOf(noSweepDay, "fvg-mss").gate!.category, "setup")
  assert.equal(famOf(noSweepDay, "fvg-mss").gate!.price, 3679.72) // PDH (bearish counter side)
  assert.equal(famOf(noSweepDay, "fvg-limitce").gate!.code, "fvg-no-pool-sweep")
  // structured sweep context: bias, PDH/PDL, required side, NY window, Asian extremes, crossed flag
  const sw = famOf(noSweepDay, "fvg-mss").gate!.sweep!
  assert.ok(sw)
  assert.equal(sw.biasDirection, "bearish")
  assert.equal(sw.requiredSide, "highs")
  assert.equal(sw.anyPoolSide, false)
  assert.equal(sw.poolHigh, 3679.72)
  assert.equal(sw.poolLow, 3628.54)
  assert.equal(sw.requiredLevel, 3679.72)
  assert.equal(sw.windowStart, ASIAN_START)
  assert.equal(sw.windowEnd, MID)
  assert.equal(sw.windowHigh, 3668)
  assert.equal(sw.windowLow, 3648)
  assert.equal(sw.crossed, false)
  assert.match(famOf(noSweepDay, "fvg-mss").gate!.detail, /crossed: no/)
  assert.match(famOf(noSweepDay, "fvg-mss").gate!.detail, /bias bearish/)

  // bullish mirror: required side is lows below PDL, not crossed (ARL 3645 > PDL 3628.54)
  const bullMap = longQuietBase((m) => putFlatDay(m, 3650, 3650.5, 3649.5, 3650))
  const bullSw = famOf(diagFind(sortedVals(bullMap), {}).day, "fvg-mss").gate!.sweep!
  assert.ok(bullSw)
  assert.equal(bullSw.biasDirection, "bullish")
  assert.equal(bullSw.requiredSide, "lows")
  assert.equal(bullSw.requiredLevel, 3628.54)
  assert.equal(bullSw.windowHigh, 3665)
  assert.equal(bullSw.windowLow, 3645)
  assert.equal(bullSw.crossed, false)

  // sweep happens (ARH > PDH) but flat Asian bars form no FVG
  const noCandMap = baseScenario({ asianHigh: 3687.86, asianLow: 3643.70 })
  putFlatDay(noCandMap, 3658, 3658.5, 3657.5, 3658)
  const noCand = famOf(diagFind(sortedVals(noCandMap), {}).day, "fvg-mss")
  assert.equal(noCand.gate!.code, "fvg-no-candidate")
  assert.equal(noCand.gate!.category, "setup")

  // prior day has >=60 bars (bias ok) but zero 02:00-05:00 bars -> LO pool level missing
  const loMap = baseScenario()
  const loStart = nyEpoch(PREV_DAY, 2, 0)
  for (let k = 0; k < 36; k++) loMap.delete(loStart + k * 300)
  putFlatDay(loMap, 3658, 3658.5, 3657.5, 3658)
  const loDay = diagFind(sortedVals(loMap), { quietPools: ["lo"], fvgPools: ["lo"] }).day
  assert.equal(famOf(loDay, "stophunt").gate!.code, "quiet-pool-data")
  assert.equal(famOf(loDay, "stophunt").gate!.category, "data")
  assert.equal(famOf(loDay, "fvg-mss").gate!.code, "fvg-pool-data")

  // no FVG pool group selected at all -> config gate
  const noPools = famOf(diagFind(sortedVals(noSweepMap), { fvgPools: [] }).day, "fvg-mss")
  assert.equal(noPools.gate!.code, "fvg-no-pools")
  assert.equal(noPools.gate!.category, "config")
})

test("diagnose: FVG-MSS Judas gates — no cross / no touch / no MSS, with FVG prices", () => {
  const geo = (dayPuts: (m: Map<number, M2Bar>) => void) => {
    const map = makeFvgScenario() // bearish 15m FVG [3657.70, 3668.38], CE 3663.04
    dayPuts(map)
    return sortedVals(map)
  }
  // cross of O happens (high 3655 > midO 3650) but price never reaches the FVG zone
  const noTouch = famOf(diagFind(geo((m) => {
    put(m, MID, 3650, 3655, 3649, 3651)
    putFlatDay(m, 3645, 3645.5, 3644.5, 3645, 1)
  }), {}).day, "fvg-mss")
  assert.equal(noTouch.gate!.code, "fvg-no-touch")
  assert.ok(Math.abs(noTouch.gate!.price! - 3663.04) < 1e-9)

  // FVG touched, but Daily Open (3666) never crossed counter-bias (midO must stay
  // <= FVG hi or the candidate itself is rejected as wrong-side-of-O upstream)
  const noCross = famOf(diagFind(geo((m) => {
    put(m, MID, 3666, 3666, 3660, 3663)
    putFlatDay(m, 3661, 3663, 3659.5, 3661, 1)
  }), {}).day, "fvg-mss")
  assert.equal(noCross.gate!.code, "fvg-no-cross")
  assert.equal(noCross.gate!.price, 3666)

  // touched + crossed, then flat: no 5m MSS close ever confirms
  const noMss = famOf(diagFind(geo((m) => {
    put(m, MID, 3666, 3668.65, 3662, 3665)
    putFlatDay(m, 3660, 3660, 3660, 3660, 1)
  }), {}).day, "fvg-mss")
  assert.equal(noMss.gate!.code, "fvg-no-mss")
  assert.equal(noMss.gate!.price, 3668.65)
})

test("diagnose: Limit-CE gates — never armed, armed but unfilled, invalid anchor", () => {
  const geo = (dayPuts: (m: Map<number, M2Bar>) => void) => {
    const map = makeFvgScenario()
    dayPuts(map)
    return sortedVals(map)
  }
  // Daily Open never crossed counter-bias -> limit never arms
  const noArm = famOf(diagFind(geo((m) => {
    put(m, MID, 3666, 3666, 3660, 3663)
    putFlatDay(m, 3661, 3663, 3659.5, 3661, 1)
  }), {}).day, "fvg-limitce")
  assert.equal(noArm.gate!.code, "limit-no-arm")
  assert.equal(noArm.gate!.category, "setup")
  assert.equal(noArm.gate!.price, 3666)

  // armed on the MID cross, then price stays below CE 3663.04 -> expires unfilled
  const unfilled = famOf(diagFind(geo((m) => {
    put(m, MID, 3666, 3668.65, 3662, 3665)
    putFlatDay(m, 3650, 3650.5, 3649.5, 3650, 1)
  }), {}).day, "fvg-limitce")
  assert.equal(unfilled.gate!.code, "limit-unfilled")
  assert.equal(unfilled.gate!.category, "entry")
  assert.ok(Math.abs(unfilled.gate!.price! - 3663.04) < 1e-9)
  assert.equal(unfilled.gate!.time, nyEpoch(DAY, 5, 0))

  // arming bar extreme sits below CE -> SL anchor on wrong side -> no order placed
  const invalid = famOf(diagFind(geo((m) => {
    put(m, MID, 3650, 3652, 3649, 3651)
    putFlatDay(m, 3645, 3645.5, 3644.5, 3645, 1)
  }), {}).day, "fvg-limitce")
  assert.equal(invalid.gate!.code, "limit-anchor-invalid")
  assert.equal(invalid.gate!.category, "entry")
})

test("diagnose: entry failures — missing entry bar and gap past stop (self-calibrating)", () => {
  // FVG: delete the entry bar -> confirmed signal cannot fill
  const fvgMap = makeFvgSignalMap()
  const fvgTrade = analyzeModule2Day(sortedVals(fvgMap), DAY, FVG_SIGNAL_OPTS, EXIT).trade!
  assert.ok(fvgTrade)
  fvgMap.delete(fvgTrade.entryTime)
  const fvgMiss = famOf(diagFind(sortedVals(fvgMap), FVG_SIGNAL_OPTS).day, "fvg-mss")
  assert.equal(fvgMiss.gate!.code, "fvg-entry-bar-missing")
  assert.equal(fvgMiss.gate!.category, "entry")
  assert.equal(fvgMiss.gate!.time, fvgTrade.entryTime)

  // FVG: next open gaps beyond the stop anchor -> risk <= 0, skipped
  const fvgGapMap = makeFvgSignalMap()
  put(fvgGapMap, fvgTrade.entryTime, fvgTrade.stopPrice + 50, fvgTrade.stopPrice + 50.5, fvgTrade.stopPrice + 49, fvgTrade.stopPrice + 50)
  const fvgGap = famOf(diagFind(sortedVals(fvgGapMap), FVG_SIGNAL_OPTS).day, "fvg-mss")
  assert.equal(fvgGap.gate!.code, "fvg-gap-past-stop")
  assert.equal(fvgGap.gate!.price, fvgTrade.stopPrice + 50)

  // Stophunt: same two failure shapes on the long scenario
  const stMap = makeLongStScenario()
  const stTrade = analyzeModule2Day(sortedVals(stMap), DAY, { models: "stophunt", targetMode: "fixed-r", targetR: 2, costPerOz: 0 }, EXIT).trade!
  assert.ok(stTrade)
  const stMissMap = new Map(stMap)
  stMissMap.delete(stTrade.entryTime)
  const stMiss = famOf(diagFind(sortedVals(stMissMap), {}).day, "stophunt")
  assert.equal(stMiss.gate!.code, "sh-entry-bar-missing")

  const stGapMap = new Map(stMap)
  put(stGapMap, stTrade.entryTime, stTrade.stopPrice - 50, stTrade.stopPrice - 49, stTrade.stopPrice - 51, stTrade.stopPrice - 50)
  const stGap = famOf(diagFind(sortedVals(stGapMap), {}).day, "stophunt")
  assert.equal(stGap.gate!.code, "sh-gap-past-stop")
})

test("diagnose: day-level data gates (asian bars / open bar / beyond data)", () => {
  // Asian bars deleted -> day not testable
  const noAsian = makeFvgSignalMap()
  for (let k = 0; k < 60; k++) noAsian.delete(ASIAN_START + k * 300)
  const d1 = diagFind(sortedVals(noAsian), FVG_SIGNAL_OPTS).day
  assert.equal(d1.testable, false)
  assert.equal(d1.dayGate!.code, "day-asian-bars")
  assert.equal(d1.dayGate!.category, "data")
  assert.equal(d1.families.length, 0)

  // 00:00 bar deleted (143 day bars remain) -> day-open-bar
  const noMid = makeFvgSignalMap()
  noMid.delete(MID)
  const d2 = diagFind(sortedVals(noMid), FVG_SIGNAL_OPTS).day
  assert.equal(d2.testable, false)
  assert.equal(d2.dayGate!.code, "day-open-bar")

  // history ends 00:10 on DAY -> exit window not in data
  const trunc = [...makeFvgSignalMap().values()].filter((b) => b.time <= MID + 600).sort((a, b) => a.time - b.time)
  const d3 = diagFind(trunc, FVG_SIGNAL_OPTS).day
  assert.equal(d3.testable, false)
  assert.equal(d3.dayGate!.code, "day-after-data")
})

test("diagnose trace: asian-bars and open-bar-missing emit from analyzePreparedDay on incomplete days", () => {
  const opts = resolveModule2Options({})
  const collect = (bars: M2Bar[]) => {
    const codes: string[] = []
    analyzePreparedDay(bars, DAY, opts, EXIT, undefined, "full", undefined, (gate, branch) => {
      if (branch === "stophunt") codes.push(gate.code)
    })
    return codes
  }
  // only 30 Asian bars -> first Stophunt gate is asian-bars (data)
  const fewAsian = baseScenario()
  for (let k = 30; k < 60; k++) fewAsian.delete(ASIAN_START + k * 300)
  putFlatDay(fewAsian, 3658, 3658.5, 3657.5, 3658)
  assert.equal(collect(sortedVals(fewAsian))[0], "asian-bars")

  // full Asian but no 00:00 bar -> open-bar-missing (data) after bias passes
  const noMid = baseScenario()
  putFlatDay(noMid, 3658, 3658.5, 3657.5, 3658)
  noMid.delete(MID)
  assert.equal(collect(sortedVals(noMid))[0], "open-bar-missing")
})

/* ---------------- London sweep mode (fvgSweepMode) ---------------- */

/** Bullish prior-day base + flat 00:00–12:00 day at 3658 (midO = 3658, ARH 3668 / ARL 3648). */
function londonBase(dayPuts: (m: Map<number, M2Bar>) => void): Map<number, M2Bar> {
  const map = baseScenario({ priorOpen: 3640, priorClose: 3654.04 }) // bullish prev-daily
  const L2 = nyEpoch(DAY, 2, 0)
  for (let k = 0; k < 144; k++) {
    put(map, MID + k * 300, 3658, 3658.5, 3657.5, 3658) // 00:00–12:00 flat (midO = 3658)
  }
  void L2
  dayPuts(map)
  return map
}

const L2T = nyEpoch(DAY, 2, 0)
const londonOpts: Partial<Module2Options> = { biasSource: "prev-daily", fvgSweepMode: "london-range", fvgTimeframe: "5m", requireOpenCross: false }

test("London sweep MSS: post-sweep FVG + touch + MSS enters next open; stop extreme tracked from 02:00", () => {
  const bars = sortedVals(londonBase((m) => {
    put(m, L2T - 300, 3658, 3658.5, 3580, 3658) // 01:55 trap low — must NOT enter the London extreme
    put(m, L2T + 5 * 60, 3652, 3653, 3640, 3645) // 02:05 sweep bar: low 3640 < ARL 3648, closes BELOW range (no close-back needed)
    put(m, L2T + 10 * 60, 3650, 3652, 3648, 3651) // 02:10 b1 high 3652
    put(m, L2T + 15 * 60, 3650, 3660, 3649, 3658) // 02:15 b2 closes up
    put(m, L2T + 20 * 60, 3656, 3657, 3655, 3656) // 02:20 b3 low 3655 -> FVG [3652,3655] confirms 02:25
    put(m, L2T + 30 * 60, 3654, 3656, 3651, 3655) // 02:30 touch of FVG
    put(m, L2T + 35 * 60, 3658, 3663, 3657, 3662) // 02:35 MSS close 3662 > max prior highs 3658.5
    put(m, L2T + 40 * 60, 3662, 3663, 3655, 3661) // 02:40 entry bar (open 3662)
  }))
  const bt = backtestModule2(bars, { ...londonOpts, fvgEntry: "mss" })
  assert.equal(bt.trades.length, 1, `expected 1 London MSS trade, reasons=${JSON.stringify(bt.noTradeReasons)}`)
  const t = bt.trades[0]
  assert.equal(t.entryTime, L2T + 40 * 60) // next 5m open after signal bar — no look-ahead
  assert.equal(t.entryPrice, 3662)
  assert.ok(t.stopPrice < 3640 && t.stopPrice > 3600, `stop anchored at London extreme 3640, got ${t.stopPrice}`)
  assert.equal(t.fvg?.lo, 3652)
  const day = diagFind(bars, { ...londonOpts, fvgEntry: "mss" }).day
  assert.equal(famOf(day, "fvg-mss").outcome, "signal")
})

test("London no-sweep gate (and asian-pool default unchanged on same bars)", () => {
  const bars = sortedVals(londonBase(() => {})) // London stays above ARL 3648 (flat lows 3657.5)
  const day = diagFind(bars, { ...londonOpts, fvgEntry: "mss" }).day
  const gate = famOf(day, "fvg-mss").gate!
  assert.equal(gate.code, "london-no-sweep")
  assert.equal(gate.sweep!.requiredSide, "lows")
  assert.equal(gate.sweep!.requiredLevel, 3648)
  assert.equal(gate.sweep!.windowStart, L2T)
  assert.equal(gate.sweep!.windowEnd, nyEpoch(DAY, 5, 0))
  assert.equal(gate.sweep!.crossed, false)
  // same bars under the default mode still block at the Asian pool sweep (ARL 3648 > PDL 3628.54)
  const dayAsian = diagFind(bars, { biasSource: "prev-daily", fvgTimeframe: "5m" }).day
  assert.equal(famOf(dayAsian, "fvg-mss").gate!.code, "fvg-no-pool-sweep")
})

test("London mode rejects FVGs confirmed before the sweep (london-no-candidate)", () => {
  const bars = sortedVals(londonBase((m) => {
    put(m, L2T, 3650, 3652, 3648, 3651) // 02:00 b1
    put(m, L2T + 5 * 60, 3650, 3660, 3649, 3658) // 02:05 b2
    put(m, L2T + 10 * 60, 3656, 3657, 3655, 3656) // 02:10 b3 -> FVG confirms 02:15 (BEFORE sweep)
    put(m, L2T + 30 * 60, 3652, 3653, 3640, 3650) // 02:30 sweep bar (low < ARL)
  }))
  const day = diagFind(bars, { ...londonOpts, fvgEntry: "mss" }).day
  const gate = famOf(day, "fvg-mss").gate!
  assert.equal(gate.code, "fvg-no-candidate")
  assert.match(gate.detail, /post-sweep|London/)
})

test("London entries may occur after 05:00 (until exitHour), unlike the Judas cutoff", () => {
  const bars = sortedVals(londonBase((m) => {
    const t = (h: number, min: number) => nyEpoch(DAY, h, min)
    put(m, t(4, 50), 3652, 3653, 3640, 3650) // sweep 04:50
    put(m, t(5, 0), 3650, 3652, 3648, 3651) // b1
    put(m, t(5, 5), 3650, 3660, 3649, 3658) // b2
    put(m, t(5, 10), 3656, 3657, 3655, 3656) // b3 -> confirm 05:15
    put(m, t(5, 15), 3654, 3656, 3651, 3655) // touch
    put(m, t(5, 20), 3658, 3663, 3657, 3662) // MSS close
    put(m, t(5, 25), 3662, 3663, 3655, 3661) // entry bar
  }))
  const bt = backtestModule2(bars, { ...londonOpts, fvgEntry: "mss" })
  assert.equal(bt.trades.length, 1, `expected post-05:00 London trade, reasons=${JSON.stringify(bt.noTradeReasons)}`)
  assert.equal(formatClockNy(bt.trades[0].entryTime), "05:25")
})

test("London LimitCE: arms at/after FVG confirm, fills at CE, stop extreme from 02:00", () => {
  const bars = sortedVals(londonBase((m) => {
    put(m, L2T - 300, 3658, 3658.5, 3580, 3658) // 01:55 trap (excluded from London extreme)
    put(m, L2T + 5 * 60, 3652, 3653, 3640, 3645) // sweep
    put(m, L2T + 10 * 60, 3650, 3652, 3648, 3651)
    put(m, L2T + 15 * 60, 3650, 3660, 3649, 3658)
    put(m, L2T + 20 * 60, 3656, 3657, 3655, 3656) // FVG [3652,3655] CE 3653.5 confirms 02:25
    put(m, L2T + 35 * 60, 3655, 3656, 3652, 3655) // 02:35 trades through CE -> fill
  }))
  const bt = backtestModule2(bars, { ...londonOpts, fvgEntry: "limit-ce" })
  assert.equal(bt.trades.length, 1, `expected 1 London LimitCE trade, reasons=${JSON.stringify(bt.noTradeReasons)}`)
  const t = bt.trades[0]
  assert.equal(t.entryPrice, 3653.5)
  assert.match(t.entryStyle, /limit at CE/i)
  assert.ok(t.stopPrice < 3640 && t.stopPrice > 3600, `stop anchored at London extreme 3640, got ${t.stopPrice}`)
})

test("fvgSweepMode resolver: default asian-pool, invalid falls back, london-range passes", () => {
  assert.equal(resolveModule2Options({}).fvgSweepMode, "asian-pool")
  assert.equal(resolveModule2Options({ fvgSweepMode: "bogus" as never }).fvgSweepMode, "asian-pool")
  assert.equal(resolveModule2Options({ fvgSweepMode: "london-range" }).fvgSweepMode, "london-range")
})
