import type { OhlcBar } from "./indicators"
import {
  selectLiveHistory,
  type LiveCandleHistoryBar,
  type LiveCandlePayload,
} from "./liveCandleModel"
import { analyzePowerOf3, type PowerOf3Options, type PowerOf3Result } from "./powerOf3"

export interface LivePo3Analysis {
  result: PowerOf3Result | null
  error: string | null
  truncated: boolean
  asOf: number
  fetchedAt: string
  hasForming: boolean
}

function ohlc(bar: LiveCandleHistoryBar): OhlcBar {
  return {
    time: Math.floor(Date.parse(bar.time) / 1000),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
  }
}

function zonedDay(timeSeconds: number, timeZone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date(timeSeconds * 1000))
    const values: Record<string, string> = {}
    for (const part of parts) if (part.type !== "literal") values[part.type] = part.value
    return `${values.year}-${values.month}-${values.day}`
  } catch {
    return new Date(timeSeconds * 1000).toISOString().slice(0, 10)
  }
}

function unavailable(
  error: string,
  selection: ReturnType<typeof selectLiveHistory>,
): LivePo3Analysis {
  return {
    result: null,
    error,
    truncated: selection.truncated,
    asOf: selection.asOf,
    fetchedAt: selection.fetchedAt,
    hasForming: false,
  }
}

/**
 * Analyze only a fresh, validated 1H provider window. A forming row may remain
 * visible as pending engine output, but the PO3 engine requires it to be fully
 * elapsed before it can confirm an entry or any other official result.
 */
export function analyzeLivePowerOf3(
  payload: LiveCandlePayload | null | undefined,
  options: PowerOf3Options = {},
  now = Date.now(),
): LivePo3Analysis {
  const selection = selectLiveHistory(payload, "1h", now)
  if (!selection.ok) return unavailable(selection.error ?? "Live PO3 history unavailable", selection)

  const intervalSeconds = 3_600
  let bars = selection.bars
  let truncated = selection.truncated
  if (truncated) {
    // Never calculate across a provider gap. Keep only the latest contiguous
    // segment; a weekend gap therefore cannot silently become a trade setup.
    let tailStart = 0
    for (let index = 1; index < bars.length; index++) {
      const previous = Date.parse(bars[index - 1].time)
      const current = Date.parse(bars[index].time)
      if (current - previous !== intervalSeconds * 1000) tailStart = index
    }
    bars = bars.slice(tailStart)
  }

  const biasBars = options.biasBars ?? 3
  const closedCount = bars.filter((bar) => bar.closed).length
  if (closedCount < biasBars) {
    return unavailable(
      `Live PO3 history needs at least ${biasBars} contiguous closed candles; current PO3 is unavailable`,
      { ...selection, bars, closed: selection.closed.filter((bar) => bars.includes(bar)), truncated },
    )
  }

  try {
    const result = analyzePowerOf3(bars.map(ohlc), {
      ...options,
      // Use the provider response clock, never the old Supabase scan time.
      asOf: selection.asOf,
    })
    const latestBar = bars[bars.length - 1]
    const latestSession = result.sessions[result.sessions.length - 1]
    if (!latestBar || !latestSession ||
        latestSession.key !== zonedDay(Math.floor(Date.parse(latestBar.time) / 1000), result.settings.timeZone)) {
      return unavailable(
        "Live PO3 history does not contain the current session open; current PO3 is unavailable",
        { ...selection, bars, truncated },
      )
    }
    return {
      result,
      error: null,
      truncated,
      asOf: selection.asOf,
      fetchedAt: selection.fetchedAt,
      hasForming: selection.forming != null,
    }
  } catch (cause) {
    return unavailable(
      `Live PO3 analysis unavailable: ${cause instanceof Error ? cause.message : String(cause)}`,
      { ...selection, bars, truncated },
    )
  }
}
