/**
 * Supabase persistence & ingestion orchestration for gold_venue_bars_5m.
 *
 * - Read path (`fetchLatestGoldVenueBars`) reads ONLY from Supabase (zero upstream API calls).
 * - Verified-only publication: current-UTC-day buckets are held back on both
 *   read and write paths until they become prior-day bars (see math.ts cutoff).
 * - Write path (`ingestGoldVenueBars`) fetches closed 5m bars, seeds causal baselines
 *   from Supabase rolling history (paginated past PostgREST's 1000-row limit), computes
 *   metrics/regimes, upserts rows, and runs `prune_gold_venue_bars_5m()` daily when UTC
 *   hour === 0 && minute < 10.
 */

import type { SupabaseClient } from "@supabase/supabase-js"
import {
  computeGoldVenueBars,
  getGldOzPerShare,
  isVerifiedBucket,
  startOfUtcDayMs,
} from "./math"
import { fetchAllVenueBars, type FetchLike } from "./providers"
import type {
  GoldIntensityIngestResult,
  GoldIntensityLatestResponse,
  GoldVenueBarRow,
  HistoricalBarBaseline,
  RawVenueBar,
} from "./types"

const TABLE = "gold_venue_bars_5m"
const HISTORY_LOOKBACK_DAYS = 35
const PAGE_SIZE = 1000
const MAX_HISTORY_PAGES = 12
const UPSERT_CHUNK_SIZE = 250

const SELECT_COLUMNS = [
  "bucket_ts",
  "spot_open",
  "spot_high",
  "spot_low",
  "spot_close",
  "futures_open",
  "futures_high",
  "futures_low",
  "futures_close",
  "gld_close",
  "basis_usd",
  "basis_delta",
  "futures_contracts",
  "futures_trade_count",
  "spot_tick_count",
  "gld_shares",
  "gld_trade_count",
  "size_mode",
  "gld_active",
  "lbma_window",
  "futures_vol_oz",
  "futures_intensity",
  "futures_rel_intensity",
  "spot_tick_intensity",
  "spot_rel_intensity",
  "gld_vol_oz",
  "gld_intensity",
  "gld_rel_intensity",
  "avg_size_oz",
  "regime",
].join(",")

export function clampLimit(raw: string | number | null | undefined, fallback = 120): number {
  if (raw == null || raw === "") return fallback
  const n = typeof raw === "number" ? raw : Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(1, Math.min(500, Math.floor(n)))
}

export function shouldRunDailyPrune(now: Date): boolean {
  return now.getUTCHours() === 0 && now.getUTCMinutes() < 10
}

function toNum(v: unknown): number | null {
  if (v == null) return null
  const n = typeof v === "number" ? v : Number(v)
  return Number.isFinite(n) ? n : null
}

function normalizeRow(raw: Record<string, unknown>): GoldVenueBarRow {
  const regimeRaw = String(raw.regime ?? "NEUTRAL")
  const regime =
    regimeRaw === "ACCUMULATION" || regimeRaw === "MANIPULATION" || regimeRaw === "DISTRIBUTION"
      ? regimeRaw
      : "NEUTRAL"
  const sizeModeRaw = raw.size_mode
  const size_mode = sizeModeRaw === "EXACT_PRINT" || sizeModeRaw === "BAR_PROXY" ? sizeModeRaw : null
  const lbmaRaw = raw.lbma_window
  const lbma_window = lbmaRaw === "AM" || lbmaRaw === "PM" ? lbmaRaw : null

  return {
    bucket_ts: new Date(String(raw.bucket_ts)).toISOString(),
    spot_open: toNum(raw.spot_open),
    spot_high: toNum(raw.spot_high),
    spot_low: toNum(raw.spot_low),
    spot_close: toNum(raw.spot_close),
    futures_open: toNum(raw.futures_open),
    futures_high: toNum(raw.futures_high),
    futures_low: toNum(raw.futures_low),
    futures_close: toNum(raw.futures_close),
    gld_close: toNum(raw.gld_close),
    basis_usd: toNum(raw.basis_usd),
    basis_delta: toNum(raw.basis_delta),
    futures_contracts: toNum(raw.futures_contracts),
    futures_trade_count: toNum(raw.futures_trade_count),
    spot_tick_count: toNum(raw.spot_tick_count),
    gld_shares: toNum(raw.gld_shares),
    gld_trade_count: toNum(raw.gld_trade_count),
    size_mode,
    gld_active: raw.gld_active === true,
    lbma_window,
    futures_vol_oz: toNum(raw.futures_vol_oz),
    futures_intensity: toNum(raw.futures_intensity),
    futures_rel_intensity: toNum(raw.futures_rel_intensity),
    spot_tick_intensity: toNum(raw.spot_tick_intensity),
    spot_rel_intensity: toNum(raw.spot_rel_intensity),
    gld_vol_oz: toNum(raw.gld_vol_oz),
    gld_intensity: toNum(raw.gld_intensity),
    gld_rel_intensity: toNum(raw.gld_rel_intensity),
    avg_size_oz: toNum(raw.avg_size_oz),
    regime,
  }
}

/**
 * Read latest VERIFIED bars from Supabase only (never hits upstream APIs).
 * Buckets on/after the current UTC day are held back until they can be
 * verified as prior-day closed bars (see `verifiedCutoffMs` in math.ts).
 */
export async function fetchLatestGoldVenueBars(
  supabase: SupabaseClient | null,
  limit = 120,
  now: Date = new Date(),
): Promise<GoldIntensityLatestResponse> {
  const safeLimit = clampLimit(limit, 120)
  const gldOzPerShare = getGldOzPerShare()
  const nowMs = now.getTime()
  const verifiedBeforeIso = new Date(startOfUtcDayMs(nowMs)).toISOString()

  if (!supabase) {
    return {
      ok: false,
      dtMinutes: 5,
      gldOzPerShare,
      count: 0,
      latest: null,
      bars: [],
      error: "Supabase is not configured",
    }
  }

  try {
    const { data, error } = await supabase
      .from(TABLE)
      .select(SELECT_COLUMNS)
      .lt("bucket_ts", verifiedBeforeIso)
      .order("bucket_ts", { ascending: false })
      .limit(safeLimit)

    if (error) {
      return {
        ok: false,
        dtMinutes: 5,
        gldOzPerShare,
        count: 0,
        latest: null,
        bars: [],
        error: error.message.slice(0, 200),
      }
    }

    const rows = (Array.isArray(data) ? data : [])
      .map((item) => normalizeRow(item as unknown as Record<string, unknown>))
      // Defense in depth: never publish current-UTC-day (unverified) buckets.
      .filter((row) => isVerifiedBucket(row.bucket_ts, nowMs))
      .reverse() // Ascending chronological order for charts and rolling inspection.

    return {
      ok: true,
      dtMinutes: 5,
      gldOzPerShare,
      count: rows.length,
      latest: rows.length > 0 ? rows[rows.length - 1] : null,
      bars: rows,
      error: null,
    }
  } catch (err) {
    return {
      ok: false,
      dtMinutes: 5,
      gldOzPerShare,
      count: 0,
      latest: null,
      bars: [],
      error: err instanceof Error ? err.message.slice(0, 200) : "Failed to read gold_venue_bars_5m",
    }
  }
}

async function fetchHistoryRows(
  supabase: SupabaseClient,
  sinceIso: string,
  beforeIso: string,
): Promise<{ rows: GoldVenueBarRow[]; error: string | null }> {
  const collected: GoldVenueBarRow[] = []
  for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
    const from = page * PAGE_SIZE
    const to = from + PAGE_SIZE - 1
    const { data, error } = await supabase
      .from(TABLE)
      .select(SELECT_COLUMNS)
      .gte("bucket_ts", sinceIso)
      .lt("bucket_ts", beforeIso)
      .order("bucket_ts", { ascending: true })
      .range(from, to)

    if (error) {
      return { rows: [], error: error.message.slice(0, 200) }
    }
    const batch = Array.isArray(data) ? data : []
    for (const item of batch) {
      collected.push(normalizeRow(item as unknown as Record<string, unknown>))
    }
    if (batch.length < PAGE_SIZE) break
  }
  return { rows: collected, error: null }
}

/** Merge newly fetched venue fields with existing stored row so missing fallback fields never erase richer stored data. */
function mergeWithExistingRaw(incoming: RawVenueBar, existing?: GoldVenueBarRow): RawVenueBar {
  if (!existing) return incoming
  return {
    bucketTs: incoming.bucketTs,
    spotOpen: incoming.spotOpen ?? existing.spot_open,
    spotHigh: incoming.spotHigh ?? existing.spot_high,
    spotLow: incoming.spotLow ?? existing.spot_low,
    spotClose: incoming.spotClose ?? existing.spot_close,
    spotTickCount: incoming.spotTickCount ?? existing.spot_tick_count,
    futuresOpen: incoming.futuresOpen ?? existing.futures_open,
    futuresHigh: incoming.futuresHigh ?? existing.futures_high,
    futuresLow: incoming.futuresLow ?? existing.futures_low,
    futuresClose: incoming.futuresClose ?? existing.futures_close,
    futuresContracts: incoming.futuresContracts ?? existing.futures_contracts,
    futuresTradeCount: incoming.futuresTradeCount ?? existing.futures_trade_count,
    futuresExactPrintSizesOz: incoming.futuresExactPrintSizesOz,
    gldClose: incoming.gldClose ?? existing.gld_close,
    gldShares: incoming.gldShares ?? existing.gld_shares,
    gldTradeCount: incoming.gldTradeCount ?? existing.gld_trade_count,
    gldExactPrintShares: incoming.gldExactPrintShares,
  }
}

function toHistoricalBaseline(row: GoldVenueBarRow): HistoricalBarBaseline {
  return {
    bucketTs: row.bucket_ts,
    futuresHigh: row.futures_high,
    futuresLow: row.futures_low,
    futuresClose: row.futures_close,
    spotHigh: row.spot_high,
    spotLow: row.spot_low,
    spotClose: row.spot_close,
    basisUsd: row.basis_usd,
    futuresIntensity: row.futures_intensity,
    spotTickIntensity: row.spot_tick_intensity,
    gldIntensity: row.gld_intensity,
    gldActive: row.gld_active,
    avgSizeOz: row.avg_size_oz,
  }
}

export interface IngestOptions {
  supabase: SupabaseClient
  fetchFn?: FetchLike
  now?: Date
  forcePrune?: boolean
  timeoutMs?: number
  env?: Record<string, string | undefined>
}

/**
 * Full 4-venue ingestion cycle:
 *  1. Fetch spot, GC=F futures, and GLD 5m bars concurrently (4000ms timeout each).
 *  2. Load 35-day causal history from gold_venue_bars_5m.
 *  3. Compute normalized volume, intensity, 20d slot R_m, basis, LBMA flags, and AMD regime.
 *  4. Upsert computed rows in bounded chunks.
 *  5. Call prune_gold_venue_bars_5m() when UTC hour === 0 && minute < 10 (or forcePrune).
 */
export async function ingestGoldVenueBars(options: IngestOptions): Promise<GoldIntensityIngestResult> {
  const now = options.now ?? new Date()
  const nowIso = now.toISOString()
  const warnings: string[] = []

  const fetched = await fetchAllVenueBars({
    fetchFn: options.fetchFn,
    nowMs: now.getTime(),
    timeoutMs: options.timeoutMs,
    supabase: options.supabase,
    env: options.env,
  })

  if (!fetched.spot.ok) warnings.push(`spot unavailable: ${fetched.spot.error ?? "unknown"}`)
  if (!fetched.futures.ok) warnings.push(`futures unavailable: ${fetched.futures.error ?? "unknown"}`)
  if (!fetched.gld.ok) warnings.push(`gld unavailable: ${fetched.gld.error ?? "unknown"}`)

  const venuesSummary = {
    spot: {
      ok: fetched.spot.ok,
      provider: fetched.spot.provider,
      count: fetched.spot.bars.length,
      error: fetched.spot.error,
      durationMs: fetched.spot.durationMs,
    },
    futures: {
      ok: fetched.futures.ok,
      provider: fetched.futures.provider,
      count: fetched.futures.bars.length,
      error: fetched.futures.error,
      durationMs: fetched.futures.durationMs,
    },
    gld: {
      ok: fetched.gld.ok,
      provider: fetched.gld.provider,
      count: fetched.gld.bars.length,
      error: fetched.gld.error,
      durationMs: fetched.gld.durationMs,
    },
  }

  if (fetched.merged.length === 0) {
    return {
      ok: false,
      timestamp: nowIso,
      upserted: 0,
      pruned: null,
      pruneRan: false,
      latestBucketTs: null,
      venues: venuesSummary,
      warnings,
      error: "All upstream venues failed or returned no closed 5m bars",
    }
  }

  // Verified-only publication: hold back the current UTC day's bars until
  // they roll into prior-day closed bars that can be verified. They are
  // picked up by a later ingest once the UTC day boundary passes.
  const verifiedBeforeIso = new Date(startOfUtcDayMs(now.getTime())).toISOString()
  const verifiedMerged = fetched.merged.filter((bar) => bar.bucketTs < verifiedBeforeIso)
  const heldBackCount = fetched.merged.length - verifiedMerged.length
  if (heldBackCount > 0) {
    warnings.push(
      `held back ${heldBackCount} current-UTC-day bar(s) pending verification (eligible from ${verifiedBeforeIso})`,
    )
  }
  if (verifiedMerged.length === 0) {
    return {
      ok: true,
      timestamp: nowIso,
      upserted: 0,
      pruned: null,
      pruneRan: false,
      latestBucketTs: null,
      venues: venuesSummary,
      warnings,
      error: null,
    }
  }

  const sinceIso = new Date(now.getTime() - HISTORY_LOOKBACK_DAYS * 86_400_000).toISOString()
  const historyRes = await fetchHistoryRows(options.supabase, sinceIso, verifiedBeforeIso)
  if (historyRes.error) {
    return {
      ok: false,
      timestamp: nowIso,
      upserted: 0,
      pruned: null,
      pruneRan: false,
      latestBucketTs: null,
      venues: venuesSummary,
      warnings,
      error: `Failed to read rolling history: ${historyRes.error}`,
    }
  }

  const existingByBucket = new Map<string, GoldVenueBarRow>()
  for (const row of historyRes.rows) {
    existingByBucket.set(row.bucket_ts, row)
  }

  const enrichedRaw = verifiedMerged.map((bar) => mergeWithExistingRaw(bar, existingByBucket.get(bar.bucketTs)))
  const firstIncomingMs = Date.parse(enrichedRaw[0].bucketTs)
  const priorHistory = historyRes.rows
    .filter((r) => Date.parse(r.bucket_ts) < firstIncomingMs)
    .map(toHistoricalBaseline)

  const computedRows = computeGoldVenueBars(enrichedRaw, {
    history: priorHistory,
    gldOzPerShare: getGldOzPerShare(options.env?.NEXT_PUBLIC_GLD_OZ_PER_SHARE),
    nowMs: now.getTime(),
  })

  // Upsert in bounded chunks so payloads remain small.
  let upserted = 0
  for (let i = 0; i < computedRows.length; i += UPSERT_CHUNK_SIZE) {
    const chunk = computedRows.slice(i, i + UPSERT_CHUNK_SIZE).map((r) => ({
      ...r,
      ingested_at: nowIso,
    }))
    const { error: upsertError } = await options.supabase
      .from(TABLE)
      .upsert(chunk, { onConflict: "bucket_ts" })
    if (upsertError) {
      return {
        ok: false,
        timestamp: nowIso,
        upserted,
        pruned: null,
        pruneRan: false,
        latestBucketTs: null,
        venues: venuesSummary,
        warnings,
        error: `Upsert failed: ${upsertError.message.slice(0, 200)}`,
      }
    }
    upserted += chunk.length
  }

  // Run daily retention pruning when UTC hour is 0 and minute < 10 (or forced).
  let pruneRan = false
  let pruned: number | null = null
  if (options.forcePrune || shouldRunDailyPrune(now)) {
    pruneRan = true
    try {
      const { data: pruneCount, error: pruneError } = await options.supabase.rpc("prune_gold_venue_bars_5m")
      if (pruneError) {
        warnings.push(`prune warning: ${pruneError.message.slice(0, 120)}`)
      } else if (typeof pruneCount === "number" && Number.isFinite(pruneCount)) {
        pruned = pruneCount
      }
    } catch (err) {
      warnings.push(`prune warning: ${err instanceof Error ? err.message.slice(0, 120) : "unknown"}`)
    }
  }

  return {
    ok: true,
    timestamp: nowIso,
    upserted,
    pruned,
    pruneRan,
    latestBucketTs: computedRows.length > 0 ? computedRows[computedRows.length - 1].bucket_ts : null,
    venues: venuesSummary,
    warnings,
    error: null,
  }
}
