import type { CandleRow, PaperPositionRow, StrategySetup } from "./types"
import { candleSeconds, RISK_PCT, SLIPPAGE_PCT, STRATEGIES, strategyById } from "./strategies"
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
  return directionSign(position.direction) * (markPrice - position.entry_price) * position.quantity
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
