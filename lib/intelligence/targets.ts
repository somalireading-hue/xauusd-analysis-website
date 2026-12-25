/**
 * Dynamic entry, stop-loss and TP1/TP2/TP3 engine + exhaustion assessment.
 *
 * Targets are derived from market structure — never hardcoded dollar/pip
 * distances:
 *  - Entry zone: the reclaim/retest area of the confirmed setup.
 *  - Stop/invalidation: beyond the sweep extreme with an ATR buffer.
 *  - TP1: nearest opposing liquidity / first realistic objective.
 *  - TP2: next significant liquidity or structure objective.
 *  - TP3: measured-move projection or ATR extension.
 *
 * A plan is produced ONLY for a confirmed setup. When the setup is invalid
 * or data is insufficient, every level is null — no stop level is ever
 * created for an invalid setup. Targets update only when the setup rules
 * justify it; the original signal history is preserved by the caller.
 */

import { wilderAtrSeries, type OhlcBar } from "../indicators"
import { findSwings } from "./bias15m"
import type {
  Bias15mResult,
  Confirmation5mResult,
  ExhaustionStatus,
  Po3Result,
  PriceLevel,
  TargetPlan,
} from "./types"

export interface TargetsOptions {
  /** Stop buffer beyond the sweep extreme, in ATR multiples. Default 0.25. */
  stopBufferAtr?: number
  /** ATR period. Default 14. */
  atrPeriod?: number
  /** Swing lookback for liquidity levels. Default 3. */
  swingLookback?: number
}

const EMPTY: TargetPlan = {
  entryZone: null,
  stopLoss: null,
  invalidationLevel: null,
  invalidationReason: null,
  tp1: null,
  tp2: null,
  tp3: null,
  riskReward: { tp1: null, tp2: null, tp3: null },
  exhaustion: "insufficient-data",
  exhaustionReasons: [],
  opposingLiquidity: null,
}

function rr(entry: number, stop: number, target: number): number | null {
  const risk = Math.abs(entry - stop)
  if (!(risk > 0)) return null
  const reward = Math.abs(target - entry)
  return reward / risk
}

/**
 * Build the dynamic target plan for a confirmed setup.
 * `m15` / `m5` are completed candles only.
 */
export function computeTargets(
  m15: OhlcBar[],
  m5: OhlcBar[],
  bias: Bias15mResult,
  po3: Po3Result,
  confirmation: Confirmation5mResult,
  options: TargetsOptions = {},
): TargetPlan {
  const stopBufferAtr = options.stopBufferAtr ?? 0.25
  const atrPeriod = options.atrPeriod ?? 14
  const swingLookback = options.swingLookback ?? 3

  const direction = confirmation.direction
  if (!direction || confirmation.state !== "entry-trigger-confirmed") {
    return { ...EMPTY, exhaustion: "insufficient-data", exhaustionReasons: ["No confirmed setup; no target plan generated."] }
  }
  if (confirmation.confirmationTime == null) {
    return { ...EMPTY, exhaustionReasons: ["Confirmed setup has no confirmation timestamp."] }
  }

  const atrSeries = wilderAtrSeries(m15, atrPeriod)
  const atr = atrSeries[atrSeries.length - 1]
  if (!Number.isFinite(atr) || atr <= 0) {
    return { ...EMPTY, exhaustionReasons: ["ATR unavailable; no target plan generated."] }
  }

  const sweep = po3.sweep
  const confirmTime = confirmation.confirmationTime
  const confirmBar = m5.find((b) => b.time + 300 === confirmTime) ?? m5[m5.length - 1]
  if (!confirmBar) {
    return { ...EMPTY, exhaustionReasons: ["No confirming M5 candle available."] }
  }
  const reference = confirmBar.close

  // --- Entry zone: reclaim/retest area -----------------------------------
  let entryLow: number
  let entryHigh: number
  let stopLoss: number
  let invalidationReason: string
  if (direction === "bullish") {
    const extreme = sweep ? sweep.price : confirmBar.low
    const reclaim = sweep ? sweep.sweptLevel : confirmBar.low
    entryLow = Math.min(extreme, reclaim)
    entryHigh = Math.max(extreme, reclaim)
    stopLoss = extreme - stopBufferAtr * atr
    invalidationReason = `A completed M5 close below the sweep extreme ${extreme.toFixed(2)} minus ${stopBufferAtr}×ATR buffer invalidates the setup.`
  } else {
    const extreme = sweep ? sweep.price : confirmBar.high
    const reclaim = sweep ? sweep.sweptLevel : confirmBar.high
    entryLow = Math.min(extreme, reclaim)
    entryHigh = Math.max(extreme, reclaim)
    stopLoss = extreme + stopBufferAtr * atr
    invalidationReason = `A completed M5 close above the sweep extreme ${extreme.toFixed(2)} plus ${stopBufferAtr}×ATR buffer invalidates the setup.`
  }
  if (!(entryHigh >= entryLow)) {
    return { ...EMPTY, exhaustionReasons: ["Entry zone is degenerate; no target plan generated."] }
  }

  // --- Liquidity / structure levels ---------------------------------------
  const swings = findSwings(m15, swingLookback)
  const swingHighs = swings.filter((s) => s.kind === "high").map((s) => s.price)
  const swingLows = swings.filter((s) => s.kind === "low").map((s) => s.price)

  const candidates: PriceLevel[] = []
  const push = (price: number | null | undefined, source: string, time: number | null = null) => {
    if (typeof price === "number" && Number.isFinite(price)) candidates.push({ price, source, time })
  }
  for (const p of swingHighs) push(p, "swing-high")
  for (const p of swingLows) push(p, "swing-low")
  push(bias.prevSessionHigh, "prior-session-high")
  push(bias.prevSessionLow, "prior-session-low")
  push(bias.prevDayHigh, "prior-day-high")
  push(bias.prevDayLow, "prior-day-low")
  push(po3.liquidityAbove, "po3-accumulation-high")
  push(po3.liquidityBelow, "po3-accumulation-low")

  // Opposing levels only, ordered by proximity to the reference price.
  const opposing = candidates
    .filter((c) => (direction === "bullish" ? c.price > reference : c.price < reference))
    .sort((a, b) =>
      direction === "bullish" ? a.price - b.price : b.price - a.price,
    )

  const tp1 = opposing[0] ?? null
  const tp2 = opposing[1] ?? null
  let tp3: PriceLevel | null = opposing[2] ?? null
  if (!tp3 && tp1) {
    // Measured move: project the entry→TP1 distance beyond TP1.
    const move = Math.abs(tp1.price - reference)
    const projected = direction === "bullish" ? tp1.price + move : tp1.price - move
    tp3 = { price: projected, source: "measured-move", time: null }
  }
  if (!tp3 && tp2) {
    const projected = direction === "bullish" ? tp2.price + 2 * atr : tp2.price - 2 * atr
    tp3 = { price: projected, source: "atr-extension", time: null }
  }

  // Ordering guarantee: TPs must be strictly beyond entry in trade direction.
  const valid = (tp: PriceLevel | null): PriceLevel | null => {
    if (!tp) return null
    return direction === "bullish" ? (tp.price > reference ? tp : null) : tp.price < reference ? tp : null
  }
  const vTp1 = valid(tp1)
  const vTp2 = valid(tp2)
  const vTp3 = valid(tp3)

  // --- Exhaustion assessment ----------------------------------------------
  const exhaustionReasons: string[] = []
  let exhaustionScore = 0
  const last3 = m5.slice(-3)
  if (vTp1 && Math.abs(vTp1.price - reference) < 0.5 * atr) {
    exhaustionScore += 1
    exhaustionReasons.push("Price is approaching opposing liquidity (within 0.5×ATR of TP1).")
  }
  if (last3.length === 3) {
    const bodies = last3.map((b) => Math.abs(b.close - b.open))
    if (bodies[2] < bodies[1] && bodies[1] < bodies[0]) {
      exhaustionScore += 1
      exhaustionReasons.push("Candle-body progress is shrinking over the last 3 M5 candles.")
    }
    const ranges = last3.map((b) => b.high - b.low)
    if (ranges[0] > 1.5 * atr && ranges[2] < 0.6 * ranges[0]) {
      exhaustionScore += 1
      exhaustionReasons.push("Volatility expanded then contracted (expansion → contraction).")
    }
  }
  if (bias.direction !== "insufficient" && bias.direction !== "neutral" && bias.direction !== direction) {
    exhaustionScore += 1
    exhaustionReasons.push(`Higher-timeframe bias (${bias.direction}) conflicts with the setup direction.`)
  }
  const exhaustion: ExhaustionStatus =
    exhaustionScore >= 3 ? "strong" : exhaustionScore >= 1 ? "possible" : "none"

  return {
    entryZone: {
      low: entryLow,
      high: entryHigh,
      reference,
      confirmationTime: confirmTime,
      pendingConditions: ["Wait for price to enter the reclaim/retest zone.", "Confirm the entry candle closes in the trade direction."],
    },
    stopLoss,
    invalidationLevel: stopLoss,
    invalidationReason,
    tp1: vTp1,
    tp2: vTp2,
    tp3: vTp3,
    riskReward: {
      tp1: vTp1 ? rr(reference, stopLoss, vTp1.price) : null,
      tp2: vTp2 ? rr(reference, stopLoss, vTp2.price) : null,
      tp3: vTp3 ? rr(reference, stopLoss, vTp3.price) : null,
    },
    exhaustion,
    exhaustionReasons,
    opposingLiquidity: vTp1,
  }
}
