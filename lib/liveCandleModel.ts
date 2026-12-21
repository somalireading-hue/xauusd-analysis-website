import {
  normalizeProvisionalAnalysis,
  type ProvisionalAnalysisPayload,
} from "./provisionalModel"

export const LIVE_CANDLE_INTERVALS = ["1h", "4h"] as const
export type LiveCandleInterval = (typeof LIVE_CANDLE_INTERVALS)[number]

export const LIVE_CANDLE_INTERVAL_SECONDS: Record<LiveCandleInterval, number> = {
  "1h": 3_600,
  "4h": 14_400,
}

export interface LiveCandle {
  symbol: "XAU/USD"
  interval: LiveCandleInterval
  source: "spot"
  provider: "twelvedata"
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  status: "forming"
  closed: false
  checkedAt: string
}

export interface LiveCandlePayload {
  ok: boolean
  symbol: "XAU/USD"
  interval: LiveCandleInterval
  source: "spot"
  provider: "twelvedata"
  fetchedAt: string
  candle: LiveCandle | null
  /** Optional display-only analysis; never an official scan/signal row. */
  provisional?: ProvisionalAnalysisPayload
  error: string | null
}

export type LiveCandleMap = Partial<Record<LiveCandleInterval, LiveCandlePayload>>

export function isLiveCandleInterval(value: unknown): value is LiveCandleInterval {
  return value === "1h" || value === "4h"
}

export function unavailableLiveCandle(
  interval: LiveCandleInterval,
  error: string,
  fetchedAt = new Date().toISOString(),
): LiveCandlePayload {
  return {
    ok: false,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candle: null,
    error: error.slice(0, 160),
  }
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  const parsed = new Date(value)
  return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null
}

function errorText(value: unknown, fallback: string): string {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, 160) : fallback
}

/**
 * Validate the separate live-candle contract at the browser boundary.
 * Closed candles, another timeframe, futures, and malformed OHLC never pass.
 */
export function normalizeLiveCandle(
  payload: unknown,
  interval: LiveCandleInterval,
  now = Date.now(),
): LiveCandlePayload {
  const current = Number.isFinite(now) ? now : Date.now()
  const fallbackTime = new Date(current).toISOString()
  const fail = (error: string, fetchedAt?: string | null) =>
    unavailableLiveCandle(interval, error, fetchedAt ?? fallbackTime)

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return fail("Invalid live candle response")
  }
  const source = payload as Record<string, unknown>
  if (source.symbol !== "XAU/USD" || source.interval !== interval ||
      source.source !== "spot" || source.provider !== "twelvedata") {
    return fail("Live candle identity unavailable")
  }
  const fetchedAt = isoOrNull(source.fetchedAt)
  if (source.ok !== true) return fail(errorText(source.error, "Live candle unavailable"), fetchedAt)
  if (!fetchedAt) return fail("Live candle fetch time is invalid")

  const raw = source.candle
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return fail("Live candle is unavailable", fetchedAt)
  }
  const candle = raw as Record<string, unknown>
  if (candle.symbol !== "XAU/USD" || candle.interval !== interval ||
      candle.source !== "spot" || candle.provider !== "twelvedata" ||
      candle.status !== "forming" || candle.closed !== false) {
    return fail("Live candle identity/status unavailable", fetchedAt)
  }

  const timeMs = Date.parse(String(candle.time ?? ""))
  const checkedMs = Date.parse(String(candle.checkedAt ?? ""))
  if (!Number.isFinite(timeMs) || timeMs <= 0 || !Number.isFinite(checkedMs)) {
    return fail("Live candle timestamp is invalid", fetchedAt)
  }
  const intervalMs = LIVE_CANDLE_INTERVAL_SECONDS[interval] * 1000
  if (timeMs > current || timeMs + intervalMs <= current) {
    return fail("Forming candle is no longer current", fetchedAt)
  }
  if (timeMs % intervalMs !== 0) {
    return fail("Forming candle timestamp is not interval aligned", fetchedAt)
  }

  const open = candle.open
  const high = candle.high
  const low = candle.low
  const close = candle.close
  const volume = candle.volume
  const positiveNumber = (value: unknown): value is number =>
    typeof value === "number" && Number.isFinite(value) && value > 0
  if (!positiveNumber(open) || !positiveNumber(high) || !positiveNumber(low) || !positiveNumber(close)) {
    return fail("Live candle OHLC is invalid", fetchedAt)
  }
  if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) {
    return fail("Live candle OHLC is inconsistent", fetchedAt)
  }
  if (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0) {
    return fail("Live candle volume is invalid", fetchedAt)
  }

  const normalizedCandle: LiveCandle = {
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "twelvedata",
    time: new Date(timeMs).toISOString(),
    open,
    high,
    low,
    close,
    volume,
    status: "forming",
    closed: false,
    checkedAt: new Date(checkedMs).toISOString(),
  }
  const provisional = Object.prototype.hasOwnProperty.call(source, "provisional")
    ? normalizeProvisionalAnalysis(
        source.provisional,
        interval,
        { timeMs, close, fetchedAt },
        current,
      )
    : undefined

  return {
    ok: true,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candle: normalizedCandle,
    ...(provisional ? { provisional } : {}),
    error: null,
  }
}

export interface ChartLiveCandleSelection {
  candle: LiveCandle | null
  error: string | null
}

/**
 * Select a forming candle only when it extends the cached closed history.
 * The cached series is not overwritten when timestamps collide.
 */
export function selectChartLiveCandle(
  payload: unknown,
  interval: LiveCandleInterval,
  closedCandles: Array<{ time: number }>,
  now = Date.now(),
): ChartLiveCandleSelection {
  if (payload == null) return { candle: null, error: "Loading forming candle" }
  const normalized = normalizeLiveCandle(payload, interval, now)
  if (!normalized.ok || !normalized.candle) {
    return { candle: null, error: normalized.error ?? "Forming candle unavailable" }
  }
  const time = Date.parse(normalized.candle.time) / 1000
  const lastClosed = closedCandles.reduce((latest, candle) => Math.max(latest, candle.time), 0)
  if (!Number.isFinite(time) || time <= lastClosed) {
    return { candle: null, error: "Forming candle does not extend cached closed history" }
  }
  return { candle: normalized.candle, error: null }
}
