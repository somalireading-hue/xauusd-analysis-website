/**
 * Cinematic replay renderer — one canvas, everything a pure function of t.
 *
 * No React, no DOM beyond a 2D context, so a frame can be rendered in Node and
 * compared against the reference timestamps (4, 5.5, 8, 11, 17, 19.5 s).
 * Camera lives in screen space; candles live in world space (bar index × price).
 */

import {
  T,
  cinemaPhaseAt,
  clamp,
  ease,
  mix,
  mulberry32,
  type Camera,
  type Scene,
} from "./replayScene"

export const W = 1080
export const H = 1920

const BG = "#050807"
const GREEN = "#2EF58A"
const RED = "#FF4D64"
const YELLOW = "#FFD23F"
const INK = "#F2F7F5"
const DIM = "#7B8A9D"

const MONO = (size: number, weight = 600) => `${weight} ${size}px "JetBrains Mono", ui-monospace, "SF Mono", Menlo, monospace`
const NUM = (size: number) => `900 ${size}px "Arial Narrow", "Helvetica Neue", Arial, sans-serif`

export interface Frame {
  scene: Scene
  /** World units per dollar. */
  wyPerPrice: number
  /** Index of the candle the camera should chase. */
  lastIndex: number
}

export function prepare(scene: Scene): Frame {
  const span = scene.bars.reduce((acc, b) => Math.max(acc, b.h) - Math.min(acc, b.l), 0)
  const highs = scene.bars.map((b) => b.h)
  const lows = scene.bars.map((b) => b.l)
  const range = (highs.length ? Math.max(...highs) : scene.entryPrice) - (lows.length ? Math.min(...lows) : scene.entryPrice)
  const usable = Math.max(span, range, scene.entryPrice * 0.002)
  const n = Math.max(1, scene.bars.length)
  return { scene, wyPerPrice: (n * 0.8) / usable, lastIndex: Math.max(0, scene.bars.length - 1) }
}

/* ------------------------------- primitives ------------------------------ */

function roundRect(ctx: C2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + w - radius, y)
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius)
  ctx.lineTo(x + w, y + h - radius)
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h)
  ctx.lineTo(x + radius, y + h)
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius)
  ctx.lineTo(x, y + radius)
  ctx.quadraticCurveTo(x, y, x + radius, y)
  ctx.closePath()
}

type C2D = CanvasRenderingContext2D

function glowText(ctx: C2D, text: string, x: number, y: number, color: string, blur: number, font: string) {
  ctx.save()
  ctx.font = font
  ctx.fillStyle = color
  ctx.shadowColor = color
  ctx.shadowBlur = blur
  ctx.fillText(text, x, y)
  ctx.shadowBlur = blur * 0.4
  ctx.fillText(text, x, y)
  ctx.restore()
}

/** World (bar index, price) → screen. */
export function project(cam: Camera, frame: Frame, index: number, price: number): { x: number; y: number } {
  const wx = index - cam.x
  const wy = -(price - cam.y) * frame.wyPerPrice
  const cos = Math.cos(cam.rot)
  const sin = Math.sin(cam.rot)
  return {
    x: W / 2 + (wx * cos - wy * sin) * cam.zoom,
    y: H / 2 + (wx * sin + wy * cos) * cam.zoom,
  }
}

/* ------------------------------- background ------------------------------ */

function dotGrid(ctx: C2D, alpha: number, spacing: number, t: number) {
  if (alpha <= 0.01) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = "rgba(120, 145, 140, 0.55)"
  const drift = (t * 6) % spacing
  for (let y = -spacing; y < H + spacing; y += spacing) {
    for (let x = -spacing; x < W + spacing; x += spacing) {
      ctx.beginPath()
      ctx.arc(x + drift * 0.2, y + drift, 2.1, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}

function backdrop(ctx: C2D, intensity = 1) {
  ctx.save()
  const grad = ctx.createRadialGradient(W / 2, H * 0.44, 60, W / 2, H * 0.5, H * 0.72)
  grad.addColorStop(0, `rgba(38, 210, 170, ${0.1 * intensity})`)
  grad.addColorStop(1, "rgba(5, 8, 7, 0)")
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, W, H)
  ctx.restore()
}

/* --------------------------------- HUD ----------------------------------- */

function hud(ctx: C2D, frame: Frame, opts: {
  alpha: number
  pnl: number | null
  price: number | null
  rLabel: string | null
  invested: number
}) {
  const { alpha, pnl, price, rLabel, invested } = opts
  if (alpha <= 0.01) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.textBaseline = "alphabetic"

  // Top-left chip: icon + symbol
  roundRect(ctx, 40, 56, 96, 96, 26)
  ctx.fillStyle = "rgba(12, 26, 22, 0.9)"
  ctx.fill()
  ctx.strokeStyle = "rgba(46, 245, 138, 0.35)"
  ctx.lineWidth = 3
  ctx.stroke()
  ctx.fillStyle = GREEN
  ctx.beginPath()
  ctx.arc(88, 104, 20, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = BG
  ctx.font = NUM(26)
  ctx.textAlign = "center"
  ctx.fillText("X", 88, 114)
  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = MONO(34, 700)
  ctx.fillText(frame.scene.symbol, 156, 124)
  ctx.fillStyle = DIM
  ctx.font = MONO(22)
  ctx.fillText(`${frame.scene.accountLabel} · ${frame.scene.resolution.toUpperCase()}`, 156, 158)

  // Top-right: LIVE PNL (only once the trade exists), then invested/risk
  ctx.textAlign = "right"
  if (pnl != null) {
    ctx.fillStyle = DIM
    ctx.font = MONO(26, 700)
    ctx.fillText(`LIVE PNL · ${price != null ? price.toFixed(2) : ""}`, W - 40, 92)
    const color = pnl >= 0 ? GREEN : RED
    glowText(ctx, `${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}`, W - 40, 176, color, 34, NUM(92))
    if (rLabel) {
      ctx.fillStyle = color
      ctx.globalAlpha = alpha * 0.85
      ctx.font = MONO(28, 700)
      ctx.fillText(rLabel, W - 40, 218)
      ctx.globalAlpha = alpha
    }
  } else {
    ctx.fillStyle = "rgba(123, 138, 157, 0.75)"
    ctx.font = MONO(26, 700)
    ctx.fillText("AWAITING ENTRY", W - 40, 92)
    glowText(ctx, "—", W - 40, 176, "rgba(123,138,157,0.6)", 0, NUM(92))
  }
  ctx.fillStyle = DIM
  ctx.font = MONO(24, 600)
  ctx.fillText(`INVESTED / RISK  $${invested.toFixed(0)}`, W - 40, 264)
  ctx.restore()
}

/* -------------------------------- candles -------------------------------- */

function candleWidth(zoom: number): number {
  return clamp(zoom * 0.6, 10, 30)
}

function drawCandles(ctx: C2D, cam: Camera, frame: Frame, upTo: number, opts: { glow?: number; alpha?: number } = {}) {
  const { scene } = frame
  const alpha = opts.alpha ?? 1
  const bodyW = candleWidth(cam.zoom)
  const first = Math.max(0, Math.floor(cam.x - W / (2 * cam.zoom)) - 3)
  const last = Math.min(upTo, Math.ceil(cam.x + W / (2 * cam.zoom)) + 3)
  for (let i = Math.max(0, first); i <= last; i += 1) {
    const bar = scene.bars[i]
    if (!bar) continue
    const open = project(cam, frame, i, bar.o)
    const close = project(cam, frame, i, bar.c)
    const high = project(cam, frame, i, bar.h)
    const low = project(cam, frame, i, bar.l)
    const color = bar.up ? GREEN : RED
    const top = Math.min(open.y, close.y)
    const height = Math.max(3, Math.abs(close.y - open.y))
    ctx.save()
    ctx.globalAlpha = alpha
    if (opts.glow) {
      ctx.shadowColor = color
      ctx.shadowBlur = opts.glow
    }
    ctx.strokeStyle = color
    ctx.lineWidth = Math.max(1.6, bodyW * 0.11)
    ctx.beginPath()
    ctx.moveTo(close.x, high.y)
    ctx.lineTo(close.x, low.y)
    ctx.stroke()
    ctx.fillStyle = color
    roundRect(ctx, close.x - bodyW / 2, top, bodyW, height, Math.min(4, bodyW * 0.18))
    ctx.fill()
    ctx.restore()
  }
}

/* ------------------------------ scene helpers ---------------------------- */

export function revealIndexAt(frame: Frame, t: number): number {
  const { scene } = frame
  const start = scene.entryIndex
  const end = Math.max(start, scene.exit.index)
  const p = clamp((t - T.runIn) / (T.runOut - T.runIn))
  // Several bars per second, eased so the middle of the run feels fast.
  const eased = ease.inOut(p)
  return Math.round(mix(start, end, eased))
}

export function priceAtIndex(frame: Frame, index: number): number {
  const { scene } = frame
  if (index >= scene.exit.index) return scene.exit.price
  return scene.bars[clamp(index, 0, scene.bars.length - 1)]?.c ?? scene.entryPrice
}

function pnlAtIndex(frame: Frame, index: number): number {
  const { scene } = frame
  const price = priceAtIndex(frame, index)
  const sign = scene.direction === "bullish" ? 1 : -1
  return sign * (price - scene.entryPrice) * scene.quantity
}

/** Camera at a given absolute time. */
export function cameraAt(frame: Frame, t: number): Camera {
  const { scene } = frame
  // Zoom is pixels per bar: ~1080/zoom bars are on screen.
  const WIDE = 34 // ~32 bars visible
  const entry: Camera = { x: scene.entryIndex, y: scene.entryPrice, zoom: 78, rot: 0 }

  if (t < T.warpIn) return { ...entry, zoom: 300, rot: 0.055 }

  if (t < T.entryIn) {
    // Warp: the first candles slam in huge and tilted, then level and pull back.
    const k = ease.out((t - T.warpIn) / (T.entryIn - T.warpIn))
    return {
      x: mix(scene.entryIndex - 0.4, scene.entryIndex, k),
      y: scene.entryPrice,
      zoom: mix(300, 84, k),
      rot: mix(0.075, 0, k),
    }
  }
  if (t < T.runIn) return entry

  if (t < T.lockIn) {
    const index = revealIndexAt(frame, t)
    const price = priceAtIndex(frame, index)
    const recent = Math.abs(price - priceAtIndex(frame, index - 3))
    const typical = Math.abs(scene.entryPrice) * 0.0035
    const moveRatio = clamp(recent / Math.max(1e-6, typical), 0, 1)
    // Spring in, chase the newest bar, zoom hard on violent moves, settle out.
    const settle = clamp((t - (T.runOut - 1.5)) / 1.5)
    const chase = ease.spring(clamp((t - T.runIn) / 1.2))
    return {
      x: mix(scene.entryIndex, index - 0.6, chase),
      // Sit the newest price a little below centre so the frame is not half empty.
      y: mix(scene.entryPrice, price + (0.06 * H) / (24 * frame.wyPerPrice), ease.spring(clamp((t - T.runIn) / 0.9))),
      zoom: mix(WIDE + moveRatio * 14, 30, settle),
      rot: 0,
    }
  }
  if (t < T.payoffIn) {
    const k = ease.out((t - T.lockIn) / (T.payoffIn - T.lockIn))
    return {
      x: mix(scene.exit.index - 0.6, scene.exit.index - 0.6, k),
      y: mix(priceAtIndex(frame, scene.exit.index), scene.exit.price, k),
      zoom: mix(34, 44, k),
      rot: 0,
    }
  }
  return { x: scene.exit.index - 0.6, y: scene.exit.price, zoom: 42, rot: 0 }
}

/* --------------------------------- title --------------------------------- */

const GLYPHS = "▓▒░#%&@$*+=<>/\\|"

function scramble(text: string, progress: number, seed: number): string {
  const rng = mulberry32(seed + Math.floor(progress * 24))
  return text
    .split("")
    .map((ch) => (ch === " " ? " " : GLYPHS[Math.floor(rng() * GLYPHS.length)]))
    .join("")
}

function drawTitle(ctx: C2D, frame: Frame, t: number) {
  const { scene } = frame
  const k = clamp(t / T.titleOut)
  const push = 1 + 0.08 * ease.out(k)
  ctx.save()
  ctx.translate(W / 2, H / 2)
  ctx.scale(push, push)
  ctx.translate(-W / 2, -H / 2)

  // Procedural hero art: three soft arcs of light behind the type.
  for (let i = 0; i < 3; i += 1) {
    const r = 380 + i * 190 + k * 60
    ctx.strokeStyle = i % 2 ? "rgba(46,245,138,0.10)" : "rgba(255,77,100,0.08)"
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(W / 2, H * 0.46, r, Math.PI * 0.15, Math.PI * 0.85)
    ctx.stroke()
  }
  ctx.restore()

  // Top-left: symbol, result label, result, percent pill
  const profit = scene.finalPnl >= 0
  ctx.save()
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  ctx.fillStyle = INK
  ctx.font = MONO(34, 700)
  ctx.fillText(scene.symbol, 56, 118)
  ctx.fillStyle = DIM
  ctx.font = MONO(28, 700)
  ctx.fillText(`${scene.accountLabel} · ${scene.interval.toUpperCase()}`, 56, 158)
  ctx.fillStyle = profit ? GREEN : RED
  ctx.font = MONO(30, 700)
  ctx.fillText(profit ? "PROFIT" : "LOSS", 56, 262)
  glowText(ctx, `${profit ? "+" : "−"}$${Math.abs(scene.finalPnl).toFixed(2)}`, 56, 372, profit ? GREEN : RED, 42, NUM(112))
  const pill = `${scene.finalPct >= 0 ? "+" : "−"}${Math.abs(scene.finalPct).toFixed(2)}%`
  ctx.font = MONO(30, 700)
  const pillW = ctx.measureText(pill).width + 56
  roundRect(ctx, 56, 404, pillW, 60, 30)
  ctx.fillStyle = profit ? "rgba(46,245,138,0.16)" : "rgba(255,77,100,0.16)"
  ctx.fill()
  ctx.strokeStyle = profit ? GREEN : RED
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = profit ? GREEN : RED
  ctx.fillText(pill, 84, 446)
  ctx.restore()

  // Centre: two lines type in, then scramble away.
  const lineA = "TRADE"
  const lineB = "REPLAY"
  const typeIn = clamp((t - 0.15) / 0.7)
  const scrambleAt = 1.05
  const out = clamp((t - scrambleAt) / 0.45)
  const showA = out > 0 ? scramble(lineA, out, scene.seed) : lineA.slice(0, Math.floor(lineA.length * typeIn))
  const showB = out > 0 ? scramble(lineB, out, scene.seed + 7) : lineB.slice(0, Math.floor(lineB.length * clamp((t - 0.4) / 0.7)))
  ctx.save()
  ctx.globalAlpha = 1 - out
  ctx.textAlign = "center"
  ctx.fillStyle = INK
  ctx.shadowColor = "rgba(46,245,138,0.35)"
  ctx.shadowBlur = out > 0 ? 26 : 12
  ctx.font = NUM(150)
  ctx.fillText(showA, W / 2, H * 0.52)
  ctx.font = NUM(112)
  ctx.fillStyle = GREEN
  ctx.fillText(showB, W / 2, H * 0.52 + 128)
  ctx.restore()
}

/* --------------------------------- portal -------------------------------- */

function drawPortal(ctx: C2D, t: number) {
  const k = clamp((t - T.portalIn) / (T.corridorOut - T.portalIn))
  const flash = clamp(1 - Math.abs(t - T.flash) / 0.22)
  if (flash > 0) {
    ctx.save()
    ctx.globalAlpha = flash
    ctx.fillStyle = "#FFFFFF"
    ctx.fillRect(0, 0, W, H)
    ctx.restore()
  }
  if (t < T.flash) {
    // Ring growing toward the camera.
    const grow = ease.out(k / (T.flash - T.portalIn) * 1.4)
    ctx.save()
    ctx.translate(W / 2, H * 0.5)
    ctx.strokeStyle = GREEN
    ctx.shadowColor = GREEN
    ctx.shadowBlur = 40
    ctx.lineWidth = 10 + 26 * (1 - grow)
    ctx.beginPath()
    ctx.arc(0, 0, 60 + grow * 620, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
    return
  }
  // Foggy one-point corridor flying forward, then fade to black.
  const fly = clamp((t - T.flash) / (T.corridorOut - T.flash))
  const fade = 1 - clamp((t - T.corridorOut + 0.3) / 0.3)
  ctx.save()
  ctx.globalAlpha = 1
  for (let i = 0; i < 12; i += 1) {
    const depth = ((i + 1) / 12 + fly * 1.4) % 1
    const scale = 0.04 + Math.pow(depth, 2.1) * 1.5
    const w = 150 * scale * 4
    const h = 240 * scale * 4
    const alpha = (1 - depth) * 0.5
    ctx.strokeStyle = `rgba(46, 245, 138, ${alpha})`
    ctx.lineWidth = 2 + depth * 5
    roundRect(ctx, W / 2 - w / 2, H * 0.5 - h / 2, w, h, 28)
    ctx.stroke()
  }
  ctx.fillStyle = `rgba(5, 8, 7, ${0.9 * fade})`
  ctx.fillRect(0, 0, W, H)
  ctx.restore()
}

/* ---------------------------------- warp --------------------------------- */

function drawWarp(ctx: C2D, frame: Frame, t: number) {
  const k = clamp((t - T.warpIn) / (T.warpOut - T.warpIn))
  dotGrid(ctx, ease.out(k) * 0.5, 28, t)
  // Radial speed lines.
  const rng = mulberry32(frame.scene.seed)
  ctx.save()
  for (let i = 0; i < 56; i += 1) {
    const a = rng() * Math.PI * 2
    const len = 160 + rng() * 520
    const start = 90 + rng() * 220 * (1 - k)
    const alpha = (1 - k) * 0.7 * (0.4 + rng() * 0.6)
    ctx.strokeStyle = i % 3 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(46,245,138,${alpha})`
    ctx.lineWidth = 2 + rng() * 3
    ctx.beginPath()
    ctx.moveTo(W / 2 + Math.cos(a) * start, H / 2 + Math.sin(a) * start)
    ctx.lineTo(W / 2 + Math.cos(a) * (start + len), H / 2 + Math.sin(a) * (start + len))
    ctx.stroke()
  }
  ctx.restore()
  const cam = cameraAt(frame, t)
  drawCandles(ctx, cam, frame, frame.scene.entryIndex, { glow: 26 })
}

/* --------------------------------- entry --------------------------------- */

function drawEntryPhase(ctx: C2D, frame: Frame, t: number) {
  const { scene } = frame
  const cam = cameraAt(frame, t)
  dotGrid(ctx, 0.42, 28, t)
  drawCandles(ctx, cam, frame, scene.entryIndex, { glow: 18 })
  const p = project(cam, frame, scene.entryIndex, scene.entryPrice)

  // Lock-on strokes converge into an X.
  const lockK = clamp((t - T.entryIn) / 0.7)
  if (lockK < 1) {
    ctx.save()
    ctx.strokeStyle = "rgba(255,255,255,0.9)"
    ctx.lineWidth = 4
    const spread = mix(210, 0, ease.out(lockK))
    const arms = [
      [-1, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
    ]
    for (const [sx, sy] of arms) {
      ctx.beginPath()
      ctx.moveTo(p.x + sx * (spread + 60), p.y + sy * (spread + 60))
      ctx.lineTo(p.x + sx * spread, p.y + sy * spread)
      ctx.stroke()
    }
    ctx.restore()
  }

  // Impact + three shockwaves.
  const impact = clamp((t - (T.entryIn + 0.7)) / 1.1)
  if (impact > 0) {
    const color = scene.direction === "bullish" ? GREEN : RED
    for (let ring = 0; ring < 3; ring += 1) {
      const local = clamp(impact - ring * 0.12)
      if (local <= 0 || local >= 1) continue
      const radius = 24 + ease.out(local) * (260 + ring * 90)
      ctx.save()
      ctx.globalAlpha = (1 - local) * 0.75
      ctx.strokeStyle = color
      ctx.lineWidth = 5 - ring
      ctx.shadowColor = color
      ctx.shadowBlur = 24
      ctx.beginPath()
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
    ctx.save()
    ctx.fillStyle = "#FFFFFF"
    ctx.shadowColor = color
    ctx.shadowBlur = 30
    ctx.beginPath()
    ctx.arc(p.x, p.y, 11, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  // BUY / SELL pill with overshoot, under the entry.
  const pillK = clamp((t - (T.entryIn + 0.55)) / 0.5)
  if (pillK > 0) {
    const scale = ease.back(pillK)
    const label = scene.direction === "bullish" ? "BUY" : "SELL"
    const color = scene.direction === "bullish" ? GREEN : RED
    ctx.save()
    ctx.translate(p.x, p.y + 120)
    ctx.scale(scale, scale)
    ctx.font = NUM(64)
    const w = ctx.measureText(label).width + 84
    roundRect(ctx, -w / 2, -46, w, 92, 46)
    ctx.fillStyle = color
    ctx.shadowColor = color
    ctx.shadowBlur = 36
    ctx.fill()
    ctx.shadowBlur = 0
    ctx.fillStyle = BG
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(label, 0, 2)
    ctx.restore()
  }

  // Trade size above, holds ~1 s then fades.
  const sizeK = clamp((t - (T.entryIn + 0.25)) / 1)
  if (sizeK > 0) {
    ctx.save()
    ctx.globalAlpha = sizeK < 0.75 ? 1 : 1 - (sizeK - 0.75) / 0.25
    ctx.textAlign = "center"
    glowText(ctx, `$${scene.stakeUsd.toFixed(0)}`, p.x, p.y - 190, INK, 28, NUM(96))
    ctx.fillStyle = DIM
    ctx.font = MONO(26, 600)
    ctx.fillText(`${scene.quantity.toFixed(2)} XAU · RISK`, p.x, p.y - 136)
    ctx.restore()
  }
}

/* -------------------------------- callout -------------------------------- */

function drawBubble(ctx: C2D, scene: Scene, opts: {
  x: number
  y: number
  width: number
  scale: number
  alpha: number
  tag: string
  text: string
  tailTo: { x: number; y: number } | null
}) {
  const { x, y, width, scale, alpha, tag, text, tailTo } = opts
  if (alpha <= 0.01 || scale <= 0.01) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.translate(x, y)
  ctx.scale(scale, scale)
  const pad = 28
  const headerH = 66
  const bodyH = 84
  const height = headerH + bodyH + pad * 1.2
  if (tailTo) {
    const tx = tailTo.x - x
    const ty = tailTo.y - y
    ctx.beginPath()
    ctx.moveTo(tx - 26, height / 2 - 2)
    ctx.lineTo(tx + 26, height / 2 - 2)
    ctx.lineTo(tx, ty)
    ctx.closePath()
    ctx.fillStyle = "#0B1411"
    ctx.fill()
  }
  roundRect(ctx, -width / 2, -height / 2, width, height, 26)
  ctx.fillStyle = "#0B1411"
  ctx.fill()
  ctx.strokeStyle = "rgba(255,255,255,0.12)"
  ctx.lineWidth = 2
  ctx.stroke()

  // Avatar
  ctx.save()
  ctx.beginPath()
  ctx.arc(-width / 2 + 46, -height / 2 + 40, 22, 0, Math.PI * 2)
  ctx.fillStyle = "rgba(46,245,138,0.9)"
  ctx.fill()
  ctx.fillStyle = BG
  ctx.font = NUM(22)
  ctx.textAlign = "center"
  ctx.fillText(scene.accountLabel.replace("A", ""), -width / 2 + 46, -height / 2 + 48)
  ctx.restore()

  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = MONO(26, 700)
  ctx.fillText(scene.accountLabel, -width / 2 + 82, -height / 2 + 38)
  ctx.fillStyle = DIM
  ctx.font = MONO(21)
  ctx.fillText(scene.interval.toUpperCase(), -width / 2 + 82, -height / 2 + 66)

  // Yellow tag
  ctx.font = MONO(22, 700)
  const tagW = ctx.measureText(tag).width + 34
  roundRect(ctx, width / 2 - tagW - 20, -height / 2 + 18, tagW, 44, 22)
  ctx.fillStyle = YELLOW
  ctx.fill()
  ctx.fillStyle = "#1A1405"
  ctx.textAlign = "center"
  ctx.fillText(tag, width / 2 - tagW / 2 - 20, -height / 2 + 48)

  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = MONO(30, 600)
  ctx.fillText(text, -width / 2 + 28, height / 2 - 34)
  ctx.restore()
}

function drawCallout(ctx: C2D, frame: Frame, t: number) {
  const { scene } = frame
  const cam = cameraAt(frame, t)
  dotGrid(ctx, 0.42, 28, t)
  drawCandles(ctx, cam, frame, scene.entryIndex, { glow: 14 })
  const p = project(cam, frame, scene.entryIndex, scene.entryPrice)

  // Yellow pulse on the candle.
  const pulse = 0.5 + 0.5 * Math.sin((t - T.calloutIn) * 6)
  ctx.save()
  ctx.globalAlpha = 0.35 + pulse * 0.4
  ctx.strokeStyle = YELLOW
  ctx.lineWidth = 4
  ctx.shadowColor = YELLOW
  ctx.shadowBlur = 26
  ctx.beginPath()
  ctx.arc(p.x, p.y, 44 + pulse * 10, 0, Math.PI * 2)
  ctx.stroke()
  ctx.restore()

  const inK = clamp((t - T.calloutIn) / 0.45)
  const outK = clamp((t - T.calloutOut + 0.45) / 0.45)
  const chars = Math.floor(Math.max(0, t - T.calloutIn - 0.5) * 30)
  const text = scene.callout.slice(0, Math.max(0, chars))
  drawBubble(ctx, scene, {
    x: W / 2,
    y: p.y - 330,
    width: 660,
    scale: ease.back(inK) * (1 - ease.in(outK) * 0.6),
    alpha: 1 - outK,
    tag: "CALLOUT",
    text: chars >= scene.callout.length ? scene.callout : `${text}▌`,
    tailTo: { x: p.x, y: p.y - 90 },
  })
}

/* ----------------------------------- run --------------------------------- */

function drawRun(ctx: C2D, frame: Frame, t: number) {
  const { scene } = frame
  const cam = cameraAt(frame, t)
  const index = revealIndexAt(frame, t)
  dotGrid(ctx, 0.42, 28, t)
  drawCandles(ctx, cam, frame, index, { glow: 12 })

  // Newest price marker + R label riding beside it.
  const price = priceAtIndex(frame, index)
  const p = project(cam, frame, index, price)
  const color = price >= scene.entryPrice ? GREEN : RED
  ctx.save()
  ctx.strokeStyle = color
  ctx.globalAlpha = 0.9
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(p.x - 26, p.y)
  ctx.lineTo(p.x + 26, p.y)
  ctx.stroke()
  ctx.globalAlpha = 1
  const r = scene.finalR != null
    ? (Math.abs(price - scene.entryPrice) / Math.max(1e-9, Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice)))) * (pnlAtIndex(frame, index) >= 0 ? 1 : -1)
    : null
  if (r != null) {
    const label = `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`
    ctx.font = MONO(30, 700)
    const w = ctx.measureText(label).width + 30
    const pillX = Math.min(p.x + 34, W - w - 40)
    roundRect(ctx, pillX, p.y - 26, w, 52, 26)
    ctx.fillStyle = "rgba(5,8,7,0.85)"
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = color
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(label, pillX + w / 2, p.y + 1)
  }
  ctx.restore()

  // Mid-run UPDATE bubble, 2 s, at a key moment.
  if (scene.update && t > T.runIn + 3.4 && t < T.runIn + 5.6) {
    const local = clamp((t - (T.runIn + 3.4)) / 0.4)
    const fade = clamp((T.runIn + 5.6 - t) / 0.4)
    drawBubble(ctx, scene, {
      x: W / 2,
      y: 560,
      width: 620,
      scale: mix(0.85, 1, ease.back(local)),
      alpha: Math.min(local, fade),
      tag: "UPDATE",
      text: scene.update,
      tailTo: null,
    })
  }
}

/* -------------------------------- target -------------------------------- */

function drawLock(ctx: C2D, frame: Frame, t: number) {
  const { scene } = frame
  const cam = cameraAt(frame, t)
  dotGrid(ctx, 0.4, 28, t)
  drawCandles(ctx, cam, frame, scene.exit.index, { glow: 10 })
  const p = project(cam, frame, scene.exit.index, scene.exit.price)
  const k = ease.out((t - T.lockIn) / (T.lockOut - T.lockIn))
  const radius = mix(520, 96, k)
  const rot = mix(-1.1, 0, k)
  ctx.save()
  ctx.translate(p.x, p.y)
  ctx.rotate(rot)
  ctx.strokeStyle = RED
  ctx.shadowColor = RED
  ctx.shadowBlur = 34
  ctx.lineWidth = 8
  for (const r of [radius, radius * 0.55]) {
    ctx.beginPath()
    ctx.arc(0, 0, r, 0, Math.PI * 2)
    ctx.stroke()
  }
  for (let i = 0; i < 4; i += 1) {
    ctx.save()
    ctx.rotate((i * Math.PI) / 2)
    ctx.beginPath()
    ctx.moveTo(radius * 1.12, 0)
    ctx.lineTo(radius * 1.5, 0)
    ctx.stroke()
    ctx.restore()
  }
  ctx.restore()
}

/* -------------------------------- payoff -------------------------------- */

function drawPayoff(ctx: C2D, frame: Frame, t: number) {
  const { scene } = frame
  const cam = cameraAt(frame, t)
  const win = scene.finalPnl >= 0
  const color = win ? GREEN : RED

  dotGrid(ctx, 0.3, 28, t)
  drawCandles(ctx, cam, frame, scene.exit.index, { glow: 6, alpha: 0.75 })

  // Chart dims to ~25% once the result lands.
  const dim = mix(0.45, 0.86, clamp((t - T.burst) / 0.8))
  ctx.save()
  ctx.fillStyle = `rgba(5, 8, 7, ${dim})`
  ctx.fillRect(0, 0, W, H)
  ctx.restore()

  // Flash + RGB split glitch at the cut.
  const flash = clamp(1 - Math.abs(t - T.payoffIn) / 0.18)
  if (flash > 0) {
    ctx.save()
    ctx.globalAlpha = flash * 0.9
    ctx.fillStyle = "#FFFFFF"
    ctx.fillRect(0, 0, W, H)
    ctx.restore()
  }
  const glitch = clamp(1 - (t - T.payoffIn) / 0.3)
  if (glitch > 0) {
    ctx.save()
    ctx.globalAlpha = glitch * 0.5
    ctx.globalCompositeOperation = "screen"
    ctx.fillStyle = "rgba(255,0,80,0.5)"
    ctx.fillRect(-18 * glitch, 0, W, H)
    ctx.fillStyle = "rgba(0,255,200,0.4)"
    ctx.fillRect(18 * glitch, 0, W, H)
    ctx.restore()
  }

  // Particles: "$" glyphs on a win, falling embers on a loss.
  const rng = mulberry32(scene.seed)
  const burstT = t - T.burst
  if (burstT > -0.1) {
    ctx.save()
    for (let i = 0; i < 70; i += 1) {
      const angle = rng() * Math.PI * 2
      const speed = 260 + rng() * 900
      const delay = rng() * 0.25
      const local = clamp((burstT - delay) / (T.particlesFade - T.burst), 0, 1)
      if (local <= 0) continue
      const alpha = 1 - ease.in(local)
      const px = W / 2 + Math.cos(angle) * speed * ease.out(local)
      const py = H * 0.44 + Math.sin(angle) * speed * ease.out(local) * 1.2 + (win ? -180 : 420) * local * local
      ctx.globalAlpha = alpha
      if (win) {
        ctx.fillStyle = i % 5 === 0 ? "#FFFFFF" : GREEN
        ctx.font = NUM(28 + Math.floor(rng() * 26))
        ctx.textAlign = "center"
        ctx.fillText("$", px, py)
      } else {
        ctx.fillStyle = i % 4 === 0 ? "#FF8A3D" : RED
        ctx.beginPath()
        ctx.arc(px, py, 3 + rng() * 5, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.restore()
  }

  // Result pill: EXIT / TP / SL / OPEN
  const label = scene.exit.reason
  const pillK = clamp((t - T.payoffIn - 0.1) / 0.35)
  if (pillK > 0) {
    ctx.save()
    ctx.globalAlpha = pillK
    ctx.font = MONO(30, 700)
    const text = `${label}${scene.exit.gapFill ? " · GAP" : ""}`
    const w = ctx.measureText(text).width + 60
    roundRect(ctx, W / 2 - w / 2, H * 0.31, w, 64, 32)
    ctx.fillStyle = win ? "rgba(46,245,138,0.16)" : "rgba(255,77,100,0.16)"
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = color
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(text, W / 2, H * 0.31 + 34)
    ctx.restore()
  }

  // Counted-up result with a small overshoot.
  const countK = clamp((t - T.payoffIn - 0.15) / 0.85)
  const over = ease.back(countK)
  const shown = scene.finalPnl * clamp(over, 0, 1.08)
  ctx.save()
  // Soft plate so the number never fights the candles behind it.
  const plate = ctx.createRadialGradient(W / 2, H * 0.5, 40, W / 2, H * 0.5, 620)
  plate.addColorStop(0, "rgba(5,8,7,0.82)")
  plate.addColorStop(1, "rgba(5,8,7,0)")
  ctx.fillStyle = plate
  ctx.fillRect(0, H * 0.28, W, H * 0.42)
  ctx.textAlign = "center"
  ctx.textBaseline = "alphabetic"
  glowText(ctx, `${shown >= 0 ? "+" : "−"}$${Math.abs(shown).toFixed(2)}`, W / 2, H * 0.52, color, 54, NUM(150))
  const sub = scene.finalR != null
    ? `${scene.finalR >= 0 ? "+" : "−"}${Math.abs(scene.finalR).toFixed(2)}R`
    : `${scene.finalPct >= 0 ? "+" : "−"}${Math.abs(scene.finalPct).toFixed(2)}%`
  ctx.fillStyle = color
  ctx.font = MONO(38, 700)
  ctx.fillText(sub, W / 2, H * 0.58)
  ctx.fillStyle = DIM
  ctx.font = MONO(26, 600)
  ctx.fillText(
    `${scene.accountLabel} · ${scene.direction === "bullish" ? "LONG" : "SHORT"} · ${scene.holdMs > 0 ? `${Math.round(scene.holdMs / 3_600_000)}h held` : "open"}`,
    W / 2,
    H * 0.66,
  )
  ctx.restore()
}

/* ---------------------------------- main --------------------------------- */

export function renderCinema(ctx: C2D, frame: Frame, t: number) {
  const clamped = clamp(t, 0, 21.8)
  const phase = cinemaPhaseAt(clamped)

  ctx.save()
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, W, H)
  ctx.textBaseline = "alphabetic"

  const hudPnl = (() => {
    if (clamped < T.entryIn + 0.4) return null
    if (clamped < T.runIn) return 0 + pnlAtIndex(frame, frame.scene.entryIndex) * 0
    if (clamped >= T.lockIn) return frame.scene.finalPnl
    const index = revealIndexAt(frame, clamped)
    return index < frame.scene.entryIndex ? null : pnlAtIndex(frame, index)
  })()

  switch (phase) {
    case "title":
      backdrop(ctx, 1)
      dotGrid(ctx, 0.22, 28, clamped)
      drawTitle(ctx, frame, clamped)
      break
    case "portal":
      drawPortal(ctx, clamped)
      break
    case "warp":
      backdrop(ctx, 1)
      drawWarp(ctx, frame, clamped)
      break
    case "entry":
      backdrop(ctx, 1)
      drawEntryPhase(ctx, frame, clamped)
      break
    case "callout":
      backdrop(ctx, 1)
      drawCallout(ctx, frame, clamped)
      break
    case "run":
      backdrop(ctx, 1)
      drawRun(ctx, frame, clamped)
      break
    case "lock":
      backdrop(ctx, 1)
      drawLock(ctx, frame, clamped)
      break
    case "payoff":
      backdrop(ctx, 0.5)
      drawPayoff(ctx, frame, clamped)
      break
  }

  const hudAlpha = clamp((clamped - (T.entryIn + 0.8)) / 0.6) * (1 - clamp((clamped - T.payoffIn) / 0.4))
  if (phase !== "title" && phase !== "portal" && phase !== "warp") {
    const price = phase === "run" ? priceAtIndex(frame, revealIndexAt(frame, clamped)) : null
    hud(ctx, frame, {
      alpha: hudAlpha,
      pnl: hudPnl,
      price,
      rLabel: null,
      invested: frame.scene.stakeUsd,
    })
  }

  // Footer mark — the desk's honesty line, on every frame.
  ctx.save()
  ctx.globalAlpha = 0.55
  ctx.fillStyle = "rgba(123, 138, 157, 0.75)"
  ctx.font = MONO(22, 600)
  ctx.textAlign = "center"
  ctx.fillText("XAU/USD DESK · HYPOTHETICAL PAPER REPLAY", W / 2, H - 46)
  ctx.restore()

  // Fade to black at the tail.
  const tail = clamp((clamped - T.hold) / (T.end - T.hold))
  if (tail > 0) {
    ctx.save()
    ctx.fillStyle = `rgba(5,8,7,${tail})`
    ctx.fillRect(0, 0, W, H)
    ctx.restore()
  }
  ctx.restore()
}
