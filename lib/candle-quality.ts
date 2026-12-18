import type { CandleRow } from "./types"
import { candleSeconds, intervalSeconds } from "./strategies"

export interface CandleQualityReport {
  candles: CandleRow[]
  excludedFuture: number
  excludedIncomplete: number
  invalid: number
  duplicates: number
  validatedAt: string
}

/** Validate cached OHLCV history and admit only fully elapsed candles. */
export function validateCachedCandles(
  rows: CandleRow[],
  symbol: string,
  interval: string,
  now = Date.now(),
): CandleQualityReport {
  const byTime = new Map<number, CandleRow>()
  const nowSeconds = Math.floor(now / 1000)
  const secondsPerCandle = intervalSeconds(interval)
  let excludedFuture = 0
  let excludedIncomplete = 0
  let invalid = 0
  let duplicates = 0
  for (const candle of rows) {
    if (!candle) {
      invalid += 1
      continue
    }
    // Service payload candles intentionally omit symbol/interval, while
    // Supabase rows include them. Never relabel a explicitly different market
    // or timeframe as the requested one.
    if ((candle.symbol != null && candle.symbol !== symbol) ||
        (candle.interval != null && candle.interval !== interval)) {
      invalid += 1
      continue
    }
    const time = candleSeconds(candle.time)
    if (time <= 0) {
      invalid += 1
      continue
    }
    if (time > nowSeconds) {
      excludedFuture += 1
      continue
    }
    if (secondsPerCandle <= 0 || time + secondsPerCandle > nowSeconds) {
      excludedIncomplete += 1
      continue
    }
    const prices = [candle.open, candle.high, candle.low, candle.close]
    const validPrices = prices.every((price) => Number.isFinite(price) && price > 0) &&
      candle.high >= candle.low &&
      candle.high >= candle.open && candle.high >= candle.close &&
      candle.low <= candle.open && candle.low <= candle.close
    if (!validPrices) {
      invalid += 1
      continue
    }
    if (byTime.has(time)) duplicates += 1
    byTime.set(time, {
      symbol,
      interval,
      time: new Date(time * 1000).toISOString(),
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: Number.isFinite(candle.volume) && candle.volume >= 0 ? candle.volume : 0,
    })
  }
  return {
    candles: [...byTime.values()].sort((a, b) => candleSeconds(a.time) - candleSeconds(b.time)),
    excludedFuture,
    excludedIncomplete,
    invalid,
    duplicates,
    validatedAt: new Date(now).toISOString(),
  }
}
