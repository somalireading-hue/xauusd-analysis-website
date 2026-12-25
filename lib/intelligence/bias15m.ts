/**
 * 15-minute directional bias engine.
 *
 * Determines the prevailing XAUUSD direction from COMPLETED M15 candles:
 * swing structure (HH/HL vs LH/LL), break of structure / change of
 * character, displacement candles, range expansion/contraction, ATR
 * volatility context, previous session/day levels, and liquidity areas.
 *
 * Output contract:
 *  - Direction: bullish | bearish | neutral | conflicted | insufficient.
 *  - Score: 0–100 MODEL confluence score — explicitly NOT a proven
 *    probability.
 *  - Insufficient or stale candles suppress the bias entirely (no forced
 *    bullish/bearish call). Confirmed history is never repainted: the engine
 *    is a pure function of the bars it is given.
 */

import { wilderAtrSeries, type OhlcBar } from "../indicators"
import { nyDateKey, prevNyDateKey } from "./nyTime"
import type { Bias15mResult, DataQualityState } from "./types"

export interface Bias15mOptions {
  /** Fractal swing lookback on each side. Default 3. */
  swingLookback?: number
  /** ATR period. Default 14. */
  atrPeriod?: number
  /** Minimum completed M15 bars required. Default 30. */
  minBars?: number
  /** Displacement body threshold as a multiple of ATR. Default 1.2. */
  displacementAtr?: number
  /** Equal-high/low tolerance as a multiple of ATR. Default 0.15. */
  liquidityToleranceAtr?: number
  /** Data-quality state from the freshness classifier (gates the bias). */
  dataQuality?: DataQualityState
}

export interface SwingPoint {
  index: number
  time: number
  price: number
  kind: "high" | "low"
}

const DEFAULTS = {
  swingLookback: 3,
  atrPeriod: 14,
  minBars: 30,
  displacementAtr: 1.2,
  liquidityToleranceAtr: 0.15,
}

/** Fractal swing highs/lows over the bar series. */
export function findSwings(bars: OhlcBar[], lookback: number): SwingPoint[] {
  const swings: SwingPoint[] = []
  const n = bars.length
  for (let i = lookback; i < n - lookback; i++) {
    let isHigh = true
    let isLow = true
    for (let j = i - lookback; j <= i + lookback; j++) {
      if (j === i) continue
      if (bars[j].high > bars[i].high) isHigh = false
      if (bars[j].low < bars[i].low) isLow = false
    }
    if (isHigh) swings.push({ index: i, time: bars[i].time, price: bars[i].high, kind: "high" })
    if (isLow) swings.push({ index: i, time: bars[i].time, price: bars[i].low, kind: "low" })
  }
  return swings
}

interface DayLevels {
  high: number | null
  low: number | null
}

function levelsForDate(bars: OhlcBar[], dateKey: string, keyFn: (ms: number) => string): DayLevels {
  let high: number | null = null
  let low: number | null = null
  for (const b of bars) {
    if (keyFn(b.time * 1000) !== dateKey) continue
    high = high == null ? b.high : Math.max(high, b.high)
    low = low == null ? b.low : Math.min(low, b.low)
  }
  return { high, low }
}

function utcDateKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10)
}

function prevUtcDateKey(dateKey: string): string {
  const [y, m, d] = dateKey.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d) - 86_400_000).toISOString().slice(0, 10)
}

function insufficient(reason: string, dataQuality: DataQualityState): Bias15mResult {
  return {
    direction: "insufficient",
    score: null,
    asOf: null,
    source: "ctrader",
    dataQuality,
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

/**
 * Compute the 15-minute directional bias from completed M15 candles.
 * `bars` must be completed candles only (see resample.ts) — the engine
 * trusts its input and never peeks at forming candles.
 */
export function computeBias15m(bars: OhlcBar[], options: Bias15mOptions = {}): Bias15mResult {
  const swingLookback = options.swingLookback ?? DEFAULTS.swingLookback
  const atrPeriod = options.atrPeriod ?? DEFAULTS.atrPeriod
  const minBars = options.minBars ?? DEFAULTS.minBars
  const displacementAtr = options.displacementAtr ?? DEFAULTS.displacementAtr
  const liquidityToleranceAtr = options.liquidityToleranceAtr ?? DEFAULTS.liquidityToleranceAtr
  const dataQuality: DataQualityState = options.dataQuality ?? "healthy"

  if (bars.length < minBars) {
    return insufficient(
      `Insufficient completed M15 candles (${bars.length} < ${minBars}); no bias generated.`,
      "insufficient-history",
    )
  }
  if (dataQuality === "stale" || dataQuality === "market-closed") {
    return insufficient(
      `Data quality is "${dataQuality}"; directional bias suppressed.`,
      dataQuality,
    )
  }
  if (dataQuality === "authentication-failed" || dataQuality === "provider-error") {
    return insufficient(`Feed error (${dataQuality}); directional bias suppressed.`, dataQuality)
  }

  const atrSeries = wilderAtrSeries(bars, atrPeriod)
  const lastIndex = bars.length - 1
  const atr = atrSeries[lastIndex]
  const last = bars[lastIndex]
  const atrValid = Number.isFinite(atr) && atr > 0

  const swings = findSwings(bars, swingLookback)
  const highs = swings.filter((s) => s.kind === "high")
  const lows = swings.filter((s) => s.kind === "low")

  const reasons: string[] = []
  const conflictingEvidence: string[] = []
  let bullScore = 0
  let bearScore = 0

  // --- Structure: last two swing highs / lows ---------------------------
  let structure: "bullish" | "bearish" | "mixed" | "unknown" = "unknown"
  if (highs.length >= 2 && lows.length >= 2) {
    const h1 = highs[highs.length - 2].price
    const h2 = highs[highs.length - 1].price
    const l1 = lows[lows.length - 2].price
    const l2 = lows[lows.length - 1].price
    const hh = h2 > h1
    const lh = h2 < h1
    const hl = l2 > l1
    const ll = l2 < l1
    if (hh && hl) {
      structure = "bullish"
      bullScore += 30
      reasons.push(`Higher highs (${h1.toFixed(2)} → ${h2.toFixed(2)}) and higher lows (${l1.toFixed(2)} → ${l2.toFixed(2)}).`)
    } else if (lh && ll) {
      structure = "bearish"
      bearScore += 30
      reasons.push(`Lower highs (${h1.toFixed(2)} → ${h2.toFixed(2)}) and lower lows (${l1.toFixed(2)} → ${l2.toFixed(2)}).`)
    } else {
      structure = "mixed"
      conflictingEvidence.push("Swing structure is mixed (no clean HH/HL or LH/LL sequence).")
    }
  } else {
    conflictingEvidence.push("Not enough swing points to establish structure.")
  }

  // --- Break of structure / change of character -------------------------
  const lastSwingHigh = highs.length ? highs[highs.length - 1] : null
  const lastSwingLow = lows.length ? lows[lows.length - 1] : null
  let bos: "bullish" | "bearish" | null = null
  if (lastSwingHigh && last.close > lastSwingHigh.price) {
    bos = "bullish"
    bullScore += 25
    reasons.push(`Close above last swing high ${lastSwingHigh.price.toFixed(2)} (bullish break of structure).`)
  } else if (lastSwingLow && last.close < lastSwingLow.price) {
    bos = "bearish"
    bearScore += 25
    reasons.push(`Close below last swing low ${lastSwingLow.price.toFixed(2)} (bearish break of structure).`)
  }
  if (bos && structure !== "unknown" && structure !== bos) {
    conflictingEvidence.push(
      `Break of structure (${bos}) conflicts with prior ${structure} structure — possible change of character.`,
    )
  }

  // --- Displacement -------------------------------------------------------
  if (atrValid) {
    const body = Math.abs(last.close - last.open)
    const range = last.high - last.low
    if (body >= displacementAtr * atr && range >= 1.5 * atr) {
      if (last.close > last.open) {
        bullScore += 20
        reasons.push(`Bullish displacement: body ${body.toFixed(2)} ≥ ${displacementAtr}×ATR with range expansion.`)
      } else if (last.close < last.open) {
        bearScore += 20
        reasons.push(`Bearish displacement: body ${body.toFixed(2)} ≥ ${displacementAtr}×ATR with range expansion.`)
      }
    } else if (range < 0.5 * atr) {
      conflictingEvidence.push("Range contraction on the last candle (no displacement).")
    }
  }

  // --- Liquidity areas (equal highs/lows) --------------------------------
  if (atrValid && highs.length >= 2) {
    const tol = liquidityToleranceAtr * atr
    const recent = highs[highs.length - 1].price
    const prior = highs[highs.length - 2].price
    if (Math.abs(recent - prior) <= tol) {
      reasons.push(`Equal highs near ${recent.toFixed(2)} — overhead liquidity pool.`)
    }
  }
  if (atrValid && lows.length >= 2) {
    const tol = liquidityToleranceAtr * atr
    const recent = lows[lows.length - 1].price
    const prior = lows[lows.length - 2].price
    if (Math.abs(recent - prior) <= tol) {
      reasons.push(`Equal lows near ${recent.toFixed(2)} — downside liquidity pool.`)
    }
  }

  // --- Previous session / day levels --------------------------------------
  const lastMs = last.time * 1000
  const todayNy = nyDateKey(lastMs)
  const prevNy = prevNyDateKey(todayNy)
  const prevSession = levelsForDate(bars, prevNy, nyDateKey)
  const todayUtc = utcDateKey(lastMs)
  const prevUtc = prevUtcDateKey(todayUtc)
  const prevDay = levelsForDate(bars, prevUtc, utcDateKey)

  // --- Direction + confluence score ---------------------------------------
  const total = bullScore + bearScore
  let direction: Bias15mResult["direction"]
  let score: number | null
  if (total === 0) {
    direction = "neutral"
    score = 50
    conflictingEvidence.push("No directional evidence on the last completed M15 candle.")
  } else if (bullScore > 0 && bearScore > 0 && Math.abs(bullScore - bearScore) < 15) {
    direction = "conflicted"
    score = 50
  } else if (bullScore > bearScore) {
    direction = bullScore >= 45 ? "bullish" : "neutral"
    score = Math.round((bullScore / 100) * 100)
  } else {
    direction = bearScore >= 45 ? "bearish" : "neutral"
    score = Math.round((bearScore / 100) * 100)
  }

  const invalidation: string[] = []
  if (direction === "bullish" && lastSwingLow) {
    invalidation.push(`A completed M15 close below the last swing low ${lastSwingLow.price.toFixed(2)} invalidates the bullish bias.`)
  } else if (direction === "bearish" && lastSwingHigh) {
    invalidation.push(`A completed M15 close above the last swing high ${lastSwingHigh.price.toFixed(2)} invalidates the bearish bias.`)
  } else if (direction === "neutral" || direction === "conflicted") {
    invalidation.push("No directional bias to invalidate; wait for a clean structure break.")
  }

  return {
    direction,
    score,
    asOf: last.time,
    source: "ctrader",
    dataQuality,
    reasons,
    conflictingEvidence,
    invalidation,
    prevSessionHigh: prevSession.high,
    prevSessionLow: prevSession.low,
    prevDayHigh: prevDay.high,
    prevDayLow: prevDay.low,
    atr: atrValid ? atr : null,
  }
}
