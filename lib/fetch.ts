import { getAnonClient } from "./supabase"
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
} from "./types"

const SYMBOL = MARKET_SYMBOL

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
  error: null,
}

async function query<T>(
  supabase: any,
  table: string,
  interval: string,
  limit: number,
  select: string,
  source?: string
): Promise<{ rows: T[]; error: string | null }> {
  let request = supabase
    .from(table)
    .select(select)
    .eq("symbol", SYMBOL)
    .eq("interval", interval)
  if (source) request = request.eq("source", source)
  const { data, error } = await request
    .order("time", { ascending: false })
    .limit(limit)
  if (error) return { rows: [], error: error.message }
  return { rows: (data as T[]) ?? [], error: null }
}

export async function getDashboardData(interval = "1h"): Promise<DashboardData> {
  const supabase = getAnonClient()
  if (!supabase) return { ...EMPTY, interval }

  const [candlesRes, swingsRes, bosRes, obRes, fvgRes, liqRes, waveRes, sigRes, pdhRes, runsRes] =
    await Promise.all([
      query<CandleRow>(supabase, "candles", interval, 200, "*", MARKET_SOURCE),
      query<SwingRow>(supabase, "smc_swings", interval, 30, "*"),
      query<BosRow>(supabase, "bos_choch_events", interval, 12, "*"),
      query<OrderBlockRow>(supabase, "order_blocks", interval, 12, "*"),
      query<FvgRow>(supabase, "fvgs", interval, 12, "*"),
      query<LiquidityRow>(supabase, "liquidity_zones", interval, 15, "*"),
      query<WaveRow>(supabase, "wave_swings", interval, 15, "*"),
      query<SignalRow>(supabase, "signals", interval, 30, "*"),
      query<PreviousHighLowRow>(supabase, "previous_high_low", interval, 5, "*"),
      supabase
        .from("scan_runs")
        .select("*")
        .eq("symbol", SYMBOL)
        .eq("interval", interval)
        .eq("source", MARKET_SOURCE)
        .order("created_at", { ascending: false })
        .limit(1)
        .then((r) => r, (e) => ({ data: null, error: { message: String(e) } })),
    ])

  // candles sorted ascending for the chart (rows come back descending)
  const candles = [...candlesRes.rows].reverse()

  let scan: ScanRunRow | null = null
  let runError: string | null = null
  if (runsRes.error) {
    runError = runsRes.error.message ?? "scan_runs query failed"
  } else {
    const rows = (runsRes.data as ScanRunRow[]) ?? []
    scan = rows.length ? rows[0] : null
  }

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
    error: firstError,
  }
}
