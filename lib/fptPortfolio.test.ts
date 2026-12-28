import test from "node:test"
import assert from "node:assert/strict"

import {
  simulateFptPortfolio,
  type FptSetupId,
  type FptTrade,
} from "./fpt"

function mkTrade(over: Partial<FptTrade> & { entryTime: number; exitTime: number; resultR: number }): FptTrade {
  return {
    strategyId: "fpt_fair_price_theory_v1",
    sessionDate: "2026-01-13",
    setupId: "fpt-6pm-continuation",
    family: "6PM",
    kind: "continuation",
    instrument: "XAU/USD",
    provider: "cTrader",
    isSundayReopen: false,
    r6: 100,
    r8: 100,
    direction: "bullish",
    signalTime: over.entryTime - 3600,
    entryPrice: 100,
    filledEntryPrice: 100,
    stopPrice: 99,
    targetPrice: 102,
    risk: 1,
    reward: 2,
    rewardRisk: 2,
    spread: 0.3,
    slippage: 0.05,
    exitPrice: 100,
    filledExitPrice: 100,
    exitReason: "take-profit",
    closed: true,
    maeR: 0.5,
    mfeR: 1,
    holdingBars: 4,
    ...over,
  } as FptTrade
}

test("portfolio: simultaneous signals — deterministic setup-order winner, loser skipped (no double risk)", () => {
  const a = mkTrade({ entryTime: 1000, exitTime: 5000, resultR: 2, setupId: "fpt-6pm-continuation" })
  const b = mkTrade({
    entryTime: 1000,
    exitTime: 5000,
    resultR: 3,
    setupId: "fpt-asian-continuation",
    family: "Asian",
  })
  // Deliberately reversed input order: selection must be by setup definition order, not arrival.
  const r = simulateFptPortfolio([b, a])
  assert.equal(r.policy, "single-position")
  assert.equal(r.accepted.length, 1)
  assert.equal(r.accepted[0].setupId, "fpt-6pm-continuation")
  assert.equal(r.skipped.length, 1)
  assert.equal(r.skipped[0].trade.setupId, "fpt-asian-continuation")
  assert.equal(r.skipped[0].reason, "overlap-single-position")
  assert.equal(r.metrics.netR, 2) // B's +3R must NOT be double-counted
  assert.equal(r.metrics.trades, 1)
})

test("portfolio: overlapping trade skipped; later non-overlapping trade accepted; equity from accepted only", () => {
  const a = mkTrade({ entryTime: 1000, exitTime: 5000, resultR: 2 })
  const b = mkTrade({ entryTime: 3000, exitTime: 9000, resultR: 4, setupId: "fpt-6pm-reversion", kind: "reversion" })
  const c = mkTrade({ entryTime: 5001, exitTime: 9000, resultR: -1, setupId: "fpt-asian-reversion", family: "Asian", kind: "reversion" })
  const r = simulateFptPortfolio([c, b, a])
  assert.deepEqual(r.accepted.map((t) => t.resultR), [2, -1])
  assert.deepEqual(r.skipped.map((s) => s.trade.resultR), [4])
  assert.equal(r.metrics.netR, 1)
  assert.equal(r.metrics.trades, 2)
  assert.deepEqual(r.equity, [
    { time: 5000, cumR: 2 },
    { time: 9000, cumR: 1 },
  ])
})

test("portfolio: entry in the same bar as another trade's exit counts as overlapping (conservative)", () => {
  const a = mkTrade({ entryTime: 1000, exitTime: 5000, resultR: 1 })
  const sameBar = mkTrade({ entryTime: 5000, exitTime: 9000, resultR: 1, setupId: "fpt-6pm-reversion", kind: "reversion" })
  const nextBar = mkTrade({ entryTime: 5001, exitTime: 9000, resultR: 1, setupId: "fpt-asian-reversion", family: "Asian", kind: "reversion" })
  const r = simulateFptPortfolio([a, sameBar, nextBar])
  assert.equal(r.accepted.length, 2) // a + nextBar
  assert.equal(r.skipped.length, 1)
  assert.equal(r.skipped[0].trade.entryTime, 5000)
})

test("portfolio: unresolved accepted trade occupies the slot but is excluded from realised metrics/equity", () => {
  const a = mkTrade({ entryTime: 1000, exitTime: 10000, resultR: 2 })
  const open = mkTrade({
    entryTime: 20000,
    exitTime: 30000,
    resultR: 5,
    closed: false,
    exitReason: "unresolved-data-end",
    setupId: "fpt-asian-continuation",
    family: "Asian",
  })
  const blocked = mkTrade({ entryTime: 25000, exitTime: 40000, resultR: 7, setupId: "fpt-asian-reversion", family: "Asian", kind: "reversion" })
  const after = mkTrade({ entryTime: 30001, exitTime: 40000, resultR: -1 })
  const r = simulateFptPortfolio([blocked, after, open, a])
  assert.deepEqual(r.accepted.map((t) => t.resultR), [2, 5, -1])
  assert.deepEqual(r.skipped.map((s) => s.trade.resultR), [7])
  assert.equal(r.metrics.trades, 2)
  assert.equal(r.metrics.unresolved, 1)
  assert.equal(r.metrics.netR, 1)
  assert.deepEqual(r.equity.map((p) => p.cumR), [2, 1])
})

test("portfolio: accepted trades never overlap (aggregate risk invariant) on a busy synthetic tape", () => {
  const setups: FptSetupId[] = ["fpt-6pm-continuation", "fpt-6pm-reversion", "fpt-asian-continuation", "fpt-asian-reversion"]
  const trades: FptTrade[] = []
  for (let i = 0; i < 40; i++) {
    const entry = i * 1000
    trades.push(
      mkTrade({
        entryTime: entry,
        exitTime: entry + 2500,
        resultR: i % 3 === 0 ? 2 : -1,
        setupId: setups[i % 4],
        sessionDate: `2026-01-${String(10 + Math.floor(i / 8)).padStart(2, "0")}`,
      }),
    )
  }
  const r = simulateFptPortfolio([...trades].reverse())
  assert.equal(r.accepted.length + r.skipped.length, 40)
  for (let i = 1; i < r.accepted.length; i++) {
    assert.ok(r.accepted[i].entryTime > r.accepted[i - 1].exitTime, `overlap at ${i}`)
  }
  // Deterministic: same input in original order yields identical acceptance set.
  const r2 = simulateFptPortfolio(trades)
  assert.deepEqual(
    r2.accepted.map((t) => t.entryTime),
    r.accepted.map((t) => t.entryTime),
  )
  // Equity endpoint equals sum of accepted closed R.
  const sum = r.accepted.reduce((acc, t) => acc + t.resultR, 0)
  assert.equal(r.equity[r.equity.length - 1].cumR, sum)
})
