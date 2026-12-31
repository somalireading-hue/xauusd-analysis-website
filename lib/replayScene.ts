/**
 * Replay scene model — pure, no DOM, unit-tested.
 *
 * Two jobs:
 *  1. Decide how the trade ENDED, from the journal first and the candles only
 *     as a gap check. The cinematic may never run past that point: a $102-risk
 *     short that hits its stop must freeze at −$102, not drift to −$181 because
 *     the feed kept printing.
 *  2. Turn bars + levels into the world-space scene the canvas camera reads.
 */

import { analyzeBestExit, finalTradeMath } from "./replayModel"
import type { BestExit, ReplayBar, ReplayDirection } from "./replayModel"

/* ------------------------------- timeline -------------------------------- */

/** Total cinematic length, seconds. Everything is a pure function of t. */
export const CINEMA_SECONDS = 21.8

export const T = {
  titleIn: 0.0,
  titleOut: 1.5,
  portalIn: 1.5,
  flash: 2.0,
  corridorOut: 3.3,
  warpIn: 3.6,
  warpOut: 4.8,
  entryIn: 4.9,
  entryOut: 6.4,
  calloutIn: 6.6,
  calloutOut: 9.6,
  runIn: 9.6,
  runOut: 16.5,
  lockIn: 16.6,
  lockOut: 18.4,
  payoffIn: 18.5,
  burst: 19.0,
  particlesFade: 20.0,
  hold: 21.3,
  end: 21.8,
} as const

export type CinemaPhase =
  | "title"
  | "portal"
  | "warp"
  | "entry"
  | "callout"
  | "run"
  | "lock"
  | "payoff"

export function cinemaPhaseAt(t: number): CinemaPhase {
  if (t < T.titleOut) return "title"
  if (t < T.warpIn) return "portal"
  if (t < T.entryIn) return "warp"
  if (t < T.calloutIn) return "entry"
  if (t < T.runIn) return "callout"
  if (t < T.lockIn) return "run"
  if (t < T.payoffIn) return "lock"
  return "payoff"
}

/* ------------------------------ trade result ----------------------------- */

export type ExitReason = "TP" | "SL" | "GAP FILL" | "OPEN" | "CLOSED"

export interface ResolvedExit {
  /** Index into `bars` where the replay freezes. */
  index: number
  price: number
  reason: ExitReason
  /** True when the bar opened past the stop and filled there instead. */
  gapFill: boolean
  /** P&L is frozen at this value from `index` onward. */
  frozen: boolean
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/**
 * Journal-first exit resolution.
 *
 * `exitPrice`/`exitTime` from the row are authoritative — that is what the
 * desk actually recorded. Bars are only used to (a) place the freeze on the
 * right candle and (b) detect a gap-through fill, which is the one case where
 * the recorded stop price is a lie the market told.
 */
export function resolveExit(input: {
  bars: ReplayBar[]
  entryIndex: number
  entryPrice: number
  stopPrice: number | null
  targetPrice: number | null
  direction: ReplayDirection
  status: "open" | "closed"
  exitTimeMs: number | null
  exitPrice: number | null
  exitReason?: string | null
}): ResolvedExit {
  const { bars, entryIndex, direction } = input
  const lastIndex = Math.max(0, bars.length - 1)
  const warned = (input.exitReason ?? "").toUpperCase()

  if (input.status !== "closed" || !isNum(input.exitPrice)) {
    return { index: lastIndex, price: bars[lastIndex]?.c ?? input.entryPrice, reason: "OPEN", gapFill: false, frozen: false }
  }

  // Place the freeze on the first bar at or after the recorded exit time.
  let index = lastIndex
  if (isNum(input.exitTimeMs)) {
    const found = bars.findIndex((bar) => bar.t >= (input.exitTimeMs as number))
    index = found < 0 ? lastIndex : Math.max(entryIndex, found)
  }

  const bar = bars[index]
  const stop = isNum(input.stopPrice) ? input.stopPrice : null
  const sign = direction === "bullish" ? 1 : -1

  // A bar that opens beyond the stop never traded at the stop price.
  if (bar && stop != null) {
    const beyond = sign === 1 ? bar.o <= stop : bar.o >= stop
    if (beyond) {
      return { index, price: bar.o, reason: "GAP FILL", gapFill: true, frozen: true }
    }
  }

  const reason: ExitReason = warned.includes("TP") || warned.includes("TARGET")
    ? "TP"
    : warned.includes("SL") || warned.includes("STOP")
      ? "SL"
      : "CLOSED"

  return { index, price: input.exitPrice, reason, gapFill: false, frozen: true }
}

/** P&L in dollars, in the trade's favour. */
export function pnlAt(entry: number, price: number, quantity: number, direction: ReplayDirection): number {
  const sign = direction === "bullish" ? 1 : -1
  return sign * (price - entry) * quantity
}

/* --------------------------------- camera -------------------------------- */

export interface Camera {
  /** Bar index at screen centre. */
  x: number
  /** Price at screen centre. */
  y: number
  /** Pixels per bar. */
  zoom: number
  /** Radians. */
  rot: number
}

/** Crisp, monotonic helpers — every easing is a pure function of its input. */
export const ease = {
  out: (t: number) => 1 - Math.pow(1 - clamp(t), 3),
  in: (t: number) => Math.pow(clamp(t), 3),
  inOut: (t: number) => (clamp(t) < 0.5 ? 4 * clamp(t) ** 3 : 1 - Math.pow(-2 * clamp(t) + 2, 3) / 2),
  /** Slight overshoot, for pills and counters. */
  back: (t: number) => {
    const c = 1.70158
    const x = clamp(t) - 1
    return 1 + (c + 1) * x ** 3 + c * x ** 2
  },
  spring: (t: number) => {
    const x = clamp(t)
    return x <= 0 ? 0 : 1 - Math.cos(x * Math.PI * 3.5) * Math.exp(-x * 5) * (1 - x)
  },
}

export function clamp(value: number, min = 0, max = 1): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min
}

export function mix(a: number, b: number, t: number): number {
  return a + (b - a) * clamp(t)
}

export function lerpCamera(a: Camera, b: Camera, t: number): Camera {
  const k = clamp(t)
  return {
    x: mix(a.x, b.x, k),
    y: mix(a.y, b.y, k),
    zoom: a.zoom * Math.pow(b.zoom / a.zoom, k),
    rot: mix(a.rot, b.rot, k),
  }
}

/* ---------------------------------- rng ---------------------------------- */

/** Deterministic PRNG — the same trade always explodes the same way. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function seedOf(text: string): number {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return hash >>> 0
}

/* --------------------------------- scene --------------------------------- */

export interface SceneBar extends ReplayBar {
  up: boolean
}

export interface Scene {
  symbol: string
  accountLabel: string
  interval: string
  resolution: string
  direction: ReplayDirection
  entryIndex: number
  entryPrice: number
  entryTimeMs: number | null
  stopPrice: number | null
  targetPrice: number | null
  quantity: number
  stakeUsd: number
  bars: SceneBar[]
  exit: ResolvedExit
  /** Final P&L in dollars — frozen at `exit.index`. */
  finalPnl: number
  finalR: number | null
  finalPct: number
  multiple: number
  holdMs: number
  callout: string
  update: string | null
  seed: number
  /** Extra fills/events to mark during the run (index + label). */
  events: Array<{ index: number; label: string }>
  /** Scale-out level slices (stop path + TP1/TP2/TP3), indices resolved by the modal. */
  levelSegments: Array<{ kind: "stop" | "tp1" | "tp2" | "tp3"; price: number; fromIndex: number; toIndex: number }>
  /** Scale-out leg-fill markers (index + fill price + label). */
  legMarkers: Array<{ index: number; price: number; label: string }>
  /** Hindsight exit for a closed losing trade, bounded by the resolved exit. */
  bestExit: BestExit | null
  bestExitNeverInProfit: boolean
  bestExitResolution: string
  bestExitExitBarExcluded: boolean
}

export function buildScene(input: {
  symbol: string
  accountLabel: string
  interval: string
  resolution: string
  direction: ReplayDirection
  bars: ReplayBar[]
  entryIndex: number
  entryPrice: number
  entryTimeMs: number | null
  stopPrice: number | null
  targetPrice: number | null
  quantity: number
  stakeUsd: number
  status: "open" | "closed"
  exitTimeMs: number | null
  exitPrice: number | null
  exitReason?: string | null
  /** Journal result wins over fee-free price recomputation when present. */
  pnl?: number | null
  pnlR?: number | null
  markPrice?: number | null
  callout: string
  update?: string | null
  levelSegments?: Scene["levelSegments"]
  legMarkers?: Scene["legMarkers"]
}): Scene {
  const bars: SceneBar[] = input.bars.map((bar) => ({ ...bar, up: bar.c >= bar.o }))
  const exit = resolveExit({
    bars,
    entryIndex: input.entryIndex,
    entryPrice: input.entryPrice,
    stopPrice: input.stopPrice,
    targetPrice: input.targetPrice,
    direction: input.direction,
    status: input.status,
    exitTimeMs: input.exitTimeMs,
    exitPrice: input.exitPrice,
    exitReason: input.exitReason,
  })
  const pricePnl = pnlAt(input.entryPrice, exit.price, input.quantity, input.direction)
  const riskPerUnit = input.stopPrice != null && Number.isFinite(input.stopPrice) && input.stopPrice > 0
    ? Math.abs(input.entryPrice - input.stopPrice)
    : null
  // The journal's realized/unrealized result is authoritative. In particular,
  // a stored loss must not turn into a win merely because a rounded or
  // fee-adjusted exit price implies different fee-free arithmetic.
  const mathExitPrice = input.status === "open"
    ? (input.markPrice == null && input.pnl == null ? exit.price : null)
    : input.exitPrice == null && (input.pnl != null || input.markPrice != null) ? null : exit.price
  const recordedMath = finalTradeMath({
    direction: input.direction,
    entryPrice: input.entryPrice,
    exitPrice: mathExitPrice,
    markPrice: input.markPrice ?? null,
    quantity: input.quantity,
    stakeUsd: input.stakeUsd,
    pnl: input.pnl ?? null,
    pnlR: input.pnlR ?? null,
    riskPerUnit,
  })
  const finalPnl = recordedMath?.pnl ?? pricePnl
  const finalR = recordedMath?.rMultiple ?? (riskPerUnit && riskPerUnit > 0
    ? Math.abs(exit.price - input.entryPrice) / riskPerUnit * (finalPnl >= 0 ? 1 : -1)
    : null)
  const finalPct = recordedMath?.pct ?? (input.stakeUsd > 0 ? (finalPnl / input.stakeUsd) * 100 : 0)
  const multiple = recordedMath?.multiple ?? (input.stakeUsd > 0 ? (input.stakeUsd + finalPnl) / input.stakeUsd : 1)
  const last = bars[bars.length - 1]
  const holdMs = input.entryTimeMs && exit.index >= 0 ? Math.max(0, (bars[exit.index]?.t ?? last?.t ?? 0) - input.entryTimeMs) : 0
  // A fallback window or a missing journal timestamp is not proof of the
  // trade's full lifetime. Only analyze when both recorded boundaries resolve
  // to their exact source bars; otherwise leave the hindsight fields unknown.
  const boundedLifetime = input.status === "closed" && exit.frozen &&
    Number.isFinite(input.exitPrice) &&
    input.entryTimeMs != null && input.exitTimeMs != null &&
    Number.isFinite(input.entryTimeMs) && Number.isFinite(input.exitTimeMs) &&
    input.exitTimeMs >= input.entryTimeMs &&
    bars[input.entryIndex]?.t === input.entryTimeMs &&
    bars[exit.index]?.t === input.exitTimeMs
  const bestExitAnalysis = boundedLifetime && finalPnl < 0
    ? analyzeBestExit({
        bars,
        entryIndex: input.entryIndex,
        exitIndex: exit.index,
        entryPrice: input.entryPrice,
        direction: input.direction,
        quantity: input.quantity,
        stakeUsd: input.stakeUsd,
        riskPerUnit,
        entryTimeMs: input.entryTimeMs,
        exitTimeMs: input.exitTimeMs,
        resolution: input.resolution,
      })
    : {
        bestExit: null,
        neverInProfit: false,
        searched: false,
        resolution: input.resolution,
        exitBarExcluded: input.resolution !== "1m" && input.resolution !== "5m" && input.resolution !== "15m",
      }

  return {
    symbol: input.symbol,
    accountLabel: input.accountLabel,
    interval: input.interval,
    resolution: input.resolution,
    direction: input.direction,
    entryIndex: input.entryIndex,
    entryPrice: input.entryPrice,
    entryTimeMs: input.entryTimeMs,
    stopPrice: input.stopPrice,
    targetPrice: input.targetPrice,
    quantity: input.quantity,
    stakeUsd: input.stakeUsd,
    bars,
    exit,
    finalPnl,
    finalR,
    finalPct,
    multiple,
    holdMs,
    callout: input.callout,
    update: input.update ?? null,
    seed: seedOf(`${input.accountLabel}:${input.entryTimeMs ?? 0}:${input.entryPrice}`),
    events: [],
    levelSegments: input.levelSegments ?? [],
    legMarkers: input.legMarkers ?? [],
    bestExit: bestExitAnalysis.bestExit,
    bestExitNeverInProfit: bestExitAnalysis.neverInProfit,
    bestExitResolution: bestExitAnalysis.resolution,
    bestExitExitBarExcluded: bestExitAnalysis.exitBarExcluded,
  }
}

/** Price at the frozen close, never the live mark, once the exit is reached. */
export function priceAtBar(scene: Scene, index: number): number {
  const clamped = Math.max(0, Math.min(index, scene.bars.length - 1))
  return scene.bars[clamped]?.c ?? scene.entryPrice
}
