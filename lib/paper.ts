import type { BacktestLeg, CandleRow, PaperPositionRow, StopAdjustment, StrategySetup } from "./types"
import {
  candleSeconds,
  RISK_PCT,
  SCALE_OUT_LEG_FRACTIONS,
  SCALE_OUT_LEG_TARGETS_R,
  SCALE_OUT_POST_LEG1_STOP_R,
  SCALE_OUT_RUNNER_TARGET_R,
  SLIPPAGE_PCT,
  STRATEGIES,
  strategyById,
} from "./strategies"

/** Scale-out execution applies only when the row says so (target_r 3 from a
 *  scale_out scan); every other row keeps the legacy fixed +2R behavior. */
export function isScaleOutPosition(position: PaperPositionRow): boolean {
  return position.exit_mode === "scale_out" || (position.exit_mode == null && position.target_r === SCALE_OUT_RUNNER_TARGET_R)
}
import { validateCachedCandles } from "./candle-quality"

/** Pure execution helpers shared by tests and paper-P&L display. */

export function directionSign(direction: "bullish" | "bearish"): 1 | -1 {
  return direction === "bullish" ? 1 : -1
}

export function entryFill(rawPrice: number, direction: "bullish" | "bearish"): number {
  return rawPrice * (1 + directionSign(direction) * SLIPPAGE_PCT)
}

export function exitFill(rawPrice: number, direction: "bullish" | "bearish"): number {
  return rawPrice * (1 - directionSign(direction) * SLIPPAGE_PCT)
}

export function activatePaperPosition(
  position: PaperPositionRow,
  candle: CandleRow,
  equity: number,
): PaperPositionRow {
  if (!Number.isFinite(equity) || equity <= 0) throw new Error("Cannot activate a paper position with nonpositive equity")
  const dir = directionSign(position.direction)
  const entry = entryFill(candle.open, position.direction)
  const stopDistance = position.stop_atrs * position.atr
  const stop = entry - dir * stopDistance
  const target = entry + dir * stopDistance * position.target_r
  if (![entry, stop, target, stopDistance].every(Number.isFinite) || Math.min(entry, stop, target) <= 0 || stopDistance <= 0) {
    throw new Error("Cannot activate a paper position with invalid execution levels")
  }
  const riskAmount = equity * RISK_PCT
  // The filled entry and derived stop already include entry slippage. Add only
  // the adverse exit leg on the stop to avoid double-counting the entry leg.
  const quantity = riskAmount / Math.max(stopDistance + SLIPPAGE_PCT * stop, 1e-12)
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Cannot activate a paper position with invalid quantity")
  if (isScaleOutPosition(position)) {
    return {
      ...position,
      status: "open",
      entry_time: candle.time,
      entry_price: entry,
      stop_price: stop,
      target_price: entry + dir * stopDistance * SCALE_OUT_RUNNER_TARGET_R,
      initial_stop_price: stop,
      current_stop_price: stop,
      leg1_target_price: entry + dir * stopDistance * SCALE_OUT_LEG_TARGETS_R[0],
      leg2_target_price: entry + dir * stopDistance * SCALE_OUT_LEG_TARGETS_R[1],
      leg3_target_price: entry + dir * stopDistance * SCALE_OUT_LEG_TARGETS_R[2],
      legs: [],
      stop_adjustments: [],
      realized_pnl: 0,
      realized_r: 0,
      quantity,
      equity_before: equity,
      risk_amount: riskAmount,
      last_evaluated_time: null,
      mark_price: candle.open,
    }
  }
  return {
    ...position,
    status: "open",
    entry_time: candle.time,
    entry_price: entry,
    stop_price: stop,
    target_price: target,
    quantity,
    equity_before: equity,
    risk_amount: riskAmount,
    last_evaluated_time: null,
    mark_price: candle.open,
  }
}

export interface PaperBarResult {
  position: PaperPositionRow
  closed: boolean
  pnlDelta: number
}

/** Evaluate one closed OHLC bar using the same stop-first rules as SQL/Python. */
export function evaluatePaperBar(position: PaperPositionRow, candle: CandleRow): PaperBarResult {
  if (
    position.status !== "open" ||
    position.entry_price == null ||
    position.stop_price == null ||
    position.target_price == null ||
    position.quantity == null
  ) {
    return { position, closed: false, pnlDelta: 0 }
  }
  if (isScaleOutPosition(position)) {
    return evaluatePaperBarScaleOut(position, candle)
  }

  const dir = directionSign(position.direction)
  const stop = position.stop_price
  const target = position.target_price
  const gapStop = dir === 1 ? candle.open <= stop : candle.open >= stop
  const gapTarget = dir === 1 ? candle.open >= target : candle.open <= target
  const stopHit = dir === 1 ? candle.low <= stop : candle.high >= stop
  const targetHit = dir === 1 ? candle.high >= target : candle.low <= target

  let rawExit: number | null = null
  let reason: string | null = null
  if (gapStop) {
    rawExit = candle.open
    reason = "gap-stop"
  } else if (gapTarget) {
    rawExit = candle.open
    reason = "gap-target"
  } else if (stopHit && targetHit) {
    rawExit = stop
    reason = "stop"
  } else if (stopHit) {
    rawExit = stop
    reason = "stop"
  } else if (targetHit) {
    rawExit = target
    reason = "target"
  }

  if (rawExit == null) {
    return {
      position: { ...position, mark_price: candle.close, last_evaluated_time: candle.time },
      closed: false,
      pnlDelta: 0,
    }
  }

  const exit = exitFill(rawExit, position.direction)
  const priceDelta = dir * (exit - position.entry_price)
  const pnl = priceDelta * position.quantity
  const pnlR = priceDelta / (position.stop_atrs * position.atr)
  return {
    position: {
      ...position,
      status: "closed",
      exit_time: candle.time,
      exit_price: exit,
      exit_reason: reason,
      pnl,
      pnl_r: pnlR,
      mark_price: candle.close,
      last_evaluated_time: candle.time,
    },
    closed: true,
    pnlDelta: pnl,
  }
}

export function unrealizedPaperPnl(position: PaperPositionRow, markPrice = position.mark_price): number {
  if (position.status !== "open" || position.entry_price == null || position.quantity == null || markPrice == null) return 0
  // Scale-out rows mark only the quantity still riding; banked legs already
  // sit in realized equity/account state.
  const quantity = isScaleOutPosition(position)
    ? Math.max(0, position.quantity - (position.legs ?? []).reduce((sum, leg) => sum + leg.quantity, 0))
    : position.quantity
  return directionSign(position.direction) * (markPrice - position.entry_price) * quantity
}

/** Total R multiple of an open/closed row: realized legs plus remaining mark for scale-out. */
export function paperRowR(position: PaperPositionRow, markPrice = position.mark_price): number | null {
  if (position.status === "closed") return position.pnl_r ?? null
  if (position.status !== "open" || position.entry_price == null || markPrice == null) return null
  const riskAmount = position.risk_amount
  if (isScaleOutPosition(position) && riskAmount) {
    return ((position.realized_pnl ?? 0) + unrealizedPaperPnl(position, markPrice)) / riskAmount
  }
  return position.pnl_r ?? (directionSign(position.direction) * (markPrice - position.entry_price)) / (position.stop_atrs * position.atr)
}
/**
 * Scale-out bar evaluation (mirror of Python `_evaluate_bar_scale_out`):
 * 50% out at +1R (stop tightens to -0.5R), 25% at +2R (stop to break-even
 * incl. the slippage buffer), 25% runner to +3R or the current stop.
 * `pnlDelta` is the P&L banked by fills on THIS bar (legs already filled on
 * earlier bars sit in `realized_pnl` and were credited then).
 */
export function evaluatePaperBarScaleOut(position: PaperPositionRow, candle: CandleRow): PaperBarResult {
  const entry = position.entry_price as number
  const quantity = position.quantity as number
  const riskAmount = position.risk_amount ?? quantity * position.stop_atrs * position.atr
  const dir = directionSign(position.direction)
  const stopDistance = position.stop_atrs * position.atr
  let legs: BacktestLeg[] = [...(position.legs ?? [])]
  let adjustments: StopAdjustment[] = [...(position.stop_adjustments ?? [])]
  let realized = position.realized_pnl ?? legs.reduce((sum, leg) => sum + leg.pnl, 0)
  let currentStop = position.current_stop_price ?? position.stop_price ?? entry - dir * stopDistance
  let bankedThisBar = 0

  const remainingQuantity = () => quantity - legs.reduce((sum, leg) => sum + leg.quantity, 0)
  const stopTouched = (level: number) => (dir === 1 ? candle.low <= level : candle.high >= level)
  const targetTouched = (level: number) => (dir === 1 ? candle.high >= level : candle.low <= level)

  const recordFill = (rawPrice: number, reason: string, qty: number, targetPrice: number | null) => {
    const exitPrice = exitFill(rawPrice, position.direction)
    const pnl = dir * (exitPrice - entry) * qty
    legs = [...legs, {
      leg: legs.length + 1,
      fraction: quantity > 0 ? qty / quantity : 0,
      quantity: qty,
      target_price: targetPrice,
      exit_time: candle.time,
      exit_price: exitPrice,
      exit_reason: reason,
      pnl,
      pnl_r: riskAmount > 0 ? pnl / riskAmount : 0,
    }]
    realized += pnl
    bankedThisBar += pnl
  }

  const adjustStop = (newStop: number, reason: string) => {
    const improving = dir === 1 ? newStop > currentStop : newStop < currentStop
    if (!improving) return
    adjustments = [...adjustments, { time: candle.time, from_price: currentStop, to_price: newStop, reason }]
    currentStop = newStop
  }

  const applyLegStop = (legNumber: number) => {
    if (legNumber === 1) adjustStop(entry - dir * SCALE_OUT_POST_LEG1_STOP_R * stopDistance, "leg1-filled")
    else if (legNumber === 2) adjustStop(entry * (1 + dir * SLIPPAGE_PCT), "leg2-filled") // break-even incl. slippage buffer
  }

  const base = (): PaperPositionRow => ({
    ...position,
    current_stop_price: currentStop,
    legs,
    stop_adjustments: adjustments,
    realized_pnl: realized,
    realized_r: riskAmount > 0 ? realized / riskAmount : 0,
  })

  const finish = (reason: string): PaperBarResult => ({
    position: {
      ...base(),
      status: "closed",
      exit_time: candle.time,
      exit_price: legs.length && quantity > 0
        ? legs.reduce((sum, leg) => sum + leg.exit_price * leg.quantity, 0) / legs.reduce((sum, leg) => sum + leg.quantity, 0)
        : entry,
      exit_reason: reason,
      pnl: realized,
      pnl_r: riskAmount > 0 ? realized / riskAmount : 0,
      mark_price: candle.close,
      last_evaluated_time: candle.time,
    },
    closed: true,
    pnlDelta: bankedThisBar,
  })

  const fillRemainder = (rawPrice: number, reason: string): PaperBarResult => {
    const qty = remainingQuantity()
    if (qty > 0) recordFill(rawPrice, reason, qty, null)
    return finish(reason)
  }

  const nextLeg = (): { n: number; price: number; qty: number } | null => {
    const n = legs.length + 1
    if (n > 3) return null
    const price = [position.leg1_target_price, position.leg2_target_price, position.leg3_target_price][n - 1] ??
      entry + dir * stopDistance * SCALE_OUT_LEG_TARGETS_R[n - 1]
    const qty = n === 3 ? remainingQuantity() : SCALE_OUT_LEG_FRACTIONS[n - 1] * quantity
    return { n, price, qty }
  }

  if ((dir === 1 && candle.open <= currentStop) || (dir === -1 && candle.open >= currentStop)) {
    return fillRemainder(candle.open, "gap-stop")
  }
  // Legs the open already gaps through fill at the slipped open.
  for (;;) {
    const nxt = nextLeg()
    if (!nxt) break
    const gapped = dir === 1 ? candle.open >= nxt.price : candle.open <= nxt.price
    if (!gapped) break
    recordFill(candle.open, nxt.n < 3 ? "gap-target" : "target", nxt.qty, nxt.price)
    if (nxt.n === 3) return finish("target")
    applyLegStop(nxt.n)
  }
  if (stopTouched(currentStop)) {
    return fillRemainder(currentStop, "stop")
  }
  for (;;) {
    const nxt = nextLeg()
    if (!nxt) break
    if (!targetTouched(nxt.price)) break
    recordFill(nxt.price, "target", nxt.qty, nxt.price)
    if (nxt.n === 3) return finish("target")
    applyLegStop(nxt.n)
    if (stopTouched(currentStop)) {
      return fillRemainder(currentStop, "stop")
    }
  }
  return {
    position: { ...base(), mark_price: candle.close, last_evaluated_time: candle.time },
    closed: false,
    pnlDelta: bankedThisBar,
  }
}


export interface PaperSyncResult {
  ok: boolean
  error?: string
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

const count = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

/** Call the atomic database journal; no direct position/event writes occur here. */
export async function syncPaperPositions(
  supabase: any,
  symbol: string,
  interval: string,
  candles: CandleRow[],
  setups: StrategySetup[],
  now = Date.now(),
): Promise<PaperSyncResult> {
  // This is a persistence/RPC boundary, unlike service OHLCV responses:
  // every journal row must carry an explicit, matching market identity.
  const expectedSource = symbol === "GC=F" ? "futures" : symbol === "XAU/USD" ? "spot" : null
  if (!expectedSource) {
    return {
      ok: false, inserted: 0, activated: 0, closed: 0, expired: 0, pending: 0, open: 0,
      excludedFuture: 0, excludedIncomplete: 0, rejectedSetups: 0, invalidSetups: 0,
      error: "Journal requires GC=F/futures or XAU/USD/spot identity",
    }
  }
  const providers = expectedSource === "futures" ? "yfinance" : ["ctrader", "twelvedata"]
  const quality = validateCachedCandles(Array.isArray(candles) ? candles : [], symbol, interval, now, expectedSource, providers)
  const base: PaperSyncResult = {
    ok: false,
    inserted: 0,
    activated: 0,
    closed: 0,
    expired: 0,
    pending: 0,
    open: 0,
    excludedFuture: quality.excludedFuture,
    excludedIncomplete: quality.excludedIncomplete,
    rejectedSetups: 0,
    invalidSetups: 0,
  }
  if (!Array.isArray(candles) || candles.some((candle) => candle?.source !== expectedSource)) {
    return { ...base, error: `Journal candle validation failed: missing or non-${expectedSource} source` }
  }
  if (quality.invalid || quality.duplicates) {
    return { ...base, error: `Journal candle validation failed: ${quality.invalid} invalid and ${quality.duplicates} duplicate rows` }
  }
  if (!quality.candles.length) return { ...base, error: "No closed, valid candles are available for the journal" }
  const expected = new Set(STRATEGIES.map((strategy) => strategy.id))
  const received = Array.isArray(setups) ? setups.map((setup) => setup.strategy_id) : []
  if (!Array.isArray(setups) || setups.length !== expected.size || new Set(received).size !== expected.size || [...expected].some((id) => !received.includes(id))) {
    return { ...base, error: "Journal requires exactly nine distinct strategy setups" }
  }

  const { data, error } = await supabase.rpc("sync_paper_positions", {
    p_symbol: symbol,
    p_interval: interval,
    p_candles: quality.candles,
    p_setups: setups,
    p_now: new Date(now).toISOString(),
  })
  if (error) return { ...base, error: error.message }
  if (!data || data.ok !== true) return { ...base, error: "Journal RPC returned no successful result" }
  return {
    ok: true,
    inserted: count(data.inserted),
    activated: count(data.activated),
    closed: count(data.closed),
    expired: count(data.expired),
    pending: count(data.pending),
    open: count(data.open),
    excludedFuture: quality.excludedFuture + count(data.excludedFuture),
    excludedIncomplete: quality.excludedIncomplete + count(data.excludedIncomplete),
    rejectedSetups: count(data.rejectedSetups),
    invalidSetups: count(data.invalidSetups),
  }
}
