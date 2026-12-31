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
  provider?: string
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
  origin_time?: string | null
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
  origin_time?: string | null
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
  event_id?: string | null
  event_time?: string | null
  /** Explicit directional agreement; presence flags alone are not agreement. */
  agreement?: boolean | null
}

export interface StrategySpec {
  id: string
  account: number
  name: string
  description: string
  min_confluence: number
  momentum: boolean
  ema: boolean
  rsi: boolean
  pullback: boolean
}

export interface StrategySetup {
  strategy_id: string
  strategy_name: string
  account: number
  valid: boolean
  reason: string
  direction: "bullish" | "bearish" | null
  signal_time: string | null
  setup_key: string
  signal_fingerprint: string
  confluence: { scan?: boolean; sweep?: boolean; signal?: boolean }
  confluence_score: number
  momentum: string
  rsi: number | null
  ema20: number | null
  ema50: number | null
  atr: number | null
  entry_reference: number | null
  stop_atrs: number
  target_r: number
  rules?: StrategySpec
  confluence_ages?: Record<string, number>
  stale_flags?: string[]
  /** Freshness bound (bars) the setup was judged against for its timeframe. */
  fresh_bars?: number
  /** Exit mode stamped by the engine: "fixed" (legacy +2R) or "scale_out". */
  exit_mode?: "fixed" | "scale_out"
}

/** Optional hindsight fields persisted inside backtest JSON or journal rows. */
export interface BestExitFields {
  best_exit_time?: string | null
  best_exit_price?: number | null
  best_pnl?: number | null
  best_r?: number | null
  best_exit_after_entry_ms?: number | null
  best_exit_never_in_profit?: boolean | null
}

/** Optional worst-excursion fields; mirror of BestExitFields for every closed trade. */
export interface WorstExitFields {
  worst_exit_time?: string | null
  worst_exit_price?: number | null
  worst_pnl?: number | null
  worst_r?: number | null
  worst_exit_after_entry_ms?: number | null
  worst_exit_never_in_loss?: boolean | null
}

/** One partial fill of a scale-out trade (50% @ +1R, 25% @ +2R, 25% runner @ +3R). */
export interface BacktestLeg {
  leg: number
  fraction: number
  quantity: number
  target_price: number | null
  exit_time: string | null
  exit_price: number
  exit_reason: string
  pnl: number
  pnl_r: number
}

/** One stop tightening after a scale-out leg fill. */
export interface StopAdjustment {
  time: string | null
  from_price: number
  to_price: number
  reason: string
}

/**
 * Scale-out execution state shared by backtest trades and paper journal rows.
 * Absent on fixed-mode rows (which carry empty legs/adjustments arrays).
 */
export interface ScaleOutFields {
  exit_mode?: "fixed" | "scale_out"
  initial_stop_price?: number | null
  current_stop_price?: number | null
  leg1_target_price?: number | null
  leg2_target_price?: number | null
  leg3_target_price?: number | null
  legs?: BacktestLeg[]
  stop_adjustments?: StopAdjustment[]
  realized_pnl?: number | null
  realized_r?: number | null
}

export interface BacktestTrade extends BestExitFields, WorstExitFields, ScaleOutFields {
  strategy_id: string
  strategy_name: string
  setup_key: string
  signal_fingerprint: string
  signal_time: string | null
  direction: "bullish" | "bearish"
  status: "open" | "closed"
  confluence: { scan?: boolean; sweep?: boolean; signal?: boolean }
  confluence_score: number
  momentum: string
  rsi: number | null
  atr: number
  stop_atrs: number
  target_r: number
  entry_time: string | null
  entry_price: number
  stop_price: number
  target_price: number
  quantity: number
  equity_before: number
  risk_amount: number
  last_evaluated_time: string | null
  mark_price: number | null
  unrealized_pnl: number
  unrealized_r: number
  exit_time: string | null
  exit_price: number | null
  exit_reason: string | null
  pnl: number | null
  pnl_r: number | null
}

export interface BacktestSummary {
  starting_equity: number
  realized_equity: number
  final_equity: number
  net_pnl: number
  return_pct: number
  open_unrealized_pnl: number
  total_pnl: number
  total_return_pct: number
  closed_trades: number
  open_trades: number
  wins: number
  losses: number
  breakeven: number
  unactivated_setups?: number
  win_rate: number
  gross_profit: number
  gross_loss: number
  profit_factor: number | null
  expectancy_r: number
  max_drawdown_pct: number
  drawdown_basis?: string
  rank_eligible: boolean
}

export interface StrategyBacktestRow {
  id?: number
  run_id?: string
  symbol: string
  interval: string
  source?: string
  provider?: string
  strategy_id: string
  strategy_name: string
  account?: number
  rules: StrategySpec
  summary: BacktestSummary
  trades: BacktestTrade[]
  assumptions: Record<string, unknown>
  run_at: string
  candle_count: number
  first_candle: string | null
  last_candle: string | null
  evaluated_prefixes?: number
  analysis_errors?: number
  excluded_future_candles?: number
  excluded_incomplete_candles?: number
  error?: string | null
}

export interface PaperPositionRow extends BestExitFields, WorstExitFields, ScaleOutFields {
  id?: number
  symbol: string
  interval: string
  source?: string
  strategy_id: string
  strategy_name: string
  setup_key: string
  signal_fingerprint: string
  signal_time: string
  direction: "bullish" | "bearish"
  status: "pending" | "open" | "closed" | "expired"
  confluence: { scan?: boolean; sweep?: boolean; signal?: boolean }
  rules: StrategySpec | Record<string, unknown>
  atr: number
  stop_atrs: number
  target_r: number
  entry_time: string | null
  entry_price: number | null
  stop_price: number | null
  target_price: number | null
  quantity: number | null
  equity_before: number | null
  risk_amount: number | null
  last_evaluated_time: string | null
  mark_price: number | null
  exit_time: string | null
  exit_price: number | null
  exit_reason: string | null
  pnl: number | null
  pnl_r: number | null
  created_at?: string
  updated_at?: string
}

/**
 * One row of `public.broker_executions`: the cTrader demo execution mirror
 * of a paper position (see lib/brokerExec.ts). Service-role only in the
 * database (RLS on, no anon policy); broker ids are bigint and may arrive
 * as numbers via PostgREST.
 */
export interface BrokerExecutionRow {
  id?: number
  paper_position_id: number
  mode: "dry_run" | "live"
  status: "pending" | "open" | "closed" | "error" | "skipped"
  side: string | null
  broker_order_id: number | null
  broker_position_id: number | null
  symbol_id: number | null
  /** Initial volume in broker protocol cents (0.01 unit; oz × 100). */
  volume_cents: number | null
  closed_volume_cents: number
  entry_price: number | null
  stop_loss: number | null
  take_profit: number | null
  legs_closed: number
  last_stop_sent: number | null
  intended_payload: unknown
  last_event: unknown
  error: string | null
  /** Order-send attempts; >= MAX_EXEC_ATTEMPTS fails the position permanently. */
  attempts: number
  /** Owns the row for one in-flight pass (atomic claim token). */
  claim_token: string | null
  created_at?: string
  updated_at?: string
}

export interface PaperAccountRow {
  symbol: string
  interval: string
  source?: string
  strategy_id: string
  realized_equity: number
  closed_trades: number
  updated_at: string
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
  strategy_setups: StrategySetup[] | null
  data_quality?: Record<string, unknown> | null
  operation_run_id?: string | null
}

/** Latest scheduled scan for one interval, for the Strategy Lab status bar. */
export interface SpotLabScan {
  interval: string
  status: string
  startedAt: string | null
  finishedAt: string | null
  /** Finish time of the scan before this one (cadence estimate input). */
  previousFinishedAt: string | null
  /** Last scheduler check (claimed scan or skipped ping) — the 15-minute cadence heartbeat. */
  lastPingAt?: string | null
  error: string | null
  setups: StrategySetup[]
}

/**
 * Everything the spot-only Strategy Lab renders: status (price placeholders
 * are filled by the page from the live quote feed), forward-test journal,
 * latest setups with rejection reasons, and the latest saved backtest run
 * per interval. All XAU/USD spot; GC=F data is never selected here.
 */
export interface SpotLabData {
  price: number | null
  priceProvider: string | null
  priceAt: string | null
  lastCandleAt: string | null
  lastCandleClose: number | null
  lastM1At: string | null
  scans: SpotLabScan[]
  /** Recent claimed scans per interval (newest first) for the Forward Testing scan monitor. */
  scanHistory?: Record<"1h" | "4h", SpotLabScan[]>
  gapWarning: { at: string | null; detail: string } | null
  warnings: string[]
  positions: PaperPositionRow[]
  accounts: PaperAccountRow[]
  backtestRuns: { "1h": StrategyBacktestRow[]; "4h": StrategyBacktestRow[] }
  candleRanges: Record<"1h" | "4h", { count: number; first: string | null; last: string | null }>
  error: string | null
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
  backtests: StrategyBacktestRow[]
  paperPositions: PaperPositionRow[]
  paperAccounts: PaperAccountRow[]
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
