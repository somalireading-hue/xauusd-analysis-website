/** ATR-based research plan for the default virtual account. */

import type { DashboardData } from "./types"
import { currentAtr } from "./indicators"
import {
  candleClosedAt,
  closedCandles,
  currentStrategySetup,
  DEFAULT_STRATEGY_ID,
  STOP_ATRS,
  TARGET_R,
} from "./strategies"

export type RiskBias = "BEARISH" | "BULLISH" | "NEUTRAL"

export interface RiskLevel {
  price: number
  /** absolute distance from entry */
  dist: number
  /** R:R multiple versus the stop distance */
  rr: number
}

export interface RiskPlan {
  valid: boolean
  reason: string
  strategyId: string
  strategyName: string
  confluenceScore: number
  setupKey: string | null
  signalTime: string | null
  /** Last closed price, exposed only for a valid setup; not a guaranteed fill. */
  entry: number | null
  atr: number
  atrPct: number
  risk: number
  riskPct: number
  bias: RiskBias
  stop: RiskLevel | null
  tp1: RiskLevel | null
  tp2: RiskLevel | null
  tp3: RiskLevel | null
}

export function computeRiskPlan(data: DashboardData, now = Date.now()): RiskPlan | null {
  const candles = closedCandles(data.candles, data.interval, now)
  if (!candles.length) return null
  const last = candles[candles.length - 1]
  if (!last || !Number.isFinite(last.close) || last.close <= 0) return null

  const setup = currentStrategySetup(data, DEFAULT_STRATEGY_ID, now)
  const direction = setup?.direction
  const setupAtr = typeof setup?.atr === "number" && Number.isFinite(setup.atr) && setup.atr > 0
    ? setup.atr
    : null
  const displayedAtr = setupAtr ?? currentAtr(candles, 14) ?? 0
  const valid = Boolean(
    setup?.valid && setupAtr != null && setup.signal_time &&
    candleClosedAt(setup.signal_time, data.interval) <= Math.floor(now / 1000) &&
    (direction === "bullish" || direction === "bearish"),
  )
  const bias: RiskBias = valid ? (direction === "bearish" ? "BEARISH" : "BULLISH") : "NEUTRAL"
  const dir = bias === "BEARISH" ? -1 : bias === "BULLISH" ? 1 : 0
  const referencePrice = last.close
  const risk = STOP_ATRS * displayedAtr
  // This is explicitly a last-close research reference. The journal's actual
  // hypothetical fill is the next candle open with adverse slippage.
  const entry = valid ? referencePrice : null

  const fmt = (dist: number, rr: number): RiskLevel | null =>
    valid && entry != null && dir !== 0 ? { price: entry + dir * dist, dist, rr } : null

  return {
    valid,
    reason: setup?.reason ?? "Run a new scan to evaluate the default account",
    strategyId: setup?.strategy_id ?? DEFAULT_STRATEGY_ID,
    strategyName: setup?.strategy_name ?? "3/3 + Momentum",
    confluenceScore: setup?.confluence_score ?? 0,
    setupKey: valid ? setup?.setup_key ?? null : null,
    signalTime: valid ? setup?.signal_time ?? null : null,
    entry,
    atr: displayedAtr,
    atrPct: referencePrice > 0 ? (displayedAtr / referencePrice) * 100 : 0,
    risk,
    riskPct: referencePrice > 0 ? (risk / referencePrice) * 100 : 0,
    bias,
    stop: valid && entry != null && dir !== 0 ? { price: entry - dir * risk, dist: risk, rr: 1 } : null,
    tp1: fmt(risk, 1),
    tp2: fmt(risk * TARGET_R, TARGET_R),
    tp3: fmt(risk * 3, 3),
  }
}
