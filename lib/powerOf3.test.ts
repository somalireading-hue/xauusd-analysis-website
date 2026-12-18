import test from "node:test"
import assert from "node:assert/strict"

import { analyzePowerOf3 } from "./powerOf3"
import type { OhlcBar } from "./indicators"
import {
  HOUR,
  day,
  mirrorPowerOf3Fixture,
  po3Bar,
  powerOf3Fixture,
} from "./powerOf3.fixtures"

function session(bars: OhlcBar[], asOf: number, key = "2026-12-14", options: Parameters<typeof analyzePowerOf3>[1] = {}) {
  const result = analyzePowerOf3(bars, { asOf, ...options })
  const found = result.sessions.find((item) => item.key === key)
  assert.ok(found, `missing session ${key}`)
  return { result, session: found }
}

test("bullish open-low-high setup marks accumulation, manipulation, 10:00 entry and distribution", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const { result, session: bullish } = session(bars, asOf)

  assert.equal(bullish.bias, "bullish")
  assert.equal(bullish.expectedPath, "Open → Low → High")
  assert.equal(bullish.accumulation?.startTime, start + 3 * HOUR)
  assert.equal(bullish.accumulation?.endTime, start + 6 * HOUR)
  assert.equal(bullish.manipulation?.time, start + 7 * HOUR)
  assert.equal(bullish.manipulation?.price, 99.6)
  assert.equal(bullish.trade?.direction, "bullish")
  assert.equal(bullish.trade?.time, start + 10 * HOUR)
  assert.equal(bullish.trade?.price, 101.2)
  assert.equal(bullish.trade?.entryType, "entry-window-open")
  assert.ok((bullish.trade?.stop ?? 0) < 99.6)
  assert.equal(bullish.trade?.target, 101.4)
  assert.equal(bullish.distribution?.time, start + 10 * HOUR)
  assert.equal(bullish.status, "distributing")
  assert.equal(result.tradeCount, 1)
})

test("bearish setup is the exact open-high-low mirror", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const { session: bearish } = session(mirrorPowerOf3Fixture(bars), asOf)

  assert.equal(bearish.bias, "bearish")
  assert.equal(bearish.expectedPath, "Open → High → Low")
  assert.equal(bearish.manipulation?.time, start + 7 * HOUR)
  assert.equal(bearish.manipulation?.price, 100.4)
  assert.equal(bearish.trade?.direction, "bearish")
  assert.equal(bearish.trade?.time, start + 10 * HOUR)
  assert.equal(bearish.trade?.price, 98.8)
  assert.ok((bearish.trade?.stop ?? 0) > 100.4)
  assert.equal(bearish.trade?.target, 98.6)
  assert.equal(bearish.distribution?.time, start + 10 * HOUR)
})

test("a sweep without a reclaim does not create a trade", () => {
  const { bars, start, asOf } = powerOf3Fixture()
  const index = bars.findIndex((item) => item.time === start + 7 * HOUR)
  bars[index] = po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100)

  const { session: failed } = session(bars, asOf)
  assert.equal(failed.trade, null)
  assert.equal(failed.manipulation, null)
  assert.notEqual(failed.status, "entered")
  assert.notEqual(failed.status, "distributing")
})

test("future candles cannot leak into an earlier chart render", () => {
  const { bars, start } = powerOf3Fixture()
  const earlyAsOf = Date.parse("2026-12-14T09:30:00Z")
  const { session: early } = session(bars, earlyAsOf)

  assert.ok(early.manipulation, "the 07:00 reclaim is already known at 09:30")
  assert.equal(early.trade, null)
  assert.equal(early.distribution, null)
  assert.notEqual(early.status, "entered")
  assert.ok(start + 10 * HOUR > earlyAsOf / 1000)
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
