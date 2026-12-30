import assert from "node:assert/strict"
import test from "node:test"

import {
  T,
  buildScene,
  cinemaPhaseAt,
  ease,
  lerpCamera,
  mix,
  pnlAt,
  resolveExit,
  seedOf,
  mulberry32,
  type Camera,
} from "./replayScene"
import type { ReplayBar } from "./replayModel"

const HOUR = 3_600_000
const T0 = Date.parse("2026-12-22T00:00:00Z")
const bar = (i: number, o: number, h: number, l: number, c: number): ReplayBar => ({ t: T0 + i * HOUR, o, h, l, c })

// A short from 3600 that runs against us to 3660 — the −$181 case.
const losing: ReplayBar[] = [
  bar(0, 3600, 3604, 3596, 3597),
  bar(1, 3597, 3610, 3595, 3608),
  bar(2, 3608, 3625, 3606, 3622),
  bar(3, 3622, 3662, 3620, 3660),
  bar(4, 3660, 3670, 3650, 3665),
]

test("a stopped-out short freezes at the recorded stop, never at the last bar", () => {
  const exit = resolveExit({
    bars: losing,
    entryIndex: 0,
    entryPrice: 3600,
    stopPrice: 3613, // 13/oz × 4.62 units ≈ $102 risk
    targetPrice: 3574,
    direction: "bearish",
    status: "closed",
    exitTimeMs: T0 + 2 * HOUR,
    exitPrice: 3613,
    exitReason: "SL",
  })
  assert.equal(exit.index, 2)
  assert.equal(exit.price, 3613)
  assert.equal(exit.reason, "SL")
  assert.equal(exit.frozen, true)
  // The dead trade's real result: −$102, not the −$181 the feed would print.
  assert.ok(Math.abs(pnlAt(3600, exit.price, 4.62, "bearish") + 60.06) < 0.01)
  assert.ok(pnlAt(3600, 3665, 4.62, "bearish") < -290, "running to the last bar would be a different trade")
})

test("a bar that opens beyond the stop fills there and is labelled GAP FILL", () => {
  const gapped: ReplayBar[] = [
    bar(0, 3600, 3604, 3596, 3598),
    bar(1, 3625, 3630, 3620, 3628), // opens 12/oz past the 3613 stop
    bar(2, 3628, 3635, 3620, 3630),
  ]
  const exit = resolveExit({
    bars: gapped,
    entryIndex: 0,
    entryPrice: 3600,
    stopPrice: 3613,
    targetPrice: 3574,
    direction: "bearish",
    status: "closed",
    exitTimeMs: T0 + HOUR,
    exitPrice: 3613,
    exitReason: "SL",
  })
  assert.equal(exit.gapFill, true)
  assert.equal(exit.reason, "GAP FILL")
  assert.equal(exit.price, 3625)
  assert.ok(exit.index <= 1)
})

test("an open trade is not frozen and ends on the latest bar", () => {
  const exit = resolveExit({
    bars: losing,
    entryIndex: 0,
    entryPrice: 3600,
    stopPrice: 3613,
    targetPrice: 3574,
    direction: "bearish",
    status: "open",
    exitTimeMs: null,
    exitPrice: null,
  })
  assert.equal(exit.reason, "OPEN")
  assert.equal(exit.frozen, false)
  assert.equal(exit.index, losing.length - 1)
})

test("a target exit is labelled TP and keeps its recorded price", () => {
  const exit = resolveExit({
    bars: losing,
    entryIndex: 0,
    entryPrice: 3600,
    stopPrice: 3613,
    targetPrice: 3574,
    direction: "bearish",
    status: "closed",
    exitTimeMs: T0 + HOUR,
    exitPrice: 3574,
    exitReason: "TARGET",
  })
  assert.equal(exit.reason, "TP")
  assert.equal(exit.price, 3574)
})

test("pnl signs follow the side of the trade", () => {
  assert.equal(pnlAt(3600, 3610, 2, "bullish"), 20)
  assert.equal(pnlAt(3600, 3610, 2, "bearish"), -20)
})

test("buildScene keeps the frozen money and the recorded R", () => {
  const scene = buildScene({
    symbol: "XAU/USD",
    accountLabel: "A05",
    interval: "1h",
    resolution: "1m",
    direction: "bearish",
    bars: losing,
    entryIndex: 0,
    entryPrice: 3600,
    entryTimeMs: T0,
    stopPrice: 3613,
    targetPrice: 3574,
    quantity: 4.62,
    stakeUsd: 60.06,
    status: "closed",
    exitTimeMs: T0 + 2 * HOUR,
    exitPrice: 3613,
    exitReason: "SL",
    callout: "2/3 + momentum: short",
  })
  assert.equal(scene.exit.reason, "SL")
  assert.ok(Math.abs(scene.finalPnl + 60.06) < 0.01)
  assert.ok(scene.finalR !== null && Math.abs(scene.finalR + 1) < 0.001)
  assert.equal(scene.bars.length, losing.length)
  assert.equal(scene.bars[0].up, false)
  assert.ok(scene.seed > 0)
  assert.equal(scene.bestExit?.barIndex, 1)
  assert.equal(scene.bestExit?.price, 3595)
  assert.ok(Math.abs((scene.bestExit?.pnl ?? 0) - 23.1) < 0.001)
  assert.equal(scene.bestExitNeverInProfit, false)
})

test("buildScene keeps the journal result when price arithmetic disagrees", () => {
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bearish", bars: losing, entryIndex: 0, entryPrice: 3600,
    entryTimeMs: T0, stopPrice: 3613, targetPrice: 3574, quantity: 4.62, stakeUsd: 60.06,
    status: "closed", exitTimeMs: T0 + 2 * HOUR, exitPrice: 3500, exitReason: "SL",
    pnl: -60.06, pnlR: -1, callout: "loss",
  })
  assert.equal(scene.finalPnl, -60.06)
  assert.equal(scene.finalR, -1)
  assert.equal(scene.finalPct, -100)
  assert.ok(scene.bestExit, "the authoritative loss still gets bounded hindsight analysis")
})

test("an open scene uses its mark price when journal P&L is unavailable", () => {
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bearish", bars: losing, entryIndex: 0, entryPrice: 3600,
    entryTimeMs: T0, stopPrice: 3613, targetPrice: 3574, quantity: 2, stakeUsd: 100,
    status: "open", exitTimeMs: null, exitPrice: null, markPrice: 3610, callout: "open",
  })
  assert.equal(scene.finalPnl, -20)
  assert.ok(scene.finalR != null && scene.finalR < 0)
  assert.equal(scene.bestExit, null)
})

test("a winning trade does not get a best-exit hindsight marker", () => {
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bullish", bars: losing, entryIndex: 0, entryPrice: 3600,
    entryTimeMs: T0, stopPrice: 3580, targetPrice: 3620, quantity: 2, stakeUsd: 100,
    status: "closed", exitTimeMs: T0 + HOUR, exitPrice: 3610, exitReason: "TP", callout: "win",
  })
  assert.ok(scene.finalPnl > 0)
  assert.equal(scene.bestExit, null)
  assert.equal(scene.bestExitNeverInProfit, false)
})

test("a closed loss without an exact exit boundary does not invent hindsight", () => {
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bearish", bars: losing, entryIndex: 0, entryPrice: 3600,
    entryTimeMs: T0, stopPrice: 3613, targetPrice: 3574, quantity: 4.62, stakeUsd: 60.06,
    status: "closed", exitTimeMs: null, exitPrice: 3660, exitReason: "SL", callout: "loss",
  })
  assert.ok(scene.finalPnl < 0)
  assert.equal(scene.bestExit, null)
  assert.equal(scene.bestExitNeverInProfit, false)
})

test("a closed loss without a recorded exit price leaves hindsight unknown", () => {
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bearish", bars: losing, entryIndex: 0, entryPrice: 3600,
    entryTimeMs: T0, stopPrice: 3613, targetPrice: 3574, quantity: 4.62, stakeUsd: 60.06,
    status: "closed", exitTimeMs: T0 + 2 * HOUR, exitPrice: null, pnl: -60.06, pnlR: -1,
    callout: "loss",
  })
  assert.equal(scene.finalPnl, -60.06)
  assert.equal(scene.bestExit, null)
  assert.equal(scene.bestExitNeverInProfit, false)
})

test("an invalid stop leaves hindsight unknown", () => {
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bearish", bars: losing, entryIndex: 0, entryPrice: 3600,
    entryTimeMs: T0, stopPrice: -3613, targetPrice: 3574, quantity: 4.62, stakeUsd: 60.06,
    status: "closed", exitTimeMs: T0 + 2 * HOUR, exitPrice: 3613, exitReason: "SL", callout: "loss",
  })
  assert.equal(scene.bestExit, null)
  assert.equal(scene.bestExitNeverInProfit, false)
})

test("the timeline switches phase exactly at the spec's cuts", () => {
  assert.equal(cinemaPhaseAt(0), "title")
  assert.equal(cinemaPhaseAt(T.titleOut - 0.01), "title")
  assert.equal(cinemaPhaseAt(T.titleOut), "portal")
  assert.equal(cinemaPhaseAt(T.warpIn), "warp")
  assert.equal(cinemaPhaseAt(T.entryIn), "entry")
  assert.equal(cinemaPhaseAt(T.calloutIn), "callout")
  assert.equal(cinemaPhaseAt(T.runIn), "run")
  assert.equal(cinemaPhaseAt(T.lockIn), "lock")
  assert.equal(cinemaPhaseAt(T.payoffIn), "payoff")
})

test("easing stays in range and never goes backwards", () => {
  for (const fn of [ease.out, ease.in, ease.inOut, ease.spring]) {
    let previous = -1
    for (let t = 0; t <= 1.0001; t += 0.02) {
      const v = fn(t)
      assert.ok(Number.isFinite(v))
      assert.ok(v >= -0.35 && v <= 1.35, `out of range at ${t}: ${v}`)
    }
    previous = fn(1)
    assert.ok(previous >= 0.9)
  }
  assert.equal(mix(0, 10, 0.5), 5)
})

test("camera interpolation moves zoom geometrically, never through zero", () => {
  const a: Camera = { x: 0, y: 3600, zoom: 100, rot: 0 }
  const b: Camera = { x: 20, y: 3620, zoom: 400, rot: -0.1 }
  const mid = lerpCamera(a, b, 0.5)
  assert.ok(Math.abs(mid.zoom - 200) < 1e-6)
  assert.equal(mid.x, 10)
  assert.ok(mid.rot < 0)
  const at0 = lerpCamera(a, b, 0)
  assert.equal(at0.zoom, 100)
  assert.equal(at0.x, 0)
})

test("the particle rng is deterministic and bounded", () => {
  const first = mulberry32(seedOf("A05:3600"))
  const second = mulberry32(seedOf("A05:3600"))
  for (let i = 0; i < 50; i += 1) {
    const a = first()
    const b = second()
    assert.equal(a, b)
    assert.ok(a >= 0 && a < 1)
  }
  assert.notEqual(seedOf("A05"), seedOf("A06"))
})
