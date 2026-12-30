import assert from "node:assert/strict"
import test from "node:test"

import { H, W, barsWideForStage, bestExitReached, bestExitSentence, layoutPriceTags, levelLineSpan, measureFrame, playAt, prepare, project, stageFor, titleFacts, updateBubbleText, viewAt } from "./replayCinema"
import { buildScene, mulberry32, pnlAt, type Scene } from "./replayScene"
import type { ReplayBar } from "./replayModel"

const HOUR = 3_600_000
const T0 = Date.parse("2026-12-22T00:00:00Z")

/** A trending short: 18 bars from entry to exit, a realistic candle shape. */
function fixture(): { scene: Scene; entry: number; exit: number } {
  const rng = mulberry32(11)
  const bars: ReplayBar[] = []
  let price = 3600
  for (let i = 0; i < 44; i += 1) {
    const drift = i < 10 ? 0.6 : i < 22 ? -1.2 : -2.2
    const open = price
    const close = open + drift + (rng() - 0.5) * 6
    bars.push({ t: T0 + i * HOUR, o: open, h: Math.max(open, close) + rng() * 3, l: Math.min(open, close) - rng() * 3, c: close })
    price = close
  }
  const entryIndex = 22
  const exitIndex = 40
  const scene = buildScene({
    symbol: "XAU/USD",
    accountLabel: "A05",
    interval: "1h",
    resolution: "1m",
    direction: "bearish",
    bars,
    entryIndex,
    entryPrice: bars[entryIndex].o,
    entryTimeMs: bars[entryIndex].t,
    stopPrice: bars[entryIndex].o + 22,
    targetPrice: bars[entryIndex].o - 44,
    quantity: 4.62,
    stakeUsd: 102,
    status: "closed",
    exitTimeMs: bars[exitIndex].t,
    exitPrice: bars[exitIndex].c,
    exitReason: "TP",
    callout: "2/3 momentum + bearish BOS: short",
    update: "new SCAN: bearish BOS",
  })
  assert.equal(scene.exit.index, exitIndex)
  return { scene, entry: scene.entryIndex, exit: scene.exit.index }
}

test("the vertical fit keeps candles substantial, and no single candle towers once SL/TP are in the fit", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  for (const t of [5.2, 6.0, 7.0, 9.0, 11.0, 13.0, 15.5]) {
    const ink = measureFrame(frame, t)
    assert.ok(ink.inkHeightFrac >= 0.15, `t=${t} candles cover only ${(ink.inkHeightFrac * 100).toFixed(0)}% of the stage`)
    assert.ok(ink.inkHeightFrac <= 0.72, `t=${t} candles cover ${(ink.inkHeightFrac * 100).toFixed(0)}% of the stage`)
  }
  // Tall-candle guard: from the callout onward the fit includes SL/TP, so a
  // normal bar (including the exit bar) keeps a normal share of the stage.
  for (const t of [7.0, 9.0, 11.0, 13.0, 15.5, 18.0, 20.5]) {
    const ink = measureFrame(frame, t)
    assert.ok(ink.maxBarHeightFrac <= 0.62, `t=${t} tallest candle covers ${(ink.maxBarHeightFrac * 100).toFixed(0)}% of the stage`)
  }
})

test("candle density follows the stage: 30-50 across a wide desktop stage, fewer on a tall phone stage", () => {
  const { scene } = fixture()
  // Poster/phone stage (1080 design px wide): clamped-minimum density.
  const poster = prepare(scene)
  for (const t of [10, 12, 14, 16]) {
    const ink = measureFrame(poster, t)
    assert.ok(ink.candlesOnScreen >= 8, `only ${ink.candlesOnScreen} candles drew at t=${t}`)
    assert.ok(ink.barsInView >= 11 && ink.barsInView <= 20, `t=${t} has ${ink.barsInView.toFixed(1)} bars in view`)
    // Bodies take ~62% of the pitch (normal-chart proportions), not thin sticks.
    assert.ok(ink.bodyWidthPx >= 28 && ink.bodyWidthPx <= 58, `t=${t} body is ${ink.bodyWidthPx.toFixed(0)} px`)
  }
  // Wide desktop stage (16:9 box): about thirty to fifty candles across.
  const desktopStage = stageFor(1920, 1080)
  const desktop = prepare(scene, desktopStage)
  for (const t of [12, 14, 16]) {
    const ink = measureFrame(desktop, t, desktopStage)
    assert.ok(ink.barsInView >= 30 && ink.barsInView <= 50, `desktop t=${t} has ${ink.barsInView.toFixed(1)} bars in view`)
  }
  assert.ok(barsWideForStage(1080) < barsWideForStage(desktopStage.w), "phone density must stay below desktop density")
})

test("entry, SL and TP stay inside the fitted view during the run and payoff", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  const levels = [scene.entryPrice, scene.stopPrice as number, scene.targetPrice as number]
  for (const t of [10, 13, 16, 19, 21]) {
    const view = viewAt(frame, t)
    for (const price of levels) {
      const p = project(view, frame.entryIndex, price, { w: W, h: H })
      assert.ok(p.y >= -5 && p.y <= H + 5, `t=${t} level ${price.toFixed(2)} projects to y=${p.y.toFixed(0)}, outside the stage`)
    }
  }
})

test("in-window candles are not clipped by the stage edge during the entry/callout zoom", () => {
  const { scene } = fixture()
  // The wide desktop stage is the layout that clipped: its ~42-bar window at
  // entry time still contains the whole pre-entry fall, so the fit range sits
  // mostly above the entry price while the camera centres on the entry.
  const stage = stageFor(1920, 1080)
  const frame = prepare(scene, stage)
  for (const t of [5.2, 6.2, 6.8, 8.0]) {
    const view = viewAt(frame, t)
    const play = playAt(frame, t)
    const half = Math.max(1, view.bars) / 2
    const lo = Math.max(0, Math.ceil(view.cx - half))
    const hi = Math.min(play.index, Math.floor(view.cx + half))
    for (let i = lo; i <= hi; i += 1) {
      const bar = scene.bars[i]
      for (const price of [bar.h, bar.l]) {
        const p = project(view, i, price, stage)
        assert.ok(p.y >= -2 && p.y <= stage.h + 2, `t=${t} bar ${i} price ${price.toFixed(2)} projects to y=${p.y.toFixed(0)}, outside the stage`)
      }
    }
  }
})

test("level-line spans run horizontally across the trade span and clip to the stage", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  const view = viewAt(frame, 13)
  for (const price of [scene.entryPrice, scene.stopPrice as number, scene.targetPrice as number]) {
    const span = levelLineSpan(view, frame.entryIndex, frame.exitIndex, price, { w: W, h: H })
    assert.ok(span.visible, `level ${price.toFixed(2)} should be drawable at t=13`)
    // Constant-price in world space: the screen slope is exactly the camera
    // rotation, so the line tilts with the candles instead of fighting them.
    const expectedDy = (span.x2 - span.x1) * Math.tan(view.rot)
    assert.ok(Math.abs((span.y2 - span.y1) - expectedDy) < 0.01, `level ${price.toFixed(2)} slope does not match camera rotation: dy=${(span.y2 - span.y1).toFixed(2)} expected=${expectedDy.toFixed(2)}`)
    assert.ok(span.x1 >= 0 && span.x2 <= W && span.x2 > span.x1, `span ${span.x1.toFixed(0)}..${span.x2.toFixed(0)} not clipped inside the stage`)
  }
  // A level far outside the visible price range must report invisible rather
  // than drawing a line across unrelated action.
  const offscreen = levelLineSpan(view, frame.entryIndex, frame.exitIndex, scene.entryPrice + 5000, { w: W, h: H })
  assert.equal(offscreen.visible, false)
})

test("the newest candle is followed near the centre of the frame", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  for (const t of [10, 12, 14, 16]) {
    const view = viewAt(frame, t)
    const play = playAt(frame, t)
    const p = project(view, play.index, play.price, { w: W, h: H })
    assert.ok(p.x > W * 0.4 && p.x < W * 0.8, `newest candle sits at x=${p.x.toFixed(0)} at t=${t}`)
  }
})

test("P&L counts continuously with the live price and never jumps between bars", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  const dt = 1 / 60
  let previous = pnlAt(scene.entryPrice, playAt(frame, 5.2).price, scene.quantity, scene.direction)
  let worst = 0
  for (let t = 5.2; t < 16.5; t += dt) {
    const play = playAt(frame, t)
    const pnl = pnlAt(scene.entryPrice, play.price, scene.quantity, scene.direction)
    worst = Math.max(worst, Math.abs(pnl - previous))
    previous = pnl
  }
  // 60 fps: a step per bar would be tens of dollars; a continuous price is cents.
  assert.ok(worst < 2.5, `largest one-frame P&L step was ${worst.toFixed(3)}`)
})

test("R comes from the same price as the dollar P&L", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  const risk = Math.abs(scene.entryPrice - (scene.stopPrice as number))
  for (const t of [7, 10, 13, 15]) {
    const play = playAt(frame, t)
    const pnl = pnlAt(scene.entryPrice, play.price, scene.quantity, scene.direction)
    const r = ((play.price - scene.entryPrice) / risk) * -1
    // Dollar P&L and R must be two views of the same live-price move.
    assert.ok(Math.abs(r - pnl / (risk * scene.quantity)) < 1e-9)
    assert.equal(Math.sign(pnl), Math.sign(r))
  }
})

test("nothing trades before the entry, and the result freezes at the recorded exit", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  assert.ok(playAt(frame, 4.0).index < scene.entryIndex)
  const frozen = pnlAt(scene.entryPrice, playAt(frame, 17).price, scene.quantity, scene.direction)
  const later = pnlAt(scene.entryPrice, playAt(frame, 21).price, scene.quantity, scene.direction)
  assert.ok(Math.abs(frozen - scene.finalPnl) < 0.01)
  assert.equal(frozen, later)
})

test("the entry marker is projected on the entry candle at the entry price", () => {
  const { scene } = fixture()
  const frame = prepare(scene)
  for (const t of [6.8, 9.0, 12.0, 15.0]) {
    const view = viewAt(frame, t)
    const pin = project(view, frame.entryIndex, scene.entryPrice, { w: W, h: H })
    // In this fixture the recorded entry is the entry candle's open, so the
    // pin must land on that exact candle and price.
    const open = project(view, frame.entryIndex, scene.bars[frame.entryIndex].o, { w: W, h: H })
    assert.equal(open.x, pin.x)
    assert.equal(open.y, pin.y)
    assert.ok(Number.isFinite(pin.y))
  }
})

test("the on-screen stage keeps the available box ratio for wide and tall layouts", () => {
  for (const [boxW, boxH] of [[1080, 1920], [390, 844], [1440, 650], [1080, 600], [1080, 648], [1080, 1200]]) {
    const stage = stageFor(boxW, boxH)
    assert.ok(Math.abs(stage.w / stage.h - boxW / boxH) < 1e-9)
    assert.ok(stage.w > 0 && stage.h > 0)
    assert.ok(stage.w >= W - 1e-9)
    assert.ok(stage.h >= H - 1e-9)
  }
})

test("price-tag layout keeps every tag inside the rail and out of its neighbours", () => {
  const laidOut = layoutPriceTags([
    { id: "a", desiredY: 100, height: 40 },
    { id: "b", desiredY: 105, height: 50 },
    { id: "c", desiredY: 110, height: 60 },
    { id: "d", desiredY: 900, height: 54 },
  ], 20, 1000, 8)
  for (let i = 0; i < laidOut.length; i += 1) {
    assert.ok(laidOut[i].y >= 20)
    assert.ok(laidOut[i].y + laidOut[i].height <= 1000)
    if (i > 0) assert.ok(laidOut[i].y >= laidOut[i - 1].y + laidOut[i - 1].height + 8)
  }
})

test("the gold marker waits for its candle wick and the payoff sentence uses UTC", () => {
  const bars: ReplayBar[] = [
    { t: T0, o: 100, h: 101, l: 99, c: 100 },
    { t: T0 + HOUR, o: 100, h: 102, l: 90, c: 95 },
    { t: T0 + 2 * HOUR, o: 95, h: 96, l: 80, c: 90 },
  ]
  const scene = buildScene({
    symbol: "XAU/USD", accountLabel: "A05", interval: "1h", resolution: "1h",
    direction: "bearish", bars, entryIndex: 0, entryPrice: 100, entryTimeMs: T0,
    stopPrice: 110, targetPrice: 90, quantity: 2, stakeUsd: 100, status: "closed",
    exitTimeMs: bars[2].t, exitPrice: 105, exitReason: "SL", callout: "loss",
  })
  assert.equal(scene.bestExit?.barIndex, 1)
  const frame = prepare(scene)
  const start = frame.formStart[1]
  assert.equal(bestExitReached(frame, start, playAt(frame, start)), false)
  assert.equal(bestExitReached(frame, start + frame.formDur[1] + 0.01, playAt(frame, start + frame.formDur[1] + 0.01)), true)
  assert.equal(bestExitSentence(scene), "Best exit: +$20.00 at 90.00, 01:00 UTC (hindsight)")
  scene.bestExit = null
  scene.bestExitNeverInProfit = true
  assert.equal(bestExitSentence(scene), "Best exit: Never in profit (hindsight)")
})


test("title facts show entry-side information only — never the outcome", () => {
  const { scene } = fixture()
  const facts = titleFacts(scene)
  assert.match(facts.main, /^SHORT @ /)
  assert.match(facts.sub, /ENTRY /)
  assert.match(facts.sub, /SL /)
  assert.match(facts.sub, /TP /)
  assert.match(facts.pill, /^RISK \$/)
  const rendered = `${facts.main} ${facts.sub} ${facts.pill}`
  assert.ok(!rendered.includes("PROFIT") && !rendered.includes("LOSS"), "no outcome label in title")
  assert.ok(!rendered.includes(scene.finalPnl.toFixed(2)), "final P&L must not leak into the title")
  assert.ok(!rendered.includes(`${Math.abs(scene.finalPct).toFixed(2)}%`), "final pct must not leak into the title")
})

test("update bubble shows live R from the playhead until exit, final R only at/after exit", () => {
  const { scene } = fixture()
  const risk = Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice))
  assert.ok(risk > 0)
  // At entry price: live R is zero, and it is NOT the final outcome.
  assert.equal(updateBubbleText(scene, scene.entryPrice, scene.entryIndex), "now +0.00R")
  // Bearish trade, price 0.5R below entry: live +0.50R.
  assert.equal(
    updateBubbleText(scene, scene.entryPrice - 0.5 * risk, scene.entryIndex + 2),
    "now +0.50R",
  )
  // Price 0.25R above entry (against the short): live -0.25R.
  assert.equal(
    updateBubbleText(scene, scene.entryPrice + 0.25 * risk, scene.entryIndex + 1),
    "now \u22120.25R",
  )
  // At and after the exit bar the recorded final R is shown.
  const atExit = updateBubbleText(scene, scene.entryPrice, scene.exit.index)
  assert.ok(atExit?.startsWith("final "), `expected final R at exit, got ${atExit}`)
  const afterExit = updateBubbleText(scene, scene.entryPrice, scene.exit.index + 3)
  assert.ok(afterExit?.startsWith("final "), `expected final R after exit, got ${afterExit}`)
})
