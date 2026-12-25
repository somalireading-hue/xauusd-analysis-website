/**
 * Unified XAUUSD analysis orchestrator.
 *
 * Pipeline: M1 (cTrader, source-separated) → resample → freshness gate →
 * 15m bias → 10:00 NY PO3 → 5m confirmation → dynamic targets → one
 * traceable XauusdAnalysisResult.
 *
 * Guarantees:
 *  - cTrader is the canonical source; fallback quotes are never mixed into
 *    the cTrader indicator history.
 *  - Stale/insufficient data suppresses directional output (explicit
 *    unavailable states, never fabricated prices or forced calls).
 *  - Every result carries its calculation version and source timestamps.
 */

import { classifyFreshness, allowsAnalysis } from "./dataQuality"
import { resampleM15, resampleM5 } from "./resample"
import { computeBias15m } from "./bias15m"
import { computePo3 } from "./po3"
import { computeConfirmation5m, signalExpiry } from "./confirm5m"
import { computeTargets } from "./targets"
import {
  CALCULATION_VERSION,
  type Bias15mResult,
  type Confirmation5mResult,
  type IntelligenceInput,
  type Po3Result,
  type TargetPlan,
  type XauusdAnalysisResult,
} from "./types"

function unavailableBias(reason: string): Bias15mResult {
  return {
    direction: "insufficient",
    score: null,
    asOf: null,
    source: "ctrader",
    dataQuality: "insufficient-history",
    reasons: [reason],
    conflictingEvidence: [],
    invalidation: [],
    prevSessionHigh: null,
    prevSessionLow: null,
    prevDayHigh: null,
    prevDayLow: null,
    atr: null,
  }
}

function unavailablePo3(reason: string): Po3Result {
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
    dataQuality: "insufficient-history",
  }
}

function unavailableConfirmation(reason: string): Confirmation5mResult {
  return {
    state: "no-setup",
    signalId: null,
    confirmationTime: null,
    direction: null,
    conditions: [],
    transitionReasons: [reason],
    dataQuality: "insufficient-history",
  }
}

function unavailableTargets(reason: string): TargetPlan {
  return {
    entryZone: null,
    stopLoss: null,
    invalidationLevel: null,
    invalidationReason: null,
    tp1: null,
    tp2: null,
    tp3: null,
    riskReward: { tp1: null, tp2: null, tp3: null },
    exhaustion: "insufficient-data",
    exhaustionReasons: [reason],
    opposingLiquidity: null,
  }
}

/**
 * Run the full intelligence pipeline over cTrader M1 candles.
 */
export function analyzeXauusd(input: IntelligenceInput): XauusdAnalysisResult {
  const nowMs = input.nowMs ?? Date.now()
  const po3EventHour = input.po3EventHour ?? 10
  const maxSpread = input.maxSpread ?? 0.5

  const m15 = resampleM15(input.m1, nowMs)
  const m5 = resampleM5(input.m1, nowMs)
  const m15Bars = m15.bars
  const m5Bars = m5.bars

  // Latest actual market-data timestamp = last completed M1 bar open.
  const lastM1Ms = input.m1.length
    ? Math.max(...input.m1.map((r) => Date.parse(r.ts)).filter((t) => Number.isFinite(t) && t + 60_000 <= nowMs))
    : null
  const sourceTimestamp = lastM1Ms != null && Number.isFinite(lastM1Ms)
    ? Math.floor(lastM1Ms / 1000)
    : null
  const lastSyncMs = input.lastSyncAt ? Date.parse(input.lastSyncAt) : null
  const lastSyncTimestamp = lastSyncMs != null && Number.isFinite(lastSyncMs)
    ? Math.floor(lastSyncMs / 1000)
    : null

  const freshness = classifyFreshness({
    lastBarMs: lastM1Ms,
    lastSyncMs,
    nowMs,
    candleCount: m15Bars.length,
    minCandles: 30,
    expectedIntervalMs: 60_000,
  })
  // Never infer a directional signal across missing M1 minutes: aggregation
  // retains gaps for display, but confirmation requires contiguous source bars.
  const continuityBroken = m15Bars.slice(-30).some((b) => b.missingMinutes > 0) ||
    m5Bars.slice(-5).some((b) => b.missingMinutes > 0)
  const dataQuality = continuityBroken && freshness.state === "healthy"
    ? "insufficient-history" as const : freshness.state
  const canAnalyze = allowsAnalysis(dataQuality)

  const spread =
    typeof input.bid === "number" && typeof input.ask === "number"
      ? input.ask - input.bid
      : null

  let bias: Bias15mResult
  let po3: Po3Result
  let confirmation: Confirmation5mResult
  let targets: TargetPlan
  const reasonCodes: string[] = []

  if (!canAnalyze) {
    const reason = `Analysis suppressed: data quality "${dataQuality}". ${freshness.reasons.join(" ")}`
    bias = { ...unavailableBias(reason), dataQuality }
    po3 = { ...unavailablePo3(reason), dataQuality }
    confirmation = { ...unavailableConfirmation(reason), dataQuality }
    targets = unavailableTargets(reason)
    reasonCodes.push(`data-quality:${dataQuality}`)
  } else {
    bias = computeBias15m(m15Bars, { dataQuality })
    po3 = computePo3(m15Bars, {
      eventHour: po3EventHour,
      biasDirection: bias.direction,
      dataQuality,
      nowMs,
    })
    confirmation = computeConfirmation5m(m5Bars, bias, po3, spread, {
      maxSpread,
      dataQuality,
    })
    targets = computeTargets(m15Bars, m5Bars, bias, po3, confirmation)
    reasonCodes.push(`bias:${bias.direction}`, `po3:${po3.phase}`, `setup:${confirmation.state}`)
  }

  if (m15.missingMinutes > 0) reasonCodes.push(`m15-missing-minutes:${m15.missingMinutes}`)
  if (m5.missingMinutes > 0) reasonCodes.push(`m5-missing-minutes:${m5.missingMinutes}`)
  if (input.environment === "demo") reasonCodes.push("environment:demo")
  if (input.environment === "live") reasonCodes.push("environment:live")

  const signalTimestamp = confirmation.confirmationTime
  const expiry = signalTimestamp != null ? signalExpiry(signalTimestamp) : null

  return {
    symbol: "XAUUSD",
    primarySource: "ctrader",
    sourceEnvironment: input.environment,
    sourceTimestamp,
    lastSyncTimestamp,
    dataFreshness: dataQuality,
    dataQuality,
    currentBid: input.bid ?? null,
    currentAsk: input.ask ?? null,
    currentSpread: spread,
    bias15m: bias,
    po3,
    confirmation5m: confirmation,
    targets,
    signalTimestamp,
    signalExpiry: expiry,
    reasonCodes,
    calculationVersion: CALCULATION_VERSION,
    biasCandleCount: m15Bars.length,
    confirmationCandleCount: m5Bars.length,
  }
}
