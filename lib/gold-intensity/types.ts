/**
 * Shared types for the 4-Venue Gold Volume & Trading Intensity Engine.
 */

export type SizeMode = "EXACT_PRINT" | "BAR_PROXY"
export type LbmaWindow = "AM" | "PM" | null
export type GoldRegime = "ACCUMULATION" | "MANIPULATION" | "DISTRIBUTION" | "NEUTRAL"

export interface VenueOhlc {
  open: number
  high: number
  low: number
  close: number
}

/** Raw merged 5-minute inputs before normalization & regime classification. */
export interface RawVenueBar {
  /** ISO-8601 UTC string floored to a 5-minute boundary (e.g. 2026-12-24T12:05:00.000Z). */
  bucketTs: string

  // Spot XAU/USD
  spotOpen?: number | null
  spotHigh?: number | null
  spotLow?: number | null
  spotClose?: number | null
  spotTickCount?: number | null

  // COMEX Futures (GC / GC=F)
  futuresOpen?: number | null
  futuresHigh?: number | null
  futuresLow?: number | null
  futuresClose?: number | null
  futuresContracts?: number | null
  futuresTradeCount?: number | null
  /** Optional individual tick/print sizes in troy ounces (when available). */
  futuresExactPrintSizesOz?: number[] | null

  // Gold ETF (GLD)
  gldClose?: number | null
  gldShares?: number | null
  gldTradeCount?: number | null
  /** Optional individual tick/print sizes in shares (when available). */
  gldExactPrintShares?: number[] | null
}

/** Historical baseline row retrieved from Supabase (or prior bars). */
export interface HistoricalBarBaseline {
  bucketTs: string
  futuresHigh?: number | null
  futuresLow?: number | null
  futuresClose?: number | null
  spotHigh?: number | null
  spotLow?: number | null
  spotClose?: number | null
  basisUsd?: number | null
  futuresIntensity?: number | null
  spotTickIntensity?: number | null
  gldIntensity?: number | null
  gldActive?: boolean | null
  avgSizeOz?: number | null
}

/** Computed row matching public.gold_venue_bars_5m 1:1 (snake_case for DB/API). */
export interface GoldVenueBarRow {
  bucket_ts: string

  spot_open: number | null
  spot_high: number | null
  spot_low: number | null
  spot_close: number | null

  futures_open: number | null
  futures_high: number | null
  futures_low: number | null
  futures_close: number | null

  gld_close: number | null
  basis_usd: number | null
  basis_delta: number | null

  futures_contracts: number | null
  futures_trade_count: number | null
  spot_tick_count: number | null
  gld_shares: number | null
  gld_trade_count: number | null
  size_mode: SizeMode | null
  gld_active: boolean
  lbma_window: LbmaWindow

  futures_vol_oz: number | null
  futures_intensity: number | null
  futures_rel_intensity: number | null
  spot_tick_intensity: number | null
  spot_rel_intensity: number | null
  gld_vol_oz: number | null
  gld_intensity: number | null
  gld_rel_intensity: number | null
  avg_size_oz: number | null
  regime: GoldRegime
}

export interface VenueFetchResult<T> {
  venue: "spot" | "futures" | "gld"
  ok: boolean
  provider: string
  bars: T[]
  error: string | null
  durationMs: number
}

export interface SpotVenueBar {
  bucketTs: string
  open: number
  high: number
  low: number
  close: number
  tickCount: number | null
}

export interface FuturesVenueBar {
  bucketTs: string
  open: number
  high: number
  low: number
  close: number
  contracts: number | null
  tradeCount: number | null
}

export interface GldVenueBar {
  bucketTs: string
  close: number
  shares: number | null
  tradeCount: number | null
}

export interface GoldIntensityLatestResponse {
  ok: boolean
  dtMinutes: number
  gldOzPerShare: number
  count: number
  latest: GoldVenueBarRow | null
  bars: GoldVenueBarRow[]
  error: string | null
}

export interface GoldIntensityIngestResult {
  ok: boolean
  timestamp: string
  upserted: number
  pruned: number | null
  pruneRan: boolean
  latestBucketTs: string | null
  venues: {
    spot: { ok: boolean; provider: string; count: number; error: string | null; durationMs: number }
    futures: { ok: boolean; provider: string; count: number; error: string | null; durationMs: number }
    gld: { ok: boolean; provider: string; count: number; error: string | null; durationMs: number }
  }
  warnings: string[]
  error: string | null
}
