import { getAnonClient } from "./supabase"
import { FUTURES_SYMBOL, SPOT_SYMBOL } from "./feed"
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
} from "./types"

const EMPTY: DashboardData = {
  configured: false,
  symbol: FUTURES_SYMBOL,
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
  error: null,
}

async function query<T>(
  supabase: any,
  table: string,
  symbol: string,
  interval: string,
  limit: number,
  select: string
): Promise<{ rows: T[]; error: string | null }> {
  const { data, error } = await supabase
    .from(table)
    .select(select)
    .eq("symbol", symbol)
    .eq("interval", interval)
    .order("time", { ascending: false })
    .limit(limit)
  if (error) return { rows: [], error: error.message }
  return { rows: (data as T[]) ?? [], error: null }
}

export async function getDashboardData(interval = "1h"): Promise<DashboardData> {
  const supabase = getAnonClient()
  if (!supabase) return { ...EMPTY, interval }

  // Resolve the storage identity from the newest run before querying snapshots.
  // A legacy GC=F run with source=spot still reads its original GC=F rows; the
  // display helper labels that feed as XAU/USD. New corrected writes use XAU/USD.
  let scan: ScanRunRow | null = null
  let runError: string | null = null
  let storageSymbol = FUTURES_SYMBOL
  const runsRes = await supabase
    .from("scan_runs")
    .select("*")
    .in("symbol", [FUTURES_SYMBOL, SPOT_SYMBOL])
    .eq("interval", interval)
    .order("created_at", { ascending: false })
    .limit(1)
    .then((r: any) => r, (e: any) => ({ data: null, error: { message: String(e) } }))

  if (runsRes.error) {
    runError = runsRes.error.message ?? "scan_runs query failed"
  } else {
    const rows = (runsRes.data as ScanRunRow[]) ?? []
    scan = rows.length ? rows[0] : null
    if (scan?.symbol === FUTURES_SYMBOL || scan?.symbol === SPOT_SYMBOL) {
      storageSymbol = scan.symbol
    }
  }

  const [candlesRes, swingsRes, bosRes, obRes, fvgRes, liqRes, waveRes, sigRes, pdhRes] =
    await Promise.all([
      query<CandleRow>(supabase, "candles", storageSymbol, interval, 200, "*"),
      query<SwingRow>(supabase, "smc_swings", storageSymbol, interval, 30, "*"),
      query<BosRow>(supabase, "bos_choch_events", storageSymbol, interval, 12, "*"),
      query<OrderBlockRow>(supabase, "order_blocks", storageSymbol, interval, 12, "*"),
      query<FvgRow>(supabase, "fvgs", storageSymbol, interval, 12, "*"),
      query<LiquidityRow>(supabase, "liquidity_zones", storageSymbol, interval, 15, "*"),
      query<WaveRow>(supabase, "wave_swings", storageSymbol, interval, 15, "*"),
      query<SignalRow>(supabase, "signals", storageSymbol, interval, 30, "*"),
      query<PreviousHighLowRow>(supabase, "previous_high_low", storageSymbol, interval, 5, "*"),
    ])

  // candles sorted ascending for the chart (rows come back descending)
  const candles = [...candlesRes.rows].reverse()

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
    runError

  return {
    configured: true,
    symbol: storageSymbol,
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
    error: firstError,
  }
}
