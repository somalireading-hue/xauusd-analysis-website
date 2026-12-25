/**
 * 10:00 America/New_York Power of Three (PO3) model.
 *
 * Wraps the repository's existing, tested PO3 engine (`analyzePowerOf3`)
 * rather than duplicating it: the engine already implements causal
 * accumulation → manipulation → distribution phases with timezone-aware
 * sessions. This module:
 *  - Pins the session to America/New_York (DST-safe via Intl) with a
 *    configurable event hour (default 10:00).
 *  - Documents the opening reference explicitly: the first M15 bar open of
 *    the New York calendar day (broker daily open is NOT silently used).
 *  - Maps engine output to the unified Po3Result, including sweep
 *    direction, reclaim, displacement, and agreement with the 15m bias.
 *  - Never auto-classifies every candle move as manipulation: a sweep
 *    requires a measurable accumulation-edge break with explainable
 *    evidence (the underlying engine enforces this).
 */

import { analyzePowerOf3, type PowerOf3Session } from "../powerOf3"
import { nyDateKey, nyHourMs } from "./nyTime"
import type { OhlcBar } from "../indicators"
import type { BiasDirection, DataQualityState, Po3Result } from "./types"

export interface Po3Options {
  /** PO3 event hour in America/New_York. Default 10. */
  eventHour?: number
  /** 15m bias direction, for agreement checking. */
  biasDirection?: BiasDirection
  /** Data-quality state from the freshness classifier. */
  dataQuality?: DataQualityState
  /** Evaluation time (Unix ms). Defaults to Date.now(). */
  nowMs?: number
}

function waiting(reason: string, dataQuality: DataQualityState): Po3Result {
  return {
    phase: "waiting",
    sessionDate: null,
    eventTime: null,
    openingReference: null,
    accumulationRange: null,
    liquidityAbove: null,
    liquidityBelow: null,
    sweep: null,
    agreesWithBias: null,
    reasons: [reason],
    dataQuality,
  }
}

function mapSession(
  session: PowerOf3Session,
  eventHour: number,
  biasDirection: BiasDirection | undefined,
  dataQuality: DataQualityState,
): Po3Result {
  const sessionDate = nyDateKey(session.openTime * 1000)
  const eventTime = Math.floor(nyHourMs(sessionDate, eventHour) / 1000)

  const acc = session.accumulation
  const manip = session.manipulation
  const trade = session.trade
  const dist = session.distribution

  const reasons: string[] = []
  if (session.reason) reasons.push(session.reason)

  // Sweep direction: a bullish setup sweeps BELOW the range (sell-side
  // liquidity), then reclaims; bearish sweeps ABOVE.
  let sweep: Po3Result["sweep"] = null
  let sweepDirection: "bullish" | "bearish" | null = null
  if (manip) {
    const below = manip.sweepPrice < manip.reclaimLevel
    sweepDirection = below ? "bullish" : "bearish"
    sweep = {
      direction: below ? "below" : "above",
      price: manip.price,
      time: manip.time,
      sweptLevel: manip.reclaimLevel,
      reclaimed: manip.status === "reclaimed",
      reclaimTime: manip.reclaimTime,
      displacementTime: trade ? trade.time : null,
    }
    reasons.push(
      `Liquidity sweep ${below ? "below" : "above"} accumulation edge ${manip.reclaimLevel.toFixed(2)} at ${manip.price.toFixed(2)} (status: ${manip.status}).`,
    )
  } else if (session.pendingManipulation) {
    reasons.push("A sweep wick is forming but has not closed through the accumulation edge yet.")
  }

  // Phase mapping.
  let phase: Po3Result["phase"]
  if (session.status === "invalidated" || session.status === "no-trade" || session.status === "bias-conflict") {
    phase = "setup-invalidated"
  } else if (dist) {
    phase = "distribution-confirmed"
  } else if (manip) {
    phase = "manipulation-detected"
  } else if (acc) {
    phase = "accumulation-developing"
  } else if (session.status === "waiting" || session.status === "watching") {
    phase = "waiting"
  } else {
    phase = "waiting"
  }

  // Agreement with the 15m bias.
  let agreesWithBias: boolean | null = null
  if (sweepDirection && biasDirection && (biasDirection === "bullish" || biasDirection === "bearish")) {
    agreesWithBias = sweepDirection === biasDirection
    reasons.push(
      agreesWithBias
        ? `Sweep direction agrees with the 15m ${biasDirection} bias.`
        : `Sweep direction (${sweepDirection}) conflicts with the 15m ${biasDirection} bias.`,
    )
  }

  return {
    phase,
    sessionDate,
    eventTime,
    openingReference: session.openPrice,
    accumulationRange: acc
      ? {
          high: acc.high,
          low: acc.low,
          startTime: acc.startTime,
          endTime: acc.endTime,
          atrMultiple: acc.atrMultiple,
        }
      : null,
    liquidityAbove: acc ? acc.high : null,
    liquidityBelow: acc ? acc.low : null,
    sweep,
    agreesWithBias,
    reasons,
    dataQuality,
  }
}

/**
 * Evaluate the PO3 model for the current New York session from completed
 * M15 candles. `bars` must be completed candles only.
 */
export function computePo3(bars: OhlcBar[], options: Po3Options = {}): Po3Result {
  const eventHour = options.eventHour ?? 10
  const dataQuality: DataQualityState = options.dataQuality ?? "healthy"
  const nowMs = options.nowMs ?? Date.now()

  if (bars.length < 10) {
    return waiting(`Insufficient M15 candles (${bars.length}) for PO3 evaluation.`, "insufficient-history")
  }
  if (dataQuality === "stale" || dataQuality === "market-closed") {
    return waiting(`Data quality is "${dataQuality}"; PO3 evaluation suppressed.`, dataQuality)
  }

  const result = analyzePowerOf3(bars, {
    timeZone: "America/New_York",
    sessionOpenHour: 0,
    entryHour: eventHour,
    asOf: nowMs,
  })

  if (!result.sessions.length) {
    return waiting("No eligible New York session in the available candles.", dataQuality)
  }

  // Latest session = the current (or most recent) NY day.
  const session = result.sessions[result.sessions.length - 1]
  const mapped = mapSession(session, eventHour, options.biasDirection, dataQuality)

  // If the latest session is entirely in the past and today has no session
  // yet, report session-completed rather than a stale phase.
  const todayKey = nyDateKey(nowMs)
  if (mapped.sessionDate !== todayKey && mapped.phase !== "setup-invalidated") {
    return { ...mapped, phase: "session-completed" }
  }
  return mapped
}
