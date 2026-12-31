/**
 * Cinematic replay renderer — one canvas, everything a pure function of t.
 *
 * No React, no DOM beyond a 2D context, so a frame can be rendered in Node and
 * inspected against the reference timestamps.
 *
 * Two coordinate ideas keep the picture honest:
 *
 *  1. The view is normalised, not pixel-based. `bars` is how many candles are
 *     across the stage, `ypp` is stage-height fraction per dollar. How many
 *     candles fit across is derived from the stage width (a wide desktop stage
 *     shows ~30-50, a tall phone stage far fewer), with bodies a fixed fraction
 *     of the candle pitch like a normal chart. The vertical scale is fitted to
 *     the candles in view PLUS the entry/SL/TP levels (ramped in from the
 *     callout), so those levels and the latest candle stay on screen and no
 *     single candle can tower over a zoomed-in window.
 *  2. Candles form tick by tick. `playAt` returns the bar currently being built
 *     and how far through it is, so the live price, the dollar P&L and the R
 *     multiple all come from one continuous number — never a step per bar.
 *
 * The camera is a pre-simulated spring track (prepare() samples it at 120 Hz),
 * so it still settles analytically and stays replayable frame for frame.
 */

import { T, CINEMA_SECONDS, cinemaPhaseAt, clamp, ease, mix, mulberry32, pnlAt, type Scene } from "./replayScene"
import { formatHoldDuration } from "./replayModel"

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

const fmtR = (r: number): string => `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`

/**
 * Title-card facts: entry-side information only. The trade outcome (final
 * P&L / R / pct) is deliberately absent — it is revealed in the payoff phase
 * after the exit resolves on screen, never leaked in the title.
 */
export function titleFacts(scene: Scene): { main: string; sub: string; pill: string } {
  const direction = scene.direction === "bullish" ? "LONG" : "SHORT"
  const parts = [`ENTRY ${scene.entryPrice.toFixed(2)}`]
  if (scene.stopPrice != null) parts.push(`SL ${scene.stopPrice.toFixed(2)}`)
  if (scene.targetPrice != null) parts.push(`TP ${scene.targetPrice.toFixed(2)}`)
  return {
    main: `${direction} @ ${scene.entryPrice.toFixed(2)}`,
    sub: parts.join(" · "),
    pill: `RISK $${scene.stakeUsd.toFixed(0)}`,
  }
}

/**
 * UPDATE-bubble text for one frame: live R from the playhead price while the
 * trade is still forming, the recorded final R only once the playhead has
 * reached the exit bar. `scene.update` is only the visibility gate — its
 * stored text is never drawn (it previously carried the final outcome into
 * mid-run frames).
 */
export function updateBubbleText(scene: Scene, playPrice: number, playIndex: number): string | null {
  if (scene.exit.index >= 0 && playIndex >= scene.exit.index) {
    return scene.finalR != null && Number.isFinite(scene.finalR) ? `final ${fmtR(scene.finalR)}` : null
  }
  const risk = Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice))
  if (!(risk > 0) || !Number.isFinite(playPrice)) return null
  const r = ((playPrice - scene.entryPrice) / risk) * (scene.direction === "bullish" ? 1 : -1)
  return `now ${fmtR(r)}`
}

/** Fraction of the stage height the in-view candles should span. */
const FILL = 0.66
const FILL_MIN = 0.58
const FILL_MAX = 0.74
/** Design-space pitch (stage px per candle) the wide view aims for. */
const PITCH_DESIGN_PX = 82
const TRACK_HZ = 120
/** Bottom of the HUD block; overlays and off-screen pins stay below it. */
const HUD_BOTTOM = 410

type C2D = CanvasRenderingContext2D

export interface Stage {
  /** Design-space width. */
  w: number
  /** Design-space height. */
  h: number
}

/**
 * Candles across the stage in the wide (run) view, derived from the stage
 * width at a constant design-space pitch: a wide desktop stage (~3413 design
 * px at 16:9) shows ~42 candles, a tall phone stage (1080) shows the clamped
 * minimum of 16. Bodies are drawn at a fixed fraction of this pitch, so the
 * chart reads like a normal dense chart at every aspect instead of stretching
 * a fixed candle count (and huge gaps) across a wide screen.
 */
export function barsWideForStage(stageW: number): number {
  return clamp(stageW / PITCH_DESIGN_PX, 16, 44)
}

/**
 * Match the stage to the available box without stretching the art.
 *
 * Wide boxes keep the 1920-high design and gain horizontal room; tall boxes
 * keep the 1080-wide design and gain vertical room. In either case the scale
 * used by the modal is the same on both axes, so there is no letterbox or crop.
 * Exports pass no stage and get the true 1080×1920 poster.
 */
export function stageFor(boxW: number, boxH: number): Stage {
  const ratio = Math.max(0.05, boxH / Math.max(1, boxW))
  if (ratio < 16 / 9) return { w: H / ratio, h: H }
  return { w: W, h: W * ratio }
}

/* ------------------------------- primitives ------------------------------ */

function roundRect(ctx: C2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2))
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

function glowText(ctx: C2D, text: string, x: number, y: number, color: string, blur: number, font: string) {
  ctx.save()
  ctx.font = font
  ctx.fillStyle = color
  if (blur > 0) {
    ctx.shadowColor = color
    ctx.shadowBlur = blur
    ctx.fillText(text, x, y)
    ctx.shadowBlur = blur * 0.35
  }
  ctx.fillText(text, x, y)
  ctx.restore()
}

/** Shrink a font until the string fits `maxWidth`. */
function fitFont(ctx: C2D, text: string, build: (size: number) => string, size: number, maxWidth: number, floor = 24): string {
  let s = size
  for (let i = 0; i < 40; i += 1) {
    ctx.font = build(s)
    if (ctx.measureText(text).width <= maxWidth || s <= floor) break
    s *= 0.94
  }
  return build(s)
}

function wrapText(ctx: C2D, text: string, maxWidth: number, maxLines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean)
  const lines: string[] = []
  let line = ""
  for (const word of words) {
    const next = line ? `${line} ${word}` : word
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line)
      line = word
      if (lines.length === maxLines) break
    } else {
      line = next
    }
  }
  if (lines.length < maxLines && line) lines.push(line)
  if (lines.length === maxLines) {
    const consumed = lines.join(" ")
    if (consumed.length < text.length) {
      let last = lines[maxLines - 1]
      while (ctx.measureText(`${last}…`).width > maxWidth && last.length > 4) last = last.slice(0, -1)
      lines[maxLines - 1] = `${last}…`
    }
  }
  return lines.length ? lines : [text]
}

/* --------------------------------- view ---------------------------------- */

export interface View {
  /** Bar index at the stage centre. */
  cx: number
  /** Price at the stage centre. */
  cy: number
  /** Candles across the full stage width. */
  bars: number
  /** Stage-height fraction per dollar — fitted to the candles in view. */
  ypp: number
  /** Stage rotation, radians. */
  rot: number
}

/** Bar index, price → screen pixels for the current stage. */
export function project(view: View, index: number, price: number, stage?: Stage): { x: number; y: number } {
  const w = stage?.w ?? SW
  const h = stage?.h ?? SH
  const wx = (index - view.cx) * (w / Math.max(0.5, view.bars))
  const wy = -(price - view.cy) * view.ypp * h
  const cos = Math.cos(view.rot)
  const sin = Math.sin(view.rot)
  return { x: w / 2 + (wx * cos - wy * sin), y: h / 2 + (wx * sin + wy * cos) }
}

/**
 * Screen span of one horizontal price level between two bar indices,
 * clipped to the stage width. Pure geometry (exported for tests): under a
 * level camera the endpoints share a y, so the drawn line is horizontal.
 */
export function levelLineSpan(
  view: View,
  fromIndex: number,
  toIndex: number,
  price: number,
  stage?: Stage,
): { x1: number; y1: number; x2: number; y2: number; visible: boolean } {
  const w = stage?.w ?? SW
  const h = stage?.h ?? SH
  const a = project(view, fromIndex, price, { w, h })
  const b = project(view, toIndex, price, { w, h })
  if (!Number.isFinite(a.x + a.y + b.x + b.y) || Math.abs(b.x - a.x) <= 1e-9) {
    return { x1: 0, y1: 0, x2: 0, y2: 0, visible: false }
  }
  const tAt = (x: number) => (x - a.x) / (b.x - a.x)
  let t0 = Math.max(0, Math.min(1, tAt(0)))
  let t1 = Math.max(0, Math.min(1, tAt(w)))
  if (t1 < t0) { const swap = t0; t0 = t1; t1 = swap }
  const x1 = a.x + (b.x - a.x) * t0
  const y1 = a.y + (b.y - a.y) * t0
  const x2 = a.x + (b.x - a.x) * t1
  const y2 = a.y + (b.y - a.y) * t1
  const visible = x2 > x1 + 1 && y1 >= -40 && y1 <= h + 40 && y2 >= -40 && y2 <= h + 40
  return { x1, y1, x2, y2, visible }
}

/**
 * Horizontal ENTRY / SL / TP lines across the trade span, drawn under the
 * candles. The right-hand tags alone forced the eye off-chart to price the
 * trade; the lines anchor entry, stop and target to the candles they belong
 * to. Faint during the early zoom, full strength once the levels blend in.
 */
const TP1_COLOR = "#FFC107"
const TP2_COLOR = "#69F0AE"

function drawLevelLines(ctx: C2D, view: View, frame: Frame, t: number, play: Play, alphaMul = 1) {
  if (play.index < frame.entryIndex) return
  const { scene } = frame
  const toIndex = Math.max(frame.entryIndex, frame.exitIndex)
  const alpha = (0.45 + 0.55 * levelsK(t)) * alphaMul
  ctx.save()
  ctx.setLineDash([26, 16])
  ctx.lineCap = "round"
  ctx.lineWidth = 3
  const drawSeg = (fromIndex: number, segToIndex: number, price: number, color: string) => {
    const span = levelLineSpan(view, fromIndex, segToIndex, price)
    if (!span.visible) return
    ctx.globalAlpha = alpha
    ctx.strokeStyle = color
    ctx.beginPath()
    ctx.moveTo(span.x1, span.y1)
    ctx.lineTo(span.x2, span.y2)
    ctx.stroke()
  }
  drawSeg(frame.entryIndex, toIndex, scene.entryPrice, "#00E5FF")
  if (scene.levelSegments?.length) {
    // Scale-out: segmented stop path + TP1/TP2/TP3 slices ending at their fills.
    for (const seg of scene.levelSegments) {
      const color = seg.kind === "stop" ? RED : seg.kind === "tp1" ? TP1_COLOR : seg.kind === "tp2" ? TP2_COLOR : GREEN
      drawSeg(seg.fromIndex, seg.toIndex, seg.price, color)
    }
  } else {
    if (scene.stopPrice != null) drawSeg(frame.entryIndex, toIndex, scene.stopPrice, RED)
    if (scene.targetPrice != null) drawSeg(frame.entryIndex, toIndex, scene.targetPrice, GREEN)
  }
  ctx.restore()
  // Leg-fill markers: glowing dot + label at each partial exit, revealed as
  // the playhead passes the fill bar.
  if (scene.legMarkers?.length) {
    ctx.save()
    ctx.font = "600 21px ui-monospace, monospace"
    for (const marker of scene.legMarkers) {
      if (play.index < marker.index) continue
      const p = project(view, marker.index, marker.price)
      if (!Number.isFinite(p.x + p.y) || p.x < -60 || p.x > SW + 60 || p.y < -40 || p.y > SH + 40) continue
      ctx.globalAlpha = alpha
      ctx.fillStyle = "#0b0f14"
      ctx.beginPath()
      ctx.arc(p.x, p.y, 9, 0, Math.PI * 2)
      ctx.fill()
      ctx.strokeStyle = "#00E5FF"
      ctx.lineWidth = 3.5
      ctx.stroke()
      ctx.fillStyle = "#00E5FF"
      ctx.fillText(marker.label, p.x + 14, p.y - 12)
    }
    ctx.restore()
  }
}

/**
 * Resolve the right-hand price rail without allowing tags to collide with one
 * another. `desiredY` is the projected centre; `y` in the result is the tag's
 * top edge. The caller supplies a top bound below the P&L and a bottom bound
 * above the footer, so the layout cannot drift into either readout.
 */
export function layoutPriceTags<T extends { desiredY: number; height: number }>(
  items: T[],
  minY: number,
  maxY: number,
  gap = 8,
): Array<T & { y: number }> {
  if (!items.length) return []
  const ordered = [...items].sort((a, b) => a.desiredY - b.desiredY)
  const placed = ordered.map((item) => ({
    ...item,
    y: clamp(item.desiredY - item.height / 2, minY, Math.max(minY, maxY - item.height)),
  }))
  for (let i = 1; i < placed.length; i += 1) {
    placed[i].y = Math.max(placed[i].y, placed[i - 1].y + placed[i - 1].height + gap)
  }
  // If the last tag was pushed below the footer, work backwards from the
  // bottom and then make one final forward pass. There are only nine tags and
  // the design stage is at least 1920px high, so this always has enough room.
  const last = placed.length - 1
  if (placed[last].y + placed[last].height > maxY) {
    for (let i = last; i >= 0; i -= 1) {
      const limit = i === last ? maxY - placed[i].height : placed[i + 1].y - gap - placed[i].height
      placed[i].y = Math.max(minY, Math.min(placed[i].y, limit))
    }
    for (let i = 1; i < placed.length; i += 1) {
      placed[i].y = Math.max(placed[i].y, placed[i - 1].y + placed[i - 1].height + gap)
    }
  }
  return placed
}

/* --------------------------------- frame --------------------------------- */

export interface Play {
  /** Bar being built, or −1 before the first candle exists. */
  index: number
  /** 0 → 1 through that bar's body. */
  frac: number
  /** Continuous live price. */
  price: number
}

interface Track {
  cx: number[]
  cy: number[]
  bars: number[]
  ypp: number[]
  rot: number[]
}

export interface Frame {
  scene: Scene
  entryIndex: number
  exitIndex: number
  /** Absent bars → +Infinity (not yet formed). */
  formStart: number[]
  formDur: number[]
  /** Price the bar starts forming from (previous close, so the line never jumps). */
  startPrice: number[]
  /** Price the bar finishes forming at. */
  closePrice: number[]
  track: Track
  seed: number
  /** Candles across the stage in the wide view, from the prepare-time stage. */
  barsWide: number
}

function buildSchedule(scene: Scene, entryIndex: number, exitIndex: number) {
  const n = scene.bars.length
  const formStart = new Array<number>(n).fill(Number.POSITIVE_INFINITY)
  const formDur = new Array<number>(n).fill(0)

  // Context candles pop in during the warp, staggered.
  const first = entryIndex > 0 ? T.warpIn + 0.08 : T.entryIn + 0.25
  const last = entryIndex > 0 ? T.entryIn - 0.55 : first
  for (let i = 0; i < entryIndex; i += 1) {
    const p = entryIndex > 1 ? i / (entryIndex - 1) : 0
    formStart[i] = mix(first, Math.max(first, last), p)
    formDur[i] = 0.34
  }

  // The entry candle builds slowly: the crosshair locks at its open, then the
  // body prints, so the run has already begun when the camera pulls away.
  const entryStart = T.entryIn + 0.25
  const entryEnd = exitIndex === entryIndex ? T.runOut - 0.2 : T.entryOut - 0.1
  formStart[entryIndex] = entryStart
  formDur[entryIndex] = Math.max(0.3, entryEnd - entryStart)

  // Everything after that forms back to back: one bar always in motion.
  const after = exitIndex - entryIndex
  if (after > 0) {
    const from = Math.max(entryEnd, T.entryOut)
    const slot = (T.runOut - from) / after
    for (let k = 1; k <= after; k += 1) {
      formStart[entryIndex + k] = from + (k - 1) * slot
      formDur[entryIndex + k] = slot
    }
  }

  const startPrice = new Array<number>(n).fill(scene.entryPrice)
  const closePrice = new Array<number>(n).fill(scene.entryPrice)
  for (let i = 0; i < n; i += 1) {
    const bar = scene.bars[i]
    closePrice[i] = i === exitIndex && scene.exit.frozen ? scene.exit.price : bar.c
    startPrice[i] = i === entryIndex ? scene.entryPrice : i > 0 ? closePrice[i - 1] : bar.o
  }
  return { formStart, formDur, startPrice, closePrice }
}

/** The bar being built at t, and the continuous price it is building to. */
export function playAt(frame: Frame, t: number): Play {
  const { formStart, formDur, exitIndex, scene, entryIndex } = frame
  // Before the trade starts the context candles already exist (they animate
  // their own pop-in); the live price is simply the last context close.
  if (t < formStart[entryIndex]) {
    if (entryIndex <= 0) return { index: -1, frac: 0, price: scene.entryPrice }
    const index = entryIndex - 1
    return { index, frac: 1, price: scene.bars[index]?.c ?? scene.entryPrice }
  }
  let index = entryIndex
  for (let i = 0; i <= exitIndex; i += 1) {
    const start = formStart[i]
    if (!Number.isFinite(start)) break
    if (start <= t) index = i
    else break
  }
  const frac = clamp((t - formStart[index]) / Math.max(1e-3, formDur[index]))
  const price = mix(frame.startPrice[index], frame.closePrice[index], frac)
  return { index, frac, price }
}

/** Price of the newest formed candle — the number every readout uses. */
export function priceAt(frame: Frame, t: number): number {
  return playAt(frame, t).price
}

function priceNear(frame: Frame, play: Play): number {
  return play.index >= frame.entryIndex ? play.price : frame.scene.entryPrice
}

/**
 * How far the SL/TP levels have been blended into the vertical fit at t:
 * 0 during the warp/entry close-ups (the zoomed-in cinematic beat), ramping
 * to 1 across the callout so the run, lock and payoff always frame them.
 */
function levelsK(t: number): number {
  return ease.inOut((t - T.calloutIn) / Math.max(0.01, T.runIn - T.calloutIn))
}

/**
 * Vertical fit range: the ink range of the candles inside the view (measured
 * from exactly the prices those candles are drawn with), always including
 * the entry price, and blended outward to include SL/TP as `levelsK` rises.
 *
 * Including the levels is what keeps entry/SL/TP and the latest candle in
 * view — and it is the scaling fix for the "one very tall candle" fault: at
 * fine resolutions the old candles-only fit zoomed into a handful of bars,
 * so the exit bar (the one that travelled to the stop) filled half the stage
 * while its neighbours flattened into dashes. Against the SL↔TP span a
 * normal bar keeps a normal size.
 */
function windowFitRange(frame: Frame, play: Play, t: number, cx: number, bars: number): { low: number; high: number; range: number } {
  const { scene } = frame
  const half = Math.max(1, bars) / 2
  const newest = play.index < 0 ? 0 : play.index
  // Only the candles whose bodies actually sit inside the stage.
  const lo = Math.max(0, Math.ceil(cx - half))
  const hi = Math.min(newest, Math.floor(cx + half))
  let low = Number.POSITIVE_INFINITY
  let high = Number.NEGATIVE_INFINITY
  for (let i = lo; i <= hi; i += 1) {
    const ink = barInk(frame, i, t, play)
    if (!ink) continue
    low = Math.min(low, ink.low)
    high = Math.max(high, ink.high)
  }
  const floor = Math.max(1e-6, Math.abs(scene.entryPrice) * 0.0006)
  if (!Number.isFinite(low) || !Number.isFinite(high)) {
    low = scene.entryPrice - floor / 2
    high = scene.entryPrice + floor / 2
  }
  low = Math.min(low, scene.entryPrice)
  high = Math.max(high, scene.entryPrice)
  const k = levelsK(t)
  if (k > 0) {
    const levels = [scene.stopPrice, scene.targetPrice].filter(
      (v): v is number => v != null && Number.isFinite(v) && v > 0,
    )
    if (levels.length) {
      low = Math.min(low, mix(low, Math.min(...levels), k))
      high = Math.max(high, mix(high, Math.max(...levels), k))
    }
  }
  return { low, high, range: Math.max(high - low, floor) }
}

function volAt(frame: Frame, play: Play): number {
  const ref = frame.startPrice[Math.max(0, play.index - 3)] ?? frame.scene.entryPrice
  const unit = Math.max(1e-9, Math.abs(frame.scene.entryPrice) * 0.0012)
  return clamp(Math.abs(priceNear(frame, play) - ref) / (unit * 7))
}

/**
 * Where the camera *wants* to be. Springs smooth this into the real track.
 * Late in the run the newest candle sits a little right of centre so the road
 * ahead of it is visible; the warp starts almost inside a single candle, tilted.
 */
function rawView(frame: Frame, t: number): View {
  const { scene, entryIndex: e, exitIndex: x } = frame
  const play = playAt(frame, t)
  const live = priceNear(frame, play)
  const entry = scene.entryPrice
  const wide = frame.barsWide
  const warpEnd = Math.max(8, wide * 0.42)
  let v: Omit<View, "ypp">

  if (t < T.warpIn) {
    v = { cx: e - 0.3, cy: entry, bars: 5, rot: 0.19 }
  } else if (t < T.entryIn) {
    const k = ease.out((t - T.warpIn) / (T.entryIn - T.warpIn))
    v = {
      cx: mix(e - 0.15, e - 1.2, k),
      cy: entry,
      bars: mix(5, warpEnd, k),
      rot: mix(0.19, 0.012, k),
    }
  } else if (t < T.calloutIn) {
    const k = ease.inOut((t - T.entryIn) / (T.calloutIn - T.entryIn))
    v = { cx: mix(e - 1.2, e - 1.5, k), cy: entry, bars: mix(warpEnd, wide * 0.5, k), rot: mix(0.012, 0, k) }
  } else if (t < T.lockIn) {
    const vol = volAt(frame, play)
    v = {
      cx: Math.max(e, play.index) - 1.3,
      cy: mix(entry, live, 0.62),
      bars: wide * (1 - 0.16 * vol),
      rot: Math.sin(t * 0.85) * 0.008,
    }
  } else if (t < T.payoffIn) {
    const k = ease.out((t - T.lockIn) / (T.payoffIn - T.lockIn))
    v = {
      cx: mix(Math.max(e, play.index) - 1.3, x - 2.1, k),
      cy: mix(live, scene.exit.price, k),
      bars: mix(wide, wide * 0.84, k),
      rot: mix(Math.sin(T.lockIn * 0.85) * 0.008, 0, k),
    }
  } else {
    const k = ease.out((t - T.payoffIn) / 1.4)
    v = { cx: x - 2.1, cy: scene.exit.price, bars: mix(wide * 0.84, wide * 1.12, k), rot: 0 }
  }

  const fit = windowFitRange(frame, play, t, v.cx, v.bars)
  // Centre on the fitted range (candles + entry + SL/TP) as the levels blend
  // in, so the latest candle and every level stay inside the frame instead of
  // drifting off the top or bottom edge during the run and payoff. The bias
  // has a 0.5 floor even during the warp/entry zoom: that window's ink often
  // sits almost entirely on one side of the entry (e.g. the fall into a
  // short), and centring purely on the entry price pushed those candles off
  // the top edge while the lower half of the stage stayed empty.
  const cy = mix(v.cy, (fit.low + fit.high) / 2, Math.max(0.5, levelsK(t) * 0.85))
  return { ...v, cy, ypp: FILL / fit.range }
}

function buildTrack(frame: Frame): Track {
  const steps = Math.ceil(CINEMA_SECONDS * TRACK_HZ) + 1
  const dt = 1 / TRACK_HZ
  const start = rawView(frame, 0)
  const track: Track = { cx: [], cy: [], bars: [], ypp: [], rot: [] }

  let cx = start.cx
  let cy = start.cy
  let lb = Math.log(start.bars)
  let ly = Math.log(start.ypp)
  let rot = start.rot
  let vcx = 0
  let vcy = 0
  let vlb = 0
  let vly = 0
  let vrot = 0

  const advance = (cur: number, vel: number, target: number, omega: number, zeta: number) => {
    const acc = omega * omega * (target - cur) - 2 * zeta * omega * vel
    const nextVel = vel + acc * dt
    return { cur: cur + nextVel * dt, vel: nextVel }
  }

  for (let i = 0; i < steps; i += 1) {
    const target = rawView(frame, i * dt)
    ;({ cur: cx, vel: vcx } = advance(cx, vcx, target.cx, 8, 1.05))
    ;({ cur: cy, vel: vcy } = advance(cy, vcy, target.cy, 7, 0.95))
    ;({ cur: lb, vel: vlb } = advance(lb, vlb, Math.log(target.bars), 5.2, 0.66))
    ;({ cur: ly, vel: vly } = advance(ly, vly, Math.log(target.ypp), 6.5, 1))
    ;({ cur: rot, vel: vrot } = advance(rot, vrot, target.rot, 6, 0.8))
    track.cx.push(cx)
    track.cy.push(cy)
    track.bars.push(lb)
    track.ypp.push(ly)
    track.rot.push(rot)
  }
  return track
}

export function prepare(scene: Scene, stage?: Stage): Frame {
  const last = Math.max(0, scene.bars.length - 1)
  const entryIndex = Math.max(0, Math.min(scene.entryIndex, last))
  const exitIndex = Math.max(entryIndex, Math.min(scene.exit.index, last))
  const schedule = buildSchedule(scene, entryIndex, exitIndex)
  const frame: Frame = {
    scene,
    entryIndex,
    exitIndex,
    ...schedule,
    track: { cx: [], cy: [], bars: [], ypp: [], rot: [] },
    seed: scene.seed,
    // Stage-aware candle density: wide desktop stages show ~30-50 candles,
    // tall phone stages fewer. Defaults to the 1080-wide poster stage.
    barsWide: barsWideForStage(stage?.w ?? W),
  }
  frame.track = buildTrack(frame)
  return frame
}

/**
 * The camera at t: the spring track, plus a slow breathing drift so no frame is
 * ever a still, with the vertical fit clamped to the fill band asked for.
 */
export function viewAt(frame: Frame, t: number): View {
  const pos = clamp(t, 0, CINEMA_SECONDS) * TRACK_HZ
  const i0 = clamp(Math.floor(pos), 0, frame.track.cx.length - 1)
  const i1 = Math.min(frame.track.cx.length - 1, i0 + 1)
  const f = pos - Math.floor(pos)
  const pick = (arr: number[]) => mix(arr[i0], arr[i1], f)

  const play = playAt(frame, t)
  const cx = pick(frame.track.cx)
  const bars = Math.exp(pick(frame.track.bars))
  const yppRaw = Math.exp(pick(frame.track.ypp))
  const rot = pick(frame.track.rot) + Math.sin(t * 1.05) * 0.0035
  const range = windowFitRange(frame, play, t, cx, bars).range
  // ±0.4 % of the stage height of drift, expressed in price.
  const bob = (0.004 * Math.sin(t * 1.6)) / Math.max(1e-9, yppRaw)
  return {
    cx,
    cy: pick(frame.track.cy) + bob,
    bars,
    ypp: clamp(yppRaw, FILL_MIN / range, FILL_MAX / range),
    rot,
  }
}

/* -------------------------------- backdrop ------------------------------- */

function dotGrid(ctx: C2D, alpha: number, t: number) {
  if (alpha <= 0.01) return
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.fillStyle = "rgba(120, 145, 140, 0.5)"
  const spacing = 28
  const drift = (t * 5) % spacing
  for (let y = -spacing; y < SH + spacing; y += spacing) {
    for (let x = -spacing; x < SW + spacing; x += spacing) {
      ctx.beginPath()
      ctx.arc(x + drift * 0.15, y + drift, 2.1, 0, Math.PI * 2)
      ctx.fill()
    }
  }
  ctx.restore()
}

function backdrop(ctx: C2D, intensity = 1) {
  const grad = ctx.createRadialGradient(SW / 2, SH * 0.44, 60, SW / 2, SH * 0.5, SH * 0.72)
  grad.addColorStop(0, `rgba(38, 210, 170, ${0.1 * intensity})`)
  grad.addColorStop(1, "rgba(5, 8, 7, 0)")
  ctx.fillStyle = grad
  ctx.fillRect(0, 0, SW, SH)
}

/* -------------------------------- candles -------------------------------- */

/** Time a context candle pops in — from the entry outwards, so the near bars land first. */
function popStart(frame: Frame, i: number): number {
  const n = Math.max(1, frame.entryIndex)
  const stagger = Math.min(0.05, (T.entryIn - T.warpIn - 0.7) / n)
  return T.warpIn + Math.max(0, frame.entryIndex - i) * stagger
}

function bodyWidth(view: View): number {
  // Normal-chart proportions: the body takes ~62% of the candle pitch, so
  // neighbours sit a small gap apart instead of floating in empty space.
  return clamp((SW / Math.max(1, view.bars)) * 0.62, 8, 72)
}

interface CandleOpts {
  alpha?: number
  glow?: number
  from?: number
  to?: number
}

/**
 * The four prices a bar actually shows at t: popped-in, part-formed, or whole.
 * Shared by the renderer and the headless measurement so they cannot disagree.
 */
function barInk(frame: Frame, i: number, t: number, play: Play) {
  const bar = frame.scene.bars[i]
  if (!bar) return null
  const forming = i === play.index && play.frac < 1
  const pop = i < frame.entryIndex ? clamp((t - popStart(frame, i)) / 0.28) : 1
  if (pop <= 0.001) return null
  const mid = (bar.o + bar.c) / 2
  const grow = ease.out(pop)
  // At frac=0 a forming bar is a zero-height mark at the prior live price.
  // Its open and wicks then grow into the real bar, including gap fills, so
  // there is no popping body at a candle boundary.
  const open = forming
    ? mix(frame.startPrice[i], bar.o, ease.out(play.frac))
    : pop < 1 ? mix(mid, bar.o, grow) : bar.o
  const close = forming ? play.price : pop < 1 ? mix(mid, frame.closePrice[i], grow) : frame.closePrice[i]
  const wick = forming ? ease.out(play.frac) : 1
  const high = forming ? mix(Math.max(open, close), bar.h, wick) : pop < 1 ? mix(mid, bar.h, grow) : bar.h
  const low = forming ? mix(Math.min(open, close), bar.l, wick) : pop < 1 ? mix(mid, bar.l, grow) : bar.l
  return { open, close, high, low, pop, forming }
}

/** True once the forming wick has actually reached the saved extreme. */
export function bestExitReached(frame: Frame, t: number, play: Play): boolean {
  const best = frame.scene.bestExit
  if (!best || frame.scene.finalPnl >= 0 || t >= T.payoffIn || play.index < best.barIndex) return false
  if (play.index > best.barIndex) return true
  const ink = barInk(frame, best.barIndex, t, play)
  if (!ink) return false
  const epsilon = Math.max(1e-7, Math.abs(best.price) * 1e-9)
  return frame.scene.direction === "bearish"
    ? ink.low <= best.price + epsilon
    : ink.high >= best.price - epsilon
}

function utcClock(ms: number): string {
  const date = new Date(ms)
  if (!Number.isFinite(date.getTime())) return "—"
  return `${String(date.getUTCHours()).padStart(2, "0")}:${String(date.getUTCMinutes()).padStart(2, "0")} UTC`
}

function signedR(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "— R"
  return `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(2)} R`
}

export function bestExitSentence(scene: Scene): string | null {
  if (scene.finalPnl >= 0) return null
  if (scene.bestExit) {
    return `Best exit: +$${scene.bestExit.pnl.toFixed(2)} at ${scene.bestExit.price.toFixed(2)}, ${utcClock(scene.bestExit.timeMs)} (hindsight)`
  }
  if (scene.bestExitNeverInProfit) return "Best exit: Never in profit (hindsight)"
  return "Best exit: unavailable (hindsight)"
}

/** Gold hindsight marker, anchored to the source candle rather than the HUD. */
function drawBestExitMarker(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const best = frame.scene.bestExit
  if (!best || !bestExitReached(frame, t, play)) return
  const projected = project(view, best.barIndex, best.price)
  // A candle that has scrolled horizontally away must not leave a pill floating
  // over unrelated price action. Vertical edge pins remain useful and honest.
  if (projected.x < 0 || projected.x > SW) return
  const anchorX = clamp(projected.x, 24, SW - 24)
  const anchorLimit = SH - 180
  const anchorY = clamp(projected.y, HUD_BOTTOM + 24, anchorLimit)
  const verticalEdge = projected.y < HUD_BOTTOM + 24 || projected.y > anchorLimit

  ctx.save()
  ctx.strokeStyle = YELLOW
  ctx.fillStyle = YELLOW
  ctx.shadowColor = YELLOW
  ctx.shadowBlur = 24
  ctx.lineWidth = 4
  ctx.beginPath()
  ctx.arc(anchorX, anchorY, 15, 0, Math.PI * 2)
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(anchorX, anchorY - 25)
  ctx.lineTo(anchorX + 9, anchorY)
  ctx.lineTo(anchorX, anchorY + 25)
  ctx.lineTo(anchorX - 9, anchorY)
  ctx.closePath()
  ctx.fill()
  if (verticalEdge) {
    const up = projected.y < HUD_BOTTOM + 24
    ctx.beginPath()
    ctx.moveTo(anchorX, anchorY + (up ? -34 : 34))
    ctx.lineTo(anchorX - 9, anchorY + (up ? -20 : 20))
    ctx.lineTo(anchorX + 9, anchorY + (up ? -20 : 20))
    ctx.closePath()
    ctx.fill()
  }
  ctx.restore()

  const title = `BEST EXIT +$${best.pnl.toFixed(2)} (${signedR(best.r)})`
  const detail = `${utcClock(best.timeMs)} · ${best.price.toFixed(2)}`
  const elapsed = `${formatHoldDuration(best.afterEntryMs)} after entry`
  ctx.save()
  ctx.font = MONO(28, 700)
  const titleWidth = ctx.measureText(title).width
  ctx.font = MONO(22, 600)
  const detailWidth = Math.max(ctx.measureText(detail).width, ctx.measureText(elapsed).width)
  const cardW = Math.min(560, SW - 300, Math.max(390, titleWidth + 42, detailWidth + 42))
  const cardH = 132
  const maxCardX = Math.max(20, SW - cardW - 310)
  let cardX = anchorX + 44
  // Leave the right rail clear; the marker card stays left of that rail.
  if (cardX > maxCardX) cardX = anchorX - cardW - 44
  cardX = clamp(cardX, 20, maxCardX)
  // Place the card on the opposite side of the marker from the footer. This
  // keeps both the gold anchor and its label readable when the source wick is
  // near the bottom edge instead of stacking them on top of one another.
  const cardGap = 56
  const minCardY = HUD_BOTTOM + 20
  const maxCardY = Math.max(minCardY, SH - 160 - cardH)
  const aboveY = anchorY - cardGap - cardH
  const belowY = anchorY + cardGap
  const cardY = aboveY >= minCardY
    ? Math.min(aboveY, maxCardY)
    : belowY + cardH <= SH - 160
      ? belowY
      : clamp(anchorY - cardH / 2, minCardY, maxCardY)
  const connectorY = cardY < anchorY ? cardY + cardH : cardY
  const connectorX = clamp(anchorX, cardX + 20, cardX + cardW - 20)

  ctx.strokeStyle = "rgba(255,210,63,0.8)"
  ctx.lineWidth = 3
  ctx.beginPath()
  ctx.moveTo(anchorX, anchorY)
  ctx.lineTo(connectorX, connectorY)
  ctx.stroke()

  roundRect(ctx, cardX, cardY, cardW, cardH, 20)
  ctx.fillStyle = "rgba(5,8,7,0.94)"
  ctx.fill()
  ctx.strokeStyle = "rgba(255,210,63,0.72)"
  ctx.lineWidth = 2
  ctx.stroke()
  roundRect(ctx, cardX + 10, cardY + 10, cardW - 20, 56, 28)
  ctx.fillStyle = YELLOW
  ctx.fill()
  ctx.fillStyle = "#171304"
  ctx.font = fitFont(ctx, title, (size) => MONO(size, 700), 28, cardW - 28, 18)
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText(title, cardX + cardW / 2, cardY + 39)
  ctx.textAlign = "left"
  ctx.textBaseline = "alphabetic"
  ctx.fillStyle = INK
  ctx.font = MONO(22, 600)
  ctx.fillText(detail, cardX + 22, cardY + 91)
  ctx.fillStyle = YELLOW
  ctx.font = MONO(20, 600)
  ctx.fillText(elapsed, cardX + 22, cardY + 118)
  ctx.restore()
}

type PriceTagKind = "grey" | "live" | "entry" | "sl" | "tp"
interface PriceTag {
  id: string
  label: string
  kind: PriceTagKind
  desiredY: number
  height: number
  offscreen: "up" | "down" | null
}

function greyPriceLevels(frame: Frame, t: number, play: Play): number[] {
  // Context candles are known before the trade starts. Prefer that fixed range
  // so the labels never leak the future exit range into the opening frame.
  const values = frame.scene.bars
    .slice(0, Math.max(0, frame.entryIndex))
    .flatMap((bar) => [bar.l, bar.h])
    .filter((value) => Number.isFinite(value) && value > 0)
  if (values.length < 2) {
    // With no context (entry on bar zero), use levels known at entry. This
    // keeps the grey labels fixed instead of rewriting them on every tick.
    const known = [frame.scene.entryPrice, frame.scene.stopPrice, frame.scene.targetPrice]
      .filter((value): value is number => value != null && Number.isFinite(value) && value > 0)
    if (known.length >= 2) values.push(...known)
  }
  if (values.length < 2) {
    // If no levels are available, use only ink already formed as a last resort.
    for (let index = 0; index <= Math.min(play.index, frame.exitIndex); index += 1) {
      const ink = barInk(frame, index, t, play)
      if (ink) values.push(ink.low, ink.high)
    }
  }
  if (!values.length) values.push(play.price)
  const low = Math.min(...values)
  const high = Math.max(...values)
  if (high - low < 0.01) {
    const step = Math.max(0.01, Math.abs(play.price) * 0.001)
    return [-2, -1, 0, 1, 2].map((multiplier) => Math.max(0.01, play.price + multiplier * step))
  }
  return Array.from({ length: 5 }, (_, index) => low + ((high - low) * (index + 1)) / 6)
}

/** Compact right-edge price tags; no full-width gridlines are drawn. */
function drawPriceLevels(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const { scene } = frame
  let top = HUD_BOTTOM + 24
  let bottom = SH - 100
  const railLeft = SW - 300

  // Preserve the existing bubble geometry. If one of those bubbles crosses the
  // right rail, reserve its vertical band instead of moving or truncating it.
  if (cinemaPhaseAt(t) === "callout" && SW * 0.875 >= railLeft) {
    const width = SW * 0.75
    const { height } = bubbleMetrics(ctx, scene.callout, width)
    const y = clamp(SH - 170 - height / 2, HUD_BOTTOM + height / 2 + 12, SH - 120 - height / 2)
    bottom = Math.min(bottom, y - (height * 1.15) / 2 - 12)
  }
  const updateText = scene.update ? updateBubbleText(scene, play.price, play.index) : null
  if (updateText && t > T.calloutOut + 0.3 && t < T.calloutOut + 2.9 && SW * 0.96 >= railLeft) {
    const { height } = bubbleMetrics(ctx, updateText, SW * 0.68)
    top = Math.max(top, HUD_BOTTOM + 10 + height * 1.15 + 12)
  }
  const tags: PriceTag[] = []
  const add = (id: string, label: string, kind: PriceTagKind, index: number, price: number, height: number) => {
    if (!Number.isFinite(price)) return
    const projected = project(view, index, price)
    if (!Number.isFinite(projected.y)) return
    tags.push({
      id, label, kind, desiredY: projected.y, height,
      offscreen: projected.y < top ? "up" : projected.y > bottom ? "down" : null,
    })
  }
  // Use the fractional playhead for live/grey tags so their anchors travel with
  // the same continuous camera motion as the forming candle, not in bar jumps.
  const currentIndex = Math.max(0, Math.min(play.index + play.frac, scene.exit.index))
  greyPriceLevels(frame, t, play).forEach((price, index) => add(`grey-${index}`, price.toFixed(2), "grey", currentIndex, price, 40))
  add("entry", `ENTRY ${scene.entryPrice.toFixed(2)}`, "entry", frame.entryIndex, scene.entryPrice, 54)
  if (scene.stopPrice != null) add("sl", `SL ${scene.stopPrice.toFixed(2)}`, "sl", frame.exitIndex, scene.stopPrice, 54)
  if (scene.targetPrice != null) add("tp", `TP ${scene.targetPrice.toFixed(2)}`, "tp", frame.exitIndex, scene.targetPrice, 54)
  add("live", `LIVE ${play.price.toFixed(2)}`, "live", currentIndex, play.price, 58)

  const laidOut = layoutPriceTags(tags, top, bottom, 8)
  const right = SW - 20
  for (const tag of laidOut) {
    const color = tag.kind === "grey" ? DIM : tag.kind === "sl" ? RED : tag.kind === "tp" ? GREEN : tag.kind === "entry" ? "#00E5FF" : pnlAt(scene.entryPrice, play.price, scene.quantity, scene.direction) >= 0 ? GREEN : RED
    const maxText = Math.min(230, SW * 0.26)
    ctx.font = fitFont(ctx, tag.label, (size) => tag.kind === "grey" ? MONO(size, 600) : MONO(size, 700), tag.kind === "grey" ? 22 : 26, maxText, 16)
    const textWidth = ctx.measureText(tag.label).width
    const width = Math.min(maxText + 38, textWidth + (tag.offscreen ? 48 : 30))
    const x = right - width
    const y = tag.y
    ctx.save()
    ctx.globalAlpha = tag.kind === "grey" ? 0.78 : 1
    roundRect(ctx, x, y, width, tag.height, tag.height / 2)
    if (tag.kind === "live") {
      ctx.fillStyle = color
      ctx.shadowColor = color
      ctx.shadowBlur = 20
      ctx.fill()
      ctx.shadowBlur = 0
    } else {
      ctx.fillStyle = tag.kind === "grey" ? "rgba(5,8,7,0.72)" : "rgba(5,8,7,0.9)"
      ctx.fill()
      ctx.strokeStyle = color
      ctx.lineWidth = tag.kind === "grey" ? 1.5 : 2.5
      ctx.stroke()
    }
    let textX = x + 15
    if (tag.offscreen) {
      const up = tag.offscreen === "up"
      const arrowX = x + 14
      const arrowY = y + tag.height / 2
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(arrowX, arrowY + (up ? -8 : 8))
      ctx.lineTo(arrowX - 7, arrowY + (up ? 5 : -5))
      ctx.lineTo(arrowX + 7, arrowY + (up ? 5 : -5))
      ctx.closePath()
      ctx.fill()
      textX = x + 28
    }
    ctx.fillStyle = tag.kind === "live" ? BG : color
    ctx.font = fitFont(ctx, tag.label, (size) => tag.kind === "grey" ? MONO(size, 600) : MONO(size, 700), tag.kind === "grey" ? 22 : 26, width - (textX - x) - 10, 16)
    ctx.textAlign = "left"
    ctx.textBaseline = "middle"
    ctx.fillText(tag.label, textX, y + tag.height / 2 + 1)
    ctx.restore()
  }
}

/**
 * Draw every bar that exists at t, with the newest one only part-built: its
 * close is the live price and its wick grows with it.
 */
function drawCandles(ctx: C2D, view: View, frame: Frame, t: number, play: Play, opts: CandleOpts = {}) {
  if (play.index < 0) return
  drawLevelLines(ctx, view, frame, t, play, opts.alpha ?? 1)
  const alpha = opts.alpha ?? 1
  const half = view.bars / 2
  const first = opts.from ?? Math.max(0, Math.floor(view.cx - half) - 2)
  const last = opts.to ?? Math.min(play.index, Math.ceil(view.cx + half) + 2)
  const w = bodyWidth(view)
  const wick = 3

  for (let i = first; i <= last; i += 1) {
    const ink = barInk(frame, i, t, play)
    if (!ink) continue
    const { open, close, high, low, pop } = ink
    const pTop = project(view, i, Math.max(open, close))
    const pBot = project(view, i, Math.min(open, close))
    const pHigh = project(view, i, high)
    const pLow = project(view, i, low)
    const color = close >= open ? GREEN : RED
    const top = Math.min(pTop.y, pBot.y)
    const height = Math.max(2, Math.abs(pBot.y - pTop.y))

    ctx.save()
    ctx.globalAlpha = alpha * clamp(pop * 2)
    if (opts.glow) {
      ctx.shadowColor = color
      ctx.shadowBlur = opts.glow
    }
    ctx.strokeStyle = color
    ctx.lineWidth = wick
    ctx.beginPath()
    ctx.moveTo(pHigh.x, pHigh.y)
    ctx.lineTo(pLow.x, pLow.y)
    ctx.stroke()
    ctx.fillStyle = color
    roundRect(ctx, pTop.x - w / 2, top, w, height, Math.min(4, w * 0.16))
    ctx.fill()
    ctx.restore()
  }
  drawBestExitMarker(ctx, view, frame, t, play)
}

/* ---------------------------------- HUD ---------------------------------- */

interface HudOpts {
  alpha: number
  pnl: number | null
  price: number | null
  r: number | null
  invested: number
}

function hud(ctx: C2D, frame: Frame, opts: HudOpts) {
  const { alpha, pnl, price, r, invested } = opts
  if (alpha <= 0.01) return
  const { scene } = frame
  const pad = 44
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.textBaseline = "alphabetic"

  // Top-left chip — twice the old size.
  const chip = 136
  roundRect(ctx, pad, 62, chip, chip, 36)
  ctx.fillStyle = "rgba(12, 26, 22, 0.9)"
  ctx.fill()
  ctx.strokeStyle = "rgba(46, 245, 138, 0.35)"
  ctx.lineWidth = 4
  ctx.stroke()
  ctx.fillStyle = GREEN
  ctx.beginPath()
  ctx.arc(pad + chip / 2, 62 + chip / 2, 34, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = BG
  ctx.font = NUM(44)
  ctx.textAlign = "center"
  ctx.fillText("X", pad + chip / 2, 62 + chip / 2 + 16)
  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = MONO(52, 700)
  ctx.fillText(scene.symbol, pad + chip + 26, 128)
  ctx.fillStyle = DIM
  ctx.font = MONO(30)
  ctx.fillText(`${scene.accountLabel} · ${scene.resolution.toUpperCase()}`, pad + chip + 26, 172)

  // Top-right: LIVE PNL, then R, then invested/risk.
  ctx.textAlign = "right"
  const rightX = SW - pad
  if (pnl != null) {
    ctx.fillStyle = DIM
    ctx.font = MONO(30, 700)
    ctx.fillText(price != null ? `LIVE PNL · ${price.toFixed(2)}` : "LIVE PNL", rightX, 108)
    const color = pnl >= 0 ? GREEN : RED
    const text = `${pnl >= 0 ? "+" : "−"}$${Math.abs(pnl).toFixed(2)}`
    glowText(ctx, text, rightX, 250, color, 46, fitFont(ctx, text, NUM, 168, SW * 0.54))
    if (r != null) {
      ctx.fillStyle = color
      ctx.globalAlpha = alpha * 0.9
      ctx.font = MONO(44, 700)
      ctx.fillText(`${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`, rightX, 312)
      ctx.globalAlpha = alpha
    }
  } else {
    ctx.fillStyle = "rgba(123, 138, 157, 0.8)"
    ctx.font = MONO(34, 700)
    ctx.fillText("AWAITING ENTRY", rightX, 108)
    glowText(ctx, "—", rightX, 250, "rgba(123,138,157,0.55)", 0, NUM(168))
  }
  ctx.fillStyle = DIM
  ctx.font = MONO(28, 600)
  ctx.fillText(`INVESTED / RISK  $${invested.toFixed(0)}`, rightX, 376)
  ctx.restore()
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
  ctx.save()
  ctx.translate(SW / 2, SH / 2)
  ctx.scale(1 + 0.08 * ease.out(k), 1 + 0.08 * ease.out(k))
  ctx.translate(-SW / 2, -SH / 2)
  for (let i = 0; i < 3; i += 1) {
    const radius = 380 + i * 190 + k * 60
    ctx.strokeStyle = i % 2 ? "rgba(46,245,138,0.10)" : "rgba(255,77,100,0.08)"
    ctx.lineWidth = 3
    ctx.beginPath()
    ctx.arc(SW / 2, SH * 0.46, radius, Math.PI * 0.15, Math.PI * 0.85)
    ctx.stroke()
  }
  ctx.restore()

  // Entry facts only — the outcome (final P&L/R) is never drawn before the
  // trade resolves on screen; the payoff phase owns the result.
  const facts = titleFacts(scene)
  ctx.save()
  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = MONO(34, 700)
  ctx.fillText(scene.symbol, 56, 118)
  ctx.fillStyle = DIM
  ctx.font = MONO(28, 700)
  ctx.fillText(`${scene.accountLabel} · ${scene.interval.toUpperCase()}`, 56, 158)
  ctx.fillStyle = INK
  ctx.font = MONO(28, 700)
  ctx.fillText(facts.sub, 56, 262)
  glowText(ctx, facts.main, 56, 372, INK, 42, NUM(112))
  const pill = facts.pill
  ctx.font = MONO(30, 700)
  const pillW = ctx.measureText(pill).width + 56
  roundRect(ctx, 56, 404, pillW, 60, 30)
  ctx.fillStyle = "rgba(34,211,238,0.12)"
  ctx.fill()
  ctx.strokeStyle = "#22D3EE"
  ctx.lineWidth = 2
  ctx.stroke()
  ctx.fillStyle = INK
  ctx.fillText(pill, 84, 446)
  ctx.restore()

  const lineA = "TRADE"
  const lineB = "REPLAY"
  const typeIn = clamp((t - 0.15) / 0.7)
  const out = clamp((t - 1.05) / 0.45)
  const showA = out > 0 ? scramble(lineA, out, scene.seed) : lineA.slice(0, Math.floor(lineA.length * typeIn))
  const showB = out > 0 ? scramble(lineB, out, scene.seed + 7) : lineB.slice(0, Math.floor(lineB.length * clamp((t - 0.4) / 0.7)))
  ctx.save()
  ctx.globalAlpha = 1 - out
  ctx.textAlign = "center"
  ctx.fillStyle = INK
  ctx.shadowColor = "rgba(46,245,138,0.35)"
  ctx.shadowBlur = out > 0 ? 26 : 12
  ctx.font = NUM(150)
  ctx.fillText(showA, SW / 2, SH * 0.52)
  ctx.font = NUM(112)
  ctx.fillStyle = GREEN
  ctx.fillText(showB, SW / 2, SH * 0.52 + 128)
  ctx.restore()
}

/* --------------------------------- portal -------------------------------- */

/**
 * One-point perspective tunnel: walls converging on a vanishing point, rings
 * flying toward the camera, wall lights and fog. Everything is a function of t,
 * so the tunnel keeps moving for the whole beat.
 */
function drawTunnel(ctx: C2D, t: number) {
  const vpX = SW / 2 + Math.sin(t * 2.3) * 6
  const vpY = SH * 0.47 + Math.cos(t * 1.7) * 5
  const elapsed = Math.max(0, t - T.flash)
  const fade = 1 - clamp((t - T.corridorOut + 0.45) / 0.45)

  // Fog is the air between the walls, not a flat background colour.
  const fog = ctx.createRadialGradient(vpX, vpY, 10, vpX, vpY, Math.max(SW, SH) * 0.78)
  fog.addColorStop(0, "rgba(18, 58, 47, 0.95)")
  fog.addColorStop(0.35, "rgba(9, 24, 20, 0.9)")
  fog.addColorStop(1, "rgba(4, 7, 6, 1)")
  ctx.fillStyle = fog
  ctx.fillRect(0, 0, SW, SH)

  const focal = Math.min(SW * 0.82, SH * 0.9)
  const zNear = 0.58
  const zSpan = 9
  const ringCount = 22
  const spacing = zSpan / ringCount
  const travel = elapsed * 4.6
  const mod = (value: number, divisor: number) => ((value % divisor) + divisor) % divisor

  interface TunnelRing {
    k: number
    z: number
    w: number
    h: number
  }
  const ringAt = (k: number): TunnelRing => {
    const z = zNear + mod((k * spacing - travel), zSpan)
    const r = focal / z
    return { k, z, w: r * 1.12, h: r * 1.82 }
  }
  const corners = (ring: TunnelRing) => ({
    tl: { x: vpX - ring.w, y: vpY - ring.h },
    tr: { x: vpX + ring.w, y: vpY - ring.h },
    br: { x: vpX + ring.w, y: vpY + ring.h },
    bl: { x: vpX - ring.w, y: vpY + ring.h },
  })
  const rings = Array.from({ length: ringCount + 1 }, (_, k) => ringAt(k)).sort((a, b) => b.z - a.z)

  const quad = (points: Array<{ x: number; y: number }>, fill: string, stroke: string, lineWidth: number) => {
    ctx.beginPath()
    ctx.moveTo(points[0].x, points[0].y)
    for (let i = 1; i < points.length; i += 1) ctx.lineTo(points[i].x, points[i].y)
    ctx.closePath()
    ctx.fillStyle = fill
    ctx.fill()
    ctx.strokeStyle = stroke
    ctx.lineWidth = lineWidth
    ctx.stroke()
  }

  // Draw far panels first. Each pair is a real four-corner wall, ceiling or
  // floor quad; consecutive rings therefore converge on one vanishing point.
  for (let i = 0; i < rings.length - 1; i += 1) {
    const far = rings[i]
    const near = rings[i + 1]
    // The modulo wrap is not an adjacent physical wall; skip that seam.
    if (far.z - near.z > spacing * 1.35) continue
    const a = corners(near)
    const b = corners(far)
    const proximity = clamp(1 - near.z / zSpan)
    const alpha = fade * (0.08 + proximity * 0.22)
    const fill = `rgba(15, 43, 36, ${alpha})`
    const stroke = `rgba(46, 245, 138, ${fade * (0.05 + proximity * 0.2)})`
    const lineWidth = 0.8 + proximity * 1.8
    quad([a.tl, b.tl, b.bl, a.bl], fill, stroke, lineWidth) // left wall
    quad([a.tr, a.br, b.br, b.tr], fill, stroke, lineWidth) // right wall
    quad([a.tl, a.tr, b.tr, b.tl], `rgba(10, 31, 29, ${alpha})`, stroke, lineWidth) // ceiling
    quad([a.bl, b.bl, b.br, a.br], `rgba(8, 25, 23, ${alpha})`, stroke, lineWidth) // floor
  }

  // Neon ring seams and wall lights travel toward the camera with the same
  // depth offset as the panels, making the forward motion readable.
  for (const ring of rings) {
    const proximity = clamp(1 - ring.z / zSpan)
    const alpha = fade * (0.1 + proximity * 0.62)
    if (alpha <= 0.01) continue
    ctx.save()
    ctx.strokeStyle = `rgba(46, 245, 138, ${alpha})`
    ctx.lineWidth = 1 + proximity * 3.5
    ctx.shadowColor = GREEN
    ctx.shadowBlur = proximity * 18
    roundRect(ctx, vpX - ring.w, vpY - ring.h, ring.w * 2, ring.h * 2, Math.max(5, ring.w * 0.08))
    ctx.stroke()
    ctx.restore()

    const lightW = Math.max(2, ring.w * 0.026)
    const lightH = Math.max(4, ring.h * 0.12)
    for (const side of [-1, 1]) {
      const lx = vpX + side * ring.w
      const ly = vpY + (ring.k % 2 === 0 ? -0.28 : 0.28) * ring.h
      ctx.save()
      ctx.globalAlpha = fade * (0.2 + proximity * 0.8)
      ctx.fillStyle = ring.k % 3 === 0 ? "#F2FFF8" : GREEN
      ctx.shadowColor = ring.k % 3 === 0 ? "#FFFFFF" : GREEN
      ctx.shadowBlur = 8 + proximity * 22
      ctx.fillRect(lx - lightW / 2, ly - lightH / 2, lightW, lightH)
      ctx.restore()
    }
  }

  // Vanishing glow and edge fog dissolve the far end into the air.
  const core = ctx.createRadialGradient(vpX, vpY, 2, vpX, vpY, Math.min(SW, SH) * 0.3)
  core.addColorStop(0, `rgba(240, 255, 250, ${0.5 * fade})`)
  core.addColorStop(0.35, `rgba(46, 245, 138, ${0.16 * fade})`)
  core.addColorStop(1, "rgba(5, 8, 7, 0)")
  ctx.fillStyle = core
  ctx.fillRect(0, 0, SW, SH)

  const edge = ctx.createRadialGradient(vpX, vpY, Math.min(SW, SH) * 0.25, vpX, vpY, Math.max(SW, SH) * 0.7)
  edge.addColorStop(0, "rgba(5,8,7,0)")
  edge.addColorStop(1, `rgba(5,8,7,${0.92 * fade})`)
  ctx.fillStyle = edge
  ctx.fillRect(0, 0, SW, SH)
}

function drawPortal(ctx: C2D, frame: Frame, t: number) {
  const flash = clamp(1 - Math.abs(t - T.flash) / 0.2)
  if (t < T.flash + 0.02) {
    const k = clamp((t - T.portalIn) / Math.max(0.05, T.flash - T.portalIn))
    dotGrid(ctx, 0.18, t)
    const grow = ease.out(k)
    ctx.save()
    ctx.translate(SW / 2, SH * 0.47)
    ctx.strokeStyle = GREEN
    ctx.shadowColor = GREEN
    ctx.shadowBlur = 44
    ctx.lineWidth = 8 + 30 * (1 - grow)
    ctx.beginPath()
    ctx.arc(0, 0, 50 + grow * 660, 0, Math.PI * 2)
    ctx.stroke()
    ctx.restore()
    // A hint of the tunnel already forming inside the ring.
    if (k > 0.35) {
      ctx.save()
      ctx.globalAlpha = (k - 0.35) / 0.65
      ctx.beginPath()
      ctx.arc(SW / 2, SH * 0.47, 40 + grow * 600, 0, Math.PI * 2)
      ctx.clip()
      drawTunnel(ctx, T.flash + (t - T.flash) * 0.2)
      ctx.restore()
    }
  } else {
    drawTunnel(ctx, t)
  }
  if (flash > 0) {
    ctx.save()
    ctx.globalAlpha = flash
    ctx.fillStyle = "#FFFFFF"
    ctx.fillRect(0, 0, SW, SH)
    ctx.restore()
  }
  void frame
}

/* --------------------------------- warp ---------------------------------- */

function drawSpeedLines(ctx: C2D, frame: Frame, t: number) {
  const k = clamp((t - T.warpIn) / (T.warpOut - T.warpIn))
  const rng = mulberry32(frame.seed)
  ctx.save()
  for (let i = 0; i < 34; i += 1) {
    const a = rng() * Math.PI * 2
    const len = 120 + rng() * 420
    const start = 120 + rng() * 240 * (1 - k)
    const alpha = (1 - k) * 0.34 * (0.35 + rng() * 0.65)
    ctx.strokeStyle = i % 3 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(46,245,138,${alpha})`
    ctx.lineWidth = 1.5 + rng() * 2.5
    ctx.beginPath()
    ctx.moveTo(SW / 2 + Math.cos(a) * start, SH / 2 + Math.sin(a) * start)
    ctx.lineTo(SW / 2 + Math.cos(a) * (start + len), SH / 2 + Math.sin(a) * (start + len))
    ctx.stroke()
  }
  ctx.restore()
}

/* ------------------------------- entry pin ------------------------------- */

/**
 * The entry ring and side pill, pinned to the entry candle's coordinates. The
 * camera moves; these ride with it for the whole run.
 */
function drawEntryPin(ctx: C2D, view: View, frame: Frame, t: number, opts: { scale?: number; ring?: boolean; alpha?: number } = {}) {
  const { scene } = frame
  const pin = project(view, frame.entryIndex, scene.entryPrice)
  const color = scene.direction === "bullish" ? GREEN : RED
  const alpha = opts.alpha ?? 1
  const scale = opts.scale ?? 1
  const pulse = 0.5 + 0.5 * Math.sin((t - T.entryIn) * 5.6)
  const offScreen = pin.x < 40 || pin.x > SW - 40 || pin.y < HUD_BOTTOM + 20 || pin.y > SH - 180
  if (offScreen) {
    // The edge chip is only a fallback anchor. When the hindsight card is
    // visible it can occupy the same lane, so yield rather than painting two
    // labels through one another. The candle and any on-screen pin remain.
    const best = scene.bestExit
    const bestPlay = playAt(frame, t)
    const bestProjected = best ? project(view, best.barIndex, best.price) : null
    const bestCardVisible = best != null && bestProjected != null &&
      bestProjected.x >= 0 && bestProjected.x <= SW && bestExitReached(frame, t, bestPlay)
    if (bestCardVisible) return
    // The candle itself has scrolled away; keep the entry honest with an edge chip.
    const left = pin.x < SW / 2
    const y = clamp(pin.y, 470, SH - 120)
    const label = `${scene.direction === "bullish" ? "BUY" : "SELL"} @ ${scene.entryPrice.toFixed(2)}`
    ctx.save()
    ctx.globalAlpha = alpha * 0.95
    ctx.font = MONO(28, 700)
    const w = ctx.measureText(label).width + 44
    const x = left ? 16 : SW - w - 16
    roundRect(ctx, x, y - 26, w, 52, 26)
    ctx.fillStyle = "rgba(5,8,7,0.85)"
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = color
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(label, x + w / 2, y + 1)
    ctx.restore()
    return
  }

  ctx.save()
  ctx.globalAlpha = alpha
  if (opts.ring !== false) {
    ctx.strokeStyle = color
    ctx.shadowColor = color
    ctx.shadowBlur = 26
    ctx.lineWidth = 5
    ctx.beginPath()
    ctx.arc(pin.x, pin.y, (46 + pulse * 12) * Math.max(0.7, scale), 0, Math.PI * 2)
    ctx.stroke()
    ctx.globalAlpha = alpha * (0.25 + pulse * 0.35)
    ctx.beginPath()
    ctx.arc(pin.x, pin.y, (78 + pulse * 20) * Math.max(0.7, scale), 0, Math.PI * 2)
    ctx.stroke()
  }
  ctx.globalAlpha = alpha

  const label = scene.direction === "bullish" ? "BUY" : "SELL"
  ctx.save()
  const font = NUM(56)
  ctx.font = font
  const w = ctx.measureText(label).width + 76
  // Keep the pill fully on stage even when the entry candle sits near an edge.
  const pillX = clamp(pin.x, (w / 2) * scale + 12, SW - (w / 2) * scale - 12)
  ctx.translate(pillX, pin.y + 98)
  ctx.scale(scale, scale)
  roundRect(ctx, -w / 2, -42, w, 84, 42)
  ctx.fillStyle = color
  ctx.shadowColor = color
  ctx.shadowBlur = 30
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.fillStyle = BG
  ctx.textAlign = "center"
  ctx.textBaseline = "middle"
  ctx.fillText(label, 0, 2)
  ctx.restore()
  ctx.restore()
}

/* --------------------------------- entry --------------------------------- */

function drawEntryPhase(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const { scene } = frame
  drawCandles(ctx, view, frame, t, play, { glow: 16 })
  const pin = project(view, frame.entryIndex, scene.entryPrice)
  const color = scene.direction === "bullish" ? GREEN : RED

  const lockK = clamp((t - T.entryIn) / 0.7)
  if (lockK < 1) {
    ctx.save()
    ctx.strokeStyle = "rgba(255,255,255,0.9)"
    ctx.lineWidth = 4
    const spread = mix(230, 0, ease.out(lockK))
    for (const [sx, sy] of [
      [-1, -1],
      [1, 1],
      [1, -1],
      [-1, 1],
    ]) {
      ctx.beginPath()
      ctx.moveTo(pin.x + sx * (spread + 70), pin.y + sy * (spread + 70))
      ctx.lineTo(pin.x + sx * spread, pin.y + sy * spread)
      ctx.stroke()
    }
    ctx.restore()
  }

  const impact = clamp((t - (T.entryIn + 0.7)) / 1.1)
  if (impact > 0) {
    for (let ring = 0; ring < 3; ring += 1) {
      const local = clamp(impact - ring * 0.12)
      if (local <= 0 || local >= 1) continue
      const radius = 26 + ease.out(local) * (280 + ring * 100)
      ctx.save()
      ctx.globalAlpha = (1 - local) * 0.7
      ctx.strokeStyle = color
      ctx.lineWidth = 5 - ring
      ctx.shadowColor = color
      ctx.shadowBlur = 24
      ctx.beginPath()
      ctx.arc(pin.x, pin.y, radius, 0, Math.PI * 2)
      ctx.stroke()
      ctx.restore()
    }
    ctx.save()
    ctx.fillStyle = "#FFFFFF"
    ctx.shadowColor = color
    ctx.shadowBlur = 30
    ctx.beginPath()
    ctx.arc(pin.x, pin.y, 12, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  const pillK = clamp((t - (T.entryIn + 0.55)) / 0.5)
  if (pillK > 0) {
    drawEntryPin(ctx, view, frame, t, { scale: ease.back(pillK), ring: false })
  }

  const sizeK = clamp((t - (T.entryIn + 0.25)) / 1)
  if (sizeK > 0) {
    ctx.save()
    ctx.globalAlpha = sizeK < 0.75 ? 1 : 1 - (sizeK - 0.75) / 0.25
    ctx.textAlign = "center"
    glowText(ctx, `$${scene.stakeUsd.toFixed(0)}`, pin.x, pin.y - 250, INK, 30, NUM(120))
    ctx.fillStyle = DIM
    ctx.font = MONO(34, 600)
    ctx.fillText(`${scene.quantity.toFixed(2)} XAU · RISK`, pin.x, pin.y - 176)
    ctx.restore()
  }
}

/* -------------------------------- callout -------------------------------- */

/**
 * Callout bubble — 75 % of the canvas wide, type at twice the old size.
 * Layout is measured first so the caller can place it clear of the HUD.
 */
const BUBBLE_PAD = 40
const BUBBLE_HEAD = 158
const BUBBLE_LINE = 66
const BUBBLE_FONT = MONO(46, 600)

function bubbleMetrics(ctx: C2D, text: string, width: number) {
  ctx.save()
  ctx.font = BUBBLE_FONT
  const lines = wrapText(ctx, text && text.trim() ? text : " ", width - BUBBLE_PAD * 2, 2)
  ctx.restore()
  const height = BUBBLE_HEAD + lines.length * BUBBLE_LINE + BUBBLE_PAD * 0.9
  return { lines, height }
}

interface BubbleOpts {
  x: number
  y: number
  width: number
  scale: number
  alpha: number
  tag: string
  text: string
  tailTo: { x: number; y: number } | null
}

function drawBubble(ctx: C2D, frame: Frame, opts: BubbleOpts) {
  const { scene } = frame
  const { x, y, width, scale, alpha, tag, text, tailTo } = opts
  if (alpha <= 0.01 || scale <= 0.01) return

  const { lines, height } = bubbleMetrics(ctx, text, width)
  const pad = BUBBLE_PAD
  const headH = BUBBLE_HEAD

  ctx.save()
  ctx.globalAlpha = alpha
  ctx.textBaseline = "alphabetic"
  ctx.translate(x, y)
  ctx.scale(scale, scale)

  if (tailTo) {
    const tx = clamp(tailTo.x - x, -width / 2 + 60, width / 2 - 60)
    const ty = tailTo.y - y
    const edge = ty >= 0 ? height / 2 - 2 : -height / 2 + 2
    // A short pointer, not a spear back to the entry price. The entry ring and
    // SELL pill are drawn afterwards, so this can never hide them.
    const direction = ty >= 0 ? 1 : -1
    const tip = edge + direction * Math.min(Math.abs(ty), 64)
    ctx.beginPath()
    ctx.moveTo(tx - 26, edge)
    ctx.lineTo(tx + 26, edge)
    ctx.lineTo(tx, tip)
    ctx.closePath()
    ctx.fillStyle = "#0B1411"
    ctx.fill()
  }

  roundRect(ctx, -width / 2, -height / 2, width, height, 34)
  ctx.fillStyle = "#0B1411"
  ctx.shadowColor = "rgba(0,0,0,0.6)"
  ctx.shadowBlur = 44
  ctx.fill()
  ctx.shadowBlur = 0
  ctx.strokeStyle = "rgba(255,255,255,0.14)"
  ctx.lineWidth = 3
  ctx.stroke()

  // Header: avatar, account, timeframe · side.
  const top = -height / 2
  const avatarR = 44
  const ax = -width / 2 + pad + avatarR
  const ay = top + pad + avatarR - 4
  ctx.beginPath()
  ctx.arc(ax, ay, avatarR, 0, Math.PI * 2)
  ctx.fillStyle = GREEN
  ctx.fill()
  ctx.fillStyle = BG
  ctx.font = NUM(40)
  ctx.textAlign = "center"
  ctx.fillText(scene.accountLabel.replace(/[^0-9]/g, "") || "A", ax, ay + 14)

  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = MONO(44, 700)
  ctx.fillText(scene.accountLabel, ax + avatarR + 24, ay + 4)
  ctx.fillStyle = DIM
  ctx.font = MONO(28)
  ctx.fillText(`${scene.interval.toUpperCase()} · ${scene.direction === "bullish" ? "LONG" : "SHORT"}`, ax + avatarR + 24, ay + 44)

  // Tag, right-aligned in the header band.
  ctx.font = MONO(28, 700)
  const tagW = ctx.measureText(tag).width + 44
  roundRect(ctx, width / 2 - tagW - pad, top + pad + 2, tagW, 54, 27)
  ctx.fillStyle = YELLOW
  ctx.fill()
  ctx.fillStyle = "#1A1405"
  ctx.textAlign = "center"
  ctx.fillText(tag, width / 2 - tagW / 2 - pad, top + pad + 39)

  // Body
  ctx.textAlign = "left"
  ctx.fillStyle = INK
  ctx.font = BUBBLE_FONT
  lines.forEach((line, i) => {
    ctx.fillText(line, -width / 2 + pad, top + headH + 10 + i * BUBBLE_LINE)
  })
  ctx.restore()
}

function drawCallout(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const { scene } = frame
  drawCandles(ctx, view, frame, t, play, { glow: 14 })

  const inK = clamp((t - T.calloutIn) / 0.45)
  const outK = clamp((t - T.calloutOut + 0.45) / 0.45)
  const chars = Math.floor(Math.max(0, t - T.calloutIn - 0.12) * 42)
  const body = scene.callout.slice(0, Math.max(0, chars))
  const width = SW * 0.75
  const { height } = bubbleMetrics(ctx, scene.callout, width)
  // The callout is large, so give it the empty lower band rather than covering
  // the forming candle and the entry marker.
  const y = clamp(SH - 170 - height / 2, HUD_BOTTOM + height / 2 + 12, SH - 120 - height / 2)

  drawBubble(ctx, frame, {
    x: SW / 2,
    y,
    width,
    scale: ease.back(inK) * (1 - ease.in(outK) * 0.5),
    alpha: 1 - outK,
    tag: "CALLOUT",
    text: chars >= scene.callout.length ? scene.callout : body,
    tailTo: null,
  })
  // The entry is a persistent anchor: keep its ring and pill above the callout.
  drawEntryPin(ctx, view, frame, t, { scale: 0.95 })
}

/* ----------------------------------- run --------------------------------- */

function drawRun(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const { scene } = frame
  drawCandles(ctx, view, frame, t, play, { glow: 12 })

  const live = play.price
  const p = project(view, play.index, live)
  const livePnl = pnlAt(scene.entryPrice, live, scene.quantity, scene.direction)
  const color = livePnl >= 0 ? GREEN : RED

  // Price cursor at the forming candle's close.
  ctx.save()
  ctx.strokeStyle = color
  ctx.globalAlpha = 0.9
  ctx.lineWidth = 2
  ctx.beginPath()
  ctx.moveTo(p.x - 30, p.y)
  ctx.lineTo(p.x + 30, p.y)
  ctx.stroke()

  const risk = Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice))
  const r = risk > 0 ? ((live - scene.entryPrice) / risk) * (scene.direction === "bullish" ? 1 : -1) : null
  if (r != null && Number.isFinite(r)) {
    const label = `${r >= 0 ? "+" : "−"}${Math.abs(r).toFixed(2)}R`
    ctx.font = MONO(36, 700)
    const w = ctx.measureText(label).width + 34
    // Keep the live R readout on the candle side, not underneath the right rail.
    const pillX = clamp(p.x - w - 42, 40, Math.max(40, SW - w - 40))
    roundRect(ctx, pillX, p.y - 30, w, 60, 30)
    ctx.fillStyle = "rgba(5,8,7,0.88)"
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 2
    ctx.stroke()
    ctx.fillStyle = color
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(label, pillX + w / 2, p.y + 1)
    ctx.textBaseline = "alphabetic"
  }
  ctx.restore()

  // Mid-run UPDATE bubble — during the forming stretch so motion never stops.
  // Text is computed from the playhead (live R until exit, final R after);
  // scene.update only gates visibility.
  const updateText = scene.update ? updateBubbleText(scene, play.price, play.index) : null
  if (updateText && t > T.calloutOut + 0.3 && t < T.calloutOut + 2.9) {
    const local = clamp((t - (T.calloutOut + 0.3)) / 0.4)
    const fade = clamp((T.calloutOut + 2.9 - t) / 0.45)
    const updateWidth = SW * 0.68
    const { height: updateHeight } = bubbleMetrics(ctx, updateText, updateWidth)
    drawBubble(ctx, frame, {
      x: SW * 0.62,
      y: HUD_BOTTOM + updateHeight / 2 + 10,
      width: updateWidth,
      scale: mix(0.86, 1, ease.back(local)),
      alpha: Math.min(local, fade),
      tag: "UPDATE",
      text: updateText,
      tailTo: null,
    })
  }
  // Keep the entry anchor above every run overlay, including the update card.
  drawEntryPin(ctx, view, frame, t, { scale: 0.6 })
}

/* -------------------------------- target --------------------------------- */

function drawLock(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const { scene } = frame
  drawCandles(ctx, view, frame, t, play, { glow: 10 })
  const p = project(view, frame.exitIndex, scene.exit.price)
  const targetColor = scene.finalPnl >= 0 ? GREEN : RED
  const k = ease.out((t - T.lockIn) / (T.lockOut - T.lockIn))
  const radius = mix(520, 92, k)
  const rot = mix(-1.1, 0, k)
  ctx.save()
  ctx.translate(p.x, p.y)
  ctx.rotate(rot)
  ctx.strokeStyle = targetColor
  ctx.shadowColor = targetColor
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
  drawEntryPin(ctx, view, frame, t, { scale: 0.58 })
}

/* -------------------------------- payoff --------------------------------- */

function drawPayoff(ctx: C2D, view: View, frame: Frame, t: number, play: Play) {
  const { scene } = frame
  const win = scene.finalPnl >= 0
  const color = win ? GREEN : RED

  const dim = mix(0.34, 0.74, clamp((t - T.burst) / 0.9))
  ctx.fillStyle = `rgba(5, 8, 7, ${dim})`
  ctx.fillRect(0, 0, SW, SH)

  // Keep the price path readable above the payoff dimmer; the result is drawn
  // later, so the candles remain background context rather than disappearing.
  drawCandles(ctx, view, frame, t, play, { glow: 6, alpha: 0.62 })

  // Impact: a short white flash, then localized RGB tear bands.
  const flash = clamp(1 - Math.abs(t - T.payoffIn) / 0.16)
  if (flash > 0) {
    ctx.fillStyle = `rgba(255,255,255,${flash * 0.72})`
    ctx.fillRect(0, 0, SW, SH)
  }
  const payoffGlitch = clamp(1 - (t - T.payoffIn) / 0.34)
  const burstGlitch = clamp(1 - Math.abs(t - T.burst) / 0.32)
  const glitch = Math.max(payoffGlitch, burstGlitch)
  if (glitch > 0) {
    // Split the result itself below; keep the full-frame effect to a few thin
    // tear bands so the impact does not wash out the candles and particles.
    const rng = mulberry32(scene.seed + 91)
    ctx.save()
    ctx.globalAlpha = glitch * 0.5
    for (let i = 0; i < 7; i += 1) {
      const y = rng() * SH
      const h = 4 + rng() * 18
      ctx.fillStyle = i % 2 ? "rgba(255,0,80,0.22)" : "rgba(0,255,200,0.16)"
      ctx.fillRect(0, y, SW, h)
    }
    ctx.restore()
  }

  const burstT = t - T.burst
  const cx = SW / 2
  const cy = SH * 0.5

  // Radial streaks.
  if (burstT > -0.14) {
    const rng = mulberry32(scene.seed + 17)
    ctx.save()
    for (let i = 0; i < 46; i += 1) {
      const angle = (i / 46) * Math.PI * 2 + rng() * 0.12
      const delay = rng() * 0.12
      const local = clamp((burstT + 0.18 - delay) / 0.55, 0, 1)
      if (local <= 0) continue
      const len = 220 + rng() * 900
      const r0 = 40 + ease.out(local) * len
      const alpha = (1 - local) * 0.7
      ctx.strokeStyle = i % 4 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(46,245,138,${alpha * 0.8})`
      if (!win) ctx.strokeStyle = i % 4 === 0 ? `rgba(255,255,255,${alpha})` : `rgba(255,77,100,${alpha * 0.8})`
      ctx.lineWidth = 2 + rng() * 4
      ctx.beginPath()
      ctx.moveTo(cx + Math.cos(angle) * r0, cy + Math.sin(angle) * r0)
      ctx.lineTo(cx + Math.cos(angle) * (r0 + len * 0.35), cy + Math.sin(angle) * (r0 + len * 0.35))
      ctx.stroke()
    }
    ctx.restore()
  }

  // 180 particles: "$" confetti on a win, embers on a loss.
  if (burstT > -0.12) {
    const rng = mulberry32(scene.seed + 5)
    ctx.save()
    ctx.textAlign = "center"
    for (let i = 0; i < 182; i += 1) {
      const angle = rng() * Math.PI * 2
      const speed = 320 + rng() * 1500
      const delay = rng() * 0.2
      const size = 34 + rng() * 64
      const local = clamp((burstT + 0.18 - delay) / 1.15, 0, 1)
      if (local <= 0) continue
      const alpha = 1 - ease.in(local)
      const px = cx + Math.cos(angle) * speed * ease.out(local)
      const py = cy + Math.sin(angle) * speed * ease.out(local) * 1.1 + (win ? 150 : 620) * local * local
      ctx.globalAlpha = alpha
      if (win) {
        ctx.fillStyle = i % 5 === 0 ? "#FFFFFF" : GREEN
        ctx.font = NUM(size)
        ctx.fillText("$", px, py)
      } else {
        ctx.fillStyle = i % 4 === 0 ? "#FF8A3D" : RED
        ctx.beginPath()
        ctx.arc(px, py, 3 + rng() * 7, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    ctx.restore()
  }

  // Keep the entry anchor visible through the payoff as well; the final hold
  // card deliberately removes it to keep the result clean.
  if (t < T.hold) drawEntryPin(ctx, view, frame, t, { scale: 0.45, alpha: 0.7 })

  // Result label pill.
  const label = `${scene.exit.reason}${scene.exit.gapFill ? " · GAP FILL" : ""}`
  const pillK = clamp((t - T.payoffIn - 0.1) / 0.35)
  if (pillK > 0) {
    ctx.save()
    ctx.globalAlpha = pillK
    ctx.font = MONO(38, 700)
    const text = label
    const w = ctx.measureText(text).width + 72
    roundRect(ctx, SW / 2 - w / 2, SH * 0.3, w, 78, 39)
    ctx.fillStyle = win ? "rgba(46,245,138,0.18)" : "rgba(255,77,100,0.18)"
    ctx.fill()
    ctx.strokeStyle = color
    ctx.lineWidth = 3
    ctx.stroke()
    ctx.fillStyle = color
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.fillText(text, SW / 2, SH * 0.3 + 40)
    ctx.restore()
  }

  // Frozen result — twice the size of the old one, with the glitch split.
  // The live price is already frozen at the recorded exit here. Keep the
  // result at that same value instead of restarting a count from zero.
  const shown = scene.finalPnl
  const value = `${shown >= 0 ? "+" : "−"}$${Math.abs(shown).toFixed(2)}`
  ctx.save()
  ctx.textAlign = "center"
  ctx.textBaseline = "alphabetic"
  const plate = ctx.createRadialGradient(SW / 2, SH * 0.5, 40, SW / 2, SH * 0.5, SH * 0.36)
  plate.addColorStop(0, "rgba(5,8,7,0.86)")
  plate.addColorStop(1, "rgba(5,8,7,0)")
  ctx.fillStyle = plate
  ctx.fillRect(0, SH * 0.26, SW, SH * 0.46)

  const font = fitFont(ctx, value, NUM, 300, SW * 0.94, 90)
  ctx.font = font
  const yBase = SH * 0.52
  if (glitch > 0.02) {
    ctx.save()
    ctx.globalCompositeOperation = "lighter"
    ctx.globalAlpha = glitch
    ctx.fillStyle = "#FF2D55"
    ctx.fillText(value, SW / 2 - 16 * glitch, yBase)
    ctx.fillStyle = "#00E5FF"
    ctx.fillText(value, SW / 2 + 16 * glitch, yBase)
    ctx.restore()
  }
  glowText(ctx, value, SW / 2, yBase, color, 66, font)

  const riskUsd = Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice)) * scene.quantity
  const shownR = riskUsd > 0 ? shown / riskUsd : scene.finalR
  const sub = shownR != null
    ? `${shownR >= 0 ? "+" : "−"}${Math.abs(shownR).toFixed(2)}R`
    : `${scene.finalPct >= 0 ? "+" : "−"}${Math.abs(scene.finalPct).toFixed(2)}%`
  ctx.fillStyle = color
  ctx.font = MONO(56, 700)
  ctx.fillText(sub, SW / 2, SH * 0.6)
  ctx.fillStyle = DIM
  ctx.font = MONO(32, 600)
  ctx.fillText(
    `${scene.accountLabel} · ${scene.direction === "bullish" ? "LONG" : "SHORT"} · ${
      scene.holdMs > 0 ? `${Math.round(scene.holdMs / 3_600_000)}h held` : "open"
    }`,
    SW / 2,
    SH * 0.67,
  )
  const hindsight = bestExitSentence(scene)
  if (hindsight) {
    ctx.fillStyle = YELLOW
    ctx.font = fitFont(ctx, hindsight, (size) => MONO(size, 600), 30, SW * 0.88, 18)
    ctx.textAlign = "center"
    // Keep the hindsight line below the entry anchor and above the footer;
    // the payoff result remains the dominant central readout.
    ctx.fillText(hindsight, SW / 2, SH * 0.80)
  }
  ctx.restore()
}

/* --------------------------------- stage --------------------------------- */

let SW = W
let SH = H

/**
 * Render one frame.
 *
 * `stage` lets the on-screen canvas fill a box that is not exactly 9:16; the
 * download renders at the default 1080×1920.
 */
export function renderCinema(ctx: C2D, frame: Frame, t: number, stage?: Stage) {
  const prevW = SW
  const prevH = SH
  if (stage) {
    SW = stage.w
    SH = stage.h
  } else {
    SW = W
    SH = H
  }
  try {
    render(ctx, frame, t)
  } finally {
    SW = prevW
    SH = prevH
  }
}

function render(ctx: C2D, frame: Frame, t: number) {
  const clamped = clamp(t, 0, CINEMA_SECONDS)
  const phase = cinemaPhaseAt(clamped)
  const play = playAt(frame, clamped)
  const view = viewAt(frame, clamped)
  const { scene } = frame

  ctx.save()
  ctx.fillStyle = BG
  ctx.fillRect(0, 0, SW, SH)
  ctx.textBaseline = "alphabetic"
  ctx.textAlign = "left"

  const risk = Math.abs(scene.entryPrice - (scene.stopPrice ?? scene.entryPrice))
  const hasPnl = play.index >= frame.entryIndex
  const pnl = hasPnl ? pnlAt(scene.entryPrice, play.price, scene.quantity, scene.direction) : null
  const r = hasPnl && risk > 0 ? ((play.price - scene.entryPrice) / risk) * (scene.direction === "bullish" ? 1 : -1) : null

  switch (phase) {
    case "title":
      dotGrid(ctx, 0.22, clamped)
      drawTitle(ctx, frame, clamped)
      break
    case "portal":
      drawPortal(ctx, frame, clamped)
      break
    case "warp":
      dotGrid(ctx, 0.34, clamped)
      drawSpeedLines(ctx, frame, clamped)
      drawCandles(ctx, view, frame, t, play, { glow: 24 })
      break
    case "entry":
      dotGrid(ctx, 0.42, clamped)
      drawEntryPhase(ctx, view, frame, clamped, play)
      break
    case "callout":
      dotGrid(ctx, 0.42, clamped)
      drawCallout(ctx, view, frame, clamped, play)
      break
    case "run":
      dotGrid(ctx, 0.42, clamped)
      drawRun(ctx, view, frame, clamped, play)
      break
    case "lock":
      dotGrid(ctx, 0.4, clamped)
      drawLock(ctx, view, frame, clamped, play)
      break
    case "payoff":
      dotGrid(ctx, 0.3, clamped)
      drawPayoff(ctx, view, frame, clamped, play)
      break
  }

  // This is the same render path used by MediaRecorder, so the right-hand
  // levels are present in downloaded video as well as on the live canvas.
  const firstCandleTime = frame.entryIndex > 0 ? T.warpIn + 0.08 : T.entryIn + 0.25
  if (clamped >= firstCandleTime && phase !== "title" && phase !== "portal" && phase !== "payoff") {
    drawPriceLevels(ctx, view, frame, clamped, play)
  }

  const hudAlpha = clamp((clamped - (T.entryIn + 0.6)) / 0.6) * (1 - clamp((clamped - T.payoffIn) / 0.4))
  if (phase !== "title" && phase !== "portal") {
    backdrop(ctx, 0.55)
    hud(ctx, frame, {
      alpha: hudAlpha,
      pnl,
      price: hasPnl ? play.price : null,
      r,
      invested: scene.stakeUsd,
    })
  }

  ctx.save()
  ctx.globalAlpha = 0.55
  ctx.fillStyle = "rgba(123, 138, 157, 0.75)"
  ctx.font = MONO(24, 600)
  ctx.textAlign = "center"
  ctx.fillText("XAU/USD DESK · HYPOTHETICAL PAPER REPLAY", SW / 2, SH - 46)
  ctx.restore()

  const tail = clamp((clamped - T.hold) / (T.end - T.hold))
  if (tail > 0) {
    ctx.fillStyle = `rgba(5,8,7,${tail})`
    ctx.fillRect(0, 0, SW, SH)
  }
  ctx.restore()
}

/* ------------------------------- diagnostics ------------------------------ */

/**
 * Ink metrics for a frame, used by the headless screenshot check: how many
 * candles are actually on screen, how much of the stage height they cover, and
 * how wide their bodies are.
 */
export function measureFrame(frame: Frame, t: number, stage: Stage = { w: W, h: H }) {
  const play = playAt(frame, t)
  const view = viewAt(frame, t)
  const prevW = SW
  const prevH = SH
  SW = stage.w
  SH = stage.h
  const half = Math.max(1, view.bars) / 2
  // The fit is measured over the candles whose centres are inside the stage —
  // the same set the vertical scale is fitted to.
  const lo = Math.max(0, Math.ceil(view.cx - half))
  const hi = Math.min(play.index, Math.floor(view.cx + half))
  let top = Number.POSITIVE_INFINITY
  let bottom = Number.NEGATIVE_INFINITY
  let count = 0
  let widest = 0
  let tallestBarPx = 0
  for (let i = Math.max(0, Math.floor(view.cx - half) - 2); i <= Math.min(play.index, Math.ceil(view.cx + half) + 2); i += 1) {
    const ink = barInk(frame, i, t, play)
    if (!ink) continue
    const high = project(view, i, ink.high)
    if (high.x < 0 || high.x > SW) continue
    count += 1
    widest = Math.max(widest, bodyWidth(view) * ink.pop)
    tallestBarPx = Math.max(tallestBarPx, Math.abs(project(view, i, ink.low).y - high.y))
    if (i < lo || i > hi) continue
    top = Math.min(top, high.y)
    bottom = Math.max(bottom, project(view, i, ink.low).y)
  }
  SW = prevW
  SH = prevH
  return {
    t,
    tIndex: play.index,
    frac: play.frac,
    price: play.price,
    barsInView: view.bars,
    candlesOnScreen: count,
    bodyWidthPx: widest || bodyWidth(view),
    inkHeightFrac: Number.isFinite(top) ? (bottom - top) / stage.h : 0,
    /** Height of the tallest single candle as a stage-height fraction — the
     *  "one very tall candle" guard metric. */
    maxBarHeightFrac: tallestBarPx / stage.h,
    rot: view.rot,
  }
}
