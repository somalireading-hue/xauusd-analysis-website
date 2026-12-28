import test from "node:test"
import assert from "node:assert/strict"

import { fptMarketState, isSpotMarketClosedNy } from "./fptFreshness"
import { nyEpoch } from "./module2"

const at = (date: string, h: number, m = 0) => nyEpoch(date, h, m)

test("freshness: fresh closed bar during open market is LIVE (never inferred from session window alone)", () => {
  // Wednesday 2026-01-14 10:03 NY, last 5m bar started 10:00 NY.
  assert.equal(
    fptMarketState({ lastBarTime: at("2026-01-14", 10, 0), intervalSec: 300, nowSec: at("2026-01-14", 10, 3), viewingHistorical: false }),
    "LIVE",
  )
})

test("freshness: ageing bars degrade LIVE -> DELAYED -> STALE while the market is open", () => {
  const last = at("2026-01-14", 9, 30)
  assert.equal(
    fptMarketState({ lastBarTime: last, intervalSec: 300, nowSec: at("2026-01-14", 10, 3), viewingHistorical: false }),
    "DELAYED", // 33 min old
  )
  assert.equal(
    fptMarketState({ lastBarTime: last, intervalSec: 300, nowSec: at("2026-01-14", 12, 3), viewingHistorical: false }),
    "STALE", // 2.5 h old, market open
  )
})

test("freshness: no bars can never be LIVE", () => {
  assert.equal(
    fptMarketState({ lastBarTime: null, intervalSec: 300, nowSec: at("2026-01-14", 10, 0), viewingHistorical: false }),
    "STALE",
  )
})

test("freshness: weekend and daily-break closes are MARKET CLOSED regardless of last bar age", () => {
  const friLast = at("2026-01-16", 16, 55)
  assert.equal(isSpotMarketClosedNy(at("2026-01-16", 17, 30)), true) // Fri 17:30
  assert.equal(isSpotMarketClosedNy(at("2026-01-17", 12, 0)), true) // Sat
  assert.equal(isSpotMarketClosedNy(at("2026-01-18", 17, 30)), true) // Sun before reopen
  assert.equal(isSpotMarketClosedNy(at("2026-01-14", 17, 30)), true) // Wed daily break
  assert.equal(
    fptMarketState({ lastBarTime: friLast, intervalSec: 300, nowSec: at("2026-01-17", 12, 0), viewingHistorical: false }),
    "MARKET CLOSED",
  )
  assert.equal(
    fptMarketState({ lastBarTime: friLast, intervalSec: 300, nowSec: at("2026-01-14", 17, 30), viewingHistorical: false }),
    "MARKET CLOSED",
  )
})

test("freshness: Sunday reopen and Friday session are open; EDT offsets respected", () => {
  assert.equal(isSpotMarketClosedNy(at("2026-01-18", 18, 30)), false) // Sun 18:30 EST open
  assert.equal(isSpotMarketClosedNy(at("2026-01-16", 16, 59)), false) // Fri 16:59 still open
  // DST spring-forward Sunday 2026-03-08: 18:30 EDT is after reopen.
  assert.equal(isSpotMarketClosedNy(at("2026-03-08", 18, 30)), false)
  assert.equal(isSpotMarketClosedNy(at("2026-03-08", 17, 30)), true)
  // Fresh bar right after the EDT Sunday reopen => LIVE.
  assert.equal(
    fptMarketState({ lastBarTime: at("2026-03-08", 18, 25), intervalSec: 300, nowSec: at("2026-03-08", 18, 30), viewingHistorical: false }),
    "LIVE",
  )
})

test("freshness: viewing a past session is HISTORICAL even with a live feed", () => {
  assert.equal(
    fptMarketState({ lastBarTime: at("2026-01-14", 10, 0), intervalSec: 300, nowSec: at("2026-01-14", 10, 3), viewingHistorical: true }),
    "HISTORICAL",
  )
})
