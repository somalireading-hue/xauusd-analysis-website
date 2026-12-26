import { randomUUID } from "node:crypto"
import type { BacktestTrade, CandleRow, StrategyBacktestRow } from "./types"
import {
  candleSeconds,
  hasLatestClosedCandle,
  intervalSeconds,
  MIN_RANK_TRADES,
  RISK_PCT,
  SLIPPAGE_PCT,
  STARTING_EQUITY,
  STOP_ATRS,
  STRATEGIES,
  TARGET_R,
  strategyById,
} from "./strategies"
import { hasCompatibleCandleIdentity, validateCachedCandles, type CandleQualityReport } from "./candle-quality"
import { FUTURES_SOURCE, readFuturesCandles } from "./candle-store"
import { rpcErrorMessage } from "./scan"

const SYMBOL = "GC=F"
const BACKTEST_COOLDOWN_SECONDS = 60
const BACKTEST_LEASE_SECONDS = 330

export interface BacktestRunResult {
  ok: boolean
  status: number
  error?: string
  runAt?: string
  candles?: number
  accounts?: number
  closedTrades?: number
  analysisErrors?: number
  excludedFuture?: number
  excludedIncomplete?: number
  retryAfter?: number
  seconds?: number
}

export { validateCachedCandles } from "./candle-quality"
export type { CandleQualityReport } from "./candle-quality"

interface OperationClaim {
  status: string
  retry_after?: number
  reason?: string
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const nonNegativeInteger = (value: unknown) => Number.isInteger(value) && Number(value) >= 0
const near = (a: number, b: number, tolerance = 0.03) => Math.abs(a - b) <= tolerance

function responseQualityError(payload: any, interval: string): string | null {
  if (payload?.source !== "cache" || payload?.symbol !== SYMBOL || payload?.interval !== interval ||
      payload?.meta?.symbol !== SYMBOL || payload?.meta?.interval !== interval || payload?.meta?.source !== "cache") {
    return "Backtest service response does not match the requested GC=F cache and interval"
  }
  const providerConflict =
    (payload && Object.prototype.hasOwnProperty.call(payload, "provider") && payload.provider !== "yfinance") ||
    (payload?.meta && Object.prototype.hasOwnProperty.call(payload.meta, "provider") && payload.meta.provider !== "yfinance")
  if (providerConflict) {
    return "Backtest service response has a conflicting provider; expected authorized futures/yfinance cache"
  }
  const metaErrors = Object.entries(payload?.meta ?? {})
    .filter(([key]) => key === "error" || key.endsWith("_error"))
    .map(([, value]) => String(value))
  if (payload?.error || metaErrors.length) {
    return `Backtest service analysis errors: ${[payload?.error, ...metaErrors].filter(Boolean).join("; ")}`
  }
  const quality = payload?.meta?.data_quality
  if (!quality || typeof quality !== "object" || Array.isArray(quality)) {
    return "Backtest service omitted data-quality evidence"
  }
  for (const key of ["invalid_candle_times", "invalid_ohlc_rows", "duplicate_candle_times", "excluded_future_candles", "excluded_incomplete_candles", "payload_truncated_candles"]) {
    const value = quality[key]
    if (!nonNegativeInteger(value) || Number(value) !== 0) {
      return `Backtest service data quality contains ${key}`
    }
  }
  return null
}

function sameCandleWindow(a: CandleRow[], b: CandleRow[]) {
  return a.length === b.length && a.every((candle, index) => {
    const other = b[index]
    return candleSeconds(candle.time) === candleSeconds(other?.time) &&
      ["open", "high", "low", "close", "volume"].every((key) =>
        near(Number(candle[key as keyof CandleRow]), Number(other?.[key as keyof CandleRow]), 0.000001))
  })
}

async function futuresSnapshotError(
  supabase: any,
  interval: string,
  candles: CandleRow[],
): Promise<string | null> {
  try {
    const [scanResult, metaResult] = await Promise.all([
      supabase
        .from("scan_runs")
        .select("symbol, interval, status, source, data_rows, finished_at, latest_close, strategy_setups")
        .eq("symbol", SYMBOL)
        .eq("interval", interval)
        .eq("source", "futures")
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(1),
      supabase
        .from("cache_meta")
        .select("symbol, interval, source, rows, last_fetched_at")
        .eq("symbol", SYMBOL)
        .eq("interval", interval)
        .eq("source", "futures")
        .limit(1),
    ])
    if (scanResult.error) return `Latest scan query failed: ${scanResult.error.message}`
    if (metaResult.error) return `Cache metadata query failed: ${metaResult.error.message}`
    const scan = scanResult.data?.[0]
    const meta = metaResult.data?.[0]
    if (!scan) return "No latest scan is available for the futures cache"
    if (scan.symbol !== SYMBOL || scan.interval !== interval ||
        scan.status !== "ok" || scan.source !== "futures") {
      return `Latest scan identity/status is ${String(scan.symbol)}/${String(scan.interval)}/${String(scan.status)}/${String(scan.source)}, not GC=F/interval/ok/futures`
    }
    if (!meta) return "No cache metadata is available for the futures cache"
    if (meta.symbol !== SYMBOL || meta.interval !== interval || meta.source !== "futures") {
      return `Cache metadata identity is ${String(meta.symbol)}/${String(meta.interval)}/${String(meta.source)}, not GC=F/interval/futures`
    }

    const setups = scan.strategy_setups
    const ids = Array.isArray(setups) ? new Set(setups.map((setup: any) => setup?.strategy_id)) : new Set()
    if (!Array.isArray(setups) || setups.length !== STRATEGIES.length || ids.size !== STRATEGIES.length ||
        STRATEGIES.some((strategy) => !ids.has(strategy.id))) {
      return "Latest futures scan does not contain exactly nine distinct strategy setups"
    }
    const latest = candles[candles.length - 1]
    if (!latest) return "No futures candle window is available"
    const latestSeconds = candleSeconds(latest.time)
    if (setups.some((setup: any) => candleSeconds(setup?.signal_time) !== latestSeconds)) {
      return "Latest futures scan setups and candle window do not match"
    }
    const finished = Date.parse(scan.finished_at)
    const closedAt = (latestSeconds + intervalSeconds(interval)) * 1000
    if (!Number.isFinite(finished) || finished < closedAt) {
      return "Latest futures scan completion does not cover the candle window"
    }
    const metaFetched = Date.parse(meta.last_fetched_at)
    if (!Number.isFinite(metaFetched) || metaFetched !== finished ||
        !Number.isInteger(scan.data_rows) || scan.data_rows <= 0 || meta.rows !== scan.data_rows) {
      return "Cache metadata and latest futures scan belong to different snapshots"
    }
    if (!Number.isFinite(Number(scan.latest_close)) ||
        Math.abs(Number(scan.latest_close) - latest.close) > Math.max(0.001, Math.abs(latest.close) * 1e-8)) {
      return "Latest futures scan close and cached candle close do not match"
    }
    return null
  } catch (cause) {
    return `Futures snapshot validation failed: ${cause instanceof Error ? cause.message : String(cause)}`
  }
}

async function confirmSavedRun(supabase: any, runId: string, interval: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from("strategy_backtests")
      .select("symbol, interval, source, strategy_id")
      .eq("run_id", runId)
      .eq("symbol", SYMBOL)
      .eq("interval", interval)
      .eq("source", FUTURES_SOURCE)
      .limit(10)
    if (error || !Array.isArray(data) || data.length !== STRATEGIES.length) return false
    if (data.some((row: any) => row?.symbol !== SYMBOL || row?.interval !== interval || row?.source !== FUTURES_SOURCE)) {
      return false
    }
    const ids = new Set(data.map((row: { strategy_id: string }) => row.strategy_id))
    return ids.size === STRATEGIES.length && STRATEGIES.every((strategy) => ids.has(strategy.id))
  } catch {
    return false
  }
}

function nearRelative(a: number, b: number, relative = 0.001, absolute = 0.00002) {
  return Math.abs(a - b) <= Math.max(absolute, Math.abs(b) * relative)
}

function pnlNear(a: number, b: number) {
  // Python rounds prices to 4 decimals, quantity to 8 and P&L to cents.
  return Math.abs(a - b) <= 0.06 + Math.abs(b) * 0.00002
}

function tradeError(trade: BacktestTrade, row: StrategyBacktestRow, candles: CandleRow[], interval: string): string | null {
  const spec = strategyById(row.strategy_id)
  if (!spec || !trade || trade.strategy_id !== row.strategy_id || trade.strategy_name !== spec.name ||
      typeof trade.setup_key !== "string" || !trade.setup_key ||
      typeof trade.signal_fingerprint !== "string" || !trade.signal_fingerprint) {
    return "trade identity does not match its account"
  }
  if (trade.direction !== "bullish" && trade.direction !== "bearish") return "trade direction is invalid"
  if (trade.status !== "open" && trade.status !== "closed") return "trade status is invalid"
  if (!trade.confluence || typeof trade.confluence !== "object" || Array.isArray(trade.confluence) ||
      !Number.isInteger(trade.confluence_score) || trade.confluence_score < 0 || trade.confluence_score > 3 ||
      typeof trade.momentum !== "string" || !trade.momentum) return "trade confluence context is malformed"
  const signal = candleSeconds(trade.signal_time)
  const entry = candleSeconds(trade.entry_time)
  const seconds = intervalSeconds(interval)
  if (signal <= 0 || entry <= 0 || seconds <= 0 || entry - signal !== seconds) {
    return "trade does not enter on the immediate next candle"
  }
  const signalCandle = candles.find((candle) => candleSeconds(candle.time) === signal)
  const entryCandle = candles.find((candle) => candleSeconds(candle.time) === entry)
  if (!signalCandle || !entryCandle) return "trade timestamp is outside the validated candle window"
  const positiveFields = [trade.atr, trade.entry_price, trade.stop_price, trade.target_price, trade.quantity, trade.equity_before, trade.risk_amount]
  if (!positiveFields.every((value) => finite(value) && value > 0)) return "trade execution fields are not positive finite numbers"
  if (trade.stop_atrs !== STOP_ATRS || trade.target_r !== TARGET_R) return "trade exit assumptions changed"
  const direction = trade.direction === "bullish" ? 1 : -1
  const expectedEntry = entryCandle.open * (1 + direction * SLIPPAGE_PCT)
  if (!near(trade.entry_price, expectedEntry, 0.00011)) return "trade entry fill does not match candle open and slippage"
  const expectedStop = trade.entry_price - direction * STOP_ATRS * trade.atr
  const expectedTarget = trade.entry_price + direction * STOP_ATRS * trade.atr * TARGET_R
  // ATR and entry are rounded in the JSON trade contract; allow that rounding.
  if (!near(trade.stop_price, expectedStop, 0.002) || !near(trade.target_price, expectedTarget, 0.002)) {
    return "trade stop/target does not match its ATR assumptions"
  }
  if (!near(trade.risk_amount, trade.equity_before * RISK_PCT, 0.031)) return "trade risk amount does not match account equity"
  const expectedQuantity = trade.risk_amount / Math.max(STOP_ATRS * trade.atr + SLIPPAGE_PCT * trade.stop_price, 1e-12)
  if (!nearRelative(trade.quantity, expectedQuantity)) return "trade quantity does not match round-trip risk sizing"

  if (trade.status === "open") {
    if (trade.exit_time != null || trade.exit_price != null || trade.exit_reason != null || trade.pnl != null || trade.pnl_r != null) {
      return "open trade contains realized exit fields"
    }
    if (!finite(trade.mark_price) || trade.mark_price <= 0 || !finite(trade.unrealized_pnl) || !finite(trade.unrealized_r)) {
      return "open trade is missing mark-to-market fields"
    }
    const evaluated = candleSeconds(trade.last_evaluated_time)
    const markCandle = candles.find((candle) => candleSeconds(candle.time) === evaluated)
    if (evaluated < entry || !markCandle) return "open trade was evaluated outside the validated candle window"
    if (!near(trade.mark_price, markCandle.close, 0.00011)) return "open trade mark does not match its last closed candle"
    const priceDelta = direction * (trade.mark_price - trade.entry_price)
    if (!pnlNear(trade.unrealized_pnl, priceDelta * trade.quantity) ||
        !near(trade.unrealized_r, priceDelta / (STOP_ATRS * trade.atr), 0.002)) {
      return "open trade mark-to-market P&L does not reconcile"
    }
    return null
  }

  const exit = candleSeconds(trade.exit_time)
  const exitCandle = candles.find((candle) => candleSeconds(candle.time) === exit)
  if (exit < entry || !exitCandle || !finite(trade.exit_price) || trade.exit_price <= 0 ||
      !finite(trade.pnl) || !finite(trade.pnl_r) ||
      !["stop", "target", "gap-stop", "gap-target"].includes(trade.exit_reason ?? "")) {
    return "closed trade has malformed exit fields"
  }
  if (candleSeconds(trade.last_evaluated_time) !== exit) return "closed trade evaluation time does not match its exit candle"
  if (!finite(trade.mark_price) || !near(trade.mark_price, exitCandle.close, 0.00011) ||
      !finite(trade.unrealized_pnl) || !finite(trade.unrealized_r) ||
      Math.abs(trade.unrealized_pnl) > 0.0001 || Math.abs(trade.unrealized_r) > 0.0001) {
    return "closed trade retains open mark-to-market fields"
  }
  const rawExit = trade.exit_reason === "gap-stop" || trade.exit_reason === "gap-target"
    ? exitCandle.open
    : trade.exit_reason === "stop" ? trade.stop_price : trade.target_price
  const expectedExit = rawExit * (1 - direction * SLIPPAGE_PCT)
  if (!near(trade.exit_price, expectedExit, 0.00021)) return "closed trade exit fill does not match its exit rule"
  const priceDelta = direction * (trade.exit_price - trade.entry_price)
  if (!pnlNear(trade.pnl, priceDelta * trade.quantity) ||
      !near(trade.pnl_r, priceDelta / (STOP_ATRS * trade.atr), 0.002)) {
    return "closed trade P&L does not reconcile to its fills"
  }
  return null
}

export function accountError(row: StrategyBacktestRow, candles: CandleRow[], interval: string): string | null {
  if (!row || typeof row !== "object" || !Array.isArray(candles) || candles.length === 0) {
    return "account or candle window is missing"
  }
  const spec = strategyById(row.strategy_id)
  const summary = row.summary
  if (!spec || !summary || typeof summary !== "object" || !Array.isArray(row.trades) ||
      row.account !== spec.account || row.strategy_name !== spec.name || row.rules?.id !== spec.id) {
    return "account metadata is incomplete or mismatched"
  }
  if (row.candle_count !== candles.length ||
      candleSeconds(row.first_candle) !== candleSeconds(candles[0].time) ||
      candleSeconds(row.last_candle) !== candleSeconds(candles[candles.length - 1].time) ||
      !nonNegativeInteger(row.evaluated_prefixes) || !nonNegativeInteger(row.analysis_errors) ||
      !nonNegativeInteger(row.excluded_future_candles) || !nonNegativeInteger(row.excluded_incomplete_candles) ||
      !Number.isFinite(Date.parse(row.run_at))) {
    return "account candle window, run identity, or analysis counters are invalid"
  }
  if (row.analysis_errors !== 0 || row.error) return `account contains analysis errors: ${row.error ?? row.analysis_errors}`
  if (row.excluded_future_candles !== 0) return "account contains future-dated candle exclusions"
  if (!row.assumptions || typeof row.assumptions !== "object" || Array.isArray(row.assumptions)) {
    return "account assumptions are missing"
  }
  const embeddedQuality = (row.assumptions as Record<string, unknown>).data_quality
  if (!embeddedQuality || typeof embeddedQuality !== "object" || Array.isArray(embeddedQuality)) {
    return "account data-quality evidence is missing"
  }
  for (const key of ["invalid_candle_times", "invalid_ohlc_rows", "duplicate_candle_times", "excluded_future_candles"]) {
    const value = (embeddedQuality as Record<string, unknown>)[key]
    if (!nonNegativeInteger(value) || Number(value) !== 0) return `account data quality contains ${key}`
  }

  const numericFields = [
    "starting_equity", "realized_equity", "final_equity", "net_pnl", "return_pct",
    "open_unrealized_pnl", "total_pnl", "total_return_pct", "win_rate",
    "gross_profit", "gross_loss", "expectancy_r", "max_drawdown_pct",
  ] as const
  if (!numericFields.every((key) => finite(summary[key]))) return "summary contains missing or nonfinite numbers"
  const countFields = ["closed_trades", "open_trades", "wins", "losses", "breakeven"] as const
  if (!countFields.every((key) => nonNegativeInteger(summary[key])) ||
      (summary.unactivated_setups != null && !nonNegativeInteger(summary.unactivated_setups))) {
    return "summary trade counts are invalid"
  }
  if (typeof summary.rank_eligible !== "boolean" || summary.starting_equity !== STARTING_EQUITY ||
      summary.gross_profit < 0 || summary.gross_loss < 0 || summary.max_drawdown_pct < 0 ||
      summary.win_rate < 0 || summary.win_rate > 100 || summary.open_trades > 1 ||
      (summary.profit_factor != null && (!finite(summary.profit_factor) || summary.profit_factor < 0))) {
    return "summary ranking/risk fields are invalid"
  }
  if (!near(summary.realized_equity, summary.starting_equity + summary.net_pnl) ||
      !near(summary.final_equity, summary.realized_equity + summary.open_unrealized_pnl) ||
      !near(summary.total_pnl, summary.net_pnl + summary.open_unrealized_pnl) ||
      !near(summary.return_pct, summary.net_pnl / STARTING_EQUITY * 100, 0.001) ||
      !near(summary.total_return_pct, summary.total_pnl / STARTING_EQUITY * 100, 0.001)) {
    return "realized, open, total P&L, or returns do not reconcile"
  }

  const closed = row.trades.filter((trade) => trade.status === "closed")
  const open = row.trades.filter((trade) => trade.status === "open")
  if (closed.length !== summary.closed_trades || open.length !== summary.open_trades ||
      closed.length + open.length !== row.trades.length) return "summary closed/open counts do not match trades"
  if (summary.closed_trades !== summary.wins + summary.losses + summary.breakeven) return "win/loss counts do not reconcile"
  const expectedEligible = summary.closed_trades >= MIN_RANK_TRADES
  if (summary.rank_eligible !== expectedEligible) return "ranking eligibility does not match the closed-trade minimum"
  const setupKeys = new Set<string>()
  for (const trade of row.trades) {
    if (!trade || setupKeys.has(trade.setup_key)) return "duplicate or missing trade setup identity"
    setupKeys.add(trade.setup_key)
    const error = tradeError(trade, row, candles, interval)
    if (error) return error
  }
  const roundingTolerance = (count: number) => 0.02 + Math.max(1, count) * 0.011
  const realizedSum = closed.reduce((sum, trade) => sum + Number(trade.pnl), 0)
  const openSum = open.reduce((sum, trade) => sum + Number(trade.unrealized_pnl), 0)
  if (!near(realizedSum, summary.net_pnl, roundingTolerance(closed.length)) ||
      !near(openSum, summary.open_unrealized_pnl, roundingTolerance(open.length))) {
    return "trade-level P&L does not reconcile to the account summary"
  }

  const wins = closed.filter((trade) => Number(trade.pnl) > 0)
  const losses = closed.filter((trade) => Number(trade.pnl) < 0)
  const breakeven = closed.filter((trade) => Number(trade.pnl) === 0)
  const grossProfit = wins.reduce((sum, trade) => sum + Number(trade.pnl), 0)
  const grossLoss = -losses.reduce((sum, trade) => sum + Number(trade.pnl), 0)
  const expectancy = closed.length ? closed.reduce((sum, trade) => sum + Number(trade.pnl_r), 0) / closed.length : 0
  if (wins.length !== summary.wins || losses.length !== summary.losses || breakeven.length !== summary.breakeven ||
      !near(grossProfit, summary.gross_profit, roundingTolerance(closed.length)) ||
      !near(grossLoss, summary.gross_loss, roundingTolerance(closed.length)) ||
      !near(expectancy, summary.expectancy_r, 0.002 + closed.length * 0.0002) ||
      !near(summary.win_rate, closed.length ? wins.length / closed.length * 100 : 0, 0.011)) {
    return "summary win/loss, gross P&L, or expectancy does not reconcile"
  }
  if (summary.gross_loss > 0) {
    if (!finite(summary.profit_factor) || !near(summary.profit_factor, summary.gross_profit / summary.gross_loss, 0.001)) {
      return "summary profit factor does not reconcile"
    }
  } else if (summary.profit_factor != null) return "profit factor must be null when gross loss is zero"

  // The service permits only one active position per account. Check the
  // chronological equity chain as well as the aggregate sums above.
  const ordered = [...row.trades].sort((a, b) => candleSeconds(a.entry_time) - candleSeconds(b.entry_time))
  let equity = STARTING_EQUITY
  let openSeen = false
  let peak = STARTING_EQUITY
  let knownDrawdown = 0
  const observe = (value: number) => {
    peak = Math.max(peak, value)
    if (peak > 0) knownDrawdown = Math.max(knownDrawdown, (peak - value) / peak * 100)
  }
  for (const trade of ordered) {
    if (openSeen) return "account contains overlapping or post-open trades"
    if (!near(trade.equity_before, equity, roundingTolerance(ordered.length))) return "trade equity_before does not match prior closed P&L"
    const direction = trade.direction === "bullish" ? 1 : -1
    const entryCandle = candles.find((candle) => candleSeconds(candle.time) === candleSeconds(trade.entry_time))!
    observe(equity + direction * (entryCandle.open - Number(trade.entry_price)) * Number(trade.quantity))
    if (trade.status === "open") {
      openSeen = true
      observe(equity + Number(trade.unrealized_pnl))
    } else {
      equity += Number(trade.pnl)
      observe(equity)
    }
  }
  if (!near(equity, summary.realized_equity, roundingTolerance(ordered.length))) return "chronological equity does not match realized equity"
  if (summary.max_drawdown_pct + 0.05 < knownDrawdown) return "max drawdown is below the reconstructable equity drawdown"
  return null
}

type BacktestSnapshot =
  | { ok: true; candles: CandleRow[]; quality: CandleQualityReport }
  | { ok: false; status: number; error: string }

/** Validate the complete input snapshot before any backtest operation RPC. */
async function readBacktestSnapshot(
  supabase: any,
  interval: string,
  now: number,
): Promise<BacktestSnapshot> {
  const cached = await readFuturesCandles(supabase, SYMBOL, interval, now)
  if (cached.error || !cached.quality) {
    return { ok: false, status: 500, error: cached.error ?? "Cached history could not be validated" }
  }
  const quality = cached.quality
  if (quality.invalid || quality.duplicates || quality.excludedFuture) {
    return {
      ok: false,
      status: 422,
      error: `Cached history failed validation (${quality.invalid} invalid/non-futures, ${quality.duplicates} duplicate, ${quality.excludedFuture} future); run an authorized scan to clean the cache. No backtest was saved`,
    }
  }
  const candles = cached.candles
  if (candles.length < 62) {
    return {
      ok: false,
      status: 400,
      error: `Need at least 62 closed, valid candles; found ${candles.length} (${quality.excludedIncomplete} forming rows excluded)`,
    }
  }
  if (!hasLatestClosedCandle(candles, interval, now)) {
    return {
      ok: false,
      status: 422,
      error: "Cached futures history is stale; the newest closed candle is missing. Run an authorized scan. No backtest was saved",
    }
  }
  const snapshotError = await futuresSnapshotError(supabase, interval, candles)
  if (snapshotError) {
    return { ok: false, status: 422, error: `${snapshotError}; no backtest was saved` }
  }
  return { ok: true, candles, quality }
}

/** Run all nine accounts on the same closed candles and save atomically. */
export async function runStrategyBacktest(
  supabase: any,
  interval: string,
  adminKey: string,
  now?: number,
): Promise<BacktestRunResult> {
  if (interval !== "1h" && interval !== "4h") return { ok: false, status: 400, error: "interval must be 1h or 4h" }
  if (!adminKey) return { ok: false, status: 401, error: "admin authorization is required" }
  // A fixed clock is for deterministic mocked tests; production rechecks time.
  const clock = () => now ?? Date.now()

  // Do not even acquire a lease for mixed, stale, or non-current input.
  const preflight = await readBacktestSnapshot(supabase, interval, clock())
  if (!preflight.ok) return preflight

  const runId = randomUUID()
  const { data: claimData, error: claimError } = await supabase.rpc("claim_strategy_backtest", {
    p_symbol: SYMBOL,
    p_interval: interval,
    p_run_id: runId,
    p_cooldown_seconds: BACKTEST_COOLDOWN_SECONDS,
    p_lease_seconds: BACKTEST_LEASE_SECONDS,
  })
  if (claimError) return { ok: false, status: 500, error: `Backtest claim failed: ${claimError.message}` }
  const claim = (Array.isArray(claimData) ? claimData[0] : claimData) as OperationClaim | null
  if (!claim) return { ok: false, status: 500, error: "Backtest claim returned no state" }
  if (claim.status !== "claimed") {
    return {
      ok: false,
      status: 429,
      error: claim.reason ?? "Another backtest recently ran for this interval",
      retryAfter: claim.retry_after ?? BACKTEST_COOLDOWN_SECONDS,
    }
  }

  let saved = false
  let failure = "backtest did not complete"
  const fail = (result: BacktestRunResult): BacktestRunResult => {
    failure = (result.error ?? "backtest failed").slice(0, 500)
    return result
  }

  try {
    // Recheck after claiming so a concurrent cache/scan replacement cannot
    // turn the preflight into authorization for a different snapshot.
    const snapshot = await readBacktestSnapshot(supabase, interval, clock())
    if (!snapshot.ok) return fail(snapshot)
    const { candles, quality } = snapshot

    const serviceUrl = process.env.PYTHON_SERVICE_URL
    if (!serviceUrl) return fail({ ok: false, status: 500, error: "PYTHON_SERVICE_URL is not set" })
    const started = Date.now()
    let response: Response
    try {
      response = await fetch(`${serviceUrl}/api/analyze`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-strategy-admin-key": adminKey,
          ...(process.env.SERVICE_BYPASS_SECRET ? { "x-vercel-protection-bypass": process.env.SERVICE_BYPASS_SECRET } : {}),
        },
        body: JSON.stringify({
          symbol: SYMBOL,
          interval,
          period: "1mo",
          source: "cache",
          candles,
          candle_limit: 500,
          swing_length: 5,
          backtest: true,
        }),
        signal: AbortSignal.timeout(55_000),
        cache: "no-store",
      })
    } catch (cause) {
      return fail({ ok: false, status: 502, error: `Backtest service unavailable: ${String(cause)}` })
    }
    if (!response.ok) {
      const text = await response.text().catch(() => "")
      return fail({ ok: false, status: 502, error: `Backtest service HTTP ${response.status}: ${text.slice(0, 300)}` })
    }
    const payload = await response.json().catch(() => null)
    if (!payload?.ok || payload.symbol !== SYMBOL || !Array.isArray(payload.backtests)) {
      return fail({ ok: false, status: 502, error: payload?.error ?? "Backtest service returned no valid results" })
    }
    const responseError = responseQualityError(payload, interval)
    if (responseError) return fail({ ok: false, status: 502, error: `${responseError}; no backtest was saved` })
    if (!Array.isArray(payload.candles) || !hasCompatibleCandleIdentity(payload.candles, SYMBOL, interval, FUTURES_SOURCE)) {
      return fail({ ok: false, status: 502, error: "Backtest service returned missing or non-futures/mismatched candle identities; no backtest was saved" })
    }
    if (!hasCompatibleCandleIdentity(payload.candles, SYMBOL, interval, FUTURES_SOURCE, "yfinance")) {
      return fail({ ok: false, status: 502, error: "Backtest service returned a conflicting candle provider; no backtest was saved" })
    }
    const returnedQuality = validateCachedCandles(payload.candles, SYMBOL, interval, clock(), FUTURES_SOURCE, "yfinance")
    if (returnedQuality.invalid || returnedQuality.duplicates || returnedQuality.excludedFuture ||
        returnedQuality.excludedIncomplete || !sameCandleWindow(returnedQuality.candles, candles)) {
      return fail({ ok: false, status: 502, error: "Backtest service changed or invalidated the requested candle window; no backtest was saved" })
    }

    const expectedIds = new Set(STRATEGIES.map((strategy) => strategy.id))
    const backtests = payload.backtests as StrategyBacktestRow[]
    const receivedIds = backtests.map((row) => row?.strategy_id)
    if (backtests.length !== STRATEGIES.length || new Set(receivedIds).size !== STRATEGIES.length ||
        [...expectedIds].some((id) => !receivedIds.includes(id))) {
      return fail({ ok: false, status: 502, error: "Backtest service did not return exactly nine distinct accounts" })
    }
    for (const row of backtests) {
      if (row?.symbol !== SYMBOL || row?.interval !== interval || row?.source !== FUTURES_SOURCE) {
        return fail({ ok: false, status: 502, error: "Backtest service returned a missing or conflicting account identity; no backtest was saved" })
      }
      if ("provider" in row && row.provider !== "yfinance") {
        return fail({ ok: false, status: 502, error: "Backtest service returned a conflicting account provider; no backtest was saved" })
      }
      const validationError = accountError(row, candles, interval)
      if (validationError) {
        return fail({ ok: false, status: 502, error: `${row?.strategy_id ?? "unknown account"}: ${validationError}; no backtest was saved` })
      }
    }
    const first = backtests[0]
    if (backtests.some((row) => row.run_at !== first.run_at ||
        row.evaluated_prefixes !== first.evaluated_prefixes ||
        row.analysis_errors !== first.analysis_errors ||
        row.excluded_future_candles !== first.excluded_future_candles ||
        row.excluded_incomplete_candles !== first.excluded_incomplete_candles)) {
      return fail({ ok: false, status: 502, error: "Backtest accounts disagree on run identity, prefixes, or data quality; no backtest was saved" })
    }

    // The service may take long enough for a new close or replacement scan.
    // Never persist results for a window that is no longer the current snapshot.
    const finalSnapshot = await readBacktestSnapshot(supabase, interval, clock())
    if (!finalSnapshot.ok) return fail(finalSnapshot)
    if (!sameCandleWindow(finalSnapshot.candles, candles)) {
      return fail({ ok: false, status: 422, error: "Futures snapshot changed during backtest; no backtest was saved" })
    }

    const runAt = new Date().toISOString()
    const rows = backtests.map((row) => {
      const spec = strategyById(row.strategy_id)!
      return {
        ...row,
        run_id: runId,
        symbol: SYMBOL,
        interval,
        source: FUTURES_SOURCE,
        strategy_name: spec.name,
        account: spec.account,
        rules: spec,
        assumptions: {
          ...(row.assumptions ?? {}),
          data_quality: {
            ...(payload.meta?.data_quality ?? {}),
            excluded_future_candles: quality.excludedFuture,
            excluded_incomplete_candles: quality.excludedIncomplete,
            invalid_ohlc_rows: quality.invalid,
            duplicate_candle_times: quality.duplicates,
            validated_at: quality.validatedAt,
            timestamp_convention: "candle open; only fully elapsed intervals are analyzed",
          },
        },
        excluded_future_candles: quality.excludedFuture,
        excluded_incomplete_candles: quality.excludedIncomplete,
        run_at: runAt,
        candle_count: candles.length,
        first_candle: candles[0].time,
        last_candle: candles[candles.length - 1].time,
        error: null,
      }
    })
    const success = (): BacktestRunResult => ({
      ok: true,
      status: 200,
      runAt,
      candles: candles.length,
      accounts: rows.length,
      closedTrades: rows.reduce((sum, row) => sum + row.summary.closed_trades, 0),
      analysisErrors: 0,
      excludedFuture: quality.excludedFuture,
      excludedIncomplete: quality.excludedIncomplete,
      seconds: Math.round((Date.now() - started) / 100) / 10,
    })

    let saveError: unknown = null
    try {
      const result = await supabase.rpc("save_strategy_backtest", {
        p_run_id: runId,
        p_symbol: SYMBOL,
        p_interval: interval,
        p_rows: rows,
      })
      saveError = result?.error ?? (result?.data?.ok === false ? new Error("save RPC returned ok=false") : null)
    } catch (cause) {
      // A rejected promise can mean the response was lost after commit.
      saveError = cause
    }
    // The RPC returns void, so even an acknowledged success has data=null.
    // Confirm its exact nine-row run before reporting success; never retry blindly.
    if (await confirmSavedRun(supabase, runId, interval)) {
      saved = true
      return success()
    }
    const message = saveError ? rpcErrorMessage(saveError) : "nine saved account rows could not be confirmed"
    return fail({ ok: false, status: 500, error: `Backtest save failed and was not confirmed: ${message}` })
  } catch (cause) {
    return fail({ ok: false, status: 500, error: `Backtest failed: ${String(cause)}` })
  } finally {
    if (!saved) {
      try {
        await supabase.rpc("finish_strategy_operation", {
          p_operation: "backtest",
          p_symbol: SYMBOL,
          p_interval: interval,
          p_run_id: runId,
          p_ok: false,
          p_error: failure.slice(0, 500),
        })
      } catch {
        // The short lease is the backstop if the release request also fails.
      }
    }
  }
}
