/** Atomic scanner shared by cron and the authorized dashboard action. */

import { randomUUID } from "node:crypto"
import type { CandleRow, StrategySetup } from "./types"
import { hasCompatibleCandleSources, validateCachedCandles } from "./candle-quality"
import { candleSeconds, STOP_ATRS, STRATEGIES, TARGET_R } from "./strategies"
import { MARKET_SOURCE, MARKET_SYMBOL } from "./market"

export const SYMBOL = "GC=F"
export const SPOT_SYMBOL = MARKET_SYMBOL
export const INTERVALS = ["1h", "4h"] as const

const FETCH_TIMEOUT_MS = 45_000
const FORCE_COOLDOWN_SECONDS = 20
const SCAN_LEASE_SECONDS = 70
const SNAPSHOT_KEYS = [
  "swings",
  "bos_choch",
  "order_blocks",
  "fvgs",
  "liquidity_zones",
  "previous_high_low",
  "waves",
  "signals",
] as const

export interface ServicePayload {
  ok: boolean
  error?: string
  symbol?: string
  interval?: string
  source?: string
  meta?: {
    symbol?: string
    interval?: string
    source?: string
    latest_close?: number | null
    data_quality?: {
      excluded_future_candles?: number
      excluded_incomplete_candles?: number
      invalid_candle_times?: number
      invalid_ohlc_rows?: number
      duplicate_candle_times?: number
      [key: string]: unknown
    }
    [key: string]: unknown
  }
  candles?: CandleRow[]
  swings?: Array<Record<string, unknown>>
  bos_choch?: Array<Record<string, unknown>>
  order_blocks?: Array<Record<string, unknown>>
  fvgs?: Array<Record<string, unknown>>
  liquidity_zones?: Array<Record<string, unknown>>
  previous_high_low?: Array<Record<string, unknown>>
  waves?: Array<Record<string, unknown>>
  signals?: Array<Record<string, unknown>>
  strategy_setups?: StrategySetup[]
  momentum?: { state: string; rsi: number; ema20_slope: string; ema_spread: number }
  exhaustion?: { exhausted: boolean; reason: string; trend?: string }
  wave_direction?: string
}

/** Fail closed rather than storing futures rows under a spot symbol. */
export function validateSpotPayload(payload: { symbol?: unknown; source?: unknown }): string | null {
  if (payload.symbol === MARKET_SYMBOL && payload.source === MARKET_SOURCE) return null
  return `spot verification failed: expected ${MARKET_SYMBOL}/${MARKET_SOURCE}, received ${String(payload.symbol)}/${String(payload.source)}; no rows written`
}

export interface ServiceCandle {
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
}

/** Validate and normalize spot candle opens before the first cache mutation. */
export function normalizeSpotCandles(
  input: unknown,
  now = Date.now(),
): { candles: ServiceCandle[]; error: string | null } {
  if (!Array.isArray(input) || input.length === 0) {
    return { candles: [], error: "spot candle validation failed: no candles returned; no rows written" }
  }
  const candles: ServiceCandle[] = []
  const seen = new Set<number>()
  for (let index = 0; index < input.length; index++) {
    const candle = input[index] as Partial<ServiceCandle> | null
    const fail = (reason: string) => ({
      candles: [],
      error: `spot candle validation failed at row ${index}: ${reason}; no rows written`,
    })
    if (!candle || typeof candle.time !== "string" || !/(?:Z|[+-]\d{2}:?\d{2})$/i.test(candle.time.trim())) {
      return fail("timestamp must include an explicit Z or numeric UTC offset")
    }
    const timeMs = Date.parse(candle.time)
    if (!Number.isFinite(timeMs)) return fail("timestamp is invalid")
    if (timeMs > now) return fail(`candle opens in the future (${new Date(timeMs).toISOString()})`)
    if (seen.has(timeMs)) return fail("duplicate candle timestamp")
    seen.add(timeMs)
    const values = [candle.open, candle.high, candle.low, candle.close]
    if (!values.every((value) => typeof value === "number" && Number.isFinite(value) && value > 0)) {
      return fail("OHLC values must be finite positive numbers")
    }
    const { open, high, low, close } = candle as ServiceCandle
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
      return fail("OHLC values are inconsistent")
    }
    if (candle.volume != null && (!Number.isFinite(candle.volume) || candle.volume < 0)) {
      return fail("volume must be a finite non-negative number")
    }
    candles.push({ time: new Date(timeMs).toISOString(), open, high, low, close, volume: candle.volume ?? 0 })
  }
  return { candles, error: null }
}

export interface RunResult {
  interval: string
  status: "ok" | "skipped" | "error"
  symbol?: string
  rows?: number
  source?: string
  error?: string
  note?: string
  retryAfter?: number
  /** True when a lost save response was resolved by operation_run_id. */
  confirmed?: boolean
  paper?: {
    inserted: number
    activated: number
    closed: number
    expired: number
    pending: number
    open: number
    excludedFuture: number
    excludedIncomplete: number
    rejectedSetups: number
    invalidSetups: number
  }
}

interface ClaimResult {
  status: "claimed" | "skipped" | "running" | "cooldown" | "error"
  retry_after?: number
  reason?: string
}

function claimOf(data: unknown): ClaimResult | null {
  const value = Array.isArray(data) ? data[0] : data
  return value && typeof value === "object" ? value as ClaimResult : null
}

async function readCacheSource(supabase: any, interval: string): Promise<{
  source: string | null
  error: string | null
}> {
  try {
    const { data, error } = await supabase
      .from("cache_meta")
      .select("source")
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .limit(1)
    if (error) return { source: null, error: error.message }
    const source = data?.[0]?.source
    return { source: typeof source === "string" ? source : null, error: null }
  } catch (cause) {
    return { source: null, error: cause instanceof Error ? cause.message : String(cause) }
  }
}

async function finishOperation(supabase: any, interval: string, runId: string, error: string) {
  try {
    await supabase.rpc("finish_strategy_operation", {
      p_operation: "scan",
      p_symbol: SYMBOL,
      p_interval: interval,
      p_run_id: runId,
      p_ok: false,
      p_error: error.slice(0, 500) || "scan did not complete",
    })
  } catch {
    // The short database lease is the backstop if this release fails.
  }
}

function insertScanError(supabase: any, interval: string, runId: string, started: number, error: string) {
  return supabase.from("scan_runs").insert({
    symbol: SYMBOL,
    interval,
    operation_run_id: runId,
    status: "error",
    data_rows: 0,
    source: "futures",
    error: error.slice(0, 500),
    started_at: new Date(started).toISOString(),
    finished_at: new Date().toISOString(),
  }).then(undefined, () => undefined)
}

async function confirmScanSave(supabase: any, runId: string, interval: string): Promise<{
  rows: number
  source: string
} | null> {
  try {
    const { data, error } = await supabase
      .from("scan_runs")
      .select("data_rows, source, strategy_setups, finished_at")
      .eq("operation_run_id", runId)
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .eq("status", "ok")
      .limit(2)
    if (error || !Array.isArray(data) || data.length !== 1) return null
    const row = data[0]
    const setups = row.strategy_setups
    const ids = Array.isArray(setups) ? new Set(setups.map((setup: StrategySetup) => setup?.strategy_id)) : new Set()
    if (row.source !== "futures" || !Number.isInteger(row.data_rows) || row.data_rows <= 0 || !row.finished_at ||
        !Array.isArray(setups) || setups.length !== STRATEGIES.length || ids.size !== STRATEGIES.length ||
        STRATEGIES.some((strategy) => !ids.has(strategy.id))) return null
    return { rows: row.data_rows, source: row.source }
  } catch {
    return null
  }
}

export function validateServicePayload(payload: ServicePayload, interval: string, now: number): {
  candles: CandleRow[]
  setups: StrategySetup[]
  quality: NonNullable<ServicePayload["meta"]>["data_quality"]
} {
  if (payload.symbol !== SYMBOL || payload.meta?.symbol !== SYMBOL ||
      payload.interval !== interval || payload.meta?.interval !== interval) {
    throw new Error("Service changed instrument/interval or omitted its identity; refusing to mix market history")
  }
  if (payload.source !== "futures" || payload.meta?.source !== "futures") {
    throw new Error(`Service source ${String(payload.source)} is not the requested GC=F futures feed`)
  }
  const metaErrors = Object.entries(payload.meta ?? {})
    .filter(([key]) => key === "error" || key.endsWith("_error"))
    .map(([, value]) => String(value))
  if (payload.error || metaErrors.length) throw new Error(`Service analysis failed: ${[payload.error, ...metaErrors].filter(Boolean).join("; ")}`)
  const serviceQuality = payload.meta?.data_quality
  if (!serviceQuality || typeof serviceQuality !== "object" || Array.isArray(serviceQuality)) {
    throw new Error("Service omitted candle data-quality evidence; scan was not saved")
  }
  for (const key of ["invalid_candle_times", "invalid_ohlc_rows", "duplicate_candle_times", "excluded_future_candles"]) {
    const value = serviceQuality[key]
    if (!Number.isInteger(value) || Number(value) < 0 || Number(value) !== 0) {
      throw new Error(`Service data quality contains ${key}; scan was not saved`)
    }
  }

  if (!Array.isArray(payload.candles) || !hasCompatibleCandleSources(payload.candles, "futures")) {
    throw new Error("Service candles are missing or contain a non-futures source; scan was not saved")
  }
  const quality = validateCachedCandles(payload.candles, SYMBOL, interval, now)
  if (quality.invalid || quality.duplicates || quality.excludedFuture || quality.excludedIncomplete) {
    throw new Error(
      `Service returned unclosed/invalid payload rows (${quality.invalid} invalid, ${quality.duplicates} duplicate, ` +
      `${quality.excludedFuture} future, ${quality.excludedIncomplete} forming); scan was not saved`,
    )
  }
  if (quality.candles.length < 62) {
    throw new Error(`Service returned only ${quality.candles.length} closed, valid candles; at least 62 are required`)
  }
  const candles = quality.candles
  const latestSeconds = candleSeconds(candles[candles.length - 1].time)
  const setups = payload.strategy_setups
  const expectedIds = new Set(STRATEGIES.map((strategy) => strategy.id))
  if (!Array.isArray(setups) || setups.length !== expectedIds.size ||
      new Set(setups.map((setup) => setup?.strategy_id)).size !== expectedIds.size ||
      [...expectedIds].some((id) => !setups.some((setup) => setup?.strategy_id === id))) {
    throw new Error("Service did not return exactly nine distinct strategy setups")
  }
  if (setups.some((setup) => candleSeconds(setup.signal_time) !== latestSeconds)) {
    throw new Error("Strategy setup timestamps do not match the latest closed candle")
  }
  const latestClose = candles[candles.length - 1].close
  for (const setup of setups) {
    const spec = STRATEGIES.find((strategy) => strategy.id === setup?.strategy_id)
    if (!spec || setup.strategy_name !== spec.name || setup.account !== spec.account ||
        typeof setup.valid !== "boolean" || setup.rules?.id !== spec.id ||
        setup.stop_atrs !== STOP_ATRS || setup.target_r !== TARGET_R) {
      throw new Error(`Strategy setup identity/assumptions are malformed for ${setup?.strategy_id ?? "unknown account"}`)
    }
    if (!setup.valid) continue
    if ((setup.direction !== "bullish" && setup.direction !== "bearish") ||
        typeof setup.atr !== "number" || !Number.isFinite(setup.atr) || setup.atr <= 0 ||
        typeof setup.entry_reference !== "number" || !Number.isFinite(setup.entry_reference) ||
        Math.abs(setup.entry_reference - latestClose) > Math.max(0.001, Math.abs(latestClose) * 1e-8) ||
        !setup.setup_key || !setup.signal_fingerprint ||
        !setup.confluence || typeof setup.confluence !== "object" || Array.isArray(setup.confluence) ||
        !Number.isInteger(setup.confluence_score) || setup.confluence_score < 0 || setup.confluence_score > 3) {
      throw new Error(`Valid strategy setup has invalid execution fields for ${spec.id}`)
    }
  }

  for (const key of SNAPSHOT_KEYS) {
    const rows = payload[key]
    if (!Array.isArray(rows) || rows.length > 500) throw new Error(`Service snapshot ${key} is missing or too large`)
    for (const row of rows) {
      const time = candleSeconds(typeof row?.time === "string" ? row.time : null)
      if (!row || typeof row !== "object" || time <= 0 || time > latestSeconds) {
        throw new Error(`Service snapshot ${key} contains a missing, future, or invalid row timestamp`)
      }
    }
  }
  for (const row of payload.signals ?? []) {
    const eventTime = candleSeconds(typeof row.event_time === "string" ? row.event_time : null)
    if (typeof row.event_id !== "string" || !row.event_id || eventTime <= 0 || eventTime > latestSeconds) {
      throw new Error("Service returned a signal without stable, nonfuture event identity")
    }
    if (!row.confluence || typeof row.confluence !== "object" || Array.isArray(row.confluence)) {
      throw new Error("Service returned a signal without confluence state")
    }
  }
  if (!payload.momentum || !payload.exhaustion || typeof payload.wave_direction !== "string") {
    throw new Error("Service snapshot is missing momentum/wave state")
  }
  return { candles, setups, quality: serviceQuality }
}

async function runFuturesInterval(
  supabase: any,
  interval: string,
  force: boolean,
  adminKey?: string,
): Promise<RunResult> {
  const started = Date.now()
  const runId = randomUUID()
  let claimed = false
  let failure = "scan did not complete"

  const fail = async (message: string): Promise<RunResult> => {
    failure = message.slice(0, 500)
    await insertScanError(supabase, interval, runId, started, failure)
    return { interval, status: "error", error: failure }
  }

  try {
    const cache = await readCacheSource(supabase, interval)
    if (cache.error) return fail(`Scan cache metadata check failed: ${cache.error}`)
    const recoverFutures = cache.source !== "futures"
    const { data, error } = await supabase.rpc("claim_strategy_scan", {
      p_symbol: SYMBOL,
      p_interval: interval,
      p_run_id: runId,
      p_force: force || recoverFutures,
      p_cache_guard_seconds: 1800,
      p_force_cooldown_seconds: FORCE_COOLDOWN_SECONDS,
      p_lease_seconds: SCAN_LEASE_SECONDS,
    })
    if (error) return fail(`Scan claim failed: ${error.message}`)
    const claim = claimOf(data)
    if (!claim) return fail("Scan claim returned no state")
    if (claim.status !== "claimed") {
      if (claim.status === "error") return fail(claim.reason ?? "Scan claim failed")
      return {
        interval,
        status: "skipped",
        note: claim.reason ?? claim.status,
        retryAfter: claim.retry_after,
      }
    }
    claimed = true

    const serviceUrl = process.env.PYTHON_SERVICE_URL
    if (!serviceUrl) return fail("PYTHON_SERVICE_URL is not set")
    const bypass = process.env.SERVICE_BYPASS_SECRET
    const response = await fetch(`${serviceUrl}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(adminKey ? { "x-strategy-admin-key": adminKey } : {}),
        ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
      },
      body: JSON.stringify({
        symbol: SYMBOL,
        interval,
        period: "1mo",
        source: "futures",
        swing_length: 5,
        candle_limit: 500,
        swing_limit: 200,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    })
    if (!response.ok) {
      const text = await response.text().catch(() => "")
      return fail(`service HTTP ${response.status}: ${text.slice(0, 300)}`)
    }
    const payload = await response.json().catch(() => null) as ServicePayload | null
    if (!payload?.ok) return fail(payload?.error || "service returned no successful analysis")

    let validated: ReturnType<typeof validateServicePayload>
    try {
      validated = validateServicePayload(payload, interval, Date.now())
    } catch (cause) {
      return fail(cause instanceof Error ? cause.message : String(cause))
    }
    const { candles, setups, quality: serviceQuality } = validated
    const excludedFuture = Number(serviceQuality?.excluded_future_candles ?? 0)
    const excludedIncomplete = Number(serviceQuality?.excluded_incomplete_candles ?? 0)
    const dbPayload = {
      source: payload.source ?? "futures",
      started_at: new Date(started).toISOString(),
      candles,
      strategy_setups: setups,
      swings: payload.swings,
      bos_choch: payload.bos_choch,
      order_blocks: (payload.order_blocks ?? []).map((block) => ({ ...block, active: block.active ?? true })),
      fvgs: (payload.fvgs ?? []).map((fvg) => ({ ...fvg, mitigated: fvg.mitigated_index != null })),
      liquidity_zones: payload.liquidity_zones,
      previous_high_low: payload.previous_high_low,
      waves: payload.waves,
      signals: payload.signals,
      momentum: payload.momentum,
      wave_direction: payload.wave_direction,
      exhaustion: payload.exhaustion,
      latest_close: candles[candles.length - 1].close,
      data_quality: {
        ...serviceQuality,
        excluded_future_candles: excludedFuture,
        excluded_incomplete_candles: excludedIncomplete,
        invalid_ohlc_rows: 0,
        duplicate_candle_times: 0,
        validated_at: new Date().toISOString(),
        timestamp_convention: "candle open; only fully elapsed intervals are analyzed",
      },
    }
    let saved: any = null
    let saveError: unknown = null
    try {
      const result = await supabase.rpc("save_strategy_scan", {
        p_run_id: runId,
        p_symbol: SYMBOL,
        p_interval: interval,
        p_payload: dbPayload,
      })
      saved = result?.data
      saveError = result?.error ?? (!saved?.ok ? new Error("Atomic scan RPC returned no successful result") : null)
    } catch (cause) {
      saveError = cause
    }
    if (saveError) {
      const confirmed = await confirmScanSave(supabase, runId, interval)
      if (confirmed) {
        claimed = false // The committed save released its claim in the same transaction.
        return {
          interval,
          status: "ok",
          rows: confirmed.rows,
          source: confirmed.source,
          confirmed: true,
          note: `Saved ${confirmed.rows} closed candles; success confirmed by operation run ID after a lost response. Journal counters are unavailable for this response.`,
        }
      }
      const message = saveError instanceof Error ? saveError.message : String(saveError)
      return fail(`Atomic scan save failed and was not confirmed: ${message}`)
    }
    claimed = false // The save RPC released its claim in the same transaction.

    const paper = saved.paper ?? {}
    const value = (key: string) => Number(paper[key] ?? 0)
    return {
      interval,
      status: "ok",
      rows: candles.length,
      source: payload.source,
      paper: {
        inserted: value("inserted"),
        activated: value("activated"),
        closed: value("closed"),
        expired: value("expired"),
        pending: value("pending"),
        open: value("open"),
        excludedFuture,
        excludedIncomplete,
        rejectedSetups: value("rejectedSetups"),
        invalidSetups: value("invalidSetups"),
      },
      note: `Saved ${candles.length} closed candles; ${excludedIncomplete} forming row(s) excluded`,
    }
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause))
  } finally {
    if (claimed) await finishOperation(supabase, interval, runId, failure)
  }
}

async function runSpotInterval(
  supabase: any,
  interval: string,
  force = false,
  adminKey?: string,
): Promise<RunResult> {
  const started = Date.now()
  const serviceUrl = process.env.PYTHON_SERVICE_URL
  try {
    const { data: cache, error: cacheError } = await supabase
      .from("cache_meta")
      .select("symbol, last_fetched_at, rows, source")
      .eq("symbol", SPOT_SYMBOL)
      .eq("interval", interval)
      .maybeSingle()
    if (cacheError) return { interval, status: "error", symbol: SPOT_SYMBOL, error: `Spot cache check failed: ${cacheError.message}` }

    if (cache?.last_fetched_at && cache.source === MARKET_SOURCE && (cache.rows ?? 0) > 0) {
      const ageMs = Date.now() - new Date(cache.last_fetched_at).getTime()
      if (!force && ageMs >= 0 && ageMs < 30 * 60 * 1000) {
        return { interval, status: "skipped", symbol: SPOT_SYMBOL, rows: cache.rows, source: cache.source, note: "fresh spot snapshot" }
      }
      if (force && ageMs >= 0 && ageMs < 20_000) {
        return { interval, status: "skipped", symbol: SPOT_SYMBOL, rows: cache.rows, source: cache.source, note: "spot cooldown" }
      }
    }
    if (!serviceUrl) return { interval, status: "error", symbol: SPOT_SYMBOL, error: "PYTHON_SERVICE_URL is not set" }

    const bypass = process.env.SERVICE_BYPASS_SECRET
    const response = await fetch(`${serviceUrl.replace(/\/+$/, "")}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(adminKey ? { "x-strategy-admin-key": adminKey } : {}),
        ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
      },
      body: JSON.stringify({
        symbol: SPOT_SYMBOL,
        interval,
        period: "1mo",
        source: MARKET_SOURCE,
        swing_length: 5,
        candle_limit: 500,
        swing_limit: 200,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    })
    if (!response.ok) {
      const body = await response.text().catch(() => "")
      return { interval, status: "error", symbol: SPOT_SYMBOL, error: `service HTTP ${response.status}: ${body.slice(0, 300)}` }
    }
    const payload = await response.json().catch(() => null) as any
    if (!payload?.ok) return { interval, status: "error", symbol: SPOT_SYMBOL, error: payload?.error || "service returned no successful spot analysis" }
    const identityError = validateSpotPayload(payload)
    if (identityError) return { interval, status: "error", symbol: SPOT_SYMBOL, error: identityError }
    const validated = normalizeSpotCandles(payload.candles)
    if (validated.error) return { interval, status: "error", symbol: SPOT_SYMBOL, error: validated.error }

    const nowIso = new Date().toISOString()
    const candles = validated.candles
    const rows = candles.map((candle) => ({
      symbol: SPOT_SYMBOL,
      interval,
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
      source: MARKET_SOURCE,
      fetched_at: nowIso,
    }))
    if (rows.length) {
      const { error } = await supabase.from("candles").upsert(rows, { onConflict: "symbol,interval,time" })
      if (error) return { interval, status: "error", symbol: SPOT_SYMBOL, error: `candles: ${error.message}` }
    }

    const tables = [
      "smc_swings", "bos_choch_events", "order_blocks", "fvgs",
      "liquidity_zones", "previous_high_low", "wave_swings", "signals",
    ]
    for (const table of tables) {
      await supabase.from(table).delete().eq("symbol", SPOT_SYMBOL).eq("interval", interval)
    }
    const insert = async (table: string, values: any[]) => {
      if (!values.length) return
      const { error } = await supabase.from(table).insert(values)
      if (error) throw new Error(`${table}: ${error.message}`)
    }
    await insert("smc_swings", (payload.swings ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, direction: row.direction, level: row.level, fetched_at: nowIso,
    })))
    await insert("bos_choch_events", (payload.bos_choch ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, event: row.event, direction: row.direction, level: row.level, fetched_at: nowIso,
    })))
    await insert("order_blocks", (payload.order_blocks ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, type: row.type, top: row.top, bottom: row.bottom,
      ob_volume: row.ob_volume, percentage: row.percentage, active: row.active ?? true, fetched_at: nowIso,
    })))
    await insert("fvgs", (payload.fvgs ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, direction: row.direction, top: row.top, bottom: row.bottom,
      mitigated: row.mitigated_index != null, fetched_at: nowIso,
    })))
    await insert("liquidity_zones", (payload.liquidity_zones ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, direction: row.direction, level: row.level,
      swept: Boolean(row.swept), fetched_at: nowIso,
    })))
    await insert("previous_high_low", (payload.previous_high_low ?? []).filter((row: any) => row?.time && (row.previous_high != null || row.previous_low != null)).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, previous_high: row.previous_high, previous_low: row.previous_low,
      broken_high: Boolean(row.broken_high), broken_low: Boolean(row.broken_low), fetched_at: nowIso,
    })))
    await insert("wave_swings", (payload.waves ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, direction: row.direction, price: row.price, rsi: row.rsi,
      exhaustion: Boolean(row.exhaustion), fetched_at: nowIso,
    })))
    await insert("signals", (payload.signals ?? []).filter((row: any) => row?.time).map((row: any) => ({
      symbol: SPOT_SYMBOL, interval, time: row.time, type: row.type, direction: row.direction,
      message: row.message, confluence: row.confluence, fetched_at: nowIso,
    })))

    const { error: runError } = await supabase.from("scan_runs").insert({
      symbol: SPOT_SYMBOL,
      interval,
      status: "ok",
      data_rows: candles.length,
      source: MARKET_SOURCE,
      momentum: payload.momentum ?? null,
      wave_direction: payload.wave_direction ?? null,
      exhaustion: payload.exhaustion ?? null,
      latest_close: payload.meta?.latest_close ?? candles[candles.length - 1]?.close ?? null,
      started_at: new Date(started).toISOString(),
      finished_at: nowIso,
    })
    if (runError) return { interval, status: "error", symbol: SPOT_SYMBOL, error: `scan_runs: ${runError.message}`, rows: candles.length }
    await supabase.from("cache_meta").upsert({
      symbol: SPOT_SYMBOL,
      interval,
      last_fetched_at: nowIso,
      rows: candles.length,
      source: MARKET_SOURCE,
    })
    return { interval, status: "ok", symbol: SPOT_SYMBOL, rows: candles.length, source: MARKET_SOURCE }
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    await supabase.from("scan_runs").insert({
      symbol: SPOT_SYMBOL,
      interval,
      status: "error",
      data_rows: 0,
      source: MARKET_SOURCE,
      error: message.slice(0, 500),
      started_at: new Date(started).toISOString(),
      finished_at: new Date().toISOString(),
    }).then(undefined, () => undefined)
    return { interval, status: "error", symbol: SPOT_SYMBOL, error: message.slice(0, 500) }
  }
}

export interface RunOptions {
  /** Explicit user-triggered refresh; still honors a 20-second cooldown. */
  force?: boolean
  /** Optional dedicated admin credential forwarded only to the server-side service call. */
  adminKey?: string
  /** Select the storage identity explicitly. GC=F remains the backward-compatible default. */
  market?: "futures" | "spot"
}

export async function runScan(supabase: any, options: RunOptions = {}): Promise<RunResult[]> {
  const market = options.market ?? "futures"
  return Promise.all(INTERVALS.map((interval) => market === "spot"
    ? runSpotInterval(supabase, interval, options.force ?? false, options.adminKey)
    : runFuturesInterval(supabase, interval, options.force ?? false, options.adminKey)))
}

/** Explicit spot convenience API for callers that do not need the futures scanner. */
export async function runSpotScan(supabase: any, options: Omit<RunOptions, "market"> = {}): Promise<RunResult[]> {
  return runScan(supabase, { ...options, market: "spot" })
}

/** The legacy interval name is retained for integrations; new code should select
 *  runScan's explicit market option. */
export async function runInterval(supabase: any, interval: string, force = false, adminKey?: string): Promise<RunResult> {
  return runFuturesInterval(supabase, interval, force, adminKey)
}

export function scanSummary(results: RunResult[]) {
  const anyOk = results.some((result) => result.status === "ok")
  const allOk = results.length === INTERVALS.length && results.every((result) => result.status === "ok" || result.status === "skipped")
  return {
    ok: allOk,
    anyOk,
    note: allOk ? "scanner healthy" : "one or more intervals failed — no partial snapshot was presented as successful",
  }
}
