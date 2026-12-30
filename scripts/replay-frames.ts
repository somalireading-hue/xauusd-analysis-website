/**
 * Renders the cinematic at chosen timestamps so a frame can be inspected
 * without a browser:  npx tsx scripts/replay-frames.ts [outDir] [t,t,t]
 * Requires @napi-rs/canvas to be installed ad hoc (dev-only, not a dependency).
 *
 * Also prints ink metrics per frame — candles on screen, how much of the stage
 * height they cover, body width — so "are the candles visible" is a number and
 * not an opinion.
 */
import fs from "node:fs"

import { createCanvas } from "@napi-rs/canvas"

import { H, W, measureFrame, prepare, renderCinema, project, viewAt } from "../lib/replayCinema"
import { buildScene, mulberry32, pnlAt } from "../lib/replayScene"
import type { ReplayBar } from "../lib/replayModel"

const HOUR = 3_600_000
const T0 = Date.parse("2026-12-22T00:00:00Z")

function synthetic(seed: number, n: number, start: number): ReplayBar[] {
  const rng = mulberry32(seed)
  const bars: ReplayBar[] = []
  let price = start
  for (let i = 0; i < n; i += 1) {
    const drift = i < 12 ? 0.6 : i < 30 ? -1.4 : -2.6
    const open = price
    const close = Math.max(1, open + drift + (rng() - 0.5) * 7)
    const high = Math.max(open, close) + rng() * 3.5
    const low = Math.min(open, close) - rng() * 3.5
    bars.push({ t: T0 + i * HOUR, o: open, h: high, l: low, c: close })
    price = close
  }
  return bars
}

const bars = synthetic(7, 60, 3620)
const scene = buildScene({
  symbol: "XAU/USD",
  accountLabel: "A05",
  interval: "1h",
  resolution: "1m",
  direction: "bearish",
  bars,
  entryIndex: 30,
  entryPrice: bars[30].o,
  entryTimeMs: bars[30].t,
  stopPrice: bars[30].o + 22,
  targetPrice: bars[30].o - 44,
  quantity: 4.62,
  stakeUsd: 102,
  status: "closed",
  exitTimeMs: bars[48].t,
  exitPrice: bars[48].c,
  exitReason: "TP",
  callout: "2/3 momentum + bearish BOS: short",
  update: "new SCAN: bearish BOS",
})
const frame = prepare(scene)

const outDir = process.argv[2] ?? "/tmp/frames"
const times = (process.argv[3] ?? "1.0,2.6,4.0,5.5,7.0,8.0,11.0,15.0,17.0,20.0,21.5")
  .split(",")
  .map((v) => Number(v.trim()))
  .filter((v) => Number.isFinite(v))

const canvas = createCanvas(W, H)
const ctx = canvas.getContext("2d")
fs.mkdirSync(outDir, { recursive: true })

for (const t of times) {
  renderCinema(ctx as unknown as CanvasRenderingContext2D, frame, t)
  fs.writeFileSync(`${outDir}/t${t.toFixed(1)}.png`, canvas.toBuffer("image/png"))
  const m = measureFrame(frame, t)
  const view = viewAt(frame, t)
  const view2 = { ...view, rot: 0 }
  const price = m.price
  const risk = Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice))
  const r = risk > 0 ? ((price - scene.entryPrice) / risk) * (scene.direction === "bullish" ? 1 : -1) : 0
  const pnl = m.tIndex >= frame.entryIndex ? pnlAt(scene.entryPrice, price, scene.quantity, scene.direction) : null
  const pin = project(view2, frame.entryIndex, scene.entryPrice, { w: W, h: H })
  console.log(
    [
      `t=${t.toFixed(1).padStart(4)}`,
      `bar ${String(m.tIndex).padStart(2)}.${m.frac.toFixed(2)}`,
      `px ${price.toFixed(2)}`,
      `candles ${String(m.candlesOnScreen).padStart(2)}`,
      `ink ${(m.inkHeightFrac * 100).toFixed(0).padStart(2)}%H`,
      `body ${m.bodyWidthPx.toFixed(0)}px`,
      `bars ${m.barsInView.toFixed(1)}`,
      `rot ${m.rot.toFixed(3)}`,
      `entryY ${pin.y.toFixed(0)}`,
      `pnl ${pnl == null ? "—" : pnl.toFixed(2)}`,
      `r ${r.toFixed(2)}`,
    ].join("  "),
  )
}
console.log("wrote", times.length, "frames to", outDir)
