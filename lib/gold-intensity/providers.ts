/**
 * Multi-venue 5-minute data provider adapters (Vercel Free-Tier friendly).
 *
 * - Strictly HTTP pull (no WebSockets, no long-running loops).
 * - Every upstream call times out cleanly within 4000ms.
 * - Degrades gracefully if any venue fails; never crashes the route.
 * - Never substitutes GC=F futures as spot XAU/USD.
 */

import type { SupabaseClient } from "@supabase/supabase-js"
import { floorTo5mBucket, INTERVAL_MS, INTERVAL_SECONDS } from "./math"
import { getPythonServiceHeaders, getPythonServiceUrl } from "../service"
import type {
  FuturesVenueBar,
  GldVenueBar,
  RawVenueBar,
  SpotVenueBar,
  VenueFetchResult,
} from "./types"

export const PROVIDER_TIMEOUT_MS = 4000
const YAHOO_BASE_URL = "https://query1.finance.yahoo.com/v8/finance/chart"
const YAHOO_HEADERS = {
  "User-Agent": "Mozilla/5.0 (compatible; xauusd-intensity-engine/1.0)",
  Accept: "application/json",
}

export type FetchLike = typeof fetch

export interface ProviderOptions {
  fetchFn?: FetchLike
  nowMs?: number
  timeoutMs?: number
  supabase?: SupabaseClient | null
  env?: Record<string, string | undefined>
}

function safeError(err: unknown, fallback = "Provider unavailable"): string {
  const raw = err instanceof Error ? (err.name === "TimeoutError" || err.name === "AbortError" ? "Timed out (4000ms)" : err.message) : String(err ?? "")
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, "[upstream]")
    .replace(/(apikey|api_key|token|secret|key)=[^\s&]+/gi, "$1=redacted")
    .trim()
    .slice(0, 160)
  return cleaned || fallback
}

function validOhlc(open: number, high: number, low: number, close: number): boolean {
  if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) return false
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return false
  return true
}

function finiteNonNeg(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN
  return Number.isFinite(n) && n >= 0 ? n : null
}

async function fetchJsonWithTimeout(
  url: string,
  init: RequestInit,
  fetchFn: FetchLike,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetchFn(url, {
      ...init,
      cache: "no-store",
      signal: controller.signal,
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
}

interface ParsedYahooBar {
  bucketTs: string
  open: number
  high: number
  low: number
  close: number
  volume: number | null
}

/**
 * Parse Yahoo Finance v8 chart JSON into closed, validated 5m bars.
 * Filters out null entries, invalid OHLC, and still-forming bars.
 */
export function parseYahooChartBars(payload: unknown, nowMs = Date.now()): ParsedYahooBar[] {
  if (!payload || typeof payload !== "object") return []
  const chart = (payload as Record<string, unknown>).chart
  if (!chart || typeof chart !== "object") return []
  const results = (chart as Record<string, unknown>).result
  if (!Array.isArray(results) || results.length === 0) return []
  const first = results[0]
  if (!first || typeof first !== "object") return []
  const timestamps = (first as Record<string, unknown>).timestamp
  const indicators = (first as Record<string, unknown>).indicators
  if (!Array.isArray(timestamps) || !indicators || typeof indicators !== "object") return []
  const quoteArr = (indicators as Record<string, unknown>).quote
  if (!Array.isArray(quoteArr) || quoteArr.length === 0 || !quoteArr[0] || typeof quoteArr[0] !== "object") {
    return []
  }
  const quote = quoteArr[0] as Record<string, unknown>
  const opens = Array.isArray(quote.open) ? quote.open : []
  const highs = Array.isArray(quote.high) ? quote.high : []
  const lows = Array.isArray(quote.low) ? quote.low : []
  const closes = Array.isArray(quote.close) ? quote.close : []
  const volumes = Array.isArray(quote.volume) ? quote.volume : []

  const dedupe = new Map<string, ParsedYahooBar>()
  for (let i = 0; i < timestamps.length; i++) {
    const rawTs = Number(timestamps[i])
    if (!Number.isFinite(rawTs) || rawTs <= 0) continue
    // Yahoo returns bar-open Unix seconds; keep aligned 5m bars or floor to 5m bucket.
    const bucketSec = Math.floor(rawTs / INTERVAL_SECONDS) * INTERVAL_SECONDS
    const bucketMs = bucketSec * 1000
    // Strictly skip incomplete/forming bars and future bars.
    if (bucketMs + INTERVAL_MS > nowMs) continue

    const open = Number(opens[i])
    const high = Number(highs[i])
    const low = Number(lows[i])
    const close = Number(closes[i])
    if (!validOhlc(open, high, low, close)) continue

    const bucketTs = new Date(bucketMs).toISOString()
    dedupe.set(bucketTs, {
      bucketTs,
      open,
      high,
      low,
      close,
      volume: finiteNonNeg(volumes[i]),
    })
  }
  return [...dedupe.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))
}

function parseTwelveDataBars(payload: unknown, nowMs: number): SpotVenueBar[] {
  if (!payload || typeof payload !== "object") return []
  const rec = payload as Record<string, unknown>
  if (rec.status === "error") {
    throw new Error(typeof rec.message === "string" ? rec.message : "Twelve Data error")
  }
  const values = rec.values
  if (!Array.isArray(values)) return []

  const dedupe = new Map<string, SpotVenueBar>()
  for (const item of values) {
    if (!item || typeof item !== "object") continue
    const v = item as Record<string, unknown>
    if (typeof v.datetime !== "string") continue
    const rawIso = v.datetime.trim().replace(" ", "T")
    const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(rawIso)
    const parsedMs = Date.parse(hasZone ? rawIso : `${rawIso}Z`)
    if (!Number.isFinite(parsedMs) || parsedMs <= 0) continue
    const bucketTs = floorTo5mBucket(parsedMs)
    const bucketMs = Date.parse(bucketTs)
    if (bucketMs + INTERVAL_MS > nowMs) continue

    const open = Number(v.open)
    const high = Number(v.high)
    const low = Number(v.low)
    const close = Number(v.close)
    if (!validOhlc(open, high, low, close)) continue

    dedupe.set(bucketTs, {
      bucketTs,
      open,
      high,
      low,
      close,
      // Twelve Data FX/spot feeds normally omit volume/tick counts; accept if present.
      tickCount: finiteNonNeg(v.volume),
    })
  }
  return [...dedupe.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))
}

function parsePythonModule2Bars(payload: unknown, nowMs: number): SpotVenueBar[] {
  if (!payload || typeof payload !== "object") return []
  const rec = payload as Record<string, unknown>
  if (rec.ok !== true) {
    throw new Error(typeof rec.error === "string" ? rec.error : "Module 2 service returned not ok")
  }
  if (rec.symbol !== "XAU/USD" || rec.source !== "spot" || rec.interval !== "5m") {
    throw new Error("Module 2 identity mismatch")
  }
  const candles = Array.isArray(rec.candles) ? rec.candles : []
  const dedupe = new Map<string, SpotVenueBar>()
  for (const item of candles) {
    if (!item || typeof item !== "object") continue
    const c = item as Record<string, unknown>
    const tSec = Number(c.time)
    if (!Number.isFinite(tSec) || tSec <= 0) continue
    const bucketMs = Math.floor(tSec / INTERVAL_SECONDS) * INTERVAL_MS
    if (bucketMs + INTERVAL_MS > nowMs) continue
    const open = Number(c.open)
    const high = Number(c.high)
    const low = Number(c.low)
    const close = Number(c.close)
    if (!validOhlc(open, high, low, close)) continue
    const bucketTs = new Date(bucketMs).toISOString()
    dedupe.set(bucketTs, {
      bucketTs,
      open,
      high,
      low,
      close,
      tickCount: finiteNonNeg(c.tick_count ?? c.volume),
    })
  }
  return [...dedupe.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))
}

/** Spot XAU/USD adapter: Twelve Data -> cTrader database M5 -> Python /api/module2 -> Supabase cached 5m -> Yahoo XAUUSD=X. */
export async function fetchSpotVenueBars(options: ProviderOptions = {}): Promise<VenueFetchResult<SpotVenueBar>> {
  const started = Date.now()
  const fetchFn = options.fetchFn ?? fetch
  const nowMs = options.nowMs ?? Date.now()
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS
  const env = options.env ?? process.env
  const errors: string[] = []

  // 1) cTrader spot M5 — PRIMARY (mirrors lib/module2Server.ts; F-004 resolved 2026-12-28) from the analysis candles table (the site's primary spot source).
  //    The M5 volume there is tick activity, so tickCount is carried through and the
  //    spot intensity is labeled a quote-activity proxy (tick_count convention).
  //    Paginate past PostgREST's default 1000-row cap, ordering descending first so
  //    the newest bars are never silently truncated.
  if (options.supabase) {
    try {
      const sinceIso = new Date(nowMs - 10 * 86_400_000).toISOString()
      const pageSize = 1000
      const maxPages = 5
      const rawRows: Record<string, unknown>[] = []
      let queryError: string | null = null

      for (let page = 0; page < maxPages; page++) {
        const from = page * pageSize
        const to = from + pageSize - 1
        const { data, error } = await options.supabase
          .from("xauusd_analysis_candles")
          .select("ts,o,h,l,c,activity")
          .eq("source", "ctrader")
          .in("environment", ["demo", "live", "independent"])
          .eq("symbol", "XAUUSD")
          .eq("period", "M5")
          .gte("ts", sinceIso)
          .order("ts", { ascending: false })
          .range(from, to)
        if (error) {
          queryError = String((error as { message?: unknown }).message ?? "query failed").slice(0, 120)
          break
        }
        const batch = Array.isArray(data) ? (data as Record<string, unknown>[]) : []
        rawRows.push(...batch)
        if (batch.length < pageSize) break
      }

      if (!queryError && rawRows.length > 0) {
        const dedupe = new Map<string, SpotVenueBar>()
        for (const r of rawRows) {
          const ms = Date.parse(String(r.ts ?? ""))
          if (!Number.isFinite(ms) || ms + INTERVAL_MS > nowMs) continue
          const open = Number(r.o)
          const high = Number(r.h)
          const low = Number(r.l)
          const close = Number(r.c)
          if (!validOhlc(open, high, low, close)) continue
          const bucketTs = floorTo5mBucket(ms)
          dedupe.set(bucketTs, {
            bucketTs,
            open,
            high,
            low,
            close,
            tickCount: finiteNonNeg(r.activity),
          })
        }
        const bars = [...dedupe.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))
        if (bars.length > 0) {
          return { venue: "spot", ok: true, provider: "ctrader-db", bars, error: null, durationMs: Date.now() - started }
        }
        errors.push("ctrader-db: empty bars")
      } else if (queryError) {
        errors.push(`ctrader-db: ${queryError}`)
      } else {
        errors.push("ctrader-db: no rows")
      }
    } catch (err) {
      errors.push(`ctrader-db: ${safeError(err)}`)
    }
  }

  // 2) Twelve Data direct as EMERGENCY FALLBACK only (if TWELVE_DATA_API_KEY is configured in Next.js env) (if TWELVE_DATA_API_KEY is configured in Next.js env).
  const tdKey = env.TWELVE_DATA_API_KEY?.trim()
  if (tdKey) {
    try {
      const url = `https://api.twelvedata.com/time_series?symbol=XAU%2FUSD&interval=5min&outputsize=120&timezone=UTC&apikey=${encodeURIComponent(tdKey)}`
      const data = await fetchJsonWithTimeout(url, { method: "GET" }, fetchFn, timeoutMs)
      const bars = parseTwelveDataBars(data, nowMs)
      if (bars.length > 0) {
        return { venue: "spot", ok: true, provider: "twelvedata", bars, error: null, durationMs: Date.now() - started }
      }
      errors.push("twelvedata: empty bars")
    } catch (err) {
      errors.push(`twelvedata: ${safeError(err)}`)
    }
  }

  // 3) Existing Python service read-only 5m spot endpoint (/api/module2).
  const pythonBase = env.MODULE2_PYTHON_SERVICE_URL?.trim().replace(/\/+$/, "") || getPythonServiceUrl()
  if (pythonBase) {
    try {
      const url = `${pythonBase}/api/module2?symbol=${encodeURIComponent("XAU/USD")}&source=spot&interval=5m&outputsize=120`
      const headers = getPythonServiceHeaders()
      const data = await fetchJsonWithTimeout(url, { method: "GET", headers }, fetchFn, timeoutMs)
      const bars = parsePythonModule2Bars(data, nowMs)
      if (bars.length > 0) {
        return { venue: "spot", ok: true, provider: "python-module2", bars, error: null, durationMs: Date.now() - started }
      }
      errors.push("python-module2: empty bars")
    } catch (err) {
      errors.push(`python-module2: ${safeError(err)}`)
    }
  }

  // 4) Cached Supabase spot 5m candles (if present).
  if (options.supabase) {
    try {
      const sinceIso = new Date(nowMs - 5 * 86_400_000).toISOString()
      const { data, error } = await options.supabase
        .from("candles")
        .select("time, open, high, low, close, volume")
        .eq("symbol", "XAU/USD")
        .eq("source", "spot")
        .eq("interval", "5m")
        .gte("time", sinceIso)
        .order("time", { ascending: true })
        .limit(500)
      if (!error && Array.isArray(data) && data.length > 0) {
        const bars: SpotVenueBar[] = []
        for (const row of data) {
          const r = row as Record<string, unknown>
          const ms = Date.parse(String(r.time ?? ""))
          if (!Number.isFinite(ms) || ms + INTERVAL_MS > nowMs) continue
          const open = Number(r.open)
          const high = Number(r.high)
          const low = Number(r.low)
          const close = Number(r.close)
          if (!validOhlc(open, high, low, close)) continue
          bars.push({
            bucketTs: floorTo5mBucket(ms),
            open,
            high,
            low,
            close,
            tickCount: finiteNonNeg(r.volume),
          })
        }
        if (bars.length > 0) {
          return { venue: "spot", ok: true, provider: "supabase-cache", bars, error: null, durationMs: Date.now() - started }
        }
      }
    } catch (err) {
      errors.push(`supabase-cache: ${safeError(err)}`)
    }
  }

  // 5) Zero-cost Yahoo Finance spot fallback (XAUUSD=X). Never falls back to GC=F.
  try {
    const url = `${YAHOO_BASE_URL}/XAUUSD%3DX?interval=5m&range=5d`
    const data = await fetchJsonWithTimeout(url, { method: "GET", headers: YAHOO_HEADERS }, fetchFn, timeoutMs)
    const parsed = parseYahooChartBars(data, nowMs)
    const bars: SpotVenueBar[] = parsed.map((b) => ({
      bucketTs: b.bucketTs,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      tickCount: b.volume != null && b.volume > 0 ? Math.round(b.volume) : null,
    }))
    if (bars.length > 0) {
      return { venue: "spot", ok: true, provider: "yahoo:XAUUSD=X", bars, error: null, durationMs: Date.now() - started }
    }
    errors.push("yahoo:XAUUSD=X: empty bars")
  } catch (err) {
    errors.push(`yahoo:XAUUSD=X: ${safeError(err)}`)
  }

  return {
    venue: "spot",
    ok: false,
    provider: "none",
    bars: [],
    error: errors.join("; ") || "No spot provider available",
    durationMs: Date.now() - started,
  }
}

/** COMEX Futures (GC=F) adapter: zero-cost Yahoo Finance 5m bars. */
export async function fetchFuturesVenueBars(options: ProviderOptions = {}): Promise<VenueFetchResult<FuturesVenueBar>> {
  const started = Date.now()
  const fetchFn = options.fetchFn ?? fetch
  const nowMs = options.nowMs ?? Date.now()
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS

  try {
    const url = `${YAHOO_BASE_URL}/GC%3DF?interval=5m&range=5d`
    const data = await fetchJsonWithTimeout(url, { method: "GET", headers: YAHOO_HEADERS }, fetchFn, timeoutMs)
    const parsed = parseYahooChartBars(data, nowMs)
    if (parsed.length === 0) {
      return {
        venue: "futures",
        ok: false,
        provider: "yahoo:GC=F",
        bars: [],
        error: "Empty GC=F 5m bar response",
        durationMs: Date.now() - started,
      }
    }
    const bars: FuturesVenueBar[] = parsed.map((b) => ({
      bucketTs: b.bucketTs,
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      contracts: b.volume,
      // Yahoo Finance free chart bars do not expose trade/print count N.
      tradeCount: null,
    }))
    return {
      venue: "futures",
      ok: true,
      provider: "yahoo:GC=F",
      bars,
      error: null,
      durationMs: Date.now() - started,
    }
  } catch (err) {
    return {
      venue: "futures",
      ok: false,
      provider: "yahoo:GC=F",
      bars: [],
      error: safeError(err),
      durationMs: Date.now() - started,
    }
  }
}

/** Gold ETF (GLD) adapter: zero-cost Yahoo Finance 5m bars (regular equity session only). */
export async function fetchGldVenueBars(options: ProviderOptions = {}): Promise<VenueFetchResult<GldVenueBar>> {
  const started = Date.now()
  const fetchFn = options.fetchFn ?? fetch
  const nowMs = options.nowMs ?? Date.now()
  const timeoutMs = options.timeoutMs ?? PROVIDER_TIMEOUT_MS

  try {
    const url = `${YAHOO_BASE_URL}/GLD?interval=5m&range=5d&includePrePost=false`
    const data = await fetchJsonWithTimeout(url, { method: "GET", headers: YAHOO_HEADERS }, fetchFn, timeoutMs)
    const parsed = parseYahooChartBars(data, nowMs)
    if (parsed.length === 0) {
      return {
        venue: "gld",
        ok: false,
        provider: "yahoo:GLD",
        bars: [],
        error: "Empty GLD 5m bar response",
        durationMs: Date.now() - started,
      }
    }
    const bars: GldVenueBar[] = parsed.map((b) => ({
      bucketTs: b.bucketTs,
      close: b.close,
      shares: b.volume,
      tradeCount: null,
    }))
    return {
      venue: "gld",
      ok: true,
      provider: "yahoo:GLD",
      bars,
      error: null,
      durationMs: Date.now() - started,
    }
  } catch (err) {
    return {
      venue: "gld",
      ok: false,
      provider: "yahoo:GLD",
      bars: [],
      error: safeError(err),
      durationMs: Date.now() - started,
    }
  }
}

export interface AllVenuesFetchResult {
  spot: VenueFetchResult<SpotVenueBar>
  futures: VenueFetchResult<FuturesVenueBar>
  gld: VenueFetchResult<GldVenueBar>
  merged: RawVenueBar[]
}

/**
 * Merge Spot, COMEX Futures, and GLD closed 5m bars by floored UTC bucket timestamp.
 */
export function mergeVenueBars(
  spotBars: SpotVenueBar[],
  futuresBars: FuturesVenueBar[],
  gldBars: GldVenueBar[],
): RawVenueBar[] {
  const byBucket = new Map<string, RawVenueBar>()

  const getOrCreate = (ts: string): RawVenueBar => {
    const bucket = floorTo5mBucket(ts)
    let row = byBucket.get(bucket)
    if (!row) {
      row = { bucketTs: bucket }
      byBucket.set(bucket, row)
    }
    return row
  }

  for (const s of spotBars) {
    const row = getOrCreate(s.bucketTs)
    row.spotOpen = s.open
    row.spotHigh = s.high
    row.spotLow = s.low
    row.spotClose = s.close
    row.spotTickCount = s.tickCount
  }

  for (const f of futuresBars) {
    const row = getOrCreate(f.bucketTs)
    row.futuresOpen = f.open
    row.futuresHigh = f.high
    row.futuresLow = f.low
    row.futuresClose = f.close
    row.futuresContracts = f.contracts
    row.futuresTradeCount = f.tradeCount
  }

  for (const g of gldBars) {
    const row = getOrCreate(g.bucketTs)
    row.gldClose = g.close
    row.gldShares = g.shares
    row.gldTradeCount = g.tradeCount
  }

  return [...byBucket.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))
}

/** Fetch all 3 continuous venues concurrently with isolated 4000ms timeouts. */
export async function fetchAllVenueBars(options: ProviderOptions = {}): Promise<AllVenuesFetchResult> {
  const [spot, futures, gld] = await Promise.all([
    fetchSpotVenueBars(options),
    fetchFuturesVenueBars(options),
    fetchGldVenueBars(options),
  ])
  const merged = mergeVenueBars(spot.bars, futures.bars, gld.bars)
  return { spot, futures, gld, merged }
}
