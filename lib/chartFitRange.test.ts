import assert from "node:assert/strict"
import test from "node:test"

import { recentCandleLogicalRange } from "./chartFitRange"

test("recentCandleLogicalRange shows only the last 40 closed bars plus forming with a small right gap", () => {
  // 199 provider closed bars on main series logical indices 0..198, forming at logical 199.
  const range = recentCandleLogicalRange(199, 198, 199)
  assert.ok(range)
  assert.deepEqual(range, { from: 159, to: 202 })

  // lightweight-charts autoscale takes bars from Math.floor(from) to Math.ceil(to).
  // Because `from` is an exact integer bar index, bar 158 (an older bar just off the
  // left edge) is never included, so older ~3787 highs cannot pull the axis up.
  assert.ok(Number.isInteger(range.from))
  assert.equal(Math.floor(range.from), 159)

  const closedIndices: number[] = []
  for (let i = 0; i < 199; i++) {
    if (i >= Math.floor(range.from) && i <= Math.ceil(range.to)) closedIndices.push(i)
  }
  assert.equal(closedIndices.length, 40)
  assert.equal(closedIndices[0], 159)
  assert.equal(closedIndices[closedIndices.length - 1], 198)
  // Forming bar at logical index 199 sits inside the window with ~3 bar slots after it.
  assert.ok(199 >= range.from && 199 <= range.to)
  assert.equal(Math.round(range.to - 199), 3)
})

test("recentCandleLogicalRange excludes older bars with extreme off-screen highs in simulated autoscale", () => {
  // Simulate 199 provider bars where Dec 14–22 midday bars have highs ~3800, while
  // the recent window (indices 159..198) only trades between 3575.5 and 3663.
  const lows = Array.from({ length: 199 }, (_, i): number => (i < 159 ? 3680 : 3580))
  const highs = Array.from({ length: 199 }, (_, i): number => (i < 159 ? 3800 - (i % 7) : 3620))
  lows[170] = 3575.5
  highs[185] = 3663.0

  const range = recentCandleLogicalRange(199, 198, 199)!
  let lo = Infinity
  let hi = -Infinity
  for (let i = 0; i < lows.length; i++) {
    if (i >= Math.floor(range.from) && i <= Math.ceil(range.to)) {
      lo = Math.min(lo, lows[i])
      hi = Math.max(hi, highs[i])
    }
  }
  assert.equal(lo, 3575.5)
  assert.equal(hi, 3663.0)
  assert.ok(hi < 3700, "off-screen 3800 highs never enter the candle-only price range")
})

test("recentCandleLogicalRange handles fewer bars, missing forming, and empty input", () => {
  assert.deepEqual(recentCandleLogicalRange(12, 11, 12), { from: 0, to: 15 })
  assert.deepEqual(recentCandleLogicalRange(50, 49, null), { from: 10, to: 52 })
  assert.deepEqual(recentCandleLogicalRange(5, undefined, null), { from: 0, to: 7 })
  assert.deepEqual(
    recentCandleLogicalRange(100, 99, 100, { closedBars: 25, rightGapBars: 2 }),
    { from: 75, to: 102 },
  )
  assert.deepEqual(recentCandleLogicalRange(0, null, 0), { from: 0, to: 3 })
  assert.equal(recentCandleLogicalRange(0, null, null), null)
})
