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

/** Every service/cache row must carry the exact requested feed identity. */
export function hasCompatibleCandleSources(rows: CandleRow[], requiredSource: string): boolean {
  return rows.every((candle) => candle?.source === requiredSource)
}

export function hasCompatibleCandleIdentity(
  rows: CandleRow[],
  symbol: string,
  interval: string,
  source: string,
  requiredProvider?: string | string[],
): boolean {
  const providers = requiredProvider == null
    ? null
    : Array.isArray(requiredProvider) ? requiredProvider : [requiredProvider]
  return rows.every((candle) =>
    candle?.symbol === symbol && candle?.interval === interval && candle?.source === source &&
    (providers == null || !("provider" in candle) || (typeof candle.provider === "string" && providers.includes(candle.provider))))
}

/** Validate cached OHLCV history and admit only fully elapsed candles. */
export function validateCachedCandles(
  rows: CandleRow[],
  symbol: string,
  interval: string,
  now = Date.now(),
  requiredSource?: string,
  requiredProvider?: string | string[],
): CandleQualityReport {
  const byTime = new Map<number, CandleRow>()
  const duplicateTimes = new Set<number>()
  const nowSeconds = Math.floor(now / 1000)
  const secondsPerCandle = intervalSeconds(interval)
  const expectedProviders = requiredProvider == null
    ? (requiredSource === "futures" ? ["yfinance"] : requiredSource === "spot" ? ["twelvedata"] : [])
    : Array.isArray(requiredProvider) ? requiredProvider : [requiredProvider]
  let excludedFuture = 0
  let excludedIncomplete = 0
  let invalid = 0
  let duplicates = 0
  for (const candle of rows) {
    if (!candle) {
      invalid += 1
      continue
    }
    // Service and database rows must carry exact identity. The authorized
    // Python cache endpoint accepts legacy omitted row identity and adds the
    // verified GC=F/futures identity before serialization; never relabel a
    // different market, timeframe, or explicitly labeled provider here.
    // Provider is optional on legacy/cache rows, but never overridable.
    if (candle.symbol !== symbol || candle.interval !== interval ||
        (requiredSource != null && candle.source !== requiredSource) ||
        (expectedProviders.length > 0 && "provider" in candle &&
          (typeof candle.provider !== "string" || !expectedProviders.includes(candle.provider)))) {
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
    if (byTime.has(time)) {
      duplicates += 1
      duplicateTimes.add(time)
      continue
    }
    byTime.set(time, {
      symbol,
      interval,
      time: new Date(time * 1000).toISOString(),
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: Number.isFinite(candle.volume) && candle.volume >= 0 ? candle.volume : 0,
      ...(candle.source != null ? { source: candle.source } : {}),
      ...(typeof candle.provider === "string" ? { provider: candle.provider } : {}),
      ...(typeof candle.fetched_at === "string" ? { fetched_at: candle.fetched_at } : {}),
    })
  }
  return {
    candles: [...byTime.entries()]
      .filter(([time]) => !duplicateTimes.has(time))
      .map(([, candle]) => candle)
      .sort((a, b) => candleSeconds(a.time) - candleSeconds(b.time)),
    excludedFuture,
    excludedIncomplete,
    invalid,
    duplicates,
    validatedAt: new Date(now).toISOString(),
  }
}
