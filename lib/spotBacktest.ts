/**
 * Server-only cTrader spot backtest.
 *
 * Reads validated closed XAU/USD candles from cTrader database history
 * (lib/ctraderSpot.ts) and sends them to the Python service as a
 * source=cache + provider=ctrader backtest (compute-only spot mode — no
 * Twelve Data fetch, no futures fallback). The same nine walk-forward rule
 * accounts as the futures Strategy Lab are evaluated.
 *
 * Saving: when a service-role client is supplied, every completed run is
 * persisted to `strategy_backtests` (source='spot', symbol='XAU/USD') —
 * one immutable row per account sharing a run_id, with trades, rules,
 * assumptions, and the exact candle window used. Rows must pass the same
 * strict `accountError` validation as futures runs before anything is
 * written; a validation failure saves nothing and says so. Re-running the
 * same data is detected by a content hash over the interval, requested
 * range, every candle, and the rule set: the existing run is returned
 * unchanged (never overwritten, never duplicated). Without a save client
 * the run is compute-only and the response says `saved: false`.
 * The ongoing paper journal (paper_positions / paper_accounts, driven by
 * save_strategy_scan) is never touched by this module.
 */

import { createHash, randomUUID } from "node:crypto"

import { accountError } from "./backtest"
import { readCtraderSpotCandles } from "./ctraderSpot"
import { getPythonServiceHeaders, getPythonServiceUrl } from "./service"
import { RUN_EXIT_MODES, STRATEGIES, strategyById, type ExitMode, type RunExitMode } from "./strategies"

export type { ExitMode, RunExitMode }
import type { BacktestTrade, CandleRow, StrategyBacktestRow } from "./types"

export type SpotBacktestInterval = "1h" | "4h"

export interface SpotBacktestSummary {
  net_pnl?: number
  open_unrealized_pnl?: number
  total_return_pct?: number
  return_pct?: number
  closed_trades?: number
  open_trades?: number
  win_rate?: number
  profit_factor?: number | null
  gross_profit?: number
  gross_loss?: number
  max_drawdown_pct?: number
  [key: string]: unknown
}

export interface SpotBacktestAccountRow {
  strategy_id: string
  strategy_name?: string
  symbol?: string
  source?: string
  provider?: string
  interval?: string
  summary?: SpotBacktestSummary
  trades?: BacktestTrade[]
  [key: string]: unknown
}

export interface SpotBacktestSuccess {
  ok: true
  symbol: "XAU/USD"
  source: "spot"
  provider: "ctrader"
  interval: SpotBacktestInterval
  /** Exit mode requested/computed: "fixed" (legacy +2R), "scale_out"
   *  (legs for all), or "auto" (per-strategy profiles). */
  exitMode: RunExitMode
  environment: string | null
  candleCount: number
  firstCandle: string
  lastCandle: string
  seconds?: number
  backtests: SpotBacktestAccountRow[]
  /** User-requested window actually applied (ISO), or null for latest history. */
  rangeStart: string | null
  rangeEnd: string | null
  /** True when this run's rows are persisted in strategy_backtests. */
  saved: boolean
  /** True when an identical run already existed and was kept unchanged. */
  existing?: boolean
  runId?: string | null
  savedAt?: string | null
  /** Why nothing was saved, when `saved` is false. */
  saveSkipped?: "admin-required" | "admin-not-configured" | "not-requested" | null
  saveError?: string | null
}

export type SpotBacktestOutcome =
  | { status: number; body: SpotBacktestSuccess }
  | { status: number; body: { ok: false; error: string } }

export interface SpotBacktestOptions {
  /** "fixed" (legacy single +2R target, default) or "scale_out"
   *  (50% @ +1R, 25% @ +2R, 25% runner @ +3R with tightening stop). */
  exitMode?: RunExitMode
  /** Inclusive window start (ms). Null/undefined = earliest available. */
  fromMs?: number | null
  /** Exclusive window end (ms). Null/undefined = latest available. */
  toMs?: number | null
  /** Service-role Supabase client enabling persistence; absent = compute-only. */
  saveClient?: any | null
  /** Reason to report when compute-only because saving was not authorized. */
  saveSkipped?: "admin-required" | "admin-not-configured" | null
}

// The Next.js route allows 300s (app/api/backtest-spot/route.ts); the abort
// sits below it so a slow-but-valid six-month backtest is not cut off early
// while the route still has budget to surface the service error cleanly.
const PYTHON_TIMEOUT_MS = 270_000
const MIN_CANDLES = 30
const RANGE_READ_LIMIT = 6000

const fail = (status: number, error: string): SpotBacktestOutcome =>
  ({ status, body: { ok: false, error } })

/**
 * Content identity of ONE account row of a spot backtest run: interval +
 * requested range + every candle (time, OHLC, volume) + that account's
 * strategy id. The hash is per row because the unique content_hash index is
 * per row: stamping all nine rows with a single run hash violates the index
 * on the second insert. Identical data + rules still hash identically per
 * account, which is what makes re-runs idempotent.
 */
export function spotBacktestContentHash(
  interval: SpotBacktestInterval,
  fromMs: number | null | undefined,
  toMs: number | null | undefined,
  candles: CandleRow[],
  strategyId: string,
  exitMode: RunExitMode = "fixed",
): string {
  const hash = createHash("sha256")
  // Fixed-mode hashes stay byte-identical to the legacy scheme so already
  // saved runs keep deduping; scale-out runs carry an explicit mode marker.
  const identity: unknown[] = [
    "XAU/USD", "spot", interval, fromMs ?? null, toMs ?? null,
    strategyId,
    candles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume ?? null]),
  ]
  if (exitMode !== "fixed") identity.push(exitMode)
  hash.update(JSON.stringify(identity))
  return hash.digest("hex")
}

interface SaveOutcome {
  saved: boolean
  existing?: boolean
  runId?: string | null
  error?: string | null
}

// The content_hash/range columns arrive with migration
// 20261230193000_spot_backtest_persistence.sql. Until it is applied we probe
// once and fall back to window-identity dedupe, so saving works either way.
let hashColumnState: boolean | null = null

async function saveClientHasHashColumn(saveClient: any): Promise<boolean> {
  if (hashColumnState != null) return hashColumnState
  try {
    const { error } = await saveClient
      .from("strategy_backtests")
      .select("content_hash")
      .limit(1)
    hashColumnState = !error
  } catch {
    hashColumnState = false
  }
  return hashColumnState
}

/**
 * Persist one completed spot run (9 account rows, shared run_id). Insert-only:
 * existing runs are detected and returned, never updated or duplicated.
 */
async function saveSpotBacktestRun(
  saveClient: any,
  ctx: {
    interval: SpotBacktestInterval
    exitMode: RunExitMode
    candles: CandleRow[]
    quality: { invalid: number; duplicates: number; excludedFuture: number; excludedIncomplete: number; validatedAt?: string } | null
    payloadRows: SpotBacktestAccountRow[]
    payloadMeta: any
    environment: string | null
    fromMs: number | null | undefined
    toMs: number | null | undefined
  },
): Promise<SaveOutcome> {
  const { interval, candles, quality, payloadRows } = ctx
  if (!quality) {
    return { saved: false, error: "candle quality evidence unavailable; nothing saved" }
  }
  const expectedIds = new Set(STRATEGIES.map((spec) => spec.id))
  const receivedIds = payloadRows.map((row) => row?.strategy_id)
  if (payloadRows.length !== STRATEGIES.length || new Set(receivedIds).size !== STRATEGIES.length ||
      [...expectedIds].some((id) => !receivedIds.includes(id))) {
    return { saved: false, error: "spot backtest service did not return exactly nine distinct accounts; nothing saved" }
  }

  const runId = randomUUID()
  const runAt = new Date().toISOString()
  const first = candles[0]
  const last = candles[candles.length - 1]
  const metaQuality = (ctx.payloadMeta?.data_quality && typeof ctx.payloadMeta.data_quality === "object")
    ? ctx.payloadMeta.data_quality
    : {}
  const rows = payloadRows.map((row) => {
    const spec = strategyById(row.strategy_id)!
    const built: Record<string, unknown> = {
      run_id: runId,
      symbol: "XAU/USD",
      interval,
      source: "spot",
      strategy_id: spec.id,
      strategy_name: spec.name,
      account: spec.account,
      rules: spec,
      summary: row.summary ?? {},
      trades: row.trades ?? [],
      assumptions: {
        ...(row.assumptions ?? {}),
        provider: "ctrader",
        source: "spot",
        environment: ctx.environment,
        data_quality: {
          ...metaQuality,
          invalid_candle_times: quality.invalid,
          invalid_ohlc_rows: quality.invalid,
          duplicate_candle_times: quality.duplicates,
          excluded_future_candles: quality.excludedFuture,
          excluded_incomplete_candles: quality.excludedIncomplete,
          validated_at: quality.validatedAt ?? null,
          timestamp_convention: "candle open; only fully elapsed intervals are analyzed",
        },
      },
      run_at: runAt,
      candle_count: candles.length,
      first_candle: first.time,
      last_candle: last.time,
      evaluated_prefixes: (row as any).evaluated_prefixes,
      analysis_errors: (row as any).analysis_errors,
      excluded_future_candles: quality.excludedFuture,
      excluded_incomplete_candles: quality.excludedIncomplete,
      error: (row as any).error ?? null,
    }
    return built
  })

  // Same fail-closed validation as futures saves: a row that does not
  // reconcile against the exact candles used is never persisted.
  for (const row of rows) {
    const validationError = accountError(row as unknown as StrategyBacktestRow, candles, interval, ctx.exitMode)
    if (validationError) {
      return { saved: false, error: `validation failed for ${row.strategy_id}: ${validationError}; nothing saved` }
    }
  }

  // One hash per account row (see spotBacktestContentHash). The existing-run
  // lookup keys off the first account's hash; identical re-runs resolve to
  // the run that is already stored.
  const rowHashes = rows.map((row) =>
    spotBacktestContentHash(interval, ctx.fromMs, ctx.toMs, candles, String(row.strategy_id), ctx.exitMode),
  )
  const hash = rowHashes[0]
  const hasHash = await saveClientHasHashColumn(saveClient)

  // Idempotent re-run: identical data + rules => keep the existing run.
  try {
    if (hasHash) {
      const { data } = await saveClient
        .from("strategy_backtests")
        .select("run_id")
        .eq("content_hash", hash)
        .limit(1)
      if (Array.isArray(data) && data.length) {
        return { saved: true, existing: true, runId: data[0].run_id ?? null }
      }
    } else {
      const { data } = await saveClient
        .from("strategy_backtests")
        .select("run_id")
        .eq("source", "spot")
        .eq("symbol", "XAU/USD")
        .eq("interval", interval)
        .eq("candle_count", candles.length)
        .eq("first_candle", first.time)
        .eq("last_candle", last.time)
        .order("run_at", { ascending: false })
        .limit(1)
      if (Array.isArray(data) && data.length) {
        return { saved: true, existing: true, runId: data[0].run_id ?? null }
      }
    }
  } catch (cause) {
    return { saved: false, error: `save lookup failed: ${cause instanceof Error ? cause.message : String(cause)}; nothing saved` }
  }

  const fromIso = ctx.fromMs != null ? new Date(ctx.fromMs).toISOString() : null
  const toIso = ctx.toMs != null ? new Date(ctx.toMs).toISOString() : null
  const insertRows = hasHash
    ? rows.map((row, index) => ({ ...row, content_hash: rowHashes[index], range_start: fromIso, range_end: toIso }))
    : rows

  const { error: insertError } = await saveClient.from("strategy_backtests").insert(insertRows)
  if (insertError) {
    // A lost race against the unique hash index means the run now exists.
    if (hasHash && /content_hash|duplicate|unique/i.test(insertError.message)) {
      const { data } = await saveClient.from("strategy_backtests").select("run_id").eq("content_hash", hash).limit(1)
      if (Array.isArray(data) && data.length) {
        return { saved: true, existing: true, runId: data[0].run_id ?? null }
      }
    }
    return { saved: false, error: `save failed: ${insertError.message}` }
  }

  const { data: confirmed } = await saveClient
    .from("strategy_backtests")
    .select("id")
    .eq("run_id", runId)
    .limit(10)
  if (!Array.isArray(confirmed) || confirmed.length !== STRATEGIES.length) {
    return { saved: false, error: "saved rows could not be confirmed (expected nine)", runId }
  }
  return { saved: true, existing: false, runId }
}

export async function runSpotBacktest(
  client: any,
  interval: SpotBacktestInterval,
  options: SpotBacktestOptions = {},
): Promise<SpotBacktestOutcome> {
  const exitMode: RunExitMode = options.exitMode ?? "fixed"
  if (!(RUN_EXIT_MODES as readonly string[]).includes(exitMode)) {
    return fail(400, `exit_mode must be fixed, scale_out, or auto`)
  }
  const fromMs = options.fromMs ?? null
  const toMs = options.toMs ?? null
  const ranged = fromMs != null || toMs != null
  const read = await readCtraderSpotCandles(client, interval, Date.now(), ranged ? RANGE_READ_LIMIT : 500)
  if (read.error) {
    return fail(502, `cTrader spot history unavailable: ${read.error}`)
  }
  const candles = read.candles.filter((candle) => {
    const ms = Date.parse(candle.time)
    if (!Number.isFinite(ms)) return false
    if (fromMs != null && ms < fromMs) return false
    if (toMs != null && ms >= toMs) return false
    return true
  })
  if (candles.length < MIN_CANDLES) {
    const rangeNote = ranged
      ? ` in the requested range (${fromMs != null ? new Date(fromMs).toISOString() : "…"} → ${toMs != null ? new Date(toMs).toISOString() : "…"})`
      : ""
    return fail(422, `Only ${candles.length} validated closed cTrader ${interval} candles${rangeNote} in database (need ≥${MIN_CANDLES}); no backtest fabricated`)
  }

  const serviceUrl = getPythonServiceUrl()
  if (!serviceUrl) return fail(503, "Python service URL is not configured")

  let response: Response
  try {
    response = await fetch(`${serviceUrl}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getPythonServiceHeaders(),
      },
      body: JSON.stringify({
        symbol: "XAU/USD",
        source: "cache",
        provider: "ctrader",
        interval,
        period: "1mo",
        backtest: true,
        exit_mode: exitMode,
        candle_limit: candles.length,
        swing_length: 5,
        candles: candles.map((c) => ({
          symbol: "XAU/USD",
          interval,
          source: "ctrader",
          provider: "ctrader",
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
      }),
      signal: AbortSignal.timeout(PYTHON_TIMEOUT_MS),
      cache: "no-store",
    })
  } catch {
    return fail(502, "Spot backtest service unavailable or timed out")
  }

  const payload: any = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) {
    return fail(
      response.ok ? 502 : response.status,
      typeof payload?.error === "string" ? payload.error : `Spot backtest service HTTP ${response.status}`,
    )
  }

  // Fail closed on any identity drift: spot results must never be presented
  // as (or contaminated by) another instrument/feed.
  if (payload.symbol !== "XAU/USD" || payload.source !== "spot" ||
      payload.provider !== "ctrader" || payload.interval !== interval ||
      !Array.isArray(payload.backtests)) {
    return fail(502, "Backtest service response does not match requested XAU/USD spot cTrader identity; nothing displayed as spot results")
  }
  for (const row of payload.backtests) {
    if (!row || typeof row !== "object") {
      return fail(502, "Backtest service returned a malformed account row; nothing displayed")
    }
    const identity: Record<string, string> = {
      symbol: "XAU/USD", source: "spot", interval, provider: "ctrader",
    }
    for (const [key, expected] of Object.entries(identity)) {
      if (key in row && row[key] !== expected) {
        return fail(502, `Backtest result contains conflicting ${key} identity; nothing displayed`)
      }
    }
  }

  const body: SpotBacktestSuccess = {
    ok: true,
    symbol: "XAU/USD",
    source: "spot",
    provider: "ctrader",
    interval,
    exitMode,
    environment: read.environment,
    candleCount: candles.length,
    firstCandle: candles[0].time,
    lastCandle: candles[candles.length - 1].time,
    seconds: typeof payload.meta?.backtest_seconds === "number" ? payload.meta.backtest_seconds : undefined,
    backtests: payload.backtests as SpotBacktestAccountRow[],
    rangeStart: fromMs != null ? new Date(fromMs).toISOString() : null,
    rangeEnd: toMs != null ? new Date(toMs).toISOString() : null,
    saved: false,
    saveSkipped: options.saveClient ? null : (options.saveSkipped ?? "not-requested"),
  }

  if (options.saveClient) {
    const outcome = await saveSpotBacktestRun(options.saveClient, {
      interval,
      exitMode,
      candles,
      quality: read.quality,
      payloadRows: payload.backtests as SpotBacktestAccountRow[],
      payloadMeta: payload.meta ?? null,
      environment: read.environment,
      fromMs,
      toMs,
    })
    body.saved = outcome.saved
    body.existing = outcome.existing ?? false
    body.runId = outcome.runId ?? null
    body.savedAt = outcome.saved ? new Date().toISOString() : null
    body.saveError = outcome.error ?? null
    // Saving was attempted; any failure is explained by saveError, not a skip.
    body.saveSkipped = null
  }

  return { status: 200, body }
}
