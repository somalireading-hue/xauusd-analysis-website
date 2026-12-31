/**
 * Shared backtest-row validation (accountError / tradeError).
 *
 * The GC=F futures backtest runner (runStrategyBacktest) and its
 * POST /api/backtest endpoint were removed on 2026-12-30: the Strategy
 * Lab is XAU/USD spot only and never backtests GC=F. What remains here
 * is the strict per-account validation that lib/spotBacktest.ts runs
 * before inserting any saved spot run.
 */
import type { BacktestTrade, CandleRow, StrategyBacktestRow } from "./types"
import {
  candleSeconds,
  intervalSeconds,
  MIN_RANK_TRADES,
  RISK_PCT,
  SCALE_OUT_LEG_FRACTIONS,
  SCALE_OUT_LEG_TARGETS_R,
  SCALE_OUT_POST_LEG1_STOP_R,
  SCALE_OUT_RUNNER_TARGET_R,
  SLIPPAGE_PCT,
  STARTING_EQUITY,
  STOP_ATRS,
  TARGET_R,
  profileExitMode,
  strategyById,
  type ExitMode,
} from "./strategies"

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value)
const nonNegativeInteger = (value: unknown) => Number.isInteger(value) && Number(value) >= 0
const near = (a: number, b: number, tolerance = 0.03) => Math.abs(a - b) <= tolerance

function nearRelative(a: number, b: number, relative = 0.001, absolute = 0.00002) {
  return Math.abs(a - b) <= Math.max(absolute, Math.abs(b) * relative)
}

function pnlNear(a: number, b: number) {
  // Python rounds prices to 4 decimals, quantity to 8 and P&L to cents.
  return Math.abs(a - b) <= 0.06 + Math.abs(b) * 0.00002
}

/**
 * Scale-out leg validation (exit_mode="scale_out"): 50% at +1R with the stop
 * tightened to -0.5R, 25% at +2R with the stop at break-even (entry + the
 * slippage buffer), 25% runner to +3R or the current stop. Mirrors the
 * Python engine's accounting identities: every leg's P&L reconciles to its
 * fill, realized P&L is the leg sum, a closed trade's exit price is the
 * quantity-weighted leg average, and an open trade marks only the remaining
 * quantity (banked legs already sit in equity).
 */
function scaleOutTradeError(trade: BacktestTrade, candles: CandleRow[], signal: number, entry: number, direction: number): string | null {
  const stopDistance = STOP_ATRS * trade.atr
  const initialStop = trade.entry_price - direction * stopDistance
  const legTargets = SCALE_OUT_LEG_TARGETS_R.map((r) => trade.entry_price + direction * stopDistance * r)
  const postLeg1Stop = trade.entry_price - direction * SCALE_OUT_POST_LEG1_STOP_R * stopDistance
  const breakEvenStop = trade.entry_price * (1 + direction * SLIPPAGE_PCT)
  if (!finite(trade.initial_stop_price) || !near(trade.initial_stop_price, initialStop, 0.002)) return "scale-out initial stop does not match ATR assumptions"
  const levelFields: Array<[number | null | undefined, number]> = [
    [trade.leg1_target_price, legTargets[0]],
    [trade.leg2_target_price, legTargets[1]],
    [trade.leg3_target_price, legTargets[2]],
  ]
  for (const [value, expected] of levelFields) {
    if (!finite(value) || !near(value, expected, 0.002)) return "scale-out leg target does not match its R multiple"
  }
  const legs = Array.isArray(trade.legs) ? trade.legs : null
  if (!legs || legs.length === 0 || legs.length > 3) return "scale-out trade has malformed legs"
  const adjustments = Array.isArray(trade.stop_adjustments) ? trade.stop_adjustments : null
  if (!adjustments) return "scale-out trade has malformed stop adjustments"

  const candleAt = (time: string | null | undefined) => {
    const sec = candleSeconds(time)
    return sec > 0 ? candles.find((candle) => candleSeconds(candle.time) === sec) : undefined
  }
  const stopAfter = (filledTargetLegs: number) =>
    filledTargetLegs === 0 ? initialStop : filledTargetLegs === 1 ? postLeg1Stop : breakEvenStop

  let filledQuantity = 0
  let realized = 0
  let targetLegsFilled = 0
  let previousLegSeconds = entry
  for (let i = 0; i < legs.length; i += 1) {
    const leg = legs[i]
    if (!leg || leg.leg !== i + 1 || !finite(leg.quantity) || leg.quantity <= 0 ||
        !finite(leg.exit_price) || leg.exit_price <= 0 || !finite(leg.pnl) || !finite(leg.pnl_r) ||
        !["stop", "target", "gap-stop", "gap-target"].includes(leg.exit_reason ?? "")) {
      return "scale-out leg fields are malformed"
    }
    const legCandle = candleAt(leg.exit_time)
    const legSeconds = candleSeconds(leg.exit_time)
    if (!legCandle || legSeconds < entry || legSeconds < previousLegSeconds) return "scale-out leg exit is outside the trade window"
    previousLegSeconds = legSeconds
    const isRemainderFill = leg.exit_reason === "stop" || leg.exit_reason === "gap-stop"
    const expectedFraction = isRemainderFill
      ? 1 - filledQuantity / trade.quantity
      : SCALE_OUT_LEG_FRACTIONS[i]
    if (expectedFraction == null || !near(leg.fraction, expectedFraction, 0.0011)) return "scale-out leg fraction does not match the scale-out plan"
    if (leg.target_price != null && !near(leg.target_price, legTargets[i], 0.002)) return "scale-out leg target price is inconsistent"
    const rawExit = leg.exit_price / (1 - direction * SLIPPAGE_PCT)
    if (leg.exit_reason === "target") {
      if (!near(rawExit, legTargets[i], 0.002)) return "scale-out target leg did not fill at its target"
      targetLegsFilled += 1
    } else if (leg.exit_reason === "gap-target") {
      if (!near(rawExit, legCandle.open, 0.00021)) return "scale-out gap-target leg did not fill at the slipped open"
      targetLegsFilled += 1
    } else if (leg.exit_reason === "stop") {
      if (!near(rawExit, stopAfter(targetLegsFilled), 0.002)) return "scale-out stop leg did not fill at the stop then in effect"
    } else if (!near(rawExit, legCandle.open, 0.00021)) {
      return "scale-out gap-stop leg did not fill at the slipped open"
    }
    const legPnl = direction * (leg.exit_price - trade.entry_price) * leg.quantity
    if (!pnlNear(leg.pnl, legPnl) || !near(leg.pnl_r, legPnl / trade.risk_amount, 0.0021)) return "scale-out leg P&L does not reconcile to its fill"
    filledQuantity += leg.quantity
    realized += leg.pnl
    if (filledQuantity > trade.quantity * 1.0001) return "scale-out legs exceed the original quantity"
  }

  // Stop adjustments must be exactly the tightenings the target-leg fills imply.
  const expectedAdjustments: Array<{ to: number; time: string | null }> = []
  {
    let seen = 0
    for (const leg of legs) {
      if (leg.exit_reason === "target" || leg.exit_reason === "gap-target") {
        seen += 1
        if (seen === 1) expectedAdjustments.push({ to: postLeg1Stop, time: leg.exit_time })
        if (seen === 2) expectedAdjustments.push({ to: breakEvenStop, time: leg.exit_time })
      }
    }
  }
  if (adjustments.length !== expectedAdjustments.length) return "scale-out stop adjustments do not match its leg fills"
  for (let i = 0; i < adjustments.length; i += 1) {
    const adj = adjustments[i]
    if (!adj || !finite(adj.from_price) || !finite(adj.to_price) ||
        !near(adj.to_price, expectedAdjustments[i].to, 0.002) ||
        candleSeconds(adj.time) !== candleSeconds(expectedAdjustments[i].time)) {
      return "scale-out stop adjustment does not match the expected tightening"
    }
  }
  const expectedCurrentStop = adjustments.length ? adjustments[adjustments.length - 1].to_price : initialStop
  if (!finite(trade.current_stop_price) || !near(trade.current_stop_price, expectedCurrentStop, 0.002)) return "scale-out current stop does not match its adjustments"
  if (!finite(trade.realized_pnl) || !pnlNear(trade.realized_pnl, realized) ||
      !finite(trade.realized_r) || !near(trade.realized_r, realized / trade.risk_amount, 0.0021)) {
    return "scale-out realized P&L does not reconcile to its legs"
  }

  if (trade.status === "open") {
    if (trade.exit_time != null || trade.exit_price != null || trade.exit_reason != null || trade.pnl != null || trade.pnl_r != null) {
      return "open scale-out trade contains realized exit fields"
    }
    if (filledQuantity >= trade.quantity) return "open scale-out trade has no remaining quantity"
    if (!finite(trade.mark_price) || trade.mark_price <= 0 || !finite(trade.unrealized_pnl) || !finite(trade.unrealized_r)) {
      return "open scale-out trade is missing mark-to-market fields"
    }
    const evaluated = candleSeconds(trade.last_evaluated_time)
    const markCandle = candles.find((candle) => candleSeconds(candle.time) === evaluated)
    if (evaluated < entry || !markCandle) return "open scale-out trade was evaluated outside the validated candle window"
    if (!near(trade.mark_price, markCandle.close, 0.00011)) return "open scale-out trade mark does not match its last closed candle"
    const remaining = trade.quantity - filledQuantity
    const priceDelta = direction * (trade.mark_price - trade.entry_price)
    if (!pnlNear(trade.unrealized_pnl, priceDelta * remaining) ||
        !near(trade.unrealized_r, (realized + trade.unrealized_pnl) / trade.risk_amount, 0.0021)) {
      return "open scale-out mark-to-market P&L does not reconcile"
    }
    return null
  }

  const exit = candleSeconds(trade.exit_time)
  const exitCandle = candles.find((candle) => candleSeconds(candle.time) === exit)
  if (exit < entry || !exitCandle || !finite(trade.exit_price) || trade.exit_price <= 0 ||
      !finite(trade.pnl) || !finite(trade.pnl_r) ||
      !["stop", "target", "gap-stop", "gap-target"].includes(trade.exit_reason ?? "")) {
    return "closed scale-out trade has malformed exit fields"
  }
  if (candleSeconds(trade.last_evaluated_time) !== exit) return "closed scale-out trade evaluation time does not match its exit candle"
  if (!finite(trade.mark_price) || !near(trade.mark_price, exitCandle.close, 0.00011) ||
      !finite(trade.unrealized_pnl) || !finite(trade.unrealized_r) ||
      Math.abs(trade.unrealized_pnl) > 0.0001 || Math.abs(trade.unrealized_r) > 0.0001) {
    return "closed scale-out trade retains open mark-to-market fields"
  }
  if (!near(filledQuantity, trade.quantity, trade.quantity * 0.0001 + 1e-9)) return "closed scale-out legs do not sum to the original quantity"
  const weightedExit = legs.reduce((sum, leg) => sum + leg.exit_price * leg.quantity, 0) / filledQuantity
  if (!near(trade.exit_price, weightedExit, 0.002)) return "closed scale-out exit price is not the quantity-weighted leg average"
  if (candleSeconds(legs[legs.length - 1].exit_time) !== exit || legs[legs.length - 1].exit_reason !== trade.exit_reason) {
    return "closed scale-out exit does not match its final leg"
  }
  if (!pnlNear(trade.pnl, realized) || !near(trade.pnl_r, realized / trade.risk_amount, 0.0021)) {
    return "closed scale-out P&L does not reconcile to its legs"
  }
  void signal
  return null
}

function tradeError(trade: BacktestTrade, row: StrategyBacktestRow, candles: CandleRow[], interval: string, expectedExitMode?: ExitMode): string | null {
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
  const isScaleOut = trade.exit_mode === "scale_out"
  if (trade.exit_mode != null && trade.exit_mode !== "fixed" && !isScaleOut) return "trade exit mode is invalid"
  // The requested run mode is authoritative: a stale engine that omits (or
  // mislabels) exit_mode must not silently save fixed trades as scale-out.
  if (expectedExitMode && (trade.exit_mode ?? "fixed") !== expectedExitMode) {
    return "trade exit mode does not match the requested exit mode"
  }
  if (trade.stop_atrs !== STOP_ATRS || trade.target_r !== (isScaleOut ? SCALE_OUT_RUNNER_TARGET_R : TARGET_R)) {
    return "trade exit assumptions changed"
  }
  const direction = trade.direction === "bullish" ? 1 : -1
  const expectedEntry = entryCandle.open * (1 + direction * SLIPPAGE_PCT)
  if (!near(trade.entry_price, expectedEntry, 0.00011)) return "trade entry fill does not match candle open and slippage"
  const expectedStop = trade.entry_price - direction * STOP_ATRS * trade.atr
  const expectedTarget = trade.entry_price + direction * STOP_ATRS * trade.atr * (isScaleOut ? SCALE_OUT_RUNNER_TARGET_R : TARGET_R)
  // ATR and entry are rounded in the JSON trade contract; allow that rounding.
  if (!near(trade.stop_price, expectedStop, 0.002) || !near(trade.target_price, expectedTarget, 0.002)) {
    return "trade stop/target does not match its ATR assumptions"
  }
  if (!near(trade.risk_amount, trade.equity_before * RISK_PCT, 0.031)) return "trade risk amount does not match account equity"
  const expectedQuantity = trade.risk_amount / Math.max(STOP_ATRS * trade.atr + SLIPPAGE_PCT * trade.stop_price, 1e-12)
  if (!nearRelative(trade.quantity, expectedQuantity)) return "trade quantity does not match round-trip risk sizing"
  if (isScaleOut) {
    return scaleOutTradeError(trade, candles, signal, entry, direction)
  }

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

export function accountError(row: StrategyBacktestRow, candles: CandleRow[], interval: string, expectedExitMode?: ExitMode | "auto"): string | null {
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
  const assumptionsExitMode = (row.assumptions as Record<string, unknown>).exit_mode
  if (expectedExitMode === "scale_out" && assumptionsExitMode !== "scale_out") {
    return "account assumptions do not confirm the requested scale-out exit mode"
  }
  if (expectedExitMode === "auto" && assumptionsExitMode !== "auto") {
    return "account assumptions do not confirm the requested per-strategy (auto) exit mode"
  }
  const rowExpectedExitMode: ExitMode | undefined =
    expectedExitMode === "auto" ? profileExitMode(row.strategy_id) : expectedExitMode
  if (expectedExitMode === "fixed" && assumptionsExitMode != null && assumptionsExitMode !== "fixed") {
    return "account assumptions exit mode does not match the requested exit mode"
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
    const error = tradeError(trade, row, candles, interval, rowExpectedExitMode)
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
