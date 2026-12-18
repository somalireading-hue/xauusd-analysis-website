// Indicator summary derivations — the HMS floating table.
// Pure functions over the cached Supabase rows; no network.

import type { DashboardData, IndicatorSummary } from "./types"

export function wilderRsiSeries(closes: number[], period = 14): number[] {
  if (closes.length < period + 1) return closes.map(() => 50)
  const deltas: number[] = []
  for (let i = 1; i < closes.length; i++) deltas.push(closes[i] - closes[i - 1])
  const rsi: number[] = new Array(closes.length).fill(50)
  let avgGain = 0
  let avgLoss = 0
  for (let i = 0; i < deltas.length; i++) {
    const d = deltas[i]
    const g = Math.max(d, 0)
    const l = Math.max(-d, 0)
    if (i < period) {
      avgGain += g
      avgLoss += l
      if (i === period - 1) {
        avgGain /= period
        avgLoss /= period
        rsi[i + 1] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)
      }
      continue
    }
    avgGain = (avgGain * (period - 1) + g) / period
    avgLoss = (avgLoss * (period - 1) + l) / period
    rsi[i + 1] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss)
  }
  return rsi
}

export function summarize(data: DashboardData): IndicatorSummary {
  const candles = data.candles
  const closes = candles.map((c) => c.close)

  // RSI (Wilder) — computed from cached candles (matches the service math)
  const rsiSeries = closes.length ? wilderRsiSeries(closes, 14) : [50]
  const lastRsi = rsiSeries[rsiSeries.length - 1] ?? 50
  const prevRsi = rsiSeries[Math.max(0, rsiSeries.length - 11)] ?? 50

  const priceChange = closes.length >= 11 ? closes[closes.length - 1] - closes[closes.length - 11] : 0
  const rsiChange = lastRsi - prevRsi
  const priceTrendUp = priceChange > 0
  const divergent: IndicatorSummary["divergent"] =
    priceTrendUp && rsiChange <= 0.5
      ? "BEAR DIV" // price extended while momentum faded
      : !priceTrendUp && rsiChange >= -0.5
        ? "BULL DIV" // price fell while momentum improved
        : "NEUTRAL"

  // Flow: net directional move over the last 10 bars vs. average candle body
  const last10 = candles.slice(-10)
  const avgBody =
    last10.length > 0
      ? last10.reduce((s, c) => s + Math.abs(c.close - c.open), 0) / last10.length
      : 1
  const netMove =
    last10.length >= 2 ? last10[last10.length - 1].close - last10[0].open : 0
  const flow: IndicatorSummary["flow"] =
    netMove > Math.max(0.4 * avgBody, 0.1)
      ? "BULLISH"
      : netMove < -Math.max(0.4 * avgBody, 0.1)
        ? "BEARISH"
        : "NEUTRAL"

  // Struct: the most recent BOS/CHOCH direction, else swing-pattern context
  let struct: IndicatorSummary["struct"] = "RANGING"
  if (data.bos.length) {
    struct = data.bos[0].direction === "bullish" ? "TREND UP" : "TREND DOWN"
  } else if (data.swings.length >= 3) {
    const last = data.swings[0]
    const prev = data.swings[1]
    if (last.direction === "high" && prev.direction === "low") struct = "TREND UP"
    else if (last.direction === "low" && prev.direction === "high") struct = "TREND DOWN"
  }

  // Wave: latest scan run's wave direction, else from swings
  let wave: IndicatorSummary["wave"] = "NEUTRAL"
  if (data.scan?.wave_direction) {
    const wd = data.scan.wave_direction.toUpperCase()
    if (wd === "BULL") wave = "BULL"
    else if (wd === "BEAR") wave = "BEAR"
  } else if (data.swings.length >= 2) {
    const last = data.swings[0]
    const prev = data.swings[1]
    if (last.direction === "high" && prev.direction === "low" && last.level > prev.level) wave = "BULL"
    else if (last.direction === "low" && prev.direction === "high" && last.level < prev.level) wave = "BEAR"
  }

  // Liquid: recent liquidity-zone count + how many were swept
  const liquidRate = Math.min(data.liquidity.length, 8)
  const swept = data.liquidity.filter((l) => l.swept).length
  let liquid: IndicatorSummary["liquid"] = "LOW"
  if (liquidRate >= 5 || swept >= 2) liquid = "HIGH"
  else if (liquidRate >= 3 || swept >= 1) liquid = "MODERATE"

  return { flow, struct, wave, liquid, divergent }
}

export function rsiOfLast(data: DashboardData): number {
  const closes = data.candles.map((c) => c.close)
  if (!closes.length) return 50
  return wilderRsiSeries(closes, 14).slice(-1)[0] ?? 50
}
