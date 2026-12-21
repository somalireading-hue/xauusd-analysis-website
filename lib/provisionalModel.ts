import type { SignalRow } from "./types"

export type ProvisionalInterval = "1h" | "4h"

export interface ProvisionalIndicators {
  close: number
  ema20: number | null
  ema50: number | null
  rsi: number | null
  atr: number | null
}

export interface ProvisionalSignalRow extends SignalRow {
  symbol: "XAU/USD"
  interval: ProvisionalInterval
  status: "provisional"
  official: false
  candleStatus: "forming"
}

/** A deliberately separate, read-only response. Never feed this to SignalLog. */
export interface ProvisionalAnalysisPayload {
  ok: boolean
  status: "provisional"
  official: false
  symbol: "XAU/USD"
  interval: ProvisionalInterval
  source: "spot"
  provider: "twelvedata"
  fetchedAt: string
  candleTime: string | null
  lastClosedTime: string | null
  closedCandleCount: number
  dataRows: number
  historyGaps: number
  historyTruncated: boolean
  indicators: ProvisionalIndicators | null
  provisionalSignals: ProvisionalSignalRow[]
  error: string | null
}

export interface ProvisionalExpectation {
  timeMs: number
  close: number
  fetchedAt: string
}

const INTERVAL_MS: Record<ProvisionalInterval, number> = {
  "1h": 3_600_000,
  "4h": 14_400_000,
}

function iso(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

function text(value: unknown, max = 500): string | null {
  return typeof value === "string" && value.trim() && value.length <= max ? value : null
}

function errorText(value: unknown, fallback: string): string {
  return text(value, 180) ?? fallback
}

export function unavailableProvisionalAnalysis(
  interval: ProvisionalInterval,
  error: string,
  fetchedAt = new Date().toISOString(),
  candleTime: string | null = null,
): ProvisionalAnalysisPayload {
  return {
    ok: false,
    status: "provisional",
    official: false,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candleTime,
    lastClosedTime: null,
    closedCandleCount: 0,
    dataRows: 0,
    historyGaps: 0,
    historyTruncated: false,
    indicators: null,
    provisionalSignals: [],
    error: errorText(error, "Provisional analysis unavailable"),
  }
}

function normalizeSignal(
  value: unknown,
  interval: ProvisionalInterval,
  candleTimeMs: number,
  now: number,
): ProvisionalSignalRow | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  if (!["SCAN", "SWEEP", "SIGNAL"].includes(String(row.type))) return null
  if (row.symbol !== "XAU/USD" || row.interval !== interval ||
      row.status !== "provisional" || row.official !== false || row.candleStatus !== "forming") {
    return null
  }
  if (row.direction !== null && row.direction !== "bullish" && row.direction !== "bearish") return null
  const message = text(row.message)
  const eventId = text(row.event_id, 200)
  const time = iso(row.time)
  const eventTime = iso(row.event_time)
  if (!message || !eventId || !time || !eventTime) return null
  const timeMs = Date.parse(time)
  const eventMs = Date.parse(eventTime)
  if (timeMs !== candleTimeMs || eventMs > candleTimeMs || eventMs > now) return null
  const confluence = row.confluence
  if (!confluence || typeof confluence !== "object" || Array.isArray(confluence)) return null
  const flags = confluence as Record<string, unknown>
  if (["scan", "sweep", "signal"].some((key) => typeof flags[key] !== "boolean")) return null
  if (typeof row.agreement !== "boolean") return null
  return {
    symbol: "XAU/USD",
    interval,
    type: row.type as SignalRow["type"],
    direction: row.direction as SignalRow["direction"],
    message,
    event_id: eventId,
    time,
    event_time: eventTime,
    confluence: {
      scan: flags.scan as boolean,
      sweep: flags.sweep as boolean,
      signal: flags.signal as boolean,
    },
    agreement: row.agreement,
    status: "provisional",
    official: false,
    candleStatus: "forming",
  }
}

/**
 * Validate the optional read-only analysis nested in a live-candle response.
 * A malformed or officially labelled analysis is never allowed through.
 */
export function normalizeProvisionalAnalysis(
  value: unknown,
  interval: ProvisionalInterval,
  expectation: ProvisionalExpectation,
  now = Date.now(),
): ProvisionalAnalysisPayload {
  const candleTime = new Date(expectation.timeMs).toISOString()
  const fail = (error: string): ProvisionalAnalysisPayload =>
    unavailableProvisionalAnalysis(interval, error, expectation.fetchedAt, candleTime)
  if (!value || typeof value !== "object" || Array.isArray(value)) return fail("Invalid provisional analysis")
  const source = value as Record<string, unknown>
  if (source.status !== "provisional" || source.official !== false ||
      source.symbol !== "XAU/USD" || source.interval !== interval ||
      source.source !== "spot" || source.provider !== "twelvedata") {
    return fail("Provisional analysis identity/status is invalid")
  }
  const fetchedAt = iso(source.fetchedAt)
  if (!fetchedAt || fetchedAt !== expectation.fetchedAt) return fail("Provisional analysis fetch time is invalid")
  if (source.ok === true && source.error !== null) return fail("Provisional analysis returned an error")
  if (source.ok !== true) {
    return unavailableProvisionalAnalysis(
      interval,
      errorText(source.error, "Provisional analysis unavailable"),
      fetchedAt,
      candleTime,
    )
  }
  const sourceCandleTime = iso(source.candleTime)
  const lastClosedTime = iso(source.lastClosedTime)
  if (!sourceCandleTime || Date.parse(sourceCandleTime) !== expectation.timeMs || !lastClosedTime) {
    return fail("Provisional analysis timestamps do not match the forming candle")
  }
  const intervalMs = INTERVAL_MS[interval]
  const lastClosedMs = Date.parse(lastClosedTime)
  if (expectation.timeMs % intervalMs !== 0 || expectation.timeMs > now ||
      expectation.timeMs + intervalMs <= now || lastClosedMs >= expectation.timeMs ||
      expectation.timeMs - lastClosedMs !== intervalMs) {
    return fail("Provisional analysis history is not contiguous with the current forming candle")
  }
  if (!Number.isInteger(source.closedCandleCount) || (source.closedCandleCount as number) < 30 ||
      source.dataRows !== (source.closedCandleCount as number) + 1 ||
      !Number.isInteger(source.historyGaps) || (source.historyGaps as number) < 0 ||
      typeof source.historyTruncated !== "boolean" ||
      ((source.historyGaps as number) > 0) !== source.historyTruncated) {
    return fail("Provisional analysis history counts are invalid")
  }
  const rawIndicators = source.indicators
  if (!rawIndicators || typeof rawIndicators !== "object" || Array.isArray(rawIndicators)) {
    return fail("Provisional indicators are unavailable")
  }
  const raw = rawIndicators as Record<string, unknown>
  const close = raw.close
  if (!finite(close) || close !== expectation.close) return fail("Provisional close does not match the candle")
  const invalidIndicator = Symbol("invalidIndicator")
  const nullableIndicator = (key: string, minimum?: number, maximum?: number): number | null | typeof invalidIndicator => {
    const value = raw[key]
    if (value === null) return null
    if (!finite(value) || (minimum != null && value < minimum) || (maximum != null && value > maximum) ||
        (key !== "rsi" && value <= 0)) return invalidIndicator
    return value
  }
  const ema20 = nullableIndicator("ema20")
  const ema50 = nullableIndicator("ema50")
  const rsi = nullableIndicator("rsi", 0, 100)
  const atr = nullableIndicator("atr")
  if (ema20 === invalidIndicator || ema50 === invalidIndicator || rsi === invalidIndicator || atr === invalidIndicator) {
    return fail("Provisional indicators are invalid")
  }
  if (!Array.isArray(source.provisionalSignals) || source.provisionalSignals.length > 10) {
    return fail("Provisional signals are invalid")
  }
  const signals: ProvisionalSignalRow[] = []
  const types = new Set<string>()
  for (const item of source.provisionalSignals) {
    const signal = normalizeSignal(item, interval, expectation.timeMs, now)
    if (!signal || types.has(signal.type)) return fail("Provisional signal identity is invalid")
    types.add(signal.type)
    signals.push(signal)
  }
  return {
    ok: true,
    status: "provisional",
    official: false,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candleTime: sourceCandleTime,
    lastClosedTime,
    closedCandleCount: source.closedCandleCount as number,
    dataRows: source.dataRows as number,
    historyGaps: source.historyGaps as number,
    historyTruncated: source.historyTruncated,
    indicators: {
      close,
      ema20,
      ema50,
      rsi,
      atr,
    },
    provisionalSignals: signals,
    error: null,
  }
}
