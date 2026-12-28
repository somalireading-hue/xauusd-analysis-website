import {
  normalizeProvisionalAnalysis,
  type ProvisionalAnalysisPayload,
} from "./provisionalModel"

export const LIVE_CANDLE_INTERVALS = ["5m", "1h", "4h"] as const
export type LiveCandleInterval = (typeof LIVE_CANDLE_INTERVALS)[number]

export const LIVE_CANDLE_INTERVAL_SECONDS: Record<LiveCandleInterval, number> = {
  "5m": 300,
  "1h": 3_600,
  "4h": 14_400,
}

/** A provider response is only usable while it is recent. */
export const LIVE_HISTORY_MAX_AGE_MS = 5 * 60_000
const MAX_LIVE_HISTORY_ROWS = 500

/** Spot providers: "ctrader" is primary (database history); "twelvedata" is the legacy Python live endpoint. */
export type LiveCandleProvider = "ctrader" | "twelvedata"

export interface LiveCandle {
  symbol: "XAU/USD"
  interval: LiveCandleInterval
  source: "spot"
  provider: LiveCandleProvider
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

/**
 * One row in the read-only provider history. `closed` is derived from the
 * response clock, not merely copied from a provider label.
 */
export interface LiveCandleHistoryBar {
  symbol: "XAU/USD"
  interval: LiveCandleInterval
  source: "spot"
  provider: LiveCandleProvider
  time: string
  open: number
  high: number
  low: number
  close: number
  volume: number
  status: "closed" | "forming"
  closed: boolean
}

export interface LiveCandlePayload {
  ok: boolean
  symbol: "XAU/USD"
  interval: LiveCandleInterval
  source: "spot"
  provider: LiveCandleProvider
  fetchedAt: string
  /**
   * ISO time of the newest source M1 bar the server read from the cTrader
   * database when building this payload (null when unavailable). This is a
   * database-polling feed, not a tick socket — the forming candle is
   * aggregated from these M1 records, so this is the honest "latest source
   * data" timestamp.
   */
  sourceM1Time?: string | null
  candle: LiveCandle | null
  /** Validated provider rows, including a forming row when one exists. */
  history?: LiveCandleHistoryBar[]
  /** True when the provider rows contain a gap; display may use a safe tail. */
  historyTruncated?: boolean
  /** Provider-side freshness hint; the browser independently rechecks it. */
  historyFresh?: boolean
  /** Optional display-only analysis; never an official scan/signal row. */
  provisional?: ProvisionalAnalysisPayload
  error: string | null
}

export type LiveCandleMap = Partial<Record<LiveCandleInterval, LiveCandlePayload>>

export interface LiveHistorySelection {
  ok: boolean
  bars: LiveCandleHistoryBar[]
  closed: LiveCandleHistoryBar[]
  forming: LiveCandle | null
  /** Conservative analysis clock, in Unix milliseconds. */
  asOf: number
  fetchedAt: string
  truncated: boolean
  error: string | null
}

export function isLiveCandleInterval(value: unknown): value is LiveCandleInterval {
  return typeof value === "string" && (LIVE_CANDLE_INTERVALS as readonly string[]).includes(value)
}

export function unavailableLiveCandle(
  interval: LiveCandleInterval,
  error: string,
  fetchedAt = new Date().toISOString(),
  provider: LiveCandleProvider = "ctrader",
): LiveCandlePayload {
  return {
    ok: false,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider,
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

function validIdentity(
  value: Record<string, unknown>,
  interval: LiveCandleInterval,
): boolean {
  return value.symbol === "XAU/USD" && value.interval === interval &&
    value.source === "spot" && (value.provider === "ctrader" || value.provider === "twelvedata")
}

function validPrices(open: unknown, high: unknown, low: unknown, close: unknown): boolean {
  const values = [open, high, low, close]
  if (!values.every((value) => typeof value === "number" && Number.isFinite(value) && value > 0)) {
    return false
  }
  const [o, h, l, c] = values as number[]
  return h >= Math.max(o, c, l) && l <= Math.min(o, c, h)
}

function validVolume(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

interface NormalizedHistory {
  bars: LiveCandleHistoryBar[]
  forming: LiveCandleHistoryBar | null
  truncated: boolean
}

/** Validate every row before any provider history can reach a chart or PO3. */
function normalizeHistory(
  value: unknown,
  interval: LiveCandleInterval,
  current: number,
): { history: NormalizedHistory | null; error: string | null } {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_LIVE_HISTORY_ROWS) {
    return { history: null, error: "Live provider history is missing or invalid" }
  }
  const intervalMs = LIVE_CANDLE_INTERVAL_SECONDS[interval] * 1000
  const byTime = new Map<number, LiveCandleHistoryBar>()
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return { history: null, error: "Live provider history contains an invalid row" }
    }
    const row = raw as Record<string, unknown>
    if (!validIdentity(row, interval) ||
        (row.status !== "closed" && row.status !== "forming") ||
        row.closed !== (row.status === "closed")) {
      return { history: null, error: "Live provider history identity/status is invalid" }
    }
    const timeMs = Date.parse(String(row.time ?? ""))
    if (!Number.isFinite(timeMs) || timeMs <= 0 || timeMs > current || timeMs % intervalMs !== 0) {
      return { history: null, error: "Live provider history timestamp is invalid" }
    }
    const elapsed = timeMs + intervalMs <= current
    if ((row.status === "forming" && elapsed) || (row.status === "closed" && !elapsed)) {
      return { history: null, error: "Live provider history candle status is stale or mislabeled" }
    }
    if (!validPrices(row.open, row.high, row.low, row.close) || !validVolume(row.volume)) {
      return { history: null, error: "Live provider history OHLCV is invalid" }
    }
    if (byTime.has(timeMs)) {
      return { history: null, error: "Live provider history contains duplicate candles" }
    }
    const bar: LiveCandleHistoryBar = {
      symbol: "XAU/USD",
      interval,
      source: "spot",
      provider: row.provider as LiveCandleProvider,
      time: new Date(timeMs).toISOString(),
      open: row.open as number,
      high: row.high as number,
      low: row.low as number,
      close: row.close as number,
      volume: row.volume,
      status: row.status,
      closed: row.status === "closed",
    }
    byTime.set(timeMs, bar)
  }
  const bars = [...byTime.values()].sort((a, b) => Date.parse(a.time) - Date.parse(b.time))
  const formingIndexes = bars
    .map((bar, index) => bar.status === "forming" ? index : -1)
    .filter((index) => index >= 0)
  if (formingIndexes.length > 1 ||
      (formingIndexes.length === 1 && formingIndexes[0] !== bars.length - 1)) {
    return { history: null, error: "Live provider history has an invalid forming row" }
  }
  const truncated = bars.some((bar, index) =>
    index > 0 && Date.parse(bar.time) - Date.parse(bars[index - 1].time) !== intervalMs,
  )
  return {
    history: {
      bars,
      forming: bars[bars.length - 1]?.status === "forming" ? bars[bars.length - 1] : null,
      truncated,
    },
    error: null,
  }
}

function normalizeFormingCandle(
  raw: unknown,
  interval: LiveCandleInterval,
  current: number,
  fetchedAt: string,
): { candle: LiveCandle | null; error: string | null } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { candle: null, error: "Live candle is unavailable" }
  }
  const candle = raw as Record<string, unknown>
  if (!validIdentity(candle, interval) || candle.status !== "forming" || candle.closed !== false) {
    return { candle: null, error: "Live candle identity/status unavailable" }
  }
  const timeMs = Date.parse(String(candle.time ?? ""))
  const checkedMs = Date.parse(String(candle.checkedAt ?? ""))
  if (!Number.isFinite(timeMs) || timeMs <= 0 || !Number.isFinite(checkedMs)) {
    return { candle: null, error: "Live candle timestamp is invalid" }
  }
  const intervalMs = LIVE_CANDLE_INTERVAL_SECONDS[interval] * 1000
  if (timeMs > current || timeMs + intervalMs <= current) {
    return { candle: null, error: "Forming candle is no longer current" }
  }
  if (timeMs % intervalMs !== 0) {
    return { candle: null, error: "Forming candle timestamp is not interval aligned" }
  }
  if (!validPrices(candle.open, candle.high, candle.low, candle.close) || !validVolume(candle.volume)) {
    return { candle: null, error: "Live candle OHLCV is invalid" }
  }
  return {
    candle: {
      symbol: "XAU/USD",
      interval,
      source: "spot",
      provider: candle.provider as LiveCandleProvider,
      time: new Date(timeMs).toISOString(),
      open: candle.open as number,
      high: candle.high as number,
      low: candle.low as number,
      close: candle.close as number,
      volume: candle.volume,
      status: "forming",
      closed: false,
      checkedAt: new Date(checkedMs).toISOString(),
    },
    error: null,
  }
}

function sameCandle(a: LiveCandle | LiveCandleHistoryBar, b: LiveCandleHistoryBar): boolean {
  const aTime = Date.parse(a.time)
  const bTime = Date.parse(b.time)
  return aTime === bTime && a.open === b.open && a.high === b.high &&
    a.low === b.low && a.close === b.close && a.volume === b.volume
}

/**
 * Validate the live-candle contract at the browser boundary. A history response
 * may contain closed rows and no forming row (for example, a brief provider
 * delay); it never turns a closed row into a live candle.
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
  if (!validIdentity(source, interval)) {
    return fail("Live candle identity unavailable")
  }
  const fetchedAt = isoOrNull(source.fetchedAt)
  if (source.ok !== true) return fail(errorText(source.error, "Live candle unavailable"), fetchedAt)
  if (!fetchedAt) return fail("Live candle fetch time is invalid")
  const fetchedMs = Date.parse(fetchedAt)
  if (!Number.isFinite(fetchedMs) || fetchedMs > current + LIVE_HISTORY_MAX_AGE_MS ||
      current - fetchedMs > LIVE_HISTORY_MAX_AGE_MS) {
    return fail("Live candle fetch time is stale or invalid", fetchedAt)
  }

  const provider = source.provider as LiveCandleProvider
  // Optional provenance passthrough: newest source M1 bar read server-side.
  const sourceM1Time = isoOrNull(source.sourceM1Time)
  const hasHistory = Object.prototype.hasOwnProperty.call(source, "history")
  if (hasHistory && source.historyFresh !== undefined && typeof source.historyFresh !== "boolean") {
    return fail("Live provider history freshness is invalid", fetchedAt)
  }
  let history: NormalizedHistory | null = null
  if (hasHistory) {
    const normalized = normalizeHistory(source.history, interval, current)
    if (!normalized.history) return fail(normalized.error ?? "Live provider history is invalid", fetchedAt)
    if (normalized.history.bars.some((bar) => bar.provider !== provider)) {
      return fail("Live provider history provider is inconsistent", fetchedAt)
    }
    history = normalized.history
  }

  const raw = source.candle
  if (raw == null && history) {
    if (history.forming) return fail("Live candle does not match provider history", fetchedAt)
    return {
      ok: true,
      symbol: "XAU/USD",
      interval,
      source: "spot",
      provider,
      fetchedAt,
      sourceM1Time,
      candle: null,
      history: history.bars,
      historyTruncated: history.truncated,
      ...(typeof source.historyFresh === "boolean" ? { historyFresh: source.historyFresh } : {}),
      error: null,
    }
  }

  const normalized = normalizeFormingCandle(raw, interval, current, fetchedAt)
  if (!normalized.candle) return fail(normalized.error ?? "Live candle is unavailable", fetchedAt)
  if (history) {
    if (!history.forming || !sameCandle(normalized.candle, history.forming)) {
      return fail("Live candle does not match provider history", fetchedAt)
    }
  }

  // Provisional analysis exists only for 1h/4h; a 5m (or any other) payload
  // simply carries no provisional block rather than failing normalization.
  const provisional =
    Object.prototype.hasOwnProperty.call(source, "provisional") && (interval === "1h" || interval === "4h")
      ? normalizeProvisionalAnalysis(
          source.provisional,
          interval,
          { timeMs: Date.parse(normalized.candle.time), close: normalized.candle.close, fetchedAt },
          current,
        )
      : undefined

  return {
    ok: true,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider,
    fetchedAt,
    sourceM1Time,
    candle: normalized.candle,
    ...(history ? {
      history: history.bars,
      historyTruncated: history.truncated,
      ...(typeof source.historyFresh === "boolean" ? { historyFresh: source.historyFresh } : {}),
    } : {}),
    ...(provisional ? { provisional } : {}),
    error: null,
  }
}

function emptyHistorySelection(error: string, fetchedAt = ""): LiveHistorySelection {
  return {
    ok: false,
    bars: [],
    closed: [],
    forming: null,
    asOf: fetchedAt ? Date.parse(fetchedAt) : 0,
    fetchedAt,
    truncated: false,
    error,
  }
}

/** Return fresh, validated provider history for display or closed-candle PO3. */
export function selectLiveHistory(
  payload: LiveCandlePayload | null | undefined,
  interval: LiveCandleInterval,
  now = Date.now(),
): LiveHistorySelection {
  if (payload == null) return emptyHistorySelection("Loading live provider history")
  const current = Number.isFinite(now) ? now : Date.now()
  const normalized = normalizeLiveCandle(payload, interval, current)
  if (!normalized.ok || !normalized.history?.length) {
    return emptyHistorySelection(
      normalized.error ?? "Live provider history unavailable",
      normalized.fetchedAt,
    )
  }
  const fetchedMs = Date.parse(normalized.fetchedAt)
  const latest = normalized.history[normalized.history.length - 1]
  const latestEnd = Date.parse(latest.time) + LIVE_CANDLE_INTERVAL_SECONDS[interval] * 1000
  const fresh = normalized.historyFresh !== false && Number.isFinite(fetchedMs) &&
    current - fetchedMs <= LIVE_HISTORY_MAX_AGE_MS &&
    (latest.status === "forming" ? latestEnd > current : current - latestEnd <= LIVE_HISTORY_MAX_AGE_MS)
  if (!fresh) {
    return emptyHistorySelection("Live provider history is stale; current PO3 is unavailable", normalized.fetchedAt)
  }
  return {
    ok: true,
    bars: normalized.history,
    closed: normalized.history.filter((bar) => bar.closed),
    forming: normalized.candle,
    // A provider clock may be slightly ahead of the browser. Never let that
    // skew make a still-forming candle eligible for confirmation.
    asOf: Math.min(fetchedMs, current),
    fetchedAt: normalized.fetchedAt,
    truncated: normalized.historyTruncated ?? false,
    error: null,
  }
}

export interface ChartLiveCandleSelection {
  candle: LiveCandle | null
  error: string | null
}

/**
 * Select a forming candle only when it extends the cached closed history.
 * Explicitly marked forming rows are not treated as closed history.
 */
export function selectChartLiveCandle(
  payload: unknown,
  interval: LiveCandleInterval,
  closedCandles: Array<{ time: number; closed?: boolean; status?: string }>,
  now = Date.now(),
): ChartLiveCandleSelection {
  if (payload == null) return { candle: null, error: "Loading forming candle" }
  const normalized = normalizeLiveCandle(payload, interval, now)
  if (!normalized.ok || !normalized.candle) {
    return { candle: null, error: normalized.error ?? "Forming candle unavailable" }
  }
  const time = Date.parse(normalized.candle.time) / 1000
  const lastClosed = closedCandles.reduce((latest, candle) => {
    if (candle.closed === false || candle.status === "forming") return latest
    return Math.max(latest, candle.time)
  }, 0)
  if (!Number.isFinite(time) || time <= lastClosed) {
    return { candle: null, error: "Forming candle does not extend cached closed history" }
  }
  return { candle: normalized.candle, error: null }
}
