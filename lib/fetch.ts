import { getAnonClient } from "./supabase"
import { readFuturesCandles, readSpotCandles } from "./candle-store"
import { readCtraderSpotCandles } from "./ctraderSpot"
import { analyzeBestExit, analyzeWorstExit, type ReplayBar } from "./replayModel"
import { STRATEGIES } from "./strategies"
import { MARKET_SOURCE, MARKET_SYMBOL } from "./market"
import type {
  DashboardData,
  ScanRunRow,
  CandleRow,
  SwingRow,
  BosRow,
  OrderBlockRow,
  FvgRow,
  LiquidityRow,
  WaveRow,
  SignalRow,
  PreviousHighLowRow,
  StrategyBacktestRow,
  PaperPositionRow,
  PaperAccountRow,
  BestExitFields,
  WorstExitFields,
  BacktestTrade,
  SpotLabData,
  SpotLabScan,
} from "./types"

export const FUTURES_SYMBOL = "GC=F"
export const FUTURES_SOURCE = "futures"
export type DashboardMarket = "spot" | "futures"

/** Time of the cached snapshot, used instead of a later render's wall clock. */
export function dashboardSnapshotMs(
  data: Pick<DashboardData, "candles" | "scan">,
  fallback = Date.now(),
): number {
  const times = data.candles
    .map((candle) => Date.parse(candle.fetched_at ?? ""))
    .filter((value) => Number.isFinite(value) && value > 0)
  if (data.scan?.status === "ok" && data.scan.data_rows > 0) {
    const parsed = Date.parse(data.scan.finished_at ?? data.scan.created_at ?? "")
    if (Number.isFinite(parsed) && parsed > 0) times.push(parsed)
  }
  if (!times.length) return fallback
  // A bad future fetched_at must not move the engine's asOf into the future.
  return Math.min(Math.max(...times), fallback)
}

function emptyData(interval: string, market: DashboardMarket | string): DashboardData {
  const symbol = market === "spot" ? MARKET_SYMBOL : market === "futures" ? FUTURES_SYMBOL : String(market)
  return {
    configured: false,
    symbol,
    interval,
    candles: [],
    swings: [],
    bos: [],
    orderBlocks: [],
    fvgs: [],
    liquidity: [],
    waves: [],
    signals: [],
    previousHighLow: [],
    scan: null,
    backtests: [],
    paperPositions: [],
    paperAccounts: [],
    error: null,
  }
}

function invalidDashboardMarket(interval: string, market: unknown): DashboardData {
  return {
    ...emptyData(interval, String(market)),
    error: `unsupported dashboard market ${String(market)}; expected futures or spot`,
  }
}

function identityRowsError(
  rows: any[],
  table: string,
  symbol: string,
  interval: string,
  source?: string,
): string | null {
  const marketMismatch = rows.some((row) => row?.symbol !== symbol || row?.interval !== interval ||
    (source != null && row?.source !== source))
  if (marketMismatch) return `${table} returned missing or mismatched market identity`
  const allowedProviders = source === "futures" ? ["yfinance"] : source === "spot" ? ["twelvedata", "ctrader"] : null
  const providerMismatch = rows.some((row) => allowedProviders &&
    Object.prototype.hasOwnProperty.call(row, "provider") && !allowedProviders.includes(row.provider))
  return providerMismatch ? `${table} returned missing or mismatched provider identity` : null
}

function identityResult(
  result: any,
  table: string,
  symbol: string,
  interval: string,
  source?: string,
): any {
  if (result?.error) return result
  if (!result || typeof result !== "object") {
    return { data: [], error: { message: `${table} returned no valid result` } }
  }
  if (result.data != null && !Array.isArray(result.data)) {
    return { ...result, data: [], error: { message: `${table} returned a non-array result` } }
  }
  const rows = (result.data as any[] | null) ?? []
  const error = identityRowsError(rows, table, symbol, interval, source)
  return error ? { ...result, data: [], error: { message: error } } : result
}

async function query<T>(
  supabase: any,
  table: string,
  symbol: string,
  interval: string,
  limit: number,
  select: string,
  source?: string,
): Promise<{ rows: T[]; error: string | null }> {
  let request = supabase
    .from(table)
    .select(select)
    .eq("symbol", symbol)
    .eq("interval", interval)
  if (source) request = request.eq("source", source)
  const { data, error } = await request
    .order("time", { ascending: false })
    .limit(limit)
  if (error) return { rows: [], error: error.message }
  if (data != null && !Array.isArray(data)) return { rows: [], error: `${table} returned a non-array result` }
  const rows = (data as T[]) ?? []
  const identityError = identityRowsError(rows, table, symbol, interval, source)
  if (identityError) return { rows: [], error: identityError }
  return { rows, error: null }
}

function latestRunRequest(supabase: any, symbol: string, interval: string, source?: string) {
  let request = supabase
    .from("scan_runs")
    .select("*")
    .eq("symbol", symbol)
    .eq("interval", interval)
  if (source) request = request.eq("source", source)
  // Scheduler pings (status "skipped") are cadence heartbeats, never the latest run.
  request = request.neq("status", "skipped")
  return request
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .then(
      (result: any) => identityResult(result, "scan_runs", symbol, interval, source),
      (error: any) => ({ data: null, error: { message: String(error) } }),
    )
}

export function selectLatestBacktestRun(rows: StrategyBacktestRow[]): {
  rows: StrategyBacktestRow[]
  error: string | null
} {
  if (!rows.length) return { rows: [], error: null }
  const ordered = [...rows].sort((a, b) =>
    String(b.run_at).localeCompare(String(a.run_at)) || Number(b.id ?? 0) - Number(a.id ?? 0),
  )
  const latest = ordered[0]
  if (!latest.run_id) return { rows: [], error: "Latest backtest has no run identity; refusing to mix runs" }
  const runRows = ordered.filter((row) => row.run_id === latest.run_id && row.run_at === latest.run_at)
  const expected = new Set(STRATEGIES.map((strategy) => strategy.id))
  const ids = runRows.map((row) => row.strategy_id)
  if (runRows.length !== expected.size || new Set(ids).size !== expected.size || [...expected].some((id) => !ids.includes(id))) {
    return { rows: [], error: "Latest backtest run is not a complete nine-account set; no mixed-run ranking is shown" }
  }
  const first = runRows[0]
  if (runRows.some((row) =>
    row.candle_count !== first.candle_count || row.first_candle !== first.first_candle || row.last_candle !== first.last_candle
  )) return { rows: [], error: "Latest backtest accounts disagree on their candle window" }
  return {
    rows: runRows.sort((a, b) => (a.account ?? 0) - (b.account ?? 0)),
    error: null,
  }
}

async function getSpotDashboardData(supabase: any, interval: string): Promise<DashboardData> {
  // PRIMARY spot candles: cTrader database history (stored H1 + complete-M1
  // tail, UTC-aggregated for 4H). The legacy Twelve Data scan cache is only a
  // fallback when cTrader history is absent/insufficient — never mixed in.
  const ctraderRes = await readCtraderSpotCandles(supabase, interval, Date.now(), 500)
  const candlesRes = ctraderRes.candles.length >= 30
    ? ctraderRes
    : await (async () => {
        const legacy = await readSpotCandles(supabase, MARKET_SYMBOL, interval, Date.now(), 200)
        // Surface a cTrader read failure only when there is nothing to show;
        // an empty legacy cache keeps its existing quality/error semantics.
        return legacy.candles.length || !ctraderRes.error ? legacy : ctraderRes
      })()
  const [swingsRes, bosRes, obRes, fvgRes, liqRes, waveRes, sigRes, pdhRes, runsRes, backtestsRes, paperRes, paperAccountsRes] = await Promise.all([
    query<SwingRow>(supabase, "smc_swings", MARKET_SYMBOL, interval, 30, "*", MARKET_SOURCE),
    query<BosRow>(supabase, "bos_choch_events", MARKET_SYMBOL, interval, 12, "*", MARKET_SOURCE),
    query<OrderBlockRow>(supabase, "order_blocks", MARKET_SYMBOL, interval, 12, "*", MARKET_SOURCE),
    query<FvgRow>(supabase, "fvgs", MARKET_SYMBOL, interval, 12, "*", MARKET_SOURCE),
    query<LiquidityRow>(supabase, "liquidity_zones", MARKET_SYMBOL, interval, 15, "*", MARKET_SOURCE),
    query<WaveRow>(supabase, "wave_swings", MARKET_SYMBOL, interval, 15, "*", MARKET_SOURCE),
    query<SignalRow>(supabase, "signals", MARKET_SYMBOL, interval, 30, "*", MARKET_SOURCE),
    query<PreviousHighLowRow>(supabase, "previous_high_low", MARKET_SYMBOL, interval, 5, "*", MARKET_SOURCE),
    latestRunRequest(supabase, MARKET_SYMBOL, interval, MARKET_SOURCE),
    supabase
      .from("strategy_backtests")
      .select("*")
      .eq("symbol", MARKET_SYMBOL)
      .eq("interval", interval)
      .eq("source", MARKET_SOURCE)
      .order("run_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(90)
      .then(
        (result: any) => identityResult(result, "strategy_backtests", MARKET_SYMBOL, interval, MARKET_SOURCE),
        (error: any) => ({ data: null, error: { message: String(error) } }),
      ),
    supabase
      .from("paper_positions")
      .select("*")
      .eq("symbol", MARKET_SYMBOL)
      .eq("interval", interval)
      .eq("source", MARKET_SOURCE)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(500)
      .then(
        (result: any) => identityResult(result, "paper_positions", MARKET_SYMBOL, interval, MARKET_SOURCE),
        (error: any) => ({ data: null, error: { message: String(error) } }),
      ),
    supabase
      .from("paper_accounts")
      .select("symbol, interval, source, strategy_id, realized_equity, closed_trades, updated_at")
      .eq("symbol", MARKET_SYMBOL)
      .eq("interval", interval)
      .eq("source", MARKET_SOURCE)
      .order("strategy_id", { ascending: true })
      .limit(9)
      .then(
        (result: any) => identityResult(result, "paper_accounts", MARKET_SYMBOL, interval, MARKET_SOURCE),
        (error: any) => ({ data: null, error: { message: String(error) } }),
      ),
  ])

  // The reader enforces identity, closed-candle, OHLC, and duplicate checks
  // again in the client; a mocked or compromised client cannot relabel a feed.
  const candles = candlesRes.candles
  const quality = candlesRes.quality
  const runs = (runsRes.data as ScanRunRow[]) ?? []
  const scan = runs.length ? runs[0] : null
  const qualityError = quality && (quality.invalid || quality.duplicates || quality.excludedFuture || quality.excludedIncomplete)
    ? `Spot candle quality: ${quality.invalid} invalid, ${quality.duplicates} duplicate, ${quality.excludedFuture} future, ${quality.excludedIncomplete} forming row(s); invalid rows excluded`
    : null
  const latestBacktests = selectLatestBacktestRun((backtestsRes.data as StrategyBacktestRow[]) ?? [])
  const backtests = latestBacktests.rows.map((row) => ({
    ...row,
    trades: row.trades.map((trade) => ({
      ...trade,
      ...bestExitFieldsForTrade(trade, candles, interval),
      ...worstExitFieldsForTrade(trade, candles, interval),
    })),
  }))
  const paperPositions = ((paperRes.data as PaperPositionRow[]) ?? []).map((position) => ({
    ...position,
    ...bestExitFieldsForTrade(position, candles, interval),
    ...worstExitFieldsForTrade(position, candles, interval),
  }))

  return {
    configured: true,
    symbol: MARKET_SYMBOL,
    interval,
    candles,
    swings: swingsRes.rows,
    bos: bosRes.rows,
    orderBlocks: obRes.rows,
    fvgs: fvgRes.rows,
    liquidity: liqRes.rows,
    waves: waveRes.rows,
    signals: sigRes.rows,
    previousHighLow: pdhRes.rows,
    scan,
    backtests,
    paperPositions,
    paperAccounts: (paperAccountsRes.data as PaperAccountRow[]) ?? [],
    error: candlesRes.error || swingsRes.error || bosRes.error || obRes.error || fvgRes.error ||
      liqRes.error || waveRes.error || sigRes.error || pdhRes.error || runsRes.error?.message ||
      backtestsRes.error?.message || latestBacktests.error || paperRes.error?.message || paperAccountsRes.error?.message ||
      qualityError || null,
  }
}

/**
 * Backfill hindsight fields for older journal/backtest rows from the already
 * validated native candle snapshot. New producer rows can carry these fields
 * themselves; this path never invents a value when the trade is outside the
 * cached window. The replay itself repeats the search on its finer series.
 */
export function bestExitFieldsForTrade(
  trade: BacktestTrade | PaperPositionRow,
  candles: CandleRow[],
  interval: string,
): BestExitFields {
  // Producer rows carry every best-exit key, including explicit nulls for
  // unknown/invalid evidence. Those nulls are authoritative: do not replace
  // them with a different cached window. Only legacy rows with no stored
  // hindsight fields are eligible for this backfill.
  const hasStoredBestExit = [
    trade.best_exit_time,
    trade.best_exit_price,
    trade.best_pnl,
    trade.best_r,
    trade.best_exit_after_entry_ms,
    trade.best_exit_never_in_profit,
  ].some((value) => value !== undefined)
  if (hasStoredBestExit || trade.status !== "closed" || !(Number(trade.pnl) < 0)) return {}
  const entryMs = Date.parse(String(trade.entry_time ?? ""))
  const exitMs = Date.parse(String(trade.exit_time ?? ""))
  const entryPrice = Number(trade.entry_price)
  const quantity = Number(trade.quantity)
  const stopPrice = Number(trade.stop_price)
  if (
    !Number.isFinite(entryMs) || !Number.isFinite(exitMs) || exitMs < entryMs ||
    !Number.isFinite(entryPrice) || entryPrice <= 0 ||
    !Number.isFinite(quantity) || quantity <= 0 ||
    !Number.isFinite(stopPrice) || stopPrice <= 0
  ) return {}
  const bars: ReplayBar[] = candles
    .map((candle) => ({
      t: Date.parse(candle.time),
      o: Number(candle.open), h: Number(candle.high), l: Number(candle.low), c: Number(candle.close),
    }))
    .filter((bar) => Number.isFinite(bar.t) && [bar.o, bar.h, bar.l, bar.c].every((value) => Number.isFinite(value) && value > 0))
    .sort((a, b) => a.t - b.t)
  const entryIndex = bars.findIndex((bar) => bar.t === entryMs)
  const exitIndex = bars.findIndex((bar) => bar.t === exitMs)
  if (entryIndex < 0 || exitIndex < 0 || exitIndex < entryIndex || exitIndex >= bars.length) return {}
  const riskPerUnit = Math.abs(entryPrice - stopPrice)
  const stakeUsd = Number(trade.risk_amount) > 0 ? Number(trade.risk_amount) : riskPerUnit * quantity
  const analysis = analyzeBestExit({
    bars,
    entryIndex,
    exitIndex,
    entryPrice,
    direction: trade.direction,
    quantity,
    stakeUsd,
    riskPerUnit,
    entryTimeMs: entryMs,
    exitTimeMs: exitMs,
    resolution: interval,
  })
  if (!analysis.searched) return {}
  return {
    best_exit_time: analysis.bestExit?.time ?? null,
    best_exit_price: analysis.bestExit?.price ?? null,
    best_pnl: analysis.bestExit?.pnl ?? null,
    best_r: analysis.bestExit?.r ?? null,
    best_exit_after_entry_ms: analysis.bestExit?.afterEntryMs ?? null,
    best_exit_never_in_profit: analysis.neverInProfit,
  }
}

/**
 * Worst-excursion twin of `bestExitFieldsForTrade`. Runs for every closed
 * trade (winners included); producer rows with any stored worst key —
 * including explicit nulls — are authoritative and never backfilled.
 */
export function worstExitFieldsForTrade(
  trade: BacktestTrade | PaperPositionRow,
  candles: CandleRow[],
  interval: string,
): WorstExitFields {
  const hasStoredWorstExit = [
    trade.worst_exit_time,
    trade.worst_exit_price,
    trade.worst_pnl,
    trade.worst_r,
    trade.worst_exit_after_entry_ms,
    trade.worst_exit_never_in_loss,
  ].some((value) => value !== undefined)
  if (hasStoredWorstExit || trade.status !== "closed") return {}
  if (trade.pnl == null || !Number.isFinite(Number(trade.pnl))) return {}
  const entryMs = Date.parse(String(trade.entry_time ?? ""))
  const exitMs = Date.parse(String(trade.exit_time ?? ""))
  const entryPrice = Number(trade.entry_price)
  const quantity = Number(trade.quantity)
  const stopPrice = Number(trade.stop_price)
  if (
    !Number.isFinite(entryMs) || !Number.isFinite(exitMs) || exitMs < entryMs ||
    !Number.isFinite(entryPrice) || entryPrice <= 0 ||
    !Number.isFinite(quantity) || quantity <= 0 ||
    !Number.isFinite(stopPrice) || stopPrice <= 0
  ) return {}
  const bars: ReplayBar[] = candles
    .map((candle) => ({
      t: Date.parse(candle.time),
      o: Number(candle.open), h: Number(candle.high), l: Number(candle.low), c: Number(candle.close),
    }))
    .filter((bar) => Number.isFinite(bar.t) && [bar.o, bar.h, bar.l, bar.c].every((value) => Number.isFinite(value) && value > 0))
    .sort((a, b) => a.t - b.t)
  const entryIndex = bars.findIndex((bar) => bar.t === entryMs)
  const exitIndex = bars.findIndex((bar) => bar.t === exitMs)
  if (entryIndex < 0 || exitIndex < 0 || exitIndex < entryIndex || exitIndex >= bars.length) return {}
  const riskPerUnit = Math.abs(entryPrice - stopPrice)
  const stakeUsd = Number(trade.risk_amount) > 0 ? Number(trade.risk_amount) : riskPerUnit * quantity
  const analysis = analyzeWorstExit({
    bars,
    entryIndex,
    exitIndex,
    entryPrice,
    direction: trade.direction,
    quantity,
    stakeUsd,
    riskPerUnit,
    entryTimeMs: entryMs,
    exitTimeMs: exitMs,
    resolution: interval,
  })
  if (!analysis.searched) return {}
  return {
    worst_exit_time: analysis.worstExit?.time ?? null,
    worst_exit_price: analysis.worstExit?.price ?? null,
    worst_pnl: analysis.worstExit?.pnl ?? null,
    worst_r: analysis.worstExit?.r ?? null,
    worst_exit_after_entry_ms: analysis.worstExit?.afterEntryMs ?? null,
    worst_exit_never_in_loss: analysis.neverInLoss,
  }
}

async function getFuturesDashboardData(supabase: any, interval: string): Promise<DashboardData> {
  const [
    candlesRes,
    swingsRes,
    bosRes,
    obRes,
    fvgRes,
    liqRes,
    waveRes,
    sigRes,
    pdhRes,
    runsRes,
    backtestsRes,
    paperRes,
    paperAccountsRes,
  ] = await Promise.all([
    readFuturesCandles(supabase, FUTURES_SYMBOL, interval),
    query<SwingRow>(supabase, "smc_swings", FUTURES_SYMBOL, interval, 50, "*", FUTURES_SOURCE),
    query<BosRow>(supabase, "bos_choch_events", FUTURES_SYMBOL, interval, 20, "*", FUTURES_SOURCE),
    query<OrderBlockRow>(supabase, "order_blocks", FUTURES_SYMBOL, interval, 20, "*", FUTURES_SOURCE),
    query<FvgRow>(supabase, "fvgs", FUTURES_SYMBOL, interval, 20, "*", FUTURES_SOURCE),
    query<LiquidityRow>(supabase, "liquidity_zones", FUTURES_SYMBOL, interval, 30, "*", FUTURES_SOURCE),
    query<WaveRow>(supabase, "wave_swings", FUTURES_SYMBOL, interval, 30, "*", FUTURES_SOURCE),
    query<SignalRow>(supabase, "signals", FUTURES_SYMBOL, interval, 30, "*", FUTURES_SOURCE),
    query<PreviousHighLowRow>(supabase, "previous_high_low", FUTURES_SYMBOL, interval, 5, "*", FUTURES_SOURCE),
    latestRunRequest(supabase, FUTURES_SYMBOL, interval, FUTURES_SOURCE),
    supabase
      .from("strategy_backtests")
      .select("*")
      .eq("symbol", FUTURES_SYMBOL)
      .eq("interval", interval)
      .eq("source", FUTURES_SOURCE)
      .order("run_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(90)
      .then(
        (result: any) => identityResult(result, "strategy_backtests", FUTURES_SYMBOL, interval, FUTURES_SOURCE),
        (error: any) => ({ data: null, error: { message: String(error) } }),
      ),
    supabase
      .from("paper_positions")
      .select("*")
      .eq("symbol", FUTURES_SYMBOL)
      .eq("interval", interval)
      .eq("source", FUTURES_SOURCE)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(500)
      .then(
        (result: any) => identityResult(result, "paper_positions", FUTURES_SYMBOL, interval, FUTURES_SOURCE),
        (error: any) => ({ data: null, error: { message: String(error) } }),
      ),
    supabase
      .from("paper_accounts")
      .select("symbol, interval, source, strategy_id, realized_equity, closed_trades, updated_at")
      .eq("symbol", FUTURES_SYMBOL)
      .eq("interval", interval)
      .eq("source", FUTURES_SOURCE)
      .order("strategy_id", { ascending: true })
      .limit(9)
      .then(
        (result: any) => identityResult(result, "paper_accounts", FUTURES_SYMBOL, interval, FUTURES_SOURCE),
        (error: any) => ({ data: null, error: { message: String(error) } }),
      ),
  ])

  const quality = candlesRes.quality
  const qualityErrors: string[] = []
  if (quality?.invalid) qualityErrors.push(`${quality.invalid} invalid/non-futures candle rows`)
  if (quality?.duplicates) qualityErrors.push(`${quality.duplicates} duplicate candle timestamps`)
  if (quality?.excludedFuture) qualityErrors.push(`${quality.excludedFuture} future-opening candles`)

  let scan: ScanRunRow | null = null
  let runError: string | null = null
  if (runsRes.error) runError = runsRes.error.message ?? "scan_runs query failed"
  else {
    const rows = (runsRes.data as ScanRunRow[]) ?? []
    scan = rows.length ? rows[0] : null
    if (scan && scan.source !== FUTURES_SOURCE) {
      runError = `Latest scan source ${String(scan.source)} is not futures; its setups cannot authorize a plan`
    }
  }
  const latestBacktests = selectLatestBacktestRun((backtestsRes.data as StrategyBacktestRow[]) ?? [])
  const firstError = candlesRes.error || swingsRes.error || bosRes.error || obRes.error || fvgRes.error ||
    liqRes.error || waveRes.error || sigRes.error || pdhRes.error || runError ||
    backtestsRes.error?.message || latestBacktests.error || paperRes.error?.message || paperAccountsRes.error?.message ||
    (qualityErrors.length ? `Candle quality: ${qualityErrors.join(", ")}; forming rows excluded` : null)

  const backtests = latestBacktests.rows.map((row) => ({
    ...row,
    trades: row.trades.map((trade) => ({
      ...trade,
      ...bestExitFieldsForTrade(trade, candlesRes.candles, interval),
      ...worstExitFieldsForTrade(trade, candlesRes.candles, interval),
    })),
  }))
  const paperPositions = ((paperRes.data as PaperPositionRow[]) ?? []).map((position) => ({
    ...position,
    ...bestExitFieldsForTrade(position, candlesRes.candles, interval),
    ...worstExitFieldsForTrade(position, candlesRes.candles, interval),
  }))

  return {
    configured: true,
    symbol: FUTURES_SYMBOL,
    interval,
    candles: candlesRes.candles,
    swings: swingsRes.rows,
    bos: bosRes.rows,
    orderBlocks: obRes.rows,
    fvgs: fvgRes.rows,
    liquidity: liqRes.rows,
    waves: waveRes.rows,
    signals: sigRes.rows,
    previousHighLow: pdhRes.rows,
    scan,
    backtests,
    paperPositions,
    paperAccounts: (paperAccountsRes.data as PaperAccountRow[]) ?? [],
    error: firstError,
  }
}

/**
 * Read one explicitly identified market snapshot. The default remains GC=F for
 * compatibility with the original scanner; dashboard callers should pass the
 * market they intend to render rather than relying on a feed fallback.
 */
/** Dependency-injected form used by server routes and deterministic tests. */
export async function getDashboardDataWithClient(
  supabase: any,
  interval = "1h",
  market: DashboardMarket = "futures",
): Promise<DashboardData> {
  if (market !== "spot" && market !== "futures") return invalidDashboardMarket(interval, market)
  return market === "spot"
    ? getSpotDashboardData(supabase, interval)
    : getFuturesDashboardData(supabase, interval)
}

export async function getDashboardData(interval = "1h", market: DashboardMarket = "futures"): Promise<DashboardData> {
  if (market !== "spot" && market !== "futures") return invalidDashboardMarket(interval, market)
  const supabase = getAnonClient()
  if (!supabase) return emptyData(interval, market)
  return getDashboardDataWithClient(supabase, interval, market)
}


export function emptySpotLabData(error: string | null): SpotLabData {
  return {
    price: null,
    priceProvider: null,
    priceAt: null,
    lastCandleAt: null,
    lastCandleClose: null,
    lastM1At: null,
    scans: [],
    scanHistory: { "1h": [], "4h": [] },
    gapWarning: null,
    warnings: error ? [error] : [],
    positions: [],
    accounts: [],
    backtestRuns: { "1h": [], "4h": [] },
    candleRanges: {
      "1h": { count: 0, first: null, last: null },
      "4h": { count: 0, first: null, last: null },
    },
    error,
  }
}

/**
 * Pure warning derivation for the Lab status bar: recorded candle-gap
 * warning first, then failed scans, then staleness — where "market open"
 * evidence is a fresh 1-minute tail, so closures/holidays never false-warn.
 */
export function spotLabWarnings(input: {
  nowMs: number
  lastCandleAt: string | null
  lastM1At: string | null
  scans: SpotLabScan[]
  gapWarning: { at: string | null; detail: string } | null
}): string[] {
  const warnings: string[] = []
  if (input.gapWarning) {
    warnings.push(
      `Candle gap warning${input.gapWarning.at ? ` (${input.gapWarning.at})` : ""}: ${input.gapWarning.detail}`,
    )
  }
  for (const scan of input.scans) {
    if (scan.status && scan.status !== "ok") {
      warnings.push(`${scan.interval.toUpperCase()} scan failed (${scan.status})${scan.error ? `: ${scan.error}` : ""}`)
    }
  }
  const m1Ms = input.lastM1At ? Date.parse(input.lastM1At) : Number.NaN
  const marketEvidence = Number.isFinite(m1Ms) && input.nowMs - m1Ms <= 30 * 60_000
  const lastMs = input.lastCandleAt ? Date.parse(input.lastCandleAt) : Number.NaN
  if (!input.lastCandleAt || !Number.isFinite(lastMs)) {
    warnings.push("No closed spot 1H candle history available")
  } else if (marketEvidence && input.nowMs - lastMs > 2 * 3_600_000) {
    warnings.push(`Spot candles stale: last closed 1H bar ${input.lastCandleAt} while 1-minute data is current`)
  }
  return warnings
}

const toSpotLabScan = (interval: string, row: ScanRunRow, previous: ScanRunRow | null, lastPingAt: string | null): SpotLabScan => ({
  interval,
  status: row.status,
  startedAt: row.started_at ?? null,
  finishedAt: row.finished_at ?? row.created_at ?? null,
  previousFinishedAt: previous?.finished_at ?? previous?.created_at ?? null,
  lastPingAt,
  error: row.error ?? null,
  setups: Array.isArray(row.strategy_setups) ? row.strategy_setups : [],
})

async function latestSpotLabScans(
  supabase: any,
  interval: string,
): Promise<{ scans: SpotLabScan[]; history: SpotLabScan[]; error: string | null }> {
  const { data, error } = await supabase
    .from("scan_runs")
    .select("*")
    .eq("symbol", MARKET_SYMBOL)
    .eq("interval", interval)
    .eq("source", MARKET_SOURCE)
    .order("finished_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(16)
  if (error) return { scans: [], history: [], error: error.message }
  const rows = ((data ?? []) as ScanRunRow[]).filter(
    (row) => row.symbol === MARKET_SYMBOL && row.interval === interval && row.source === MARKET_SOURCE,
  )
  if (!rows.length) return { scans: [], history: [], error: null }
  // Claimed scans ("ok"/"error") carry the setups; "skipped" rows are the
  // 15-minute scheduler pings between new candles (cadence heartbeat only).
  const claimed = rows.filter((row) => row.status !== "skipped")
  const shown = claimed[0] ?? rows[0]
  const previousClaimed = claimed[1] ?? null
  const lastPingAt = rows[0].finished_at ?? rows[0].created_at ?? null
  // Recent claimed scans (newest first) for the Forward Testing scan monitor:
  // each keeps its setups so the UI can show the SWEEP/BOS/CHOCH lights and
  // the exact rejection reasons of every recent scan.
  const history = claimed.slice(0, 8).map((row, index) =>
    toSpotLabScan(interval, row, claimed[index + 1] ?? null, lastPingAt),
  )
  return {
    scans: [toSpotLabScan(interval, shown, previousClaimed, lastPingAt)],
    history,
    error: null,
  }
}

async function latestSpotBacktestRunForLab(
  supabase: any,
  interval: "1h" | "4h",
): Promise<{ rows: StrategyBacktestRow[]; error: string | null }> {
  const { data, error } = await supabase
    .from("strategy_backtests")
    .select("*")
    .eq("symbol", MARKET_SYMBOL)
    .eq("interval", interval)
    .eq("source", MARKET_SOURCE)
    .order("run_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(90)
  if (error) return { rows: [], error: error.message }
  const rows = ((data ?? []) as StrategyBacktestRow[]).filter(
    (row) => row.symbol === MARKET_SYMBOL && row.interval === interval && row.source === MARKET_SOURCE,
  )
  const selected = selectLatestBacktestRun(rows)
  return { rows: selected.rows, error: selected.error }
}

/**
 * Spot-only data bundle for the Strategy Lab: latest scans (both intervals,
 * with setups and rejection reasons), the spot paper journal and accounts,
 * the latest saved backtest run per interval, candle ranges, the recorded
 * candle-gap warning, and derived status warnings. Price fields are left
 * null for the page to fill from the live quote feed. Never reads GC=F.
 */
export async function getSpotLabDataWithClient(supabase: any): Promise<SpotLabData> {
  const now = Date.now()
  const intervals = ["1h", "4h"] as const

  const scanResults = await Promise.all(intervals.map((interval) => latestSpotLabScans(supabase, interval)))
  const scans = scanResults.flatMap((result) => result.scans)

  const [positionsByInterval, accountsByInterval, backtestResults, candleReads, m1Res, metaRes] = await Promise.all([
    Promise.all(intervals.map(async (interval) => {
      const { data, error } = await supabase
        .from("paper_positions")
        .select("*")
        .eq("symbol", MARKET_SYMBOL)
        .eq("interval", interval)
        .eq("source", MARKET_SOURCE)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(250)
      const rows = ((data ?? []) as PaperPositionRow[]).filter(
        (row) => row.symbol === MARKET_SYMBOL && row.interval === interval && row.source === MARKET_SOURCE,
      )
      return { rows, error: error?.message ?? null }
    })),
    Promise.all(intervals.map(async (interval) => {
      const { data, error } = await supabase
        .from("paper_accounts")
        .select("symbol, interval, source, strategy_id, realized_equity, closed_trades, updated_at")
        .eq("symbol", MARKET_SYMBOL)
        .eq("interval", interval)
        .eq("source", MARKET_SOURCE)
        .order("strategy_id", { ascending: true })
        .limit(9)
      const rows = ((data ?? []) as PaperAccountRow[]).filter(
        (row) => row.symbol === MARKET_SYMBOL && row.interval === interval && row.source === MARKET_SOURCE,
      )
      return { rows, error: error?.message ?? null }
    })),
    Promise.all(intervals.map((interval) => latestSpotBacktestRunForLab(supabase, interval))),
    Promise.all(intervals.map((interval) => readCtraderSpotCandles(supabase, interval, now, 6000))),
    supabase.from("xauusd_candles").select("ts").order("ts", { ascending: false }).limit(1),
    supabase.from("ctrader_meta").select("value, updated_at").eq("key", "spot_gap_warning").limit(1),
  ])

  const errors: string[] = []
  for (const result of [...scanResults, ...positionsByInterval, ...accountsByInterval, ...backtestResults]) {
    if (result.error) errors.push(result.error)
  }
  if (m1Res.error) errors.push(m1Res.error.message)
  if (metaRes.error) errors.push(metaRes.error.message)

  const candleRanges = {} as SpotLabData["candleRanges"]
  intervals.forEach((interval, index) => {
    const read = candleReads[index]
    const candles = read?.candles ?? []
    candleRanges[interval] = {
      count: candles.length,
      first: candles[0]?.time ?? null,
      last: candles[candles.length - 1]?.time ?? null,
    }
    if (read?.error) errors.push(read.error)
  })
  const lastH1 = candleReads[0]?.candles?.[candleReads[0].candles.length - 1] ?? null
  const lastCandleAt = lastH1?.time ?? null
  const lastCandleClose = lastH1 ? Number(lastH1.close) : null
  const lastM1At = m1Res.data?.[0]?.ts ? new Date(m1Res.data[0].ts).toISOString() : null

  let gapWarning: SpotLabData["gapWarning"] = null
  const metaRow = metaRes.data?.[0]
  if (metaRow) {
    const value = (metaRow.value ?? {}) as Record<string, unknown>
    const detail = typeof value.detail === "string"
      ? value.detail
      : typeof value.message === "string"
        ? value.message
        : "Spot candle gap detected — see ctrader_meta.spot_gap_warning"
    const at = typeof value.at === "string" ? value.at : (metaRow.updated_at ?? null)
    gapWarning = { at, detail }
  }

  const scanHistory: Record<"1h" | "4h", SpotLabScan[]> = {
    "1h": scanResults[0]?.history ?? [],
    "4h": scanResults[1]?.history ?? [],
  }
  const positions = positionsByInterval.flatMap((result) => result.rows)
  const accounts = accountsByInterval.flatMap((result) => result.rows)
  const backtestRuns = {
    "1h": backtestResults[0]?.rows ?? [],
    "4h": backtestResults[1]?.rows ?? [],
  }
  const error = errors[0] ?? null

  return {
    price: null,
    priceProvider: null,
    priceAt: null,
    lastCandleAt,
    lastCandleClose: Number.isFinite(lastCandleClose) ? lastCandleClose : null,
    lastM1At,
    scans,
    scanHistory,
    gapWarning,
    warnings: spotLabWarnings({ nowMs: now, lastCandleAt, lastM1At, scans, gapWarning }),
    positions,
    accounts,
    backtestRuns,
    candleRanges,
    error,
  }
}

export async function getSpotLabData(): Promise<SpotLabData> {
  const supabase = getAnonClient()
  if (!supabase) return emptySpotLabData("Supabase is not configured")
  try {
    return await getSpotLabDataWithClient(supabase)
  } catch (cause) {
    return emptySpotLabData(cause instanceof Error ? cause.message : String(cause))
  }
}
