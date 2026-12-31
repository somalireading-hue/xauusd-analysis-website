import { currentAtr, toSeconds } from "./indicators"
import { rsiOfLast, wilderRsiSeries } from "./summary"
import type { CandleRow, DashboardData, SignalRow, StrategyBacktestRow, StrategySetup, StrategySpec } from "./types"

export const DEFAULT_STRATEGY_ID = "full-momentum"
export const STARTING_EQUITY = 10_000
export const RISK_PCT = 0.01
export const STOP_ATRS = 1.5
export const TARGET_R = 2
export const SLIPPAGE_PCT = 0.0002
export const MIN_RANK_TRADES = 5

/** Exit modes the Lab and the Python engine share. "fixed" is the legacy
 *  single +2R target; "scale_out" banks 50% at +1R, 25% at +2R and lets a
 *  25% runner ride to +3R with a tightening stop (see SCALE_OUT_* below). */
export const EXIT_MODES = ["fixed", "scale_out"] as const
export type ExitMode = (typeof EXIT_MODES)[number]
export const SCALE_OUT_LEG_FRACTIONS = [0.5, 0.25, 0.25] as const
export const SCALE_OUT_LEG_TARGETS_R = [1, 2, 3] as const
export const SCALE_OUT_POST_LEG1_STOP_R = 0.5
export const SCALE_OUT_RUNNER_TARGET_R = 3

/** Run-level exit-mode request: "auto" applies each strategy's profile
 *  (STRATEGY_EXIT_PROFILES); "fixed"/"scale_out" force one mode for all.
 *  Per-trade/per-position modes remain ExitMode ("fixed" | "scale_out"). */
export const RUN_EXIT_MODES = ["auto", "fixed", "scale_out"] as const
export type RunExitMode = (typeof RUN_EXIT_MODES)[number]

/** Default exit profile per strategy for "auto" runs: baseline and
 *  high-frequency accounts bank scale-out legs; high-confluence trend/filter
 *  accounts ride the fixed target so winners are not clipped at +1R. */
export const STRATEGY_EXIT_PROFILES: Record<string, ExitMode> = {
  "direction-baseline": "scale_out",
  "two-of-three": "scale_out",
  "full-confluence": "fixed",
  "full-momentum": "fixed",
  "two-momentum": "scale_out",
  "full-ema": "fixed",
  "full-rsi": "fixed",
  "two-ema-rsi": "scale_out",
  "strict-all": "fixed",
}

export function profileExitMode(strategyId: string | null | undefined): ExitMode {
  return (strategyId && STRATEGY_EXIT_PROFILES[strategyId]) || "fixed"
}

/** Concrete per-strategy exit mode for a run-level request. */
export function resolveRunExitMode(strategyId: string | null | undefined, runMode: RunExitMode): ExitMode {
  return runMode === "auto" ? profileExitMode(strategyId) : runMode
}

/**
 * Timeframe-specific confluence freshness bound in closed bars (mirror of
 * Python `signal_fresh_bars`): 1H = 8 bars (8h), 4H = 3 bars (12h), any other
 * timeframe = 2. An older lit light is display context, never a new trade.
 */
const FRESH_BARS_BY_INTERVAL: Record<string, number> = { "1h": 8, "60m": 8, "4h": 3, "240m": 3 }
export function signalFreshBars(interval: string | null | undefined): number {
  if (interval == null) return 2
  return FRESH_BARS_BY_INTERVAL[String(interval).trim().toLowerCase()] ?? 2
}

/** Clock span a freshness bound covers, e.g. "8 bars (8h)" for 1H, "3 bars (12h)" for 4H. */
export function freshnessLabel(interval: string | null | undefined): string {
  const bars = signalFreshBars(interval)
  const seconds = (INTERVAL_SECONDS[String(interval ?? "").trim().toLowerCase() as keyof typeof INTERVAL_SECONDS] ?? 3600) * bars
  const hours = seconds / 3600
  const span = Number.isInteger(hours) ? `${hours}h` : `${Math.round(hours * 10) / 10}h`
  return `${bars} bars (${span})`
}
// The replay can read finer cached bars for hindsight analysis. Keep the
// trade/backtest intervals unchanged; these additional durations only let the
// candle validator recognize a finer series when one is actually stored.
export const INTERVAL_SECONDS = { "1m": 60, "5m": 300, "15m": 900, "1h": 3_600, "4h": 14_400 } as const

/** Legacy rows remain visible for audit, but quality failures cannot be ranked. */
export function invalidBacktestReason(row: StrategyBacktestRow | undefined): string | null {
  if (!row) return null
  if ((row.analysis_errors ?? 0) > 0 || row.error) return "analysis errors"
  if ((row.excluded_future_candles ?? 0) > 0) return "future-dated candles"
  const quality = row.assumptions?.data_quality
  if (quality && typeof quality === "object" && !Array.isArray(quality)) {
    const record = quality as Record<string, unknown>
    if (["invalid_candle_times", "invalid_ohlc_rows", "duplicate_candle_times", "excluded_future_candles", "payload_truncated_candles"]
      .some((key) => Number(record[key] ?? 0) > 0)) return "invalid candle quality"
  }
  return null
}

export function intervalSeconds(interval: string): number {
  return INTERVAL_SECONDS[interval as keyof typeof INTERVAL_SECONDS] ?? 0
}

export function candleSeconds(value: string | null | undefined): number {
  return value ? toSeconds(value) : 0
}

export function candleClosedAt(value: string | null | undefined, interval: string): number {
  const opened = candleSeconds(value)
  const seconds = intervalSeconds(interval)
  return opened > 0 && seconds > 0 ? opened + seconds : 0
}

export function closedCandles(candles: CandleRow[], interval: string, now = Date.now()): CandleRow[] {
  const nowSeconds = Math.floor(now / 1000)
  return candles
    .filter((candle) => {
      const closedAt = candleClosedAt(candle?.time, interval)
      return closedAt > 0 && closedAt <= nowSeconds
    })
    .sort((a, b) => candleSeconds(a.time) - candleSeconds(b.time))
}

/** Infer the feed phase from its latest stored bar, including off-grid 4h bars. */
export function hasLatestClosedCandle(candles: CandleRow[], interval: string, now = Date.now()): boolean {
  const seconds = intervalSeconds(interval)
  const closed = closedCandles(candles, interval, now)
  const latest = closed[closed.length - 1]
  if (seconds <= 0 || !latest) return false
  const latestSeconds = candleSeconds(latest.time)
  const elapsed = Math.floor(now / 1000) - seconds - latestSeconds
  // The latest eligible open on this feed's phase must be the stored latest.
  return elapsed >= 0 && elapsed < seconds
}

/** Display metadata mirrors service/lib/strategy_rules.py. */
export const STRATEGIES: StrategySpec[] = [
  { id: "direction-baseline", account: 1, name: "Direction Baseline", description: "Any directional SCAN / SWEEP / SIGNAL; the old behavior, for comparison only.", min_confluence: 0, momentum: false, ema: false, rsi: false, pullback: false },
  { id: "two-of-three", account: 2, name: "2/3 Agreement", description: "At least two confluence lights and all active directions must agree.", min_confluence: 2, momentum: false, ema: false, rsi: false, pullback: false },
  { id: "full-confluence", account: 3, name: "Full 3/3", description: "STRUCT, LIQ and WAVES must all be present and point the same way.", min_confluence: 3, momentum: false, ema: false, rsi: false, pullback: false },
  { id: DEFAULT_STRATEGY_ID, account: 4, name: "3/3 + Momentum", description: "Full 3/3 agreement plus BULLISH / BEARISH momentum in the trade direction. Default for the live plan.", min_confluence: 3, momentum: true, ema: false, rsi: false, pullback: false },
  { id: "two-momentum", account: 5, name: "2/3 + Momentum", description: "Two or more agreeing lights plus matching momentum; a higher-trade-count alternative.", min_confluence: 2, momentum: true, ema: false, rsi: false, pullback: false },
  { id: "full-ema", account: 6, name: "3/3 + EMA Trend", description: "Full 3/3 agreement and EMA20 above EMA50 for longs, below it for shorts.", min_confluence: 3, momentum: false, ema: true, rsi: false, pullback: false },
  { id: "full-rsi", account: 7, name: "3/3 + RSI Filter", description: "Full 3/3 agreement while RSI(14) stays between 35 and 65, avoiding extremes.", min_confluence: 3, momentum: false, ema: false, rsi: true, pullback: false },
  { id: "two-ema-rsi", account: 8, name: "2/3 + Trend Filters", description: "Two agreeing lights, matching momentum, EMA alignment and RSI between 35 and 65.", min_confluence: 2, momentum: true, ema: true, rsi: true, pullback: false },
  { id: "strict-all", account: 9, name: "Strict Pullback", description: "Full 3/3, momentum, EMA and RSI filters, with price no more than 1 ATR from EMA20.", min_confluence: 3, momentum: true, ema: true, rsi: true, pullback: true },
]

export function strategyById(id: string): StrategySpec | undefined {
  return STRATEGIES.find((strategy) => strategy.id === id)
}

/** Account code shown across the Lab/UI and stamped on broker labels:
 *  "A01".."A09" for account 1..9, null for unknown strategy ids. */
export function strategyCode(id: string): string | null {
  const spec = strategyById(id)
  return spec ? `A${String(spec.account).padStart(2, "0")}` : null
}

function emaSeries(closes: number[], period: number): number[] {
  if (!closes.length) return []
  const alpha = 2 / (period + 1)
  const values = [closes[0]]
  for (let i = 1; i < closes.length; i++) {
    values.push(alpha * closes[i] + (1 - alpha) * values[i - 1])
  }
  return values
}

function emaLast(candles: CandleRow[], period: number): number {
  const values = emaSeries(candles.map((candle) => candle.close), period)
  return values[values.length - 1] ?? NaN
}

function indicatorContext(candles: CandleRow[]) {
  const closes = candles.map((candle) => candle.close)
  const ema20Series = emaSeries(closes, 20)
  const ema50Series = emaSeries(closes, 50)
  const rsiSeries = wilderRsiSeries(closes, 14)
  const ema20 = ema20Series[ema20Series.length - 1] ?? NaN
  const ema50 = ema50Series[ema50Series.length - 1] ?? NaN
  const rsi = rsiSeries[rsiSeries.length - 1] ?? 50
  const slope = ema20Series.length >= 4 ? ema20 - ema20Series[ema20Series.length - 4] : 0
  const spread = ema20 - ema50
  let momentum = "NEUTRAL"
  if (rsi >= 70) momentum = "OVERBOUGHT"
  else if (rsi <= 30) momentum = "OVERSOLD"
  else if (rsi >= 55 && slope > 0) momentum = "BULLISH"
  else if (rsi <= 45 && slope < 0) momentum = "BEARISH"
  return {
    close: closes[closes.length - 1] ?? NaN,
    ema20,
    ema50,
    rsi,
    atr: currentAtr(candles, 14) ?? NaN,
    momentum,
    slope,
    spread,
  }
}

interface DerivedSignals {
  flags: { scan: boolean; sweep: boolean; signal: boolean }
  score: number
  common: "bullish" | "bearish" | null
  baseline: "bullish" | "bearish" | null
  identityValid: boolean
}

function deriveSignals(data: DashboardData, signalTime: string): DerivedSignals {
  const seconds = candleSeconds(signalTime)
  const rows = data.signals.filter((row) =>
    candleSeconds(row.time) === seconds && ["SCAN", "SWEEP", "SIGNAL"].includes(row.type),
  )
  const byType = new Map<string, SignalRow>()
  let identityValid = rows.length > 0
  for (const row of rows) {
    if (byType.has(row.type)) identityValid = false
    byType.set(row.type, row)
    if (!row.event_id || candleSeconds(row.event_time) <= 0) identityValid = false
  }
  const flags = { scan: false, sweep: false, signal: false }
  const directions: Partial<Record<keyof typeof flags, "bullish" | "bearish">> = {}
  let unresolved = false
  for (const [flag, type] of [["scan", "SCAN"], ["sweep", "SWEEP"], ["signal", "SIGNAL"]] as const) {
    const row = byType.get(type)
    flags[flag] = Boolean(row?.confluence?.[flag])
    if (!flags[flag]) continue
    if (row?.direction === "bullish" || row?.direction === "bearish") directions[flag] = row.direction
    else unresolved = true
  }
  const active = Object.values(directions)
  const common = active.length && !unresolved && active.every((direction) => direction === active[0])
    ? active[0]!
    : null
  let baseline: "bullish" | "bearish" | null = null
  for (const [flag, type] of [["signal", "SIGNAL"], ["scan", "SCAN"], ["sweep", "SWEEP"]] as const) {
    const row = byType.get(type)
    if (flags[flag] && (row?.direction === "bullish" || row?.direction === "bearish")) {
      baseline = row.direction
      break
    }
  }
  return {
    flags,
    score: Object.values(flags).filter(Boolean).length,
    common,
    baseline,
    identityValid,
  }
}

function roundedMatch(stored: number | null, derived: number, digits: number): boolean {
  if (typeof stored !== "number" || !Number.isFinite(stored) || !Number.isFinite(derived)) return false
  const tolerance = Math.max(10 ** -digits * 1.01, Math.abs(derived) * 1e-10)
  return Math.abs(stored - derived) <= tolerance
}

/** Fallback for scans written before strategy_setups was added to scan_runs. */
function fallbackDefaultSetup(data: DashboardData): StrategySetup {
  const spec = strategyById(DEFAULT_STRATEGY_ID)!
  const last = data.candles[data.candles.length - 1]
  const indicators = indicatorContext(data.candles)
  return {
    strategy_id: spec.id,
    strategy_name: spec.name,
    account: spec.account,
    valid: false,
    reason: "Legacy scan cannot authorize a trade; run a new scan with stable signal identity",
    direction: null,
    signal_time: last?.time ?? null,
    setup_key: `fallback-${spec.id}-${last?.time ?? "none"}`,
    signal_fingerprint: "fallback",
    confluence: { scan: false, sweep: false, signal: false },
    confluence_score: 0,
    momentum: indicators.momentum,
    rsi: indicators.rsi,
    ema20: indicators.ema20,
    ema50: indicators.ema50,
    atr: indicators.atr,
    entry_reference: last?.close ?? null,
    stop_atrs: STOP_ATRS,
    target_r: TARGET_R,
    rules: spec,
  }
}

/** Revalidate stored setups against the same closed-candle snapshot. */
export function currentStrategySetup(
  data: DashboardData,
  strategyId = DEFAULT_STRATEGY_ID,
  now = Date.now(),
): StrategySetup | null {
  const candles = closedCandles(data.candles, data.interval, now)
  const latest = candles[candles.length - 1]
  const scan = data.scan
  const matching = scan?.strategy_setups?.filter((setup) => setup.strategy_id === strategyId) ?? []
  const stored = matching[0]
  const reject = (reason: string): StrategySetup | null => stored
    ? { ...stored, valid: false, direction: null, reason }
    : null

  if (!stored) {
    if (strategyId !== DEFAULT_STRATEGY_ID) return null
    const fallback = fallbackDefaultSetup({ ...data, candles })
    if (Array.isArray(scan?.strategy_setups)) {
      return {
        ...fallback,
        valid: false,
        direction: null,
        reason: "Default strategy setup is missing from the nine-account snapshot; run a new scan",
      }
    }
    return fallback
  }
  if (matching.length !== 1) return reject("Duplicate strategy setups are present; run a new scan")
  const allSetups = scan?.strategy_setups
  if (!Array.isArray(allSetups) || allSetups.length !== STRATEGIES.length ||
      new Set(allSetups.map((setup) => setup?.strategy_id)).size !== STRATEGIES.length ||
      STRATEGIES.some((strategy) => !allSetups.some((setup) => setup?.strategy_id === strategy.id))) {
    return reject("The snapshot does not contain exactly nine distinct strategy accounts; run a new scan")
  }
  if (!latest) return reject("No fully closed candle is available; run a new scan")
  if (!scan || scan.status !== "ok" || scan.symbol !== data.symbol || scan.interval !== data.interval ||
      scan.source !== "futures") {
    return reject("The latest scan is not a successful GC=F futures snapshot for this symbol and interval")
  }
  if (candles.some((candle) => candle.source !== "futures")) {
    return reject("Candle history contains a missing or non-futures source; run a new scan")
  }
  if (new Set(candles.map((candle) => candleSeconds(candle.time))).size !== candles.length) {
    return reject("Duplicate closed-candle timestamps are present; run a new scan")
  }
  if (candles.some((candle) =>
    ![candle.open, candle.high, candle.low, candle.close].every((price) => Number.isFinite(price) && price > 0) ||
    candle.high < candle.low || candle.high < candle.open || candle.high < candle.close ||
    candle.low > candle.open || candle.low > candle.close
  )) return reject("Invalid OHLC history is present; run a new scan")
  if (!hasLatestClosedCandle(candles, data.interval, now)) {
    return reject("Cached history is stale; the newest closed candle is missing; run a new scan")
  }

  const signalSeconds = candleSeconds(stored.signal_time)
  if (signalSeconds <= 0 || signalSeconds > Math.floor(now / 1000)) {
    return reject("Setup timestamp is invalid or future-dated; correct the feed and rescan")
  }
  if (candleClosedAt(stored.signal_time, data.interval) > Math.floor(now / 1000)) {
    return reject("Setup is still forming; wait for the candle to close")
  }
  if (signalSeconds !== candleSeconds(latest.time)) return reject("Setup is stale; run a new scan for the latest closed candle")
  if (allSetups.some((setup) => candleSeconds(setup?.signal_time) !== candleSeconds(latest.time))) {
    return reject("Strategy setup timestamps do not match the same latest closed candle; run a new scan")
  }
  const finished = Date.parse(scan.finished_at ?? "")
  if (!Number.isFinite(finished) || finished < candleClosedAt(stored.signal_time, data.interval) * 1000) {
    return reject("Scan completion predates the signal candle close; run a new scan")
  }
  if (!stored.valid) return { ...stored, direction: null }
  if (data.error) return reject(`Dashboard data quality check failed: ${data.error}`)
  if (Math.abs((stored.entry_reference ?? NaN) - latest.close) > Math.max(0.001, Math.abs(latest.close) * 1e-8)) {
    return reject("The latest candle changed after this setup; run a new scan")
  }

  const spec = strategyById(strategyId)
  if (!spec) return reject("Unknown strategy account")
  if (allSetups.some((setup) => {
    const accountSpec = strategyById(setup?.strategy_id)
    return !accountSpec || setup.strategy_name !== accountSpec.name || setup.account !== accountSpec.account ||
      typeof setup.valid !== "boolean" || setup.rules?.id !== accountSpec.id ||
      setup.stop_atrs !== STOP_ATRS || setup.target_r !== TARGET_R
  })) return reject("A strategy account has invalid identity or execution assumptions; run a new scan")
  const derivedSignals = deriveSignals(data, stored.signal_time ?? "")
  if (!derivedSignals.identityValid) return reject("Signal event identity is missing, duplicated, or malformed")
  if (stored.confluence_score !== derivedSignals.score ||
      (["scan", "sweep", "signal"] as const).some((flag) => Boolean(stored.confluence?.[flag]) !== derivedSignals.flags[flag])) {
    return reject("Stored confluence does not match the signal snapshot; run a new scan")
  }
  const expectedDirection = strategyId === "direction-baseline" ? derivedSignals.baseline : derivedSignals.common
  if (!expectedDirection || stored.direction !== expectedDirection) {
    return reject("Active signal directions are missing or disagree; NO TRADE")
  }
  if (derivedSignals.score < spec.min_confluence) {
    return reject(`Requires ${spec.min_confluence}/3 confluence; currently ${derivedSignals.score}/3`)
  }

  const indicators = indicatorContext(candles)
  if (!roundedMatch(stored.rsi, indicators.rsi, 4) ||
      !roundedMatch(stored.ema20, indicators.ema20, 4) ||
      !roundedMatch(stored.ema50, indicators.ema50, 4) ||
      !roundedMatch(stored.atr, indicators.atr, 6)) {
    return reject("Stored indicator context does not match the closed candles; run a new scan")
  }
  if (stored.momentum !== indicators.momentum || scan.momentum?.state !== indicators.momentum) {
    return reject("Momentum context changed after this setup; run a new scan")
  }
  const expectedMomentum = expectedDirection === "bullish" ? "BULLISH" : "BEARISH"
  if (spec.momentum && indicators.momentum !== expectedMomentum) {
    return reject(`Momentum is ${indicators.momentum}, not ${expectedMomentum}`)
  }
  if (spec.ema && !(expectedDirection === "bullish" ? indicators.ema20 > indicators.ema50 : indicators.ema20 < indicators.ema50)) {
    return reject("EMA20 / EMA50 do not confirm the direction")
  }
  if (spec.rsi && !(indicators.rsi >= 35 && indicators.rsi <= 65)) {
    return reject(`RSI ${indicators.rsi.toFixed(1)} is outside 35–65`)
  }
  if (spec.pullback && Math.abs(indicators.close - indicators.ema20) > indicators.atr) {
    return reject("Price is more than 1 ATR from EMA20 (extended entry)")
  }
  if (typeof stored.atr !== "number" || !(stored.atr > 0) || !Number.isFinite(stored.atr)) return reject("ATR is unavailable")
  if (!stored.setup_key || !stored.signal_fingerprint) return reject("Setup identity is unavailable")
  return stored
}

// Kept for legacy callers that only need a display RSI.
export { rsiOfLast, emaLast }
