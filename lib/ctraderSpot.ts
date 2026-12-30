/**
 * cTrader spot history reader — the PRIMARY spot candle source for charts.
 *
 * Data originates from the cTrader Open API via the `xauusd-sync` Edge
 * Function (minute sync → `public.xauusd_candles`; backfills →
 * `public.xauusd_analysis_candles` with source=ctrader). Charts read this
 * database history; Twelve Data is no longer fetched for spot candles.
 *
 * Identity is kept honest: rows are labeled symbol XAU/USD (dashboard),
 * source "ctrader", provider "ctrader". Volume is BROKER TICK volume
 * (stored `activity`, unit broker_ticks) — never exchange contracts/ounces.
 *
 * Stored H4 bars are NY-17:00-aligned (Intelligence page), so dashboard 4H
 * bars are aggregated here from stored UTC-aligned H1 bars into UTC 4H
 * buckets, requiring all four consecutive hours. M1-derived tail bars are
 * emitted only for COMPLETE buckets (every minute present); gaps are never
 * fabricated. The current bucket may be returned separately as forming.
 */

import { validateCachedCandles, type CandleQualityReport } from "./candle-quality"
import type { CandleRow } from "./types"

export const CTRADER_SPOT_SOURCE = "ctrader" as const
export const CTRADER_SPOT_PROVIDER = "ctrader" as const
/** Symbol as stored in xauusd_analysis_candles (broker XAUUSD). */
export const CTRADER_STORED_SYMBOL = "XAUUSD" as const
/** Dashboard-facing symbol for the same spot market. */
export const CTRADER_DASHBOARD_SYMBOL = "XAU/USD" as const

export interface SpotBar {
  /** Bar-open time, Unix seconds (UTC). */
  time: number
  open: number
  high: number
  low: number
  close: number
  /** Broker tick volume (activity). Never contracts or ounces. */
  volume: number
  fetched_at?: string
}

export interface CtraderSpotRead {
  candles: CandleRow[]
  quality: CandleQualityReport | null
  error: string | null
  environment: string | null
}

function validOhlc(bar: Pick<SpotBar, "open" | "high" | "low" | "close">): boolean {
  const { open, high, low, close } = bar
  return [open, high, low, close].every((v) => Number.isFinite(v) && v > 0) &&
    high >= Math.max(open, close, low) && low <= Math.min(open, close, high)
}

/** Dedupe by time (later entries win), drop invalid/non-finite rows, sort ascending. */
export function normalizeSpotBars(bars: SpotBar[]): SpotBar[] {
  const byTime = new Map<number, SpotBar>()
  for (const bar of bars) {
    if (!bar || !Number.isInteger(bar.time) || bar.time <= 0 || !validOhlc(bar)) continue
    byTime.set(bar.time, { ...bar, volume: Number.isFinite(bar.volume) && bar.volume >= 0 ? bar.volume : 0 })
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time)
}

/** Overlay entries win at equal timestamps (fresher M1-derived tail over stored bars). */
export function mergeSpotBars(base: SpotBar[], overlay: SpotBar[]): SpotBar[] {
  return normalizeSpotBars([...base, ...overlay])
}

/**
 * Build UTC-aligned closed bars from hourly bars.
 * 1h: elapsed hour bars. 4h: only buckets with all four consecutive hours
 * starting exactly at the UTC bucket start, and fully elapsed.
 */
export function buildUtcIntervalBars(hours: SpotBar[], interval: "1h" | "4h", nowMs: number): SpotBar[] {
  const nowSec = Math.floor(nowMs / 1000)
  const aligned = normalizeSpotBars(hours).filter((bar) => bar.time % 3600 === 0)
  if (interval === "1h") {
    return aligned.filter((bar) => bar.time + 3600 <= nowSec)
  }
  const byTime = new Map(aligned.map((bar) => [bar.time, bar]))
  const out: SpotBar[] = []
  for (const bar of aligned) {
    const start = Math.floor(bar.time / 14400) * 14400
    if (bar.time !== start || start + 14400 > nowSec) continue
    const parts = [start, start + 3600, start + 7200, start + 10800].map((t) => byTime.get(t))
    if (parts.some((part) => !part)) continue
    const [first, , , last] = parts as SpotBar[]
    out.push({
      time: start,
      open: first.open,
      high: Math.max(...(parts as SpotBar[]).map((p) => p.high)),
      low: Math.min(...(parts as SpotBar[]).map((p) => p.low)),
      close: last.close,
      volume: (parts as SpotBar[]).reduce((sum, p) => sum + p.volume, 0),
      fetched_at: last.fetched_at,
    })
  }
  return out
}

export interface M1Aggregation {
  closed: SpotBar[]
  forming: SpotBar | null
  formingMinutes: number
}

/**
 * Aggregate M1 bars into UTC buckets. Closed buckets require every minute
 * of the bucket to be present (honest completeness); the current bucket is
 * returned as `forming` from whatever minutes exist so far.
 */
export function aggregateM1Buckets(m1: SpotBar[], bucketSeconds: number, nowMs: number): M1Aggregation {
  const nowSec = Math.floor(nowMs / 1000)
  const expectedMinutes = bucketSeconds / 60
  const buckets = new Map<number, { bars: SpotBar[]; minutes: Set<number> }>()
  for (const bar of normalizeSpotBars(m1)) {
    if (bar.time % 60 !== 0) continue
    const start = Math.floor(bar.time / bucketSeconds) * bucketSeconds
    const bucket = buckets.get(start) ?? { bars: [], minutes: new Set<number>() }
    bucket.bars.push(bar)
    bucket.minutes.add(bar.time)
    buckets.set(start, bucket)
  }
  const closed: SpotBar[] = []
  let forming: SpotBar | null = null
  let formingMinutes = 0
  for (const [start, bucket] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
    const bars = [...bucket.bars].sort((a, b) => a.time - b.time)
    const agg: SpotBar = {
      time: start,
      open: bars[0].open,
      high: Math.max(...bars.map((b) => b.high)),
      low: Math.min(...bars.map((b) => b.low)),
      close: bars[bars.length - 1].close,
      volume: bars.reduce((sum, b) => sum + b.volume, 0),
      fetched_at: bars[bars.length - 1].fetched_at,
    }
    if (start + bucketSeconds <= nowSec) {
      if (bucket.minutes.size === expectedMinutes) closed.push(agg)
    } else if (start <= nowSec) {
      forming = agg
      formingMinutes = bucket.minutes.size
    }
  }
  return { closed, forming, formingMinutes }
}

function toCandleRows(bars: SpotBar[], interval: string): CandleRow[] {
  return bars.map((bar) => ({
    symbol: CTRADER_DASHBOARD_SYMBOL,
    interval,
    time: new Date(bar.time * 1000).toISOString(),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    source: CTRADER_SPOT_SOURCE,
    provider: CTRADER_SPOT_PROVIDER,
    ...(bar.fetched_at ? { fetched_at: bar.fetched_at } : {}),
  }))
}

interface AnalysisRow {
  ts: string
  o: number
  h: number
  l: number
  c: number
  activity?: number | null
  fetched_at?: string | null
  environment?: string | null
}

async function runQuery(builder: any): Promise<{ data: any; error: any }> {
  const result = await builder
  if (!result || typeof result !== "object") return { data: null, error: { message: "query returned no result" } }
  return result
}

/**
 * Read up to `limit` rows in PostgREST-safe pages. Supabase caps a single
 * response at the project's max-rows setting (1,000 by default), so a plain
 * `.limit(3000)` silently returns only the newest 1,000 rows — older
 * complete hours that exist in the database then never reach the chart
 * tail (or the rollup). Pages are inclusive `.range()` windows fetched
 * until `limit` rows are collected or a short page ends the result.
 */
export async function fetchRowsInPages<T>(
  fetchPage: (from: number, to: number) => Promise<{ data: any; error: any }>,
  limit: number,
  errorMessage: string,
  nonArrayMessage: string,
  pageSize = 1000,
): Promise<{ rows: T[]; error: string | null }> {
  const rows: T[] = []
  let from = 0
  while (rows.length < limit) {
    const to = Math.min(from + pageSize, limit) - 1
    const { data, error } = await fetchPage(from, to)
    if (error) return { rows: [], error: error.message ?? errorMessage }
    if (data == null) break
    if (!Array.isArray(data)) return { rows: [], error: nonArrayMessage }
    if (data.length === 0) break
    rows.push(...(data as T[]))
    if (data.length < to - from + 1) break
    from = to + 1
  }
  return { rows, error: null }
}

/**
 * Newest stored environment for a period (demo today; live if backfilled).
 * Never mixes environments in one series.
 */
export async function pickCtraderEnvironment(supabase: any, period: string): Promise<string | null> {
  const { data, error } = await runQuery(
    supabase.from("xauusd_analysis_candles").select("environment,ts")
      .eq("source", CTRADER_SPOT_SOURCE).eq("symbol", CTRADER_STORED_SYMBOL).eq("period", period)
      .order("ts", { ascending: false }).limit(1),
  )
  if (error || !Array.isArray(data) || !data.length) return null
  const env = data[0]?.environment
  return typeof env === "string" && (env === "demo" || env === "live") ? env : null
}

export async function readCtraderAnalysisBars(
  supabase: any,
  period: "H1" | "M5" | "M15",
  limit: number,
): Promise<{ bars: SpotBar[]; environment: string | null; error: string | null }> {
  const environment = await pickCtraderEnvironment(supabase, period)
  if (!environment) return { bars: [], environment: null, error: null }
  const paged = await fetchRowsInPages<AnalysisRow>(
    (from, to) =>
      runQuery(
        supabase.from("xauusd_analysis_candles").select("ts,o,h,l,c,activity,fetched_at")
          .eq("source", CTRADER_SPOT_SOURCE).eq("environment", environment)
          .eq("symbol", CTRADER_STORED_SYMBOL).eq("period", period)
          .order("ts", { ascending: false }).range(from, to),
      ),
    limit,
    "cTrader history query failed",
    "cTrader history returned a non-array result",
  )
  if (paged.error) return { bars: [], environment, error: paged.error }
  const data = paged.rows
  const bars: SpotBar[] = []
  for (const row of data as AnalysisRow[]) {
    const time = Math.floor(Date.parse(String(row?.ts ?? "")) / 1000)
    if (!Number.isFinite(time) || time <= 0) continue
    bars.push({
      time,
      open: Number(row.o), high: Number(row.h), low: Number(row.l), close: Number(row.c),
      volume: row.activity == null ? 0 : Number(row.activity),
      ...(typeof row.fetched_at === "string" ? { fetched_at: row.fetched_at } : {}),
    })
  }
  return { bars: normalizeSpotBars(bars), environment, error: null }
}

export async function readCtraderM1Bars(
  supabase: any,
  limit: number,
): Promise<{ bars: SpotBar[]; error: string | null }> {
  const paged = await fetchRowsInPages(
    (from, to) =>
      runQuery(
        supabase.from("xauusd_candles").select("ts,o,h,l,c,volume,fetched_at")
          .order("ts", { ascending: false }).range(from, to),
      ),
    limit,
    "cTrader M1 query failed",
    "cTrader M1 returned a non-array result",
  )
  if (paged.error) return { bars: [], error: paged.error }
  const data = paged.rows
  const bars: SpotBar[] = []
  for (const row of data as Array<{ ts: string; o: number; h: number; l: number; c: number; volume: number | null; fetched_at?: string }>) {
    const time = Math.floor(Date.parse(String(row?.ts ?? "")) / 1000)
    if (!Number.isFinite(time) || time <= 0) continue
    bars.push({
      time,
      open: Number(row.o), high: Number(row.h), low: Number(row.l), close: Number(row.c),
      volume: row.volume == null ? 0 : Number(row.volume),
      ...(typeof row.fetched_at === "string" ? { fetched_at: row.fetched_at } : {}),
    })
  }
  return { bars: normalizeSpotBars(bars), error: null }
}

/**
 * Closed cTrader spot bars for dashboard intervals: stored H1 history with a
 * complete-bucket M1 tail merged in; 4H aggregated UTC from the merged H1s.
 */
export async function readCtraderSpotClosedBars(
  supabase: any,
  interval: "1h" | "4h",
  nowMs: number,
  limit = 500,
): Promise<{ bars: SpotBar[]; environment: string | null; error: string | null }> {
  const hoursLimit = interval === "4h" ? Math.min(limit * 4 + 16, 4000) : limit
  const stored = await readCtraderAnalysisBars(supabase, "H1", hoursLimit)
  if (stored.error) return { bars: [], environment: stored.environment, error: stored.error }
  let hours = stored.bars
  const m1 = await readCtraderM1Bars(supabase, 3000)
  if (m1.error) return { bars: [], environment: stored.environment, error: m1.error }
  if (m1.bars.length) {
    const tail = aggregateM1Buckets(m1.bars, 3600, nowMs)
    if (tail.closed.length) hours = mergeSpotBars(hours, tail.closed)
  }
  const bars = buildUtcIntervalBars(hours, interval, nowMs)
  return { bars: bars.slice(-limit), environment: stored.environment, error: null }
}

/** Validated closed cTrader spot candles in dashboard CandleRow shape. */
export async function readCtraderSpotCandles(
  supabase: any,
  interval: string,
  nowMs: number,
  limit = 500,
): Promise<CtraderSpotRead> {
  if (interval !== "1h" && interval !== "4h") {
    return { candles: [], quality: null, error: `unsupported cTrader spot interval ${interval}`, environment: null }
  }
  const { bars, environment, error } = await readCtraderSpotClosedBars(supabase, interval, nowMs, limit)
  if (error) return { candles: [], quality: null, error, environment }
  const quality = validateCachedCandles(
    toCandleRows(bars, interval), CTRADER_DASHBOARD_SYMBOL, interval, nowMs,
    CTRADER_SPOT_SOURCE, CTRADER_SPOT_PROVIDER,
  )
  return { candles: quality.candles, quality, error: null, environment }
}

/** Closed 5m bars (stored M5 + complete M1 tail) for Module 2. */
export async function readCtraderM5Bars(
  supabase: any,
  nowMs: number,
  limit = 5000,
): Promise<{ bars: SpotBar[]; environment: string | null; error: string | null }> {
  const stored = await readCtraderAnalysisBars(supabase, "M5", limit)
  if (stored.error) return { bars: [], environment: stored.environment, error: stored.error }
  let bars = stored.bars
  const m1 = await readCtraderM1Bars(supabase, 3000)
  if (!m1.error && m1.bars.length) {
    const tail = aggregateM1Buckets(m1.bars, 300, nowMs)
    if (tail.closed.length) bars = mergeSpotBars(bars, tail.closed)
  }
  const nowSec = Math.floor(nowMs / 1000)
  return {
    bars: bars.filter((bar) => bar.time % 300 === 0 && bar.time + 300 <= nowSec).slice(-limit),
    environment: stored.environment,
    error: null,
  }
}
