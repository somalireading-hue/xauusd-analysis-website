/**
 * Renders the cinematic at the reference timestamps so a frame can be inspected
 * without a browser:  npx tsx scripts/replay-frames.ts [outDir]
 * Requires @napi-rs/canvas to be installed ad hoc (dev-only, not a dependency).
 */
import fs from "node:fs"

import { createCanvas } from "@napi-rs/canvas"

import { W, H, prepare, renderCinema } from "../lib/replayCinema"
import { buildScene, mulberry32 } from "../lib/replayScene"
import type { ReplayBar } from "../lib/replayModel"

const HOUR = 3_600_000
const T0 = Date.parse("2026-12-22T00:00:00Z")

function synthetic(seed: number, n: number, start: number): ReplayBar[] {
  const rng = mulberry32(seed)
  const bars: ReplayBar[] = []
  let price = start
  for (let i = 0; i < n; i += 1) {
    const drift = i < 12 ? 0 : -0.9
    const open = price
    const close = Math.max(1, open + drift + (rng() - 0.5) * 6)
    const high = Math.max(open, close) + rng() * 3
    const low = Math.min(open, close) - rng() * 3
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
  callout: "2/3 + momentum: short",
  update: "new SCAN: bearish BOS",
})
const frame = prepare(scene)

const outDir = process.argv[2] ?? "/tmp/frames"
const canvas = createCanvas(W, H)
const ctx = canvas.getContext("2d")
const times = [1.0, 2.6, 4.0, 5.5, 8.0, 11.0, 17.0, 19.5, 21.5]
fs.mkdirSync(outDir, { recursive: true })
for (const t of times) {
  renderCinema(ctx as unknown as CanvasRenderingContext2D, frame, t)
  fs.writeFileSync(`${outDir}/t${t.toFixed(1)}.png`, canvas.toBuffer("image/png"))
}
console.log("wrote", times.length, "frames to", outDir)
