/**
 * Shared scan engine, used by both the Vercel cron route and the
 * dashboard's Run scan button.
 *
 * For each interval (1H + 4H, run in parallel):
 *   1. Calls the Python SMC service (/api/analyze) over HTTP
 *   2. Persists candles + swings + BOS/CHOCH + OB/FVG + liquidity + waves +
 *      confluence signals into Supabase
 *   3. Records the run in scan_runs and stamps cache_meta
 *
 * The results array reports per-interval status: ok / skipped (rate-guard) /
 * error. Nothing throws out of here — callers get honest per-interval state.
 */

import { FUTURES_SYMBOL, SPOT_SYMBOL, isSpotSource } from "./feed.ts"
import { resolveServiceIdentity, validateServiceTimestamps } from "./scanValidation.ts"
import { parseTimestamp } from "./indicators.ts"

export const SYMBOL = FUTURES_SYMBOL
export const INTERVALS = ["1h", "4h"] as const

// Per-interval fetch ceiling. Two intervals run in parallel, so the worst case
// is one timeout plus writes — comfortably inside the 60s function cap.
const FETCH_TIMEOUT_MS = 45_000
const CACHE_GUARD_MS = 30 * 60 * 1000 // don't re-fetch if a fetch happened in last 30 min
const FORCE_COOLDOWN_MS = 20 * 1000 // dashboard button bypasses the 30-min guard but still honors a short cooldown

interface ServicePayload {
  ok: boolean
  error?: string
  symbol?: string
  source?: string
  meta?: Record<string, unknown>
  candles?: Array<{ time: string; open: number; high: number; low: number; close: number; volume: number }>
  swings?: Array<{ time: string | null; direction: "high" | "low"; level: number }>
  bos_choch?: Array<{ time: string | null; event: "BOS" | "CHOCH"; direction: "bullish" | "bearish"; level: number | null }>
  order_blocks?: Array<{ time: string | null; type: "bullish" | "bearish"; top: number | null; bottom: number | null; ob_volume: number | null; percentage: number | null }>
  fvgs?: Array<{ time: string | null; direction: "bullish" | "bearish"; top: number | null; bottom: number | null; mitigated_index: number | null }>
  liquidity_zones?: Array<{ time: string | null; direction: "high" | "low"; level: number; end: number | null; swept: boolean | null }>
  previous_high_low?: Array<{ time: string | null; previous_high: number | null; previous_low: number | null; broken_high: boolean | null; broken_low: boolean | null }>
  waves?: Array<{ time: string | null; direction: "up" | "down"; price: number | null; rsi: number | null; exhaustion: boolean }>
  signals?: Array<{ type: "SCAN" | "SWEEP" | "SIGNAL"; message: string; direction: "bullish" | "bearish"; confluence: Record<string, boolean>; time: string | null }>
  momentum?: { state: string; rsi: number; ema20_slope: string; ema_spread: number }
  exhaustion?: { exhausted: boolean; reason: string; trend?: string }
  wave_direction?: string
  meta_extra?: Record<string, unknown>
}

export interface RunResult {
  interval: string
  status: "ok" | "skipped" | "error"
  symbol?: string
  rows?: number
  source?: string
  error?: string
  note?: string
}

async function deleteInterval(supabase: any, table: string, symbol: string, interval: string) {
  await supabase.from(table).delete().eq("symbol", symbol).eq("interval", interval)
}

async function insertRows(supabase: any, table: string, rows: any[]) {
  if (!rows.length) return { inserted: 0, error: null as string | null }
  const { error } = await supabase.from(table).insert(rows)
  return { inserted: error ? 0 : rows.length, error: error?.message ?? null }
}

export async function runInterval(supabase: any, interval: string, force = false): Promise<RunResult> {
  const started = Date.now()
  const PYTHON_SERVICE_URL = process.env.VERCEL_ENV === "preview"
    ? process.env.PYTHON_SERVICE_URL_PREVIEW ?? process.env.PYTHON_SERVICE_URL
    : process.env.PYTHON_SERVICE_URL
  try {
    // Rate-limit only cache rows whose storage identity agrees with their
    // source. Legacy GC=F + spot rows are deliberately not considered fresh.
    const { data: cacheData } = await supabase
      .from("cache_meta")
      .select("symbol, last_fetched_at, rows, source")
      .in("symbol", [FUTURES_SYMBOL, SPOT_SYMBOL])
      .eq("interval", interval)
    const cache = ((cacheData ?? []) as Array<{
      symbol: string
      last_fetched_at: string | null
      rows: number | null
      source: string | null
    }>)
      .filter((row) => {
        const spot = isSpotSource(row.source)
        return row.symbol === SPOT_SYMBOL ? spot : row.symbol === FUTURES_SYMBOL && !spot
      })
      .sort((a, b) => {
        const bTime = b.last_fetched_at ? parseTimestamp(b.last_fetched_at).getTime() : 0
        const aTime = a.last_fetched_at ? parseTimestamp(a.last_fetched_at).getTime() : 0
        return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0)
      })[0]

    if (cache?.last_fetched_at) {
      const ageMs = Date.now() - parseTimestamp(cache.last_fetched_at).getTime()
      if (!force && ageMs >= 0 && ageMs < CACHE_GUARD_MS && (cache.rows ?? 0) > 0) {
        const mins = Math.max(1, Math.round(ageMs / 60000))
        return { interval, status: "skipped", symbol: cache.symbol, rows: cache.rows ?? 0, source: cache.source ?? undefined, note: `fresh — last scan ${mins} min ago` }
      }
      if (force && ageMs >= 0 && ageMs < FORCE_COOLDOWN_MS && (cache.rows ?? 0) > 0) {
        const secs = Math.max(1, Math.round(ageMs / 1000))
        return { interval, status: "skipped", symbol: cache.symbol, rows: cache.rows ?? 0, source: cache.source ?? undefined, note: `cooldown — last scan ${secs}s ago` }
      }
    }

    if (!PYTHON_SERVICE_URL) {
      return { interval, status: "error", error: "PYTHON_SERVICE_URL is not set" }
    }

    const bypass = process.env.SERVICE_BYPASS_SECRET
    const resp = await fetch(`${PYTHON_SERVICE_URL}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Vercel Deployment Protection bypass for automation (see
        // Project Settings > Deployment Protection > Protection Bypass for Automation).
        ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
      },
      body: JSON.stringify({ symbol: SYMBOL, interval, period: "1mo", source: "futures", swing_length: 5 }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
    if (!resp.ok) {
      const text = await resp.text().catch(() => "")
      return { interval, status: "error", error: `service HTTP ${resp.status}: ${text.slice(0, 300)}` }
    }
    const payload = (await resp.json()) as ServicePayload & { ok: boolean }

    if (!payload || !payload.ok) {
      return { interval, status: "error", error: payload?.error || "service returned no data" }
    }

    let identity: ReturnType<typeof resolveServiceIdentity>
    try {
      identity = resolveServiceIdentity(payload)
    } catch (error: any) {
      return { interval, status: "error", error: String(error?.message ?? error).slice(0, 500) }
    }
    const timestampError = validateServiceTimestamps(
      payload as unknown as Record<string, unknown>,
      Date.now(),
    )
    if (timestampError) return { interval, status: "error", error: timestampError.slice(0, 500) }

    const { symbol, source } = identity
    const nowIso = new Date().toISOString()
    const candles = (payload.candles ?? []).filter((c) => c && c.time)

    // candles — upsert (unique symbol,interval,time)
    if (candles.length) {
      const rows = candles.map((c) => ({
        symbol,
        interval,
        time: c.time,
        open: c.open,
        high: c.high,
        low: c.low,
        close: c.close,
        volume: c.volume ?? 0,
        source,
        fetched_at: nowIso,
      }))
      const { error } = await supabase
        .from("candles")
        .upsert(rows, { onConflict: "symbol,interval,time" })
      if (error) return { interval, status: "error", error: `candles: ${error.message}` }
    }

    // Zones — replace wholesale for the given interval (service returns a
    // complete snapshot; delete-then-insert keeps the table consistent).
    await deleteInterval(supabase, "smc_swings", symbol, interval)
    await deleteInterval(supabase, "bos_choch_events", symbol, interval)
    await deleteInterval(supabase, "order_blocks", symbol, interval)
    await deleteInterval(supabase, "fvgs", symbol, interval)
    await deleteInterval(supabase, "liquidity_zones", symbol, interval)
    await deleteInterval(supabase, "previous_high_low", symbol, interval)
    await deleteInterval(supabase, "wave_swings", symbol, interval)
    await deleteInterval(supabase, "signals", symbol, interval)

    const swings = (payload.swings ?? [])
      .filter((s) => s && s.time)
      .map((s) => ({ symbol, interval, time: s.time, direction: s.direction, level: s.level, fetched_at: nowIso }))
    await insertRows(supabase, "smc_swings", swings)

    const bos = (payload.bos_choch ?? [])
      .filter((b) => b && b.time)
      .map((b) => ({ symbol, interval, time: b.time, event: b.event, direction: b.direction, level: b.level, fetched_at: nowIso }))
    await insertRows(supabase, "bos_choch_events", bos)

    const obs = (payload.order_blocks ?? [])
      .filter((o) => o && o.time)
      .map((o) => ({ symbol, interval, time: o.time, type: o.type, top: o.top, bottom: o.bottom, ob_volume: o.ob_volume, percentage: o.percentage, active: true, fetched_at: nowIso }))
    await insertRows(supabase, "order_blocks", obs)

    const fvgs = (payload.fvgs ?? [])
      .filter((f) => f && f.time)
      .map((f) => ({ symbol, interval, time: f.time, direction: f.direction, top: f.top, bottom: f.bottom, mitigated: f.mitigated_index != null, fetched_at: nowIso }))
    await insertRows(supabase, "fvgs", fvgs)

    const liq = (payload.liquidity_zones ?? [])
      .filter((l) => l && l.time)
      .map((l) => ({
        symbol,
        interval,
        time: l.time,
        direction: l.direction,
        level: l.level,
        swept: Boolean(l.swept),
        fetched_at: nowIso,
      }))
    await insertRows(supabase, "liquidity_zones", liq)

    const prev = (payload.previous_high_low ?? [])
      .filter((p) => p && p.time && (p.previous_high != null || p.previous_low != null))
      .map((p) => ({
        symbol,
        interval,
        time: p.time,
        previous_high: p.previous_high,
        previous_low: p.previous_low,
        broken_high: Boolean(p.broken_high),
        broken_low: Boolean(p.broken_low),
        fetched_at: nowIso,
      }))
    await insertRows(supabase, "previous_high_low", prev)

    const waves = (payload.waves ?? [])
      .filter((w) => w && w.time)
      .map((w) => ({ symbol, interval, time: w.time, direction: w.direction, price: w.price, rsi: w.rsi, exhaustion: Boolean(w.exhaustion), fetched_at: nowIso }))
    await insertRows(supabase, "wave_swings", waves)

    const sigs = (payload.signals ?? [])
      .filter((s) => s && s.time)
      .map((s) => ({ symbol, interval, time: s.time, type: s.type, direction: s.direction, message: s.message, confluence: s.confluence, fetched_at: nowIso }))
    await insertRows(supabase, "signals", sigs)

    const { error: runError } = await supabase.from("scan_runs").insert({
      symbol,
      interval,
      status: "ok",
      data_rows: candles.length,
      source,
      momentum: payload.momentum ?? null,
      wave_direction: payload.wave_direction ?? null,
      exhaustion: payload.exhaustion ?? null,
      latest_close: (payload as any)?.meta?.latest_close ?? null,
      started_at: new Date(started).toISOString(),
      finished_at: nowIso,
    })
    if (runError) return { interval, status: "error", error: `scan_runs: ${runError.message}`, rows: candles.length }

    await supabase.from("cache_meta").upsert({
      symbol,
      interval,
      last_fetched_at: nowIso,
      rows: candles.length,
      source,
    })

    return { interval, status: "ok", symbol, rows: candles.length, source }
  } catch (e: any) {
    await supabase.from("scan_runs").insert({
      symbol: SYMBOL,
      interval,
      status: "error",
      data_rows: 0,
      source: null,
      error: String(e?.message ?? e).slice(0, 500),
      started_at: new Date(started).toISOString(),
      finished_at: new Date().toISOString(),
    }).then(undefined, () => undefined)
    return { interval, status: "error", error: String(e?.message ?? e).slice(0, 500) }
  }
}

export interface RunOptions {
  /** Explicit user-triggered refresh (dashboard "Run scan" button).
   *  Bypasses the 30-min cron guard, but still honor a short cooldown. */
  force?: boolean
}

export async function runScan(supabase: any, options: RunOptions = {}): Promise<RunResult[]> {
  // Run the two intervals in parallel — one failed/slow interval no longer
  // pushes the other past the function timeout.
  return Promise.all(INTERVALS.map((interval) => runInterval(supabase, interval, options.force ?? false)))
}

export function scanSummary(results: RunResult[]) {
  const anyOk = results.some((r) => r.status === "ok")
  const allOk = results.every((r) => r.status === "ok" || r.status === "skipped")
  return {
    ok: allOk,
    anyOk,
    note: allOk
      ? "scanner healthy"
      : "one or more intervals failed — check PYTHON_SERVICE_URL, service logs, Supabase config",
  }
}
