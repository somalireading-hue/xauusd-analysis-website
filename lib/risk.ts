/**
 * ATR-based risk plan — entry / stop / targets from cached candles and the
 * most recent 3-way-confluence verdict. Pure functions; no network, no
 * fabrication. Everything is derived from data.candles + data.signals + data.bos.
 *
 * The SL distance is 1.5 × ATR (stop beyond current noise). Targets are in
 * risk-multiples from the stop: TP1 = 1× risk (R:R 1:1), TP2 = 2× (1:2),
 * TP3 = 3× (1:3). These are reference numbers for the user to calculate with,
 * not an order or an automated recommendation.
 */

import type { DashboardData } from "./types"
import { currentAtr } from "./indicators"

export type RiskBias = "BEARISH" | "BULLISH" | "NEUTRAL"

export interface RiskLevel {
  price: number
  /** absolute distance from entry */
  dist: number
  /** R:R multiple versus the stop distance */
  rr: number
}

export interface RiskPlan {
  /** last close (reference entry) */
  entry: number
  /** Wilder ATR(14) in price units */
  atr: number
  /** ATR as a share of price, 0–100 */
  atrPct: number
  /** stop distance = 1.5 × ATR */
  risk: number
  /** stop distance as a share of price, 0–100 */
  riskPct: number
  bias: RiskBias
  /** stop / target prices; null while bias is unresolved or data is thin */
  stop: RiskLevel | null
  tp1: RiskLevel | null
  tp2: RiskLevel | null
  tp3: RiskLevel | null
}

const STOP_ATRS = 1.5

/** Most recent actionable verdict from the signal table, else structure, else neutral.
 *  Accepts SCAN / SWEEP / SIGNAL rows — the scanner stores the same verdict
 *  (with direction) on each row, and full 3/3 confluence rows may not exist. */
function biasOf(data: DashboardData): RiskBias {
  const latestSignal = data.signals.find(
    (s) => (s.direction === "bullish" || s.direction === "bearish"),
  )
  if (latestSignal) return latestSignal.direction === "bearish" ? "BEARISH" : "BULLISH"
  const lastBos = data.bos[0]
  if (lastBos?.direction === "bearish") return "BEARISH"
  if (lastBos?.direction === "bullish") return "BULLISH"
  return "NEUTRAL"
}

export function computeRiskPlan(data: DashboardData): RiskPlan | null {
  const candles = data.candles
  if (!candles.length) return null
  const last = candles[candles.length - 1]
  if (!last || !isFinite(last.close) || last.close <= 0) return null

  const atr = currentAtr(candles, 14)
  if (!atr) return null

  const entry = last.close
  const risk = STOP_ATRS * atr
  const bias = biasOf(data)
  const dir = bias === "BEARISH" ? -1 : bias === "BULLISH" ? 1 : 0

  const fmt = (dist: number, rr: number): RiskLevel | null =>
    dir !== 0 ? { price: entry + dir * dist, dist, rr } : null

  return {
    entry,
    atr,
    atrPct: (atr / entry) * 100,
    risk,
    riskPct: (risk / entry) * 100,
    bias,
    stop: dir !== 0 ? { price: entry - dir * risk, dist: risk, rr: 1 } : null,
    tp1: fmt(risk, 1),
    tp2: fmt(risk * 2, 2),
    tp3: fmt(risk * 3, 3),
  }
}
