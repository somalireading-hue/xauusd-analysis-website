import { validateCachedCandles, type CandleQualityReport } from "./candle-quality"
import type { CandleRow } from "./types"

export const FUTURES_SOURCE = "futures"

export interface FuturesCandleRead {
  candles: CandleRow[]
  quality: CandleQualityReport | null
  error: string | null
}

/**
 * The single Supabase candle-read boundary for dashboard and backtest consumers.
 * Filter in Postgres and validate again so a broken/mocked client cannot mix feeds.
 */
export async function readFuturesCandles(
  supabase: any,
  symbol: string,
  interval: string,
  now = Date.now(),
  limit = 500,
): Promise<FuturesCandleRead> {
  try {
    const { data, error } = await supabase
      .from("candles")
      .select("symbol, interval, time, open, high, low, close, volume, source")
      .eq("symbol", symbol)
      .eq("interval", interval)
      .eq("source", FUTURES_SOURCE)
      .order("time", { ascending: false })
      .limit(limit)
    if (error) return { candles: [], quality: null, error: error.message }
    const quality = validateCachedCandles(
      (data as CandleRow[]) ?? [],
      symbol,
      interval,
      now,
      FUTURES_SOURCE,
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
