// Shared types for the dashboard. Kept deliberately small so they
// serialize across the server/client boundary.

export interface CandleRow {
  id?: number
  symbol: string
  interval: string
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  source?: string
  fetched_at?: string
}

export interface SwingRow {
  id?: number
  symbol: string
  interval: string
  time: string
  direction: "high" | "low"
  level: number
}

export interface BosRow {
  id?: number
  symbol: string
  interval: string
  time: string
  event: "BOS" | "CHOCH"
  direction: "bullish" | "bearish"
  level: number | null
}

export interface OrderBlockRow {
  id?: number
  symbol: string
  interval: string
  time: string
  type: "bullish" | "bearish"
  top: number | null
  bottom: number | null
  ob_volume: number | null
  percentage: number | null
  active: boolean
}

export interface FvgRow {
  id?: number
  symbol: string
  interval: string
  time: string
  direction: "bullish" | "bearish"
  top: number | null
  bottom: number | null
  mitigated: boolean
}

export interface LiquidityRow {
  id?: number
  symbol: string
  interval: string
  time: string
  direction: "high" | "low"
  level: number
  swept: boolean
}

export interface WaveRow {
  id?: number
  symbol: string
  interval: string
  time: string
  direction: "up" | "down"
  price: number | null
  rsi: number | null
  exhaustion: boolean
}

export interface SignalRow {
  id?: number
  symbol: string
  interval: string
  time: string
  type: "SCAN" | "SWEEP" | "SIGNAL"
  direction: "bullish" | "bearish" | null
  message: string
  confluence: { scan?: boolean; sweep?: boolean; signal?: boolean } | null
}

export interface ScanRunRow {
  id?: number
  symbol: string
  interval: string
  status: "ok" | "error" | "skipped"
  data_rows: number
  source: string | null
  error: string | null
  started_at: string | null
  finished_at: string | null
  created_at: string
  momentum: { state: string; rsi: number; ema20_slope: string; ema_spread: number } | null
  wave_direction: string | null
  exhaustion: { exhausted: boolean; reason: string; trend?: string } | null
  latest_close: number | null
}

export interface PreviousHighLowRow {
  id?: number
  symbol: string
  interval: string
  time: string
  previous_high: number | null
  previous_low: number | null
  broken_high: boolean
  broken_low: boolean
}

export interface DashboardData {
  configured: boolean
  symbol: string
  interval: string
  candles: CandleRow[]
  swings: SwingRow[]
  bos: BosRow[]
  orderBlocks: OrderBlockRow[]
  fvgs: FvgRow[]
  liquidity: LiquidityRow[]
  waves: WaveRow[]
  signals: SignalRow[]
  previousHighLow: PreviousHighLowRow[]
  scan: ScanRunRow | null
  /** latest rows of each table, most recent first (the chart wants asc) */
  error: string | null
}

export interface IndicatorSummary {
  flow: "BULLISH" | "BEARISH" | "NEUTRAL"
  struct: "TREND UP" | "TREND DOWN" | "RANGING"
  wave: "BULL" | "BEAR" | "NEUTRAL"
  liquid: "HIGH" | "SWEPT" | "BUILDING"
  divergent: "BULL DIV" | "BEAR DIV" | "NONE"
}
