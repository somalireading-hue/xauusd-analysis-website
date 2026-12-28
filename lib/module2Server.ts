/**
 * Server-only fetcher for Module 2 5m spot bars.
 *
 * PRIMARY source (2026-12-25): cTrader database history — stored M5 bars in
 * `xauusd_analysis_candles` (source=ctrader) plus complete M1-derived 5m
 * tail buckets from `xauusd_candles`. The Python Twelve Data 5m service is
 * retained only as an emergency fallback when the database has no usable
 * bars; the two sources are never mixed within one payload.
 *
 * - Passes x-vercel-protection-bypass from getPythonServiceHeaders() only
 *   server-side on the fallback path; never exposes headers/keys in errors.
 * - 45s in-memory cache + shared in-flight promise so concurrent page renders /
 *   duplicate client refreshes never stampede the database or provider.
 */

import { getPythonServiceHeaders, getPythonServiceUrl } from "./service"
import { getAnonClient } from "./supabase"
import { readCtraderM5Bars } from "./ctraderSpot"
import { prepareModule2Bars, type M2Bar } from "./module2"

export interface M2DataQuality {
  candle_interval_seconds?: number
  validated_at?: string
  input_rows?: number
  invalid_candle_times?: number
  invalid_ohlc_rows?: number
  unaligned_candle_times?: number
  duplicate_candle_times?: number
  excluded_future_candles?: number
  excluded_incomplete_candles?: number
  excluded_rows?: number
  latest_excluded_candle?: string | null
  gap_count?: number
}

export interface M2ServerResult {
  ok: boolean
  bars: M2Bar[]
  fetchedAt: string | null
  asOf: number | null
  dataQuality: M2DataQuality | null
  error: string | null
  /** Actual source of `bars` when ok: cTrader database (primary) or the Twelve Data emergency fallback. */
  provider?: "ctrader-db" | "twelvedata" | null
}

const TTL_MS = 45_000

let cached: { at: number; result: M2ServerResult } | null = null
let inflight: Promise<M2ServerResult> | null = null

function safeErrorMessage(raw: unknown): string {
  if (typeof raw !== "string" || !raw.trim()) return "5m spot feed unavailable"
  // Strip any URLs or query strings defensively before surfacing text in UI.
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, "[service]")
    .replace(/(apikey|api_key|token|key)=[^\s&]+/gi, "$1=redacted")
    .trim()
    .slice(0, 180)
  return cleaned || "5m spot feed unavailable"
}

function getServiceBase(): string | null {
  const explicit = process.env.MODULE2_PYTHON_SERVICE_URL?.trim()
  if (explicit) return explicit.replace(/\/+$/, "")
  return getPythonServiceUrl()
}

async function fetchModule2FromDatabase(): Promise<M2ServerResult> {
  const supabase = getAnonClient()
  if (!supabase) {
    return { ok: false, bars: [], fetchedAt: null, asOf: null, dataQuality: null, error: "cTrader 5m history is not configured (Supabase client unavailable)" }
  }
  try {
    const now = Date.now()
    const { bars: stored, error } = await readCtraderM5Bars(supabase, now, 5000)
    if (error) {
      return { ok: false, bars: [], fetchedAt: null, asOf: null, dataQuality: null, error: safeErrorMessage(error) }
    }
    const bars = prepareModule2Bars(stored.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close })), Math.floor(now / 1000))
    const fetchedAt = stored.reduce<string | null>((max, b) => (b.fetched_at && (!max || b.fetched_at > max) ? b.fetched_at : max), null)
    const dataQuality: M2DataQuality = {
      candle_interval_seconds: 300,
      validated_at: fetchedAt ?? undefined,
      input_rows: stored.length,
    }
    if (bars.length < 50) {
      return { ok: false, bars: [], fetchedAt, asOf: bars.length ? bars[bars.length - 1].time + 300 : null, dataQuality, error: `Only ${bars.length} validated closed cTrader 5m bars in database` }
    }
    return { ok: true, bars, fetchedAt, asOf: bars[bars.length - 1].time + 300, dataQuality, error: null, provider: "ctrader-db" }
  } catch {
    return { ok: false, bars: [], fetchedAt: null, asOf: null, dataQuality: null, error: "Could not read cTrader 5m database history" }
  }
}

async function fetchModule2FromService(): Promise<M2ServerResult> {
  const base = getServiceBase()
  if (!base) {
    return { ok: false, bars: [], fetchedAt: null, asOf: null, dataQuality: null, error: "Python service URL is not configured" }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 25_000)
  try {
    const url = `${base}/api/module2?symbol=${encodeURIComponent("XAU/USD")}&source=spot&interval=5m&outputsize=5000`
    const res = await fetch(url, {
      method: "GET",
      headers: getPythonServiceHeaders(),
      cache: "no-store",
      signal: controller.signal,
    })
    if (!res.ok) {
      return { ok: false, bars: [], fetchedAt: null, asOf: null, dataQuality: null, error: `5m service HTTP ${res.status}` }
    }
    const body: unknown = await res.json()
    if (!body || typeof body !== "object") {
      return { ok: false, bars: [], fetchedAt: null, asOf: null, dataQuality: null, error: "Unexpected response from 5m service" }
    }
    const rec = body as Record<string, unknown>
    const fetchedAt = typeof rec.fetchedAt === "string" ? rec.fetchedAt : null
    const asOf = typeof rec.asOf === "number" && Number.isFinite(rec.asOf) ? rec.asOf : null
    const dataQuality = rec.dataQuality && typeof rec.dataQuality === "object" ? (rec.dataQuality as M2DataQuality) : null

    if (rec.ok !== true) {
      return { ok: false, bars: [], fetchedAt, asOf, dataQuality, error: safeErrorMessage(rec.error) }
    }
    if (rec.symbol !== "XAU/USD" || rec.source !== "spot" || rec.interval !== "5m" || rec.provider !== "twelvedata") {
      return { ok: false, bars: [], fetchedAt, asOf, dataQuality, error: "Spot XAU/USD 5m identity check failed — candles rejected" }
    }

    const rawCandles = Array.isArray(rec.candles) ? rec.candles : []
    const mapped: M2Bar[] = []
    for (const item of rawCandles) {
      if (!item || typeof item !== "object") continue
      const c = item as Record<string, unknown>
      const time = Number(c.time)
      const open = Number(c.open)
      const high = Number(c.high)
      const low = Number(c.low)
      const close = Number(c.close)
      if (![time, open, high, low, close].every((v) => Number.isFinite(v))) continue
      if (time % 300 !== 0 || time <= 0 || open <= 0 || high <= 0 || low <= 0 || close <= 0) continue
      if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue
      mapped.push({ time, open, high, low, close })
    }
    const bars = prepareModule2Bars(mapped, asOf ?? undefined)
    if (bars.length < 50) {
      return {
        ok: false,
        bars: [],
        fetchedAt,
        asOf,
        dataQuality,
        error: `Only ${bars.length} validated closed 5m spot bars after filtering`,
      }
    }
    return { ok: true, bars, fetchedAt, asOf, dataQuality, error: null, provider: "twelvedata" }
  } catch (err) {
    const timedOut = err instanceof Error && err.name === "AbortError"
    return {
      ok: false,
      bars: [],
      fetchedAt: null,
      asOf: null,
      dataQuality: null,
      error: timedOut ? "Timed out waiting for 5m spot candles (25s)" : "Could not reach the 5m spot candle service",
    }
  } finally {
    clearTimeout(timer)
  }
}

export async function getModule2SpotHistory(options: { force?: boolean } = {}): Promise<M2ServerResult> {
  const now = Date.now()
  if (!options.force && cached && now - cached.at < TTL_MS) return cached.result
  if (inflight) {
    const shared = await inflight
    // If a force refresh failed (e.g. upstream rate limit) but a recent good cache exists, keep the recent good bars.
    if (!shared.ok && cached && cached.result.ok) return cached.result
    return shared
  }
  inflight = (async (): Promise<M2ServerResult> => {
    const fromDb = await fetchModule2FromDatabase()
    return fromDb.ok ? fromDb : fetchModule2FromService()
  })()
    .then((result) => {
      if (result.ok) cached = { at: Date.now(), result }
      return result
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}
