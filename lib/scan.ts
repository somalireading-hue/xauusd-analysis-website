/** Atomic scanner shared by cron and the authorized dashboard action. */

import { randomUUID } from "node:crypto"
import type { CandleRow, StrategySetup } from "./types"
import { hasCompatibleCandleIdentity, validateCachedCandles } from "./candle-quality"
import { readSpotCandles } from "./candle-store"
import { CTRADER_SPOT_PROVIDER, CTRADER_SPOT_SOURCE, readCtraderSpotCandles } from "./ctraderSpot"
import { ensureSpotCandlesFresh, type SpotFreshnessVerdict } from "./spotFreshness"
import { candleSeconds, resolveRunExitMode, SCALE_OUT_RUNNER_TARGET_R, STOP_ATRS, STRATEGIES, TARGET_R, type RunExitMode } from "./strategies"
import { runBrokerExecPass, type BrokerExecPassSummary } from "./brokerExec"
import { MARKET_SOURCE, MARKET_SYMBOL } from "./market"
import { resolveServiceIdentity, validateServiceTimestamps } from "./scanValidation"
import { getPythonServiceHeaders, getPythonServiceUrl } from "./service"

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
  provider?: string
  meta?: {
    symbol?: string
    interval?: string
    source?: string
    provider?: string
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
  return `spot verification failed (identity mismatch): expected ${MARKET_SYMBOL}/${MARKET_SOURCE}, received ${String(payload.symbol)}/${String(payload.source)}; no rows written`
}

export interface ServiceCandle {
  symbol?: string
  interval?: string
  source?: string
  provider?: string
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
  expectedIdentity?: { symbol: string; interval: string; source: string; provider?: string },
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
    if (expectedIdentity && (!candle || candle.symbol !== expectedIdentity.symbol ||
        candle.interval !== expectedIdentity.interval || candle.source !== expectedIdentity.source)) {
      return fail("row identity must exactly match the requested XAU/USD spot market and interval")
    }
    if (expectedIdentity?.provider != null && candle && "provider" in candle &&
        candle.provider !== expectedIdentity.provider) {
      return fail("row provider must exactly match the requested spot provider")
    }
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
    candles.push({
      ...(expectedIdentity ? {
        symbol: expectedIdentity.symbol,
        interval: expectedIdentity.interval,
        source: expectedIdentity.source,
        ...(expectedIdentity.provider ? { provider: expectedIdentity.provider } : {}),
      } : {}),
      time: new Date(timeMs).toISOString(), open, high, low, close, volume: candle.volume ?? 0,
    })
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
  /** cTrader demo mirror summary for this scan invocation (spot scans only). */
  brokerExec?: BrokerExecPassSummary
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

function snapshotRowIdentityError(
  rows: unknown,
  key: string,
  symbol: string,
  interval: string,
  source: string,
  provider: string,
): string | null {
  if (!Array.isArray(rows)) return `Service snapshot ${key} is missing or is not an array`
  const expected: Record<string, string> = { symbol, interval, source, provider }
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      return `Service snapshot ${key} contains a non-object row`
    }
    const record = row as Record<string, unknown>
    for (const field of ["symbol", "interval", "source", "provider"] as const) {
      // Derived legacy rows may omit identity. A present null or any other
      // value is an explicit conflict and must never be relabeled downstream.
      if (field in record && record[field] !== expected[field]) {
        return `Service snapshot ${key} has conflicting ${field} identity`
      }
    }
  }
  return null
}

/** Supabase/PostgREST errors are plain objects ({message, code, ...}), not
 * Error instances — String(err) would print "[object Object]" in scan
 * feedback and persisted scan_runs rows. Extract the real message + code. */
export function rpcErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (error && typeof error === "object") {
    const e = error as { message?: unknown; code?: unknown }
    if (typeof e.message === "string" && e.message) {
      return e.code != null && String(e.code) ? `${e.message} [${String(e.code)}]` : e.message
    }
  }
  return String(error)
}

async function readCacheSource(supabase: any, interval: string): Promise<{
  source: string | null
  error: string | null
}> {
  try {
    const { data, error } = await supabase
      .from("cache_meta")
      .select("symbol, interval, source")
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .eq("source", "futures")
      .limit(1)
    if (error) return { source: null, error: error.message }
    if (data != null && !Array.isArray(data)) {
      return { source: null, error: "cache metadata returned a non-array result" }
    }
    const row = data?.[0]
    if (row && (row.symbol !== SYMBOL || row.interval !== interval || row.source !== "futures")) {
      return { source: null, error: "cache metadata returned a mismatched market identity" }
    }
    const source = row?.source
    return { source: typeof source === "string" ? source : null, error: null }
  } catch (cause) {
    return { source: null, error: cause instanceof Error ? cause.message : String(cause) }
  }
}

async function finishOperation(supabase: any, interval: string, runId: string, error: string, symbol = SYMBOL) {
  try {
    await supabase.rpc("finish_strategy_operation", {
      p_operation: "scan",
      p_symbol: symbol,
      p_interval: interval,
      p_run_id: runId,
      p_ok: false,
      p_error: error.slice(0, 500) || "scan did not complete",
    })
  } catch {
    // The short database lease is the backstop if this release fails.
  }
}

function insertScanError(
  supabase: any,
  interval: string,
  runId: string,
  started: number,
  error: string,
  symbol = SYMBOL,
  source = "futures",
) {
  return supabase.from("scan_runs").insert({
    symbol,
    interval,
    operation_run_id: runId,
    status: "error",
    data_rows: 0,
    source,
    error: error.slice(0, 500),
    started_at: new Date(started).toISOString(),
    finished_at: new Date().toISOString(),
  }).then(undefined, () => undefined)
}

/**
 * Record a scheduler check that the candle-aware claim skipped because the
 * latest closed candle was already saved. The forward test is pinged every
 * 15 minutes (Vercel Schedule); claimed scans (status "ok"/"error") are the
 * real runs. Skip rows make that 15-minute cadence provable in scan_runs
 * instead of invisible. Best-effort only: a failed ping write must never
 * affect scanning, and readers separate claimed scans from pings.
 */
function insertScanPing(
  supabase: any,
  interval: string,
  runId: string,
  started: number,
  note: string,
  symbol = SYMBOL,
  source = "futures",
) {
  try {
    return supabase.from("scan_runs").insert({
      symbol,
      interval,
      operation_run_id: runId,
      status: "skipped",
      data_rows: 0,
      source,
      error: note.slice(0, 500),
      started_at: new Date(started).toISOString(),
      finished_at: new Date().toISOString(),
    }).then(undefined, () => undefined)
  } catch {
    return Promise.resolve()
  }
}

async function confirmScanSave(supabase: any, runId: string, interval: string): Promise<{
  rows: number
  source: string
} | null> {
  try {
    const { data, error } = await supabase
      .from("scan_runs")
      .select("symbol, interval, data_rows, source, strategy_setups, finished_at")
      .eq("operation_run_id", runId)
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .eq("source", "futures")
      .eq("status", "ok")
      .limit(2)
    if (error || !Array.isArray(data) || data.length !== 1) return null
    const row = data[0]
    if (row.symbol !== SYMBOL || row.interval !== interval || row.source !== "futures") return null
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

/** Validate the shared nine-account execution contract for either market. */
export function validateStrategySetups(
  setups: unknown,
  candles: Array<Pick<CandleRow, "time" | "close">>,
  exitMode: RunExitMode = "fixed",
): asserts setups is StrategySetup[] {
  const latestSeconds = candleSeconds(candles[candles.length - 1]?.time)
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
    const setupMode = setup.exit_mode ?? "fixed"
    const expectedMode = resolveRunExitMode(setup?.strategy_id, exitMode)
    if (!spec || setup.strategy_name !== spec.name || setup.account !== spec.account ||
        typeof setup.valid !== "boolean" || setup.rules?.id !== spec.id ||
        setup.stop_atrs !== STOP_ATRS || setupMode !== expectedMode ||
        setup.target_r !== (expectedMode === "scale_out" ? SCALE_OUT_RUNNER_TARGET_R : TARGET_R)) {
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
  if (payload.provider !== "yfinance" || payload.meta?.provider !== "yfinance") {
    throw new Error("Service provider is missing or is not yfinance; scan was not saved")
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

  if (!Array.isArray(payload.candles) || !hasCompatibleCandleIdentity(payload.candles, SYMBOL, interval, "futures")) {
    throw new Error("Service candles are missing or contain a non-futures source or mismatched symbol/interval; scan was not saved")
  }
  if (!hasCompatibleCandleIdentity(payload.candles, SYMBOL, interval, "futures", "yfinance")) {
    throw new Error("Service candles contain a conflicting provider; expected yfinance; scan was not saved")
  }
  const quality = validateCachedCandles(payload.candles, SYMBOL, interval, now, "futures", "yfinance")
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
  validateStrategySetups(setups, candles)

  for (const key of SNAPSHOT_KEYS) {
    const rows = payload[key]
    if (!Array.isArray(rows) || rows.length > 500) throw new Error(`Service snapshot ${key} is missing or too large`)
    const identityError = snapshotRowIdentityError(rows, key, SYMBOL, interval, "futures", "yfinance")
    if (identityError) throw new Error(identityError)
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

export async function runFuturesInterval(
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
      await insertScanPing(supabase, interval, runId, started, claim.reason ?? claim.status)
      return {
        interval,
        status: "skipped",
        note: claim.reason ?? claim.status,
        retryAfter: claim.retry_after,
      }
    }
    claimed = true

    const serviceUrl = getPythonServiceUrl()
    if (!serviceUrl) return fail("PYTHON_SERVICE_URL is not set")
    const response = await fetch(`${serviceUrl}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getPythonServiceHeaders(),
        ...(adminKey ? { "x-strategy-admin-key": adminKey } : {}),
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
      const identity = resolveServiceIdentity(payload)
      if (identity.symbol !== SYMBOL || identity.source !== "futures") {
        throw new Error(`identity mismatch: requested ${SYMBOL}/futures, received ${identity.symbol}/${identity.source}`)
      }
      const timestampError = validateServiceTimestamps(payload as unknown as Record<string, unknown>, Date.now())
      if (timestampError) throw new Error(timestampError)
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
      const message = rpcErrorMessage(saveError)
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

export async function runSpotInterval(
  supabase: any,
  interval: string,
  force = false,
  adminKey?: string,
  freshness?: SpotFreshnessVerdict | null,
  exitMode: RunExitMode = "fixed",
): Promise<RunResult> {
  const started = Date.now()
  const runId = randomUUID()
  let claimed = false
  let failure = "spot scan did not complete"
  const errorResult = (message: string): RunResult => ({
    interval,
    status: "error",
    symbol: SPOT_SYMBOL,
    source: MARKET_SOURCE,
    error: message.slice(0, 500),
  })
  const fail = async (message: string): Promise<RunResult> => {
    failure = message.slice(0, 500)
    await insertScanError(supabase, interval, runId, started, failure, SPOT_SYMBOL, MARKET_SOURCE)
    return errorResult(failure)
  }

  try {
    // Claim first (futures pattern): DB claims + cache guard dedupe cron and
    // manual runs; no provider credits are spent on a skipped scan.
    const claimResponse = await supabase.rpc("claim_strategy_scan", {
      p_symbol: SPOT_SYMBOL,
      p_interval: interval,
      p_run_id: runId,
      p_force: force,
      p_cache_guard_seconds: 1800,
      p_force_cooldown_seconds: FORCE_COOLDOWN_SECONDS,
      p_lease_seconds: SCAN_LEASE_SECONDS,
    })
    if (claimResponse?.error) return fail(`Spot scan claim failed: ${claimResponse.error.message}`)
    const claim = claimOf(claimResponse?.data)
    if (!claim) return fail("Spot scan claim returned no state")
    if (claim.status !== "claimed") {
      if (claim.status === "error") return fail(claim.reason ?? "Spot scan claim failed")
      await insertScanPing(supabase, interval, runId, started, claim.reason ?? claim.status, SPOT_SYMBOL, MARKET_SOURCE)
      return {
        interval,
        status: "skipped",
        symbol: SPOT_SYMBOL,
        source: MARKET_SOURCE,
        note: claim.reason ?? claim.status,
        retryAfter: claim.retry_after,
      }
    }
    claimed = true

    // Freshness gate: catch up missing spot candles from the broker before
    // analyzing. If the stored history is still stale while the live M1
    // feed proves the market is open, fail the scan and create no signals —
    // never report "ok" on gapped data.
    const spotFreshness = freshness ?? (await ensureSpotCandlesFresh(supabase)).verdict
    if (spotFreshness.state === "stale") {
      return fail(
        `spot candles stale after automatic catch-up: ${spotFreshness.reason}; scan failed, no signals created`,
      )
    }

    // PRIMARY spot source: cTrader database history (Edge-synced from the
    // cTrader API). Twelve Data is never fetched for spot candles here.
    const read = await readCtraderSpotCandles(supabase, interval, Date.now(), 500)
    if (read.error) return fail(`cTrader spot history read failed: ${read.error}; no rows written`)
    if (read.candles.length < 30) {
      return fail(`cTrader spot history has only ${read.candles.length} closed candles in the database; at least 30 are required; no rows written`)
    }
    const inputCandles = read.candles.map((candle) => ({
      symbol: SPOT_SYMBOL,
      interval,
      source: CTRADER_SPOT_SOURCE,
      provider: CTRADER_SPOT_PROVIDER,
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: candle.volume,
    }))

    const serviceUrl = getPythonServiceUrl()
    if (!serviceUrl) return fail("PYTHON_SERVICE_URL is not set")
    const response = await fetch(`${serviceUrl}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getPythonServiceHeaders(),
        ...(adminKey ? { "x-strategy-admin-key": adminKey } : {}),
      },
      body: JSON.stringify({
        symbol: SPOT_SYMBOL,
        source: "cache",
        provider: CTRADER_SPOT_PROVIDER,
        interval,
        swing_length: 5,
        candle_limit: 500,
        swing_limit: 200,
        exit_mode: exitMode,
        candles: inputCandles,
      }),
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    })
    if (!response.ok) {
      const body = await response.text().catch(() => "")
      return fail(`service HTTP ${response.status}: ${body.slice(0, 300)}; no rows written`)
    }
    const payload = await response.json().catch(() => null) as ServicePayload | null
    if (!payload?.ok) return fail(`${payload?.error || "service returned no successful spot analysis"}; no rows written`)

    // No snapshot write occurs until the complete response has passed
    // identity, provider, and timestamp validation.
    const identityError = validateSpotPayload(payload)
    if (identityError) return fail(`${identityError}; no rows written`)
    if (payload.interval !== interval || payload.meta?.interval !== interval ||
        payload.meta?.symbol !== SPOT_SYMBOL || payload.meta?.source !== MARKET_SOURCE ||
        payload.provider !== CTRADER_SPOT_PROVIDER || payload.meta?.provider !== CTRADER_SPOT_PROVIDER) {
      return fail("spot verification failed: response interval/identity/provider does not match the cTrader spot request; no rows written")
    }
    const timestampError = validateServiceTimestamps(payload as unknown as Record<string, unknown>, Date.now())
    if (timestampError) return fail(`${timestampError}; no rows written`)
    const now = Date.now()
    const validated = normalizeSpotCandles(payload.candles, now, {
      symbol: SPOT_SYMBOL,
      interval,
      source: MARKET_SOURCE,
      provider: CTRADER_SPOT_PROVIDER,
    })
    if (validated.error) return fail(`${validated.error}; no rows written`)
    const intervalMs = (interval === "4h" ? 4 * 60 * 60 * 1000 : 60 * 60 * 1000)
    if (validated.candles.some((candle) => Date.parse(candle.time) + intervalMs > now)) {
      return fail("spot verification failed: forming candle returned; no rows written")
    }
    // The analyzed window must be exactly the cTrader database window sent.
    const sentTimes = new Set(inputCandles.map((candle) => Date.parse(candle.time)))
    if (validated.candles.length !== inputCandles.length ||
        validated.candles.some((candle) => !sentTimes.has(Date.parse(candle.time)))) {
      return fail("spot verification failed: analyzed candles do not match the cTrader database window; no rows written")
    }
    for (const key of SNAPSHOT_KEYS) {
      const rows = payload[key]
      if (rows == null) continue
      const rowIdentityError = snapshotRowIdentityError(rows, key, SPOT_SYMBOL, interval, MARKET_SOURCE, CTRADER_SPOT_PROVIDER)
      if (rowIdentityError) return fail(`${rowIdentityError}; no rows written`)
    }

    const candles = validated.candles
    const excludedFuture = Number(payload.meta?.data_quality?.excluded_future_candles ?? 0)
    const excludedIncomplete = Number(payload.meta?.data_quality?.excluded_incomplete_candles ?? 0)
    const setups = payload.strategy_setups
    validateStrategySetups(setups, candles, exitMode)
    const dbPayload = {
      source: MARKET_SOURCE,
      started_at: new Date(started).toISOString(),
      candles,
      strategy_setups: setups,
      swings: payload.swings ?? [],
      bos_choch: payload.bos_choch ?? [],
      order_blocks: (payload.order_blocks ?? []).map((block) => ({ ...block, active: block.active ?? true })),
      fvgs: (payload.fvgs ?? []).map((fvg) => ({ ...fvg, mitigated: fvg.mitigated_index != null })),
      liquidity_zones: payload.liquidity_zones ?? [],
      previous_high_low: payload.previous_high_low ?? [],
      waves: payload.waves ?? [],
      signals: payload.signals ?? [],
      momentum: payload.momentum ?? null,
      wave_direction: payload.wave_direction ?? null,
      exhaustion: payload.exhaustion ?? null,
      latest_close: candles[candles.length - 1]?.close ?? null,
      // Provider provenance for the canonical spot cache: candles originate
      // from the cTrader API via database history (source=ctrader rows).
      data_quality: {
        ...(payload.meta?.data_quality ?? {}),
        provider: CTRADER_SPOT_PROVIDER,
        spot_candle_source: "cTrader database history (xauusd_analysis_candles)",
        ctrader_environment: read.environment,
      },
    }

    let saved: any = null
    let saveError: unknown = null
    try {
      const result = await supabase.rpc("save_spot_scan", {
        p_run_id: runId,
        p_symbol: SPOT_SYMBOL,
        p_interval: interval,
        p_payload: dbPayload,
      })
      saved = result?.data
      saveError = result?.error ?? (!saved?.ok ? new Error("Atomic spot scan RPC returned no successful result") : null)
    } catch (cause) {
      saveError = cause
    }
    if (saveError) {
      // A lost RPC response can hide a committed transaction. Confirm by the
      // unique operation run ID before reporting failure or retrying a write.
      const { data: confirmed, error: confirmError } = await supabase
        .from("scan_runs")
        .select("symbol, interval, source, data_rows")
        .eq("operation_run_id", runId)
        .eq("symbol", SPOT_SYMBOL)
        .eq("interval", interval)
        .eq("status", "ok")
        .eq("source", MARKET_SOURCE)
        .maybeSingle()
      if (!confirmError && confirmed &&
          confirmed.symbol === SPOT_SYMBOL && confirmed.interval === interval &&
          confirmed.source === MARKET_SOURCE && Number(confirmed.data_rows) > 0) {
        claimed = false
        return {
          interval,
          status: "ok",
          symbol: SPOT_SYMBOL,
          source: MARKET_SOURCE,
          rows: Number(confirmed.data_rows),
          confirmed: true,
          note: "Spot snapshot saved; success confirmed by operation run ID after a lost response.",
        }
      }
      const message = rpcErrorMessage(saveError)
      return fail(`Atomic spot scan save failed and was not confirmed: ${message}`)
    }
    claimed = false
    const paper = saved.paper ?? {}
    const value = (key: string) => Number(paper[key] ?? 0)
    return {
      interval,
      status: "ok",
      symbol: SPOT_SYMBOL,
      source: MARKET_SOURCE,
      rows: candles.length,
      confirmed: true,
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
      note: `Saved ${candles.length} closed cTrader spot candles and their nine strategy setups atomically`,
    }
  } catch (cause) {
    return fail(cause instanceof Error ? cause.message : String(cause))
  } finally {
    if (claimed) await finishOperation(supabase, interval, runId, failure, SPOT_SYMBOL)
  }
}

export interface RunOptions {
  /** Exit mode requested for this run: "fixed" (default, legacy +2R),
   *  "scale_out" (50% @ +1R, 25% @ +2R, runner @ +3R for all), or "auto"
   *  (per-strategy profiles). Spot scans only; futures always run fixed. */
  exitMode?: RunExitMode
  /** Explicit user-triggered refresh; still honors a 20-second cooldown. */
  force?: boolean
  /** Optional dedicated admin credential forwarded only to the server-side service call. */
  adminKey?: string
  /** Select the storage identity explicitly. GC=F remains the backward-compatible default. */
  market?: "futures" | "spot"
  /** Internal: freshness verdict computed once by runSpotScans and shared by both spot intervals. */
  spotFreshness?: SpotFreshnessVerdict | null
}

export async function runScan(supabase: any, options: RunOptions = {}): Promise<RunResult[]> {
  const market = options.market === undefined ? "futures" : options.market
  if (market !== "futures" && market !== "spot") {
    return INTERVALS.map((interval) => ({
      interval,
      status: "error" as const,
      error: `unsupported market ${String(market)}; expected futures or spot`,
    }))
  }
  return Promise.all(INTERVALS.map((interval) => market === "spot"
    ? runSpotInterval(supabase, interval, options.force ?? false, options.adminKey, options.spotFreshness, options.exitMode ?? "fixed")
    : runFuturesInterval(supabase, interval, options.force ?? false, options.adminKey)))
}

/** Explicit spot convenience API for callers that do not need the futures scanner. */
export async function runSpotScan(supabase: any, options: Omit<RunOptions, "market"> = {}): Promise<RunResult[]> {
  return runScan(supabase, { ...options, market: "spot" })
}

/**
 * Spot-only scan entry point used by BOTH the manual dashboard button and the
 * 15-minute schedule (owner decision 2026-12-30: forward testing is XAU/USD
 * spot only). GC=F is never scanned on this path: no GC=F setups, signals or
 * journal entries are created by manual or scheduled scans. GC=F price data
 * for information keeps flowing through the separate quote/feed crons, which
 * never write journal rows. runFuturesInterval / runScan(market: "futures")
 * stay exported for tests and explicit futures-only callers, but nothing
 * user-facing schedules them any more.
 */
export async function runSpotScans(supabase: any, options: Omit<RunOptions, "market"> = {}): Promise<RunResult[]> {
  // Catch up missing spot candles before the spot scans run (even when a
  // scan claim later skips): the verdict then gates both spot intervals.
  let spotFreshness: SpotFreshnessVerdict | null | undefined
  try {
    spotFreshness = (await ensureSpotCandlesFresh(supabase)).verdict
  } catch {
    spotFreshness = undefined // each spot interval retries inline and fails honestly
  }
  const spot = await runScan(supabase, { ...options, market: "spot", spotFreshness })
  const results = spot.map((result) => ({
    ...result,
    symbol: result.symbol ?? SPOT_SYMBOL,
    source: result.source ?? MARKET_SOURCE,
  }))
  // Mirror activated XAU/USD paper positions to the cTrader demo account.
  // Runs once per scan invocation, after both interval journal syncs above
  // (the intervals run in parallel inside runScan, so hooking a single
  // interval would race duplicate orders). Failures here never fail the
  // scan: the pass records broker-side outcomes in broker_executions and
  // we log only the sanitized summary (status + error codes, no payloads).
  //
  // Conditional execution: the paper journal only changes when a scan
  // commits (save_spot_scan). If every interval was skipped, there are no
  // new paper transitions to mirror, so the pass is not run — this also
  // avoids opening a broker socket on cycles where nothing changed (and
  // keeps overlapping cron/manual invocations from stacking passes).
  try {
    const anyScanOk = results.some((result) => result.status === "ok")
    if (!anyScanOk) {
      console.log("[broker-exec]", JSON.stringify({ status: "skipped", reason: "NO_SCAN_WORK" }))
      return results
    }
    const brokerExec = await runBrokerExecPass(supabase)
    console.log("[broker-exec]", JSON.stringify({
      status: brokerExec.status,
      mode: brokerExec.mode,
      items: brokerExec.items,
      opened: brokerExec.opened,
      actionsSent: brokerExec.actionsSent,
      dryRunActions: brokerExec.dryRunActions,
      skipped: brokerExec.skipped,
      reconciled: brokerExec.reconciled,
      errors: brokerExec.errors,
    }))
    return results.map((result) => ({ ...result, brokerExec }))
  } catch {
    console.log("[broker-exec]", JSON.stringify({ status: "error", errors: ["EXEC_PASS_THREW"] }))
    return results
  }
}

/** The legacy interval name is retained for integrations; new code should select
 *  runScan's explicit market option. */
export async function runInterval(supabase: any, interval: string, force = false, adminKey?: string): Promise<RunResult> {
  return runFuturesInterval(supabase, interval, force, adminKey)
}

export function scanSummary(results: RunResult[]) {
  const anyOk = results.some((result) => result.status === "ok")
  // Legacy futures results omitted source; treat that omission as futures.
  // Spot-only runs (the manual button and the schedule) simply have no
  // futures rows, which is healthy by construction.
  const futures = results.filter((result) => !result.source || result.source === "futures")
  const spot = results.filter((result) => result.source === "spot")
  const hasFutures = futures.length > 0
  const hasSpot = spot.length > 0
  const knownMarkets = futures.length + spot.length === results.length
  const futuresHealthy = !hasFutures || (futures.length === INTERVALS.length &&
    futures.every((result) => result.status === "ok" || result.status === "skipped"))
  const spotHealthy = !hasSpot || (spot.length === INTERVALS.length &&
    spot.every((result) => result.status === "ok" || result.status === "skipped"))
  const expectedCount = (hasFutures ? INTERVALS.length : 0) + (hasSpot ? INTERVALS.length : 0)
  const allOk = results.length > 0 && knownMarkets && results.length === expectedCount && futuresHealthy && spotHealthy
  return {
    ok: allOk,
    anyOk,
    note: allOk ? "scanner healthy" : "one or more intervals failed — no partial snapshot was presented as successful",
  }
}
