import test from "node:test"
import assert from "node:assert/strict"

import { analyzePowerOf3, PO3_ATR_PERIOD, type PowerOf3Session } from "./powerOf3"
import type { OhlcBar } from "./indicators"
import { HOUR, day, mirrorPowerOf3Fixture, po3Bar, powerOf3Fixture } from "./powerOf3.fixtures"

function session(bars: OhlcBar[], asOf: number, key = "2026-12-14", options: Parameters<typeof analyzePowerOf3>[1] = {}) {
  const result = analyzePowerOf3(bars, { asOf, ...options })
  const found = result.sessions.find((item) => item.key === key)
  assert.ok(found, `missing session ${key}`)
  return { result, session: found }
}

function assertStopMatchesManipulation(value: PowerOf3Session) {
  assert.ok(value.manipulation)
  const expected = value.bias === "bullish"
    ? value.manipulation.price - 0.1 * value.manipulation.atr
    : value.manipulation.price + 0.1 * value.manipulation.atr
  assert.ok(Math.abs(value.manipulation.stop - expected) < 1e-9)
  if (value.trade) assert.equal(value.trade.stop, value.manipulation.stop)
}

test("bullish open-low-high setup marks independent A/M/D, 10:00 entry and exact stop", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const { result, session: bullish } = session(bars, asOf)

  assert.equal(bullish.bias, "bullish")
  assert.equal(bullish.expectedPath, "Open → Low → High")
  assert.equal(bullish.accumulation?.startTime, start + 3 * HOUR)
  assert.equal(bullish.accumulation?.endTime, start + 6 * HOUR)
  assert.equal(bullish.manipulation?.time, start + 7 * HOUR)
  assert.equal(bullish.manipulation?.sweepPrice, 99.6)
  assert.equal(bullish.manipulation?.price, 99.6)
  assert.equal(bullish.manipulation?.status, "reclaimed")
  assert.equal(bullish.manipulation?.reclaimTime, start + 7 * HOUR)
  assert.equal(bullish.trade?.direction, "bullish")
  assert.equal(bullish.trade?.time, start + 10 * HOUR)
  assert.equal(bullish.trade?.price, 101.2)
  assert.ok(Math.abs(bullish.trade!.stop - 99.49478067060554) < 1e-9)
  assert.equal(bullish.trade?.entryType, "entry-window-open")
  assert.equal(bullish.trade?.target, 101.4)
  assertStopMatchesManipulation(bullish)
  assert.equal(bullish.distribution?.time, start + 10 * HOUR)
  assert.equal(bullish.phases.A.status, "confirmed")
  assert.equal(bullish.phases.M.status, "reclaimed")
  assert.equal(bullish.phases.D.status, "confirmed")
  assert.equal(bullish.status, "distributing")
  assert.equal(result.tradeCount, 1)
  assert.ok((bullish.manipulation?.time ?? 0) < (bullish.trade?.time ?? 0), "M is not gated behind 10:00")
})

test("bearish setup is the exact open-high-low mirror with exact M, entry and stop", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const { session: bearish } = session(mirrorPowerOf3Fixture(bars), asOf)

  assert.equal(bearish.bias, "bearish")
  assert.equal(bearish.expectedPath, "Open → High → Low")
  assert.equal(bearish.manipulation?.time, start + 7 * HOUR)
  assert.equal(bearish.manipulation?.sweepPrice, 100.4)
  assert.equal(bearish.manipulation?.price, 100.4)
  assert.equal(bearish.manipulation?.status, "reclaimed")
  assert.equal(bearish.trade?.direction, "bearish")
  assert.equal(bearish.trade?.time, start + 10 * HOUR)
  assert.equal(bearish.trade?.price, 98.8)
  assert.ok(Math.abs(bearish.trade!.stop - 100.50521932939446) < 1e-9)
  assert.equal(bearish.trade?.target, 98.6)
  assertStopMatchesManipulation(bearish)
  assert.equal(bearish.distribution?.time, start + 10 * HOUR)
})

test("bearish high sweep records M before a separate later reclaim and next eligible entry", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const mirrored = mirrorPowerOf3Fixture(bars)
  const sweepIndex = mirrored.findIndex((item) => item.time === start + 7 * HOUR)
  // High 100.4 sweeps 99.7, but close 99.8 has not reclaimed. The existing
  // 08:00 candle then closes at 98.9, providing a separate closed reclaim.
  mirrored[sweepIndex] = po3Bar(start + 7 * HOUR, 99.2, 100.4, 98.8, 99.8)
  const { session: bearish } = session(mirrored, asOf)

  assert.equal(bearish.manipulation?.time, start + 7 * HOUR)
  assert.equal(bearish.manipulation?.sweepPrice, 100.4)
  assert.equal(bearish.manipulation?.price, 100.4)
  assert.equal(bearish.manipulation?.reclaimTime, start + 8 * HOUR)
  assert.equal(bearish.manipulation?.reclaimPrice, 98.9)
  assert.equal(bearish.manipulation?.status, "reclaimed")
  assert.equal(bearish.trade?.time, start + 10 * HOUR)
  assert.equal(bearish.trade?.price, 98.8)
  assert.ok(Math.abs(bearish.trade!.stop - 100.50521932939446) < 1e-9)
  assertStopMatchesManipulation(bearish)
})

test("a later extreme moves the stop without rewriting the first M timestamp or price", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const at = (hour: number, bar: OhlcBar) => {
    const index = bars.findIndex((item) => item.time === start + hour * HOUR)
    assert.ok(index >= 0)
    bars[index] = bar
  }
  at(7, po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100))
  at(8, po3Bar(start + 8 * HOUR, 100, 100.8, 99.2, 100.1))
  at(9, po3Bar(start + 9 * HOUR, 100.1, 101.5, 100.0, 101.2))
  const { session: extended } = session(bars, asOf)

  assert.equal(extended.manipulation?.time, start + 7 * HOUR)
  assert.equal(extended.manipulation?.sweepPrice, 99.6)
  assert.equal(extended.manipulation?.extremeTime, start + 8 * HOUR)
  assert.equal(extended.manipulation?.price, 99.2)
  assert.equal(extended.manipulation?.reclaimTime, start + 9 * HOUR)
  assert.equal(extended.phases.M.time, start + 7 * HOUR)
  assert.equal(extended.phases.M.price, 99.6)
  assert.equal(extended.trade?.time, start + 10 * HOUR)
  assert.ok(Math.abs(extended.manipulation!.stop - 99.09478067060554) < 1e-9)
  assertStopMatchesManipulation(extended)
})

test("a sweep without any later reclaim records M and stop but no entry", () => {
  const { bars, start } = powerOf3Fixture()
  const sweepIndex = bars.findIndex((item) => item.time === start + 7 * HOUR)
  bars[sweepIndex] = po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100)
  // End at 08:00 so no later fixture candle can supply a reclaim or entry.
  const unreclaimed = bars.filter((item) => item.time <= start + 7 * HOUR)
  const { session: failed } = session(unreclaimed, start * 1000 + 8 * HOUR * 1000)

  assert.equal(failed.manipulation?.time, start + 7 * HOUR)
  assert.equal(failed.manipulation?.sweepPrice, 99.6)
  assert.equal(failed.manipulation?.price, 99.6)
  assert.ok(Math.abs(failed.manipulation!.stop - 99.49478067060554) < 1e-9)
  assert.equal(failed.manipulation?.status, "awaiting-reclaim")
  assert.equal(failed.manipulation?.reclaimTime, null)
  assert.equal(failed.trade, null)
  assert.equal(failed.distribution, null)
  assertStopMatchesManipulation(failed)
  assert.match(failed.reason, /awaiting close back above/i)
  assert.notEqual(failed.status, "entered")
})

test("counter-bias sweep is flagged as a conflict and never creates a trade", () => {
  const { bars, start } = powerOf3Fixture()
  const mirrored = mirrorPowerOf3Fixture(bars)
  const index = mirrored.findIndex((item) => item.time === start + 7 * HOUR)
  // Bearish bias expects a high sweep. Instead this wick sweeps the 98.6 low
  // to 98.0 and closes back above it: a counter-bias low sweep + reclaim.
  mirrored[index] = po3Bar(start + 7 * HOUR, 99.2, 99.4, 98.0, 99.2)
  const counterOnly = mirrored.filter((item) => item.time <= start + 7 * HOUR)
  const { session: conflict } = session(counterOnly, start * 1000 + 8 * HOUR * 1000)

  assert.equal(conflict.bias, "bearish")
  assert.equal(conflict.manipulation, null)
  assert.equal(conflict.trade, null)
  assert.equal(conflict.status, "bias-conflict")
  assert.equal(conflict.phases.M.status, "bias-conflict")
  assert.equal(conflict.conflicts.length, 1)
  assert.equal(conflict.conflicts[0].side, "low")
  assert.equal(conflict.conflicts[0].price, 98)
  assert.equal(conflict.conflicts[0].reclaimed, true)
  assert.match(conflict.reason, /bias conflict/i)
})

test("a session with fewer than seven candles has explicit reasons and no M, entry or stop", () => {
  const { bars, start } = powerOf3Fixture()
  const short = bars.filter((item) => item.time < start || item.time <= start + 5 * HOUR)
  const { session: partial } = session(short, start * 1000 + 6 * HOUR * 1000)

  assert.equal(partial.candleCount, 6)
  assert.equal(partial.closedCandleCount, 6)
  assert.equal(partial.accumulation, null)
  assert.equal(partial.manipulation, null)
  assert.equal(partial.trade?.stop ?? null, null)
  assert.equal(partial.trade, null)
  assert.match(partial.reason, /only 6 closed candles/i)
  assert.match(partial.reason, /at least 7/i)
})

test("non-trading weekend days never create sessions or chart candles", () => {
  const { bars, asOf } = powerOf3Fixture()
  const sunday = analyzePowerOf3(bars, { asOf })
  assert.equal(sunday.sessions.some((item) => item.key === "2026-12-13"), false)
  assert.ok(sunday.candles.every((bar) => ![0, 6].includes(new Date(bar.time * 1000).getUTCDay())))

  // Shift the Monday setup to Saturday 2026-12-19. It must not become the
  // latest session even when all of its timestamps are before asOf.
  const shift = 5 * 24 * HOUR
  const saturdayBars = bars.map((bar) => ({ ...bar, time: bar.time + shift }))
  const saturday = analyzePowerOf3(saturdayBars, { asOf: asOf + shift * 1000 })
  assert.equal(saturday.sessions.some((item) => item.key === "2026-12-19"), false)
  assert.equal(saturday.sessions.some((item) => item.key === "2026-12-14"), false)
  assert.ok(saturday.candles.every((bar) => ![0, 6].includes(new Date(bar.time * 1000).getUTCDay())))
})

test("a Friday session is ended after the weekend even when it is the latest eligible session", () => {
  const { bars, start } = powerOf3Fixture()
  const shift = 4 * 24 * HOUR // Monday 14 Dec -> Friday 18 Dec.
  const fridayBars = bars
    .filter((item) => item.time <= start + 7 * HOUR)
    .map((item) => ({ ...item, time: item.time + shift }))
  const sweepIndex = fridayBars.findIndex((item) => item.time === start + shift + 7 * HOUR)
  fridayBars[sweepIndex] = po3Bar(start + shift + 7 * HOUR, 100.8, 101.2, 99.6, 100)

  const { session: friday } = session(fridayBars, Date.parse("2026-12-19T00:00:00Z"), "2026-12-18")
  assert.equal(friday.manipulation?.status, "awaiting-reclaim")
  assert.equal(friday.status, "no-trade")
  assert.equal(friday.phases.D.status, "no-trade")
  assert.match(friday.phases.D.reason, /session ended/i)
})

test("a degenerate 0.22-wide weekday range is rejected by the 0.1 ATR minimum", () => {
  const start = day("2026-12-14T00:00:00Z")
  const bars: OhlcBar[] = []
  // Expensive true ranges make ATR about 20, so 0.1 ATR is about 2.0 and the
  // 0.22 accumulation is unambiguously degenerate rather than merely small.
  for (let i = 0; i < 20; i++) {
    bars.push(po3Bar(start - 72 * HOUR + i * HOUR, 100, 110, 90, 100))
  }
  bars.push(
    po3Bar(start, 100, 101, 99, 100.2),
    po3Bar(start + HOUR, 100.2, 101.2, 100, 100.4),
    po3Bar(start + 2 * HOUR, 100.4, 101.4, 100.2, 100.8),
    po3Bar(start + 3 * HOUR, 100.10, 100.22, 100.00, 100.05),
    po3Bar(start + 4 * HOUR, 100.05, 100.20, 100.01, 100.10),
    po3Bar(start + 5 * HOUR, 100.10, 100.22, 100.02, 100.06),
    po3Bar(start + 6 * HOUR, 100.06, 100.18, 100.01, 100.10),
    po3Bar(start + 7 * HOUR, 100.10, 100.30, 99.90, 100.10),
  )
  const { session: degenerate } = session(bars, start * 1000 + 11 * HOUR * 1000, "2026-12-14", { debug: true })

  assert.equal(degenerate.accumulation, null)
  assert.equal(degenerate.manipulation, null)
  assert.equal(degenerate.trade, null)
  assert.match(degenerate.reason, /below minimum/i)
  assert.ok(degenerate.debug?.accumulationWindows.some((window) => !window.pass && window.failReasons.join(" ").match(/below minimum/i)))
})

test("windows with missing candles are rejected and traced", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const missing = bars.filter((item) => item.time !== start + 5 * HOUR)
  const { session: traced } = session(missing, asOf, "2026-12-14", { debug: true })
  const gapWindows = traced.debug?.accumulationWindows.filter((window) => window.missingCandles > 0) ?? []
  assert.ok(gapWindows.length > 0)
  assert.ok(gapWindows.every((window) => !window.pass && window.failReasons.some((reason) => /missing candle/i.test(reason))))
})

test("a forming sweep is displayed as pending and cannot confirm M or entry", () => {
  const { bars, start } = powerOf3Fixture()
  const asOf = start * 1000 + 7.5 * HOUR * 1000
  const { result, session: forming } = session(bars, asOf, "2026-12-14", { debug: true })

  assert.equal(forming.manipulation, null)
  assert.equal(forming.pendingManipulation?.time, start + 7 * HOUR)
  assert.equal(forming.pendingManipulation?.status, "pending")
  assert.equal(forming.trade, null)
  assert.equal(forming.phases.M.status, "pending")
  assert.match(forming.reason, /forming/i)
  assert.ok(forming.debug?.levelBreaks.some((item) => item.pending && item.side === "expected"))
  assert.ok(result.candles.some((bar) => bar.time === start + 7 * HOUR))
  assert.ok(result.candles.every((bar) => bar.time * 1000 <= asOf))
})

test("a later forming sweep stays pending without rewriting confirmed M or its stop", () => {
  const { bars, start } = powerOf3Fixture()
  const at = (hour: number, bar: OhlcBar) => {
    const index = bars.findIndex((item) => item.time === start + hour * HOUR)
    bars[index] = bar
  }
  at(7, po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100))
  at(8, po3Bar(start + 8 * HOUR, 100, 100.8, 99.2, 100.1))
  const forming = bars.filter((item) => item.time <= start + 8 * HOUR)
  const { session: current } = session(forming, start * 1000 + 8.5 * HOUR * 1000)

  assert.equal(current.manipulation?.time, start + 7 * HOUR)
  assert.equal(current.manipulation?.sweepPrice, 99.6)
  assert.equal(current.manipulation?.price, 99.6)
  assert.equal(current.pendingManipulation?.time, start + 8 * HOUR)
  assert.equal(current.pendingManipulation?.sweepPrice, 99.2)
  assert.equal(current.pendingManipulation?.status, "pending")
  assert.equal(current.trade, null)
  assertStopMatchesManipulation(current)
})

test("future candles cannot leak into an earlier chart render", () => {
  const { bars, start } = powerOf3Fixture()
  const earlyAsOf = Date.parse("2026-12-14T09:30:00Z")
  const { result, session: early } = session(bars, earlyAsOf)

  assert.ok(early.manipulation, "the 07:00 reclaim is already known at 09:30")
  assert.equal(early.trade, null)
  assert.equal(early.distribution, null)
  assert.notEqual(early.status, "entered")
  assert.equal(early.status, "ready")
  assert.match(early.reason, /scheduled for the 10:00 open/i)
  assert.ok(start + 10 * HOUR > earlyAsOf / 1000)
  assert.ok(result.candles.every((bar) => bar.time * 1000 <= earlyAsOf))
})

test("missing 10:00 or next-open candles are rejected instead of skipped", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const missingTen = bars.filter((item) => item.time !== start + 10 * HOUR)
  const { session: noTen } = session(missingTen, asOf)
  assert.equal(noTen.manipulation?.reclaimTime, start + 7 * HOUR)
  assert.equal(noTen.trade, null)
  assert.match(noTen.reason, /10:00 candle is missing/i)

  const lateReclaim = bars.map((item) => ({ ...item }))
  const at = (hour: number, bar: OhlcBar) => {
    const index = lateReclaim.findIndex((item) => item.time === start + hour * HOUR)
    lateReclaim[index] = bar
  }
  at(7, po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100))
  at(8, po3Bar(start + 8 * HOUR, 100, 100.8, 99.8, 100.1))
  at(9, po3Bar(start + 9 * HOUR, 100.1, 100.9, 99.9, 100.2))
  // 10:00 closes back above 100.3, so the exact next open is 11:00.
  const withoutEleven = lateReclaim.filter((item) => item.time !== start + 11 * HOUR)
  const { session: noEleven } = session(withoutEleven, asOf)
  assert.equal(noEleven.manipulation?.reclaimTime, start + 10 * HOUR)
  assert.equal(noEleven.trade, null)
  assert.match(noEleven.reason, /next-open candle at 2026-12-14T11:00:00.000Z is missing/i)
})

test("New York session uses local midnight and 10:00 across UTC timestamps", () => {
  const { bars, asOf } = powerOf3Fixture()
  const offset = 5 * HOUR // December: New York is UTC-5.
  const shifted = bars.map((item) => ({ ...item, time: item.time + offset }))
  const { session: local } = session(shifted, asOf + offset * 1000, "2026-12-14", {
    timeZone: "America/New_York",
  })

  assert.equal(local.bias, "bullish")
  assert.equal(local.openTime, day("2026-12-14T05:00:00Z"))
  assert.equal(local.entryWindowTime, day("2026-12-14T15:00:00Z"))
  assert.equal(local.trade?.time, day("2026-12-14T15:00:00Z"))
  assert.equal(local.trade?.direction, "bullish")
})

test("debug JSON includes UTC bounds, OHLC, ATR, window indexes, wick breaks and reclaim", () => {
  const { bars, asOf } = powerOf3Fixture()
  const { session: traced } = session(bars, asOf, "2026-12-14", { debug: true })
  const debug = traced.debug
  assert.ok(debug)
  assert.equal(debug.utcBounds.start, "2026-12-14T00:00:00.000Z")
  assert.equal(debug.utcBounds.end, "2026-12-15T00:00:00.000Z")
  assert.equal(debug.atrPeriod, PO3_ATR_PERIOD)
  assert.equal(debug.candles[0].open, 100)
  assert.equal(debug.biasCandles.length, 3)
  assert.equal(debug.biasResult.bias, "bullish")
  assert.equal(debug.expectedSweepSide, "low")
  const accumulation = debug.accumulationWindows.find((window) => window.pass)
  assert.ok(accumulation)
  assert.equal(accumulation.startIndex, 27)
  assert.equal(accumulation.endIndex, 30)
  assert.ok(accumulation.threshold > accumulation.width)
  assert.ok(accumulation.minWidth < accumulation.width)
  assert.ok(debug.levelBreaks.some((item) => item.side === "expected" && item.wick === 99.6 && item.rangeEdge === 100.3))
  assert.equal(debug.reclaimCandle?.closed, true)
  assert.equal(debug.manipulationRecorded, true)
  assert.match(debug.reason, /LONG|D confirmed/)
})

test("a partial cache window never invents a session open", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const partial = bars.filter((item) => item.time < start || item.time >= start + 2 * HOUR)
  const result = analyzePowerOf3(partial, { asOf })
  assert.equal(result.sessions.some((item) => item.key === "2026-12-14"), false)
})

test("entry hour must follow the same-day session open", () => {
  const { bars, asOf } = powerOf3Fixture()
  assert.throws(
    () => analyzePowerOf3(bars, { asOf, sessionOpenHour: 10, entryHour: 10 }),
    /entry hour must be after/,
  )
})
