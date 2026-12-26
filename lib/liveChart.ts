import { SPOT_CTRADER_PROVIDER, type CurrentQuotesPayload } from "./quoteModel"
import type { OhlcBar } from "./indicators"
import {
  LIVE_CANDLE_INTERVAL_SECONDS,
  selectChartLiveCandle,
  selectLiveHistory,
  type LiveCandle,
  type LiveCandleHistoryBar,
  type LiveCandleInterval,
  type LiveCandlePayload,
} from "./liveCandleModel"

export interface LiveSpotChartPresentation {
  price: number | null
  label: string
  status: string
  stale: boolean
  unavailable: boolean
}

/**
 * Derive a chart reference only from the normalized XAU/USD spot quote.
 * Historical candles are deliberately not used as a fallback live price.
 */
export function liveSpotChartPresentation(
  payload: CurrentQuotesPayload | null | undefined,
  refreshFailed: boolean,
  clock: (value: string) => string,
): LiveSpotChartPresentation {
  const spot = payload?.quotes.find((quote) =>
    quote.kind === "spot" && quote.symbol === "XAU/USD" &&
    (quote.provider === "Twelve Data" || quote.provider === SPOT_CTRADER_PROVIDER)
  ) ?? null
  const quotedPrice = spot?.price
  const price = quotedPrice != null && Number.isFinite(quotedPrice) && quotedPrice > 0 ? quotedPrice : null
  const label = refreshFailed && price != null ? "LAST XAU/USD QUOTE" : "LIVE XAU/USD"
  const status = price == null
    ? spot?.error ?? (refreshFailed ? "Quote refresh failed" : "LIVE XAU/USD UNAVAILABLE")
    : refreshFailed
      ? "REFRESH FAILED · LAST QUOTE SHOWN"
      : `CHECKED ${clock(spot?.checkedAt ?? "")}`

  return {
    price,
    label,
    status,
    stale: refreshFailed && price != null,
    unavailable: price == null,
  }
}

export interface LiveChartHistorySelection {
  /** Closed display rows only; a forming row is returned separately. */
  candles: OhlcBar[]
  forming: LiveCandle | null
  mode: "provider" | "cached-live" | "cached-stale" | "loading"
  error: string | null
  truncated: boolean
  /** Whether older cached rows were retained before the provider window. */
  cachedPrefix: boolean
}

function historyOhlc(bar: LiveCandleHistoryBar): OhlcBar {
  return {
    time: Math.floor(Date.parse(bar.time) / 1000),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
  }
}

function formingOhlc(candle: LiveCandle): OhlcBar {
  return {
    time: Math.floor(Date.parse(candle.time) / 1000),
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
  }
}

function dedupeBars(bars: OhlcBar[]): OhlcBar[] {
  const byTime = new Map<number, OhlcBar>()
  for (const bar of bars) {
    if (bar && Number.isFinite(bar.time) && bar.time > 0) byTime.set(bar.time, bar)
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time)
}

/** Cached rows are display context only and must already be fully elapsed. */
function closedCachedBars(
  candles: OhlcBar[],
  interval: LiveCandleInterval,
  now: number,
  formingTimes: Set<number>,
): OhlcBar[] {
  const intervalMs = LIVE_CANDLE_INTERVAL_SECONDS[interval] * 1000
  return dedupeBars(candles.filter((candle) =>
    candle && Number.isInteger(candle.time) && candle.time > 0 &&
    candle.time * 1000 % intervalMs === 0 &&
    !formingTimes.has(candle.time) &&
    candle.time * 1000 + intervalMs <= now &&
    [candle.open, candle.high, candle.low, candle.close].every((value) =>
      Number.isFinite(value) && value > 0,
    ) && candle.high >= Math.max(candle.open, candle.close, candle.low) &&
    candle.low <= Math.min(candle.open, candle.close, candle.high),
  ))
}

/** Retain cached context only when it is contiguous with the provider window. */
function contiguousCachedPrefix(
  cached: OhlcBar[],
  boundaryTime: number,
  intervalSeconds: number,
): OhlcBar[] {
  const prefix = cached.filter((candle) => candle.time < boundaryTime)
  if (!prefix.length) return []
  const intervalMs = intervalSeconds * 1000
  for (let index = 1; index < prefix.length; index++) {
    if ((prefix[index].time - prefix[index - 1].time) * 1000 !== intervalMs) return []
  }
  return (boundaryTime - prefix[prefix.length - 1].time) * 1000 === intervalMs ? prefix : []
}

/**
 * Merge validated provider history with cached display context without ever
 * treating a forming row as a closed cached candle. Provider rows win at their
 * timestamps; cached rows are used only before the provider window.
 */
export function resolveLiveChartHistory(
  cachedCandles: OhlcBar[],
  payload: LiveCandlePayload | null | undefined,
  interval: LiveCandleInterval,
  now = Date.now(),
): LiveChartHistorySelection {
  const formingTimes = new Set<number>()
  for (const bar of payload?.history ?? []) {
    const time = Math.floor(Date.parse(bar.time) / 1000)
    if (bar.status === "forming" && Number.isFinite(time)) formingTimes.add(time)
  }
  if (payload?.candle?.status === "forming") {
    const time = Math.floor(Date.parse(payload.candle.time) / 1000)
    if (Number.isFinite(time)) formingTimes.add(time)
  }
  const cached = closedCachedBars(cachedCandles, interval, now, formingTimes)
  if (payload == null) {
    return {
      candles: cached,
      forming: null,
      mode: "loading",
      error: "Loading live provider history",
      truncated: false,
      cachedPrefix: false,
    }
  }

  const history = selectLiveHistory(payload, interval, now)
  if (history.ok) {
    const providerClosed = history.closed.map(historyOhlc)
    const firstProviderTime = providerClosed.length
      ? providerClosed[0].time
      : history.forming
        ? formingOhlc(history.forming).time
        : Number.POSITIVE_INFINITY
    const prefix = Number.isFinite(firstProviderTime)
      ? contiguousCachedPrefix(cached, firstProviderTime, LIVE_CANDLE_INTERVAL_SECONDS[interval])
      : []
    return {
      candles: dedupeBars([...prefix, ...providerClosed]),
      forming: history.forming,
      mode: "provider",
      error: null,
      truncated: history.truncated,
      cachedPrefix: prefix.length > 0,
    }
  }

  // Compatibility with the original one-candle endpoint. A history-bearing
  // response that failed validation must never fall back to its candle.
  if (payload.history == null) {
    const legacy = selectChartLiveCandle(payload, interval, cached, now)
    const lastCached = cached[cached.length - 1]
    const formingTime = legacy.candle ? Date.parse(legacy.candle.time) / 1000 : 0
    const contiguous = !lastCached ||
      formingTime - lastCached.time === LIVE_CANDLE_INTERVAL_SECONDS[interval]
    if (legacy.candle && contiguous) {
      return {
        candles: cached,
        forming: legacy.candle,
        mode: "cached-live",
        error: null,
        truncated: false,
        cachedPrefix: false,
      }
    }
    if (legacy.candle && !contiguous) {
      return {
        candles: cached,
        forming: null,
        mode: "cached-stale",
        error: "Cached closed history is not contiguous with the live candle",
        truncated: false,
        cachedPrefix: false,
      }
    }
  }

  return {
    candles: cached,
    forming: null,
    mode: "cached-stale",
    error: history.error ?? payload.error ?? "Live provider history unavailable",
    truncated: false,
    cachedPrefix: false,
  }
}
