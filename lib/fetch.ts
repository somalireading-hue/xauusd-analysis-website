import { getAnonClient } from "./supabase"
import { readFuturesCandles } from "./candle-store"
import { STRATEGIES } from "./strategies"
import type {
  DashboardData,
  ScanRunRow,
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
} from "./types"

const SYMBOL = "GC=F"

const EMPTY: DashboardData = {
  configured: false,
  symbol: SYMBOL,
  interval: "1h",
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

async function query<T>(
  supabase: any,
  table: string,
  interval: string,
  limit: number,
  select: string,
): Promise<{ rows: T[]; error: string | null }> {
  const { data, error } = await supabase
    .from(table)
    .select(select)
    .eq("symbol", SYMBOL)
    .eq("interval", interval)
    .order("time", { ascending: false })
    .limit(limit)
  if (error) return { rows: [], error: error.message }
  return { rows: (data as T[]) ?? [], error: null }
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

export async function getDashboardData(interval = "1h"): Promise<DashboardData> {
  const supabase = getAnonClient()
  if (!supabase) return { ...EMPTY, interval }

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
    readFuturesCandles(supabase, SYMBOL, interval),
    query<SwingRow>(supabase, "smc_swings", interval, 50, "*"),
    query<BosRow>(supabase, "bos_choch_events", interval, 20, "*"),
    query<OrderBlockRow>(supabase, "order_blocks", interval, 20, "*"),
    query<FvgRow>(supabase, "fvgs", interval, 20, "*"),
    query<LiquidityRow>(supabase, "liquidity_zones", interval, 30, "*"),
    query<WaveRow>(supabase, "wave_swings", interval, 30, "*"),
    query<SignalRow>(supabase, "signals", interval, 30, "*"),
    query<PreviousHighLowRow>(supabase, "previous_high_low", interval, 5, "*"),
    supabase
      .from("scan_runs")
      .select("*")
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(1)
      .then((r) => r, (e) => ({ data: null, error: { message: String(e) } })),
    supabase
      .from("strategy_backtests")
      .select("*")
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .order("run_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(90)
      .then((r) => r, (e) => ({ data: null, error: { message: String(e) } })),
    supabase
      .from("paper_positions")
      .select("*")
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(500)
      .then((r) => r, (e) => ({ data: null, error: { message: String(e) } })),
    supabase
      .from("paper_accounts")
      .select("symbol, interval, strategy_id, realized_equity, closed_trades, updated_at")
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .order("strategy_id", { ascending: true })
      .limit(9)
      .then((r) => r, (e) => ({ data: null, error: { message: String(e) } })),
  ])

  const quality = candlesRes.quality
  const qualityErrors: string[] = []
  if (quality?.invalid) qualityErrors.push(`${quality.invalid} invalid/non-futures candle rows`)
  if (quality?.duplicates) qualityErrors.push(`${quality.duplicates} duplicate candle timestamps`)
  if (quality?.excludedFuture) qualityErrors.push(`${quality.excludedFuture} future-opening candles`)
  // The shared reader returns ascending, fully elapsed, futures-only bars.
  const candles = candlesRes.candles

  let scan: ScanRunRow | null = null
  let runError: string | null = null
  if (runsRes.error) runError = runsRes.error.message ?? "scan_runs query failed"
  else {
    const rows = (runsRes.data as ScanRunRow[]) ?? []
    scan = rows.length ? rows[0] : null
    if (scan && scan.source !== "futures") {
      runError = `Latest scan source ${String(scan.source)} is not futures; its setups cannot authorize a plan`
    }
  }
  const latestBacktests = selectLatestBacktestRun((backtestsRes.data as StrategyBacktestRow[]) ?? [])

  const firstError =
    candlesRes.error ||
    swingsRes.error ||
    bosRes.error ||
    obRes.error ||
    fvgRes.error ||
    liqRes.error ||
    waveRes.error ||
    sigRes.error ||
    pdhRes.error ||
    runError ||
    backtestsRes.error?.message ||
    latestBacktests.error ||
    paperRes.error?.message ||
    paperAccountsRes.error?.message ||
    (qualityErrors.length ? `Candle quality: ${qualityErrors.join(", ")}; forming rows excluded` : null)

  return {
    configured: true,
    symbol: SYMBOL,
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
    backtests: latestBacktests.rows,
    paperPositions: (paperRes.data as PaperPositionRow[]) ?? [],
    paperAccounts: (paperAccountsRes.data as PaperAccountRow[]) ?? [],
    error: firstError,
  }
}
