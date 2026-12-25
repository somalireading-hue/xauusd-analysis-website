/**
 * PR #15 regression suite — PR #13 futures-trade-count proxy defect.
 *
 * The defect: when the COMEX futures trade count was unavailable, the engine
 * substituted the spot XAU/USD tick count as the futures transaction
 * denominator, fabricating an average futures trade size. Spot ticks are
 * broker quote updates, not futures executions — the two must never mix.
 *
 * These tests prove the substitution cannot happen again, at both the
 * per-bar metrics level and the merged venue-bar level.
 */
import assert from "node:assert/strict"
import test from "node:test"
import {
  computeFuturesMetrics,
  computeGoldVenueBars,
} from "../lib/gold-intensity/math"
import type { RawVenueBar } from "../lib/gold-intensity/types"

test("computeFuturesMetrics: missing futures trade count keeps avgSizeOz null", () => {
  const m = computeFuturesMetrics({ contracts: 10, tradeCount: null })
  assert.equal(m.volOz, 1000) // futures volume from contracts is legitimate
  assert.equal(m.avgSizeOz, null)
  assert.equal(m.effectiveTradeCount, null)
  assert.equal(m.sizeMode, "BAR_PROXY")
})

test("computeFuturesMetrics: undefined trade count also stays null", () => {
  const m = computeFuturesMetrics({ contracts: 10 })
  assert.equal(m.avgSizeOz, null)
  assert.equal(m.effectiveTradeCount, null)
})

test("computeFuturesMetrics: explicit futures trade count still works", () => {
  const m = computeFuturesMetrics({ contracts: 10, tradeCount: 40 })
  assert.equal(m.avgSizeOz, 25) // 1000 oz / 40 trades
  assert.equal(m.effectiveTradeCount, 40)
})

test("computeGoldVenueBars: spot ticks never become futures_trade_count or avg_size_oz", () => {
  const bars: RawVenueBar[] = [
    {
      bucketTs: "2026-12-24T12:00:00.000Z",
      spotOpen: 3630, spotHigh: 3632, spotLow: 3629, spotClose: 3631,
      spotTickCount: 500, // plenty of spot ticks…
      futuresOpen: 3635, futuresHigh: 3637, futuresLow: 3634, futuresClose: 3636,
      futuresContracts: 10,
      futuresTradeCount: null, // …but NO futures trade count
    },
    {
      bucketTs: "2026-12-24T12:05:00.000Z",
      spotOpen: 3631, spotHigh: 3633, spotLow: 3630, spotClose: 3632,
      spotTickCount: 700,
      futuresOpen: 3636, futuresHigh: 3638, futuresLow: 3635, futuresClose: 3637,
      futuresContracts: 12,
      futuresTradeCount: null,
    },
  ]
  const rows = computeGoldVenueBars(bars)
  assert.equal(rows.length, 2)
  for (const row of rows) {
    // The spot tick count is preserved under its own identity…
    assert.equal(typeof row.spot_tick_count, "number")
    // …and never leaks into the futures fields.
    assert.equal(row.futures_trade_count, null)
    assert.equal(row.avg_size_oz, null)
    // Futures volume/intensity from contracts remain available.
    assert.equal(typeof row.futures_vol_oz, "number")
    assert.equal(typeof row.futures_intensity, "number")
  }
})

test("computeGoldVenueBars: explicit futures trade count flows through unchanged", () => {
  const bars: RawVenueBar[] = [
    {
      bucketTs: "2026-12-24T12:00:00.000Z",
      spotTickCount: 500,
      futuresContracts: 10,
      futuresTradeCount: 40,
    },
  ]
  const rows = computeGoldVenueBars(bars)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].futures_trade_count, 40)
  assert.equal(rows[0].avg_size_oz, 25)
  assert.equal(rows[0].spot_tick_count, 500)
})
