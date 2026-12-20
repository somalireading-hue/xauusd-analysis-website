import { validateCachedCandles, type CandleQualityReport } from "./candle-quality"
import type { CandleRow } from "./types"

export const FUTURES_SOURCE = "futures"
export const SPOT_SOURCE = "spot"

export interface MarketCandleRead {
  candles: CandleRow[]
  quality: CandleQualityReport | null
  error: string | null
}

/** @deprecated Use MarketCandleRead for new callers. */
export type FuturesCandleRead = MarketCandleRead

/**
 * The single Supabase candle-read boundary for dashboard and backtest consumers.
 * Filter in Postgres and validate again so a broken/mocked client cannot mix feeds.
 */
export async function readMarketCandles(
  supabase: any,
  symbol: string,
  interval: string,
  source: string,
  now = Date.now(),
  limit = 500,
): Promise<MarketCandleRead> {
  try {
    const { data, error } = await supabase
      .from("candles")
      .select("symbol, interval, time, open, high, low, close, volume, source, fetched_at")
      .eq("symbol", symbol)
      .eq("interval", interval)
      .eq("source", source)
      .order("time", { ascending: false })
      .limit(limit)
    if (error) return { candles: [], quality: null, error: error.message }
    const rows = (data as CandleRow[]) ?? []
    const quality = validateCachedCandles(
      rows,
      symbol,
      interval,
      now,
      source,
    )
    return { candles: quality.candles, quality, error: null }
  } catch (cause) {
    return {
      candles: [],
      quality: null,
      error: cause instanceof Error ? cause.message : String(cause),
    }
  }
}

export async function readFuturesCandles(
  supabase: any,
  symbol: string,
  interval: string,
  now = Date.now(),
  limit = 500,
): Promise<MarketCandleRead> {
  return readMarketCandles(supabase, symbol, interval, FUTURES_SOURCE, now, limit)
}

export async function readSpotCandles(
  supabase: any,
  symbol: string,
  interval: string,
  now = Date.now(),
  limit = 500,
): Promise<MarketCandleRead> {
  return readMarketCandles(supabase, symbol, interval, SPOT_SOURCE, now, limit)
}
