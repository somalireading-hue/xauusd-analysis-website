import type { OhlcBar } from "./indicators"
import {
  LIVE_CANDLE_INTERVAL_SECONDS,
  selectChartLiveCandle,
  type LiveCandle,
  type LiveCandleInterval,
  type LiveCandlePayload,
} from "./liveCandleModel"
import {
  analyzePowerOf3,
  type Po3PendingReclaim,
  type PowerOf3Options,
} from "./powerOf3"
export type FormingPriceAlertKind = "high" | "low" | "range"

export interface FormingPriceAlert {
  time: number
  kind: FormingPriceAlertKind
  label: string
  reason: string
  status: "provisional"
  official: false
}

export interface FormingPo3Condition {
  time: number
  sweepPrice: number
  price: number
  reclaimLevel: number
  reason: string
}

export interface FormingPo3Preview {
  sessionKey: string
  status: "provisional"
  official: false
  manipulation: FormingPo3Condition | null
  reclaim: Po3PendingReclaim | null
  reason: string
}

export interface FormingStructureRead {
  tone: "bullish" | "bearish" | "mixed" | "unavailable"
  title: string
  detail: string
  official: false
}

/**
 * Describe price relative to trend references without turning a forming bar
 * into a directional instruction. This is deliberately a display helper:
 * it never creates a signal, entry, stop, target, or persisted artifact.
 */
export function formingStructureRead(
  price: number | null | undefined,
  ema20: number | null | undefined,
  ema50: number | null | undefined,
): FormingStructureRead {
  const values = [price, ema20, ema50]
  if (!values.every((value) => value != null && Number.isFinite(value) && value > 0)) {
    return {
      tone: "unavailable",
      title: "Structure unavailable",
      detail: "Wait for valid provider indicators; the forming price alone does not establish a trend.",
      official: false,
    }
  }
  const current = price!
  const fast = ema20!
  const slow = ema50!
  if (current > fast && current > slow) {
    return {
      tone: "bullish",
      title: "Provisional bullish structure",
      detail: "Price is above both EMA references. This is constructive but can still reverse; it is not an entry signal.",
      official: false,
    }
  }
  if (current < fast && current < slow) {
    return {
      tone: "bearish",
      title: "Provisional bearish structure",
      detail: "Price is below both EMA references. This is weak but can still reverse; it is not an entry signal.",
      official: false,
    }
  }
  return {
    tone: "mixed",
    title: "Mixed provisional structure",
    detail: "Price is between the EMA references or at a reference. Trend alignment is unresolved while the candle forms.",
    official: false,
  }
}

function validClosedBars(
  candles: OhlcBar[],
  interval: LiveCandleInterval,
  now: number,
): OhlcBar[] | null {
  const intervalMs = LIVE_CANDLE_INTERVAL_SECONDS[interval] * 1000
  if (candles.some((candle) => !candle || !Number.isFinite(candle.time) || candle.time <= 0)) {
    return null
  }
  const closed = candles.filter((candle) => candle.time * 1000 + intervalMs <= now)
  // Invalid or duplicate closed rows invalidate the provisional context rather
  // than being silently removed and making a gapped series look continuous.
  if (closed.some((candle) =>
    ![candle.open, candle.high, candle.low, candle.close].every((value) =>
      Number.isFinite(value) && value > 0,
    ) ||
    candle.high < Math.max(candle.open, candle.close, candle.low) ||
    candle.low > Math.min(candle.open, candle.close, candle.high),
  )) return null
  const sorted = [...closed].sort((a, b) => a.time - b.time)
  if (sorted.some((candle, index) => index > 0 && candle.time === sorted[index - 1].time)) {
    return null
  }
  return sorted
}

function formingBar(candle: LiveCandle | null, now: number): OhlcBar | null {
  if (!candle || candle.symbol !== "XAU/USD" || candle.source !== "spot" ||
      (candle.provider !== "twelvedata" && candle.provider !== "ctrader") || candle.status !== "forming" || candle.closed !== false) {
    return null
  }
  const intervalMs = LIVE_CANDLE_INTERVAL_SECONDS[candle.interval] * 1000
  const timeMs = Date.parse(candle.time)
  const checkedMs = Date.parse(candle.checkedAt)
  if (!Number.isFinite(timeMs) || timeMs <= 0 || timeMs % intervalMs !== 0 ||
      timeMs > now || timeMs + intervalMs <= now || !Number.isFinite(checkedMs)) {
    return null
  }
  const values = [candle.open, candle.high, candle.low, candle.close]
  if (!values.every((value) => Number.isFinite(value) && value > 0) ||
      !Number.isFinite(candle.volume) || candle.volume < 0) return null
  const [open, high, low, close] = values
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) return null
  return { time: Math.floor(timeMs / 1000), open, high, low, close }
}

function context(
  closedCandles: OhlcBar[],
  liveCandle: LiveCandle | null,
  now: number,
): { closed: OhlcBar[]; forming: OhlcBar; historyTruncated: boolean } | null {
  if (!liveCandle) return null
  const forming = formingBar(liveCandle, now)
  if (!forming) return null
  const closed = validClosedBars(closedCandles, liveCandle.interval, now)
  if (!closed) return null
  const lastClosed = closed[closed.length - 1]
  const intervalSeconds = LIVE_CANDLE_INTERVAL_SECONDS[liveCandle.interval]
  // Never combine a live bar with a stale or gapped cache as though the
  // history were continuous. The official cache may still be shown separately.
  if (!lastClosed || forming.time <= lastClosed.time ||
      forming.time - lastClosed.time !== intervalSeconds) return null
  let tailStart = 0
  let historyTruncated = false
  for (let index = 1; index < closed.length; index++) {
    if (closed[index].time - closed[index - 1].time !== intervalSeconds) {
      tailStart = index
      historyTruncated = true
    }
  }
  return { closed: closed.slice(tailStart), forming, historyTruncated }
}

export interface FormingPreviewContext {
  available: boolean
  reason: string
  closedCandleCount: number
  historyTruncated: boolean
}

/** Explain when supplemental cached-history previews cannot be evaluated. */
export function formingPreviewContext(
  closedCandles: OhlcBar[],
  liveCandle: LiveCandle | null,
  now = Date.now(),
): FormingPreviewContext {
  if (!liveCandle) {
    return { available: false, reason: "Loading the current forming candle", closedCandleCount: 0, historyTruncated: false }
  }
  const pair = context(closedCandles, liveCandle, now)
  if (!pair) {
    return {
      available: false,
      reason: "Cached closed history is stale, misaligned, invalid, or duplicated; pending conditions are not evaluated.",
      closedCandleCount: 0,
      historyTruncated: false,
    }
  }
  return {
    available: true,
    reason: pair.historyTruncated
      ? "Older cached history gaps were excluded; only the latest contiguous segment is used."
      : "",
    closedCandleCount: pair.closed.length,
    historyTruncated: pair.historyTruncated,
  }
}

/**
 * Select a provider candle only for supplemental previews that use cached
 * closed history. The main live price/service analysis is independently valid.
 */
export function selectFormingCandle(
  payload: LiveCandlePayload | null | undefined,
  interval: LiveCandleInterval,
  closedCandles: Array<{ time: number }>,
  now = Date.now(),
) {
  return selectChartLiveCandle(payload, interval, closedCandles, now)
}

/**
 * Price-only break conditions, deliberately not SCAN/SWEEP/SIGNAL rows. They
 * cannot authorize a trade, backtest, journal entry, or official signal.
 */
export function formingPriceAlerts(
  closedCandles: OhlcBar[],
  liveCandle: LiveCandle | null,
  now = Date.now(),
): FormingPriceAlert[] {
  const pair = context(closedCandles, liveCandle, now)
  if (!pair) return []
  const previous = pair.closed[pair.closed.length - 1]
  const forming = pair.forming
  const highBreak = forming.high > previous.high
  const lowBreak = forming.low < previous.low
  const base = { time: forming.time, status: "provisional" as const, official: false as const }
  if (highBreak && lowBreak) {
    return [{
      ...base,
      kind: "range",
      label: "P? RANGE",
      reason: `Forming high ${forming.high.toFixed(2)} is above the last cached closed high ${previous.high.toFixed(2)} and forming low ${forming.low.toFixed(2)} is below its low ${previous.low.toFixed(2)}; pending the candle close. Price-only condition, not an official signal.`,
    }]
  }
  if (highBreak) {
    return [{
      ...base,
      kind: "high",
      label: "P? HIGH",
      reason: `Forming high ${forming.high.toFixed(2)} is above the last cached closed high ${previous.high.toFixed(2)}; pending the candle close. Price-only condition, not an official signal.`,
    }]
  }
  if (lowBreak) {
    return [{
      ...base,
      kind: "low",
      label: "P? LOW",
      reason: `Forming low ${forming.low.toFixed(2)} is below the last cached closed low ${previous.low.toFixed(2)}; pending the candle close. Price-only condition, not an official signal.`,
    }]
  }
  return []
}

/**
 * Reuse the PO3 engine only to expose pending M/reclaim conditions. Confirmed
 * manipulation, trades, distribution, stops, and targets are not returned.
 */
export function formingPo3Preview(
  closedCandles: OhlcBar[],
  liveCandle: LiveCandle | null,
  options: PowerOf3Options = {},
  now = Date.now(),
): FormingPo3Preview | null {
  if (!liveCandle || liveCandle.interval !== "1h") return null
  const pair = context(closedCandles, liveCandle, now)
  if (!pair) return null
  try {
    const result = analyzePowerOf3([...pair.closed, pair.forming], { ...options, asOf: now })
    const session = result.sessions[result.sessions.length - 1]
    // A cached window can begin after an older session's open. Never present
    // that older session's pending state as the current forming condition.
    if (!session || session.formingCandleCount < 1) return null
    const pending = session.pendingManipulation
    const pendingReclaim = session.manipulation?.pendingReclaim ?? pending?.pendingReclaim ?? null
    if (!pending && !pendingReclaim) return null
    const condition = pending ? {
      time: pending.time,
      sweepPrice: pending.sweepPrice,
      price: pending.price,
      reclaimLevel: pending.reclaimLevel,
      reason: pending.reason,
    } : null
    return {
      sessionKey: session.key,
      status: "provisional",
      official: false,
      manipulation: condition,
      reclaim: pendingReclaim ? { ...pendingReclaim, closed: false } : null,
      reason: pending?.reason ?? `Forming reclaim at ${pendingReclaim!.price.toFixed(5)} is pending the candle close; no entry is confirmed.`,
    }
  } catch {
    return null
  }
}
