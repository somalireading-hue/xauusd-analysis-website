/**
 * Rules-based 10:00 Power of 3 (Accumulation -> Manipulation -> Distribution).
 *
 * This is a transparent price-action heuristic, not proof of institutional
 * ordering. Every entry is causal: bias uses completed opening candles, the
 * sweep/reclaim must close, and entry happens at the next available candle open
 * (never before the configured entry hour). No future high/low is used to create
 * a signal.
 */

import { wilderAtrSeries, type OhlcBar } from "./indicators"

export const PO3_TIMEZONES = ["UTC", "America/New_York", "Africa/Nairobi", "Europe/London"] as const

export type Po3Bias = "bullish" | "bearish" | "neutral" | "waiting"
export type Po3Status = "waiting" | "watching" | "ready" | "entered" | "distributing" | "invalidated" | "no-trade"

export interface PowerOf3Options {
  timeZone?: string
  /** Same-calendar-day session open, in the selected timezone. Default: 0. */
  sessionOpenHour?: number
  /** Entry filter, in the selected timezone. Must be after the open. Default: 10. */
  entryHour?: number
  /** Completed candles used for the opening-drive bias. Default: 3. */
  biasBars?: number
  /** Rolling candles used to identify a compressed range. Default: 4. */
  accumulationBars?: number
  /** Maximum accumulation range as a multiple of ATR(14). Default: 2.5. */
  maxAccumulationAtr?: number
  /** Required sweep beyond the range/open, in ATR. Default: 0.05. */
  sweepBufferAtr?: number
  /** Stop buffer beyond the manipulation extreme, in ATR. Default: 0.10. */
  stopBufferAtr?: number
  /** Unix milliseconds, or a Date. Primarily useful for deterministic tests. */
  asOf?: number | Date
}

export interface Po3Accumulation {
  startTime: number
  endTime: number
  high: number
  low: number
  range: number
  atrMultiple: number
  barCount: number
}

export interface Po3Manipulation {
  time: number
  /** Sweep extreme: low for bullish, high for bearish. */
  price: number
  high: number
  low: number
  close: number
  /** Range boundary that the close had to reclaim. */
  reclaimLevel: number
  atr: number
}

export interface Po3Trade {
  direction: "bullish" | "bearish"
  time: number
  price: number
  stop: number
  /** Opposite accumulation boundary, or null when price already passed it. */
  target: number | null
  risk: number
  rewardRisk: number | null
  /** Unix seconds when the reclaim candle closed and the setup became known. */
  signalTime: number
  entryType: "entry-window-open" | "next-candle-open"
}

export interface Po3Distribution {
  time: number
  price: number
  level: number
}

export interface PowerOf3Session {
  key: string
  openTime: number
  openPrice: number
  entryWindowTime: number | null
  bias: Po3Bias
  biasTime: number | null
  biasClose: number | null
  expectedPath: string
  accumulation: Po3Accumulation | null
  manipulation: Po3Manipulation | null
  trade: Po3Trade | null
  distribution: Po3Distribution | null
  status: Po3Status
  reason: string
}

export interface PowerOf3Result {
  sessions: PowerOf3Session[]
  tradeCount: number
  intervalMinutes: number
  settings: {
    timeZone: string
    sessionOpenHour: number
    entryHour: number
    biasBars: number
    accumulationBars: number
    maxAccumulationAtr: number
    sweepBufferAtr: number
    stopBufferAtr: number
  }
}

interface ZonedParts {
  key: string
  minutes: number
  hour: number
  minute: number
}

interface IndexedBar {
  bar: OhlcBar
  index: number
  parts: ZonedParts
}

const DEFAULTS = {
  timeZone: "UTC",
  sessionOpenHour: 0,
  entryHour: 10,
  biasBars: 3,
  accumulationBars: 4,
  maxAccumulationAtr: 2.5,
  sweepBufferAtr: 0.05,
  stopBufferAtr: 0.1,
} as const

function finite(value: number, fallback: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback
}

function integer(value: number | undefined, fallback: number, min: number, max: number): number {
  return Math.round(finite(value ?? fallback, fallback, min, max))
}

function normalizeBars(candles: OhlcBar[]): OhlcBar[] {
  const seen = new Set<number>()
  return candles
    .filter(
      (c) =>
        c &&
        Number.isFinite(c.time) &&
        c.time > 0 &&
        [c.open, c.high, c.low, c.close].every(Number.isFinite) &&
        c.high >= c.low &&
        c.high >= Math.max(c.open, c.close) &&
        c.low <= Math.min(c.open, c.close),
    )
    .sort((a, b) => a.time - b.time)
    .filter((c) => {
      if (seen.has(c.time)) return false
      seen.add(c.time)
      return true
    })
}

function inferIntervalMs(bars: OhlcBar[]): number {
  const differences = bars
    .slice(1)
    .map((bar, i) => (bar.time - bars[i].time) * 1000)
    .filter((diff) => diff > 0)
    .sort((a, b) => a - b)
  if (!differences.length) return 60 * 60 * 1000
  const middle = Math.floor(differences.length / 2)
  return differences.length % 2
    ? differences[middle]
    : Math.round((differences[middle - 1] + differences[middle]) / 2)
}

function makeZonedReader(timeZone: string) {
  // Throws for an invalid IANA zone; the page only supplies allow-listed zones.
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
  const cache = new Map<number, ZonedParts>()

  return (time: number): ZonedParts => {
    const cached = cache.get(time)
    if (cached) return cached
    const values: Record<string, number> = {}
    for (const part of formatter.formatToParts(new Date(time * 1000))) {
      if (part.type !== "literal") values[part.type] = Number(part.value)
    }
    const hour = values.hour === 24 ? 0 : values.hour
    const result: ZonedParts = {
      key: `${values.year}-${String(values.month).padStart(2, "0")}-${String(values.day).padStart(2, "0")}`,
      hour,
      minute: values.minute,
      minutes: hour * 60 + values.minute,
    }
    cache.set(time, result)
    return result
  }
}

function bodyOverlaps(a: OhlcBar, b: OhlcBar): boolean {
  const aLow = Math.min(a.open, a.close)
  const aHigh = Math.max(a.open, a.close)
  const bLow = Math.min(b.open, b.close)
  const bHigh = Math.max(b.open, b.close)
  return Math.max(aLow, bLow) <= Math.min(aHigh, bHigh)
}

function accumulationAt(
  entries: IndexedBar[],
  endPosition: number,
  count: number,
  atr: number,
  maxAtrMultiple: number,
): Po3Accumulation | null {
  const startPosition = endPosition - count
  if (startPosition < 0 || !Number.isFinite(atr) || atr <= 0) return null
  const window = entries.slice(startPosition, endPosition).map((entry) => entry.bar)
  if (window.length !== count) return null

  const high = Math.max(...window.map((bar) => bar.high))
  const low = Math.min(...window.map((bar) => bar.low))
  const range = high - low
  if (!(range > 0) || range > maxAtrMultiple * atr) return null

  // Sideways net travel and overlapping bodies distinguish a range proxy from
  // a simple low-volatility directional run.
  const netTravel = Math.abs(window[window.length - 1].close - window[0].open)
  if (netTravel > range * 0.65) return null
  let overlaps = 0
  for (let i = 1; i < window.length; i++) {
    if (bodyOverlaps(window[i - 1], window[i])) overlaps++
  }
  if (overlaps < Math.max(1, count - 2)) return null

  return {
    startTime: window[0].time,
    endTime: window[window.length - 1].time,
    high,
    low,
    range,
    atrMultiple: range / atr,
    barCount: count,
  }
}

export function analyzePowerOf3(candles: OhlcBar[], options: PowerOf3Options = {}): PowerOf3Result {
  const settings = {
    timeZone: options.timeZone ?? DEFAULTS.timeZone,
    sessionOpenHour: integer(options.sessionOpenHour, DEFAULTS.sessionOpenHour, 0, 23),
    entryHour: integer(options.entryHour, DEFAULTS.entryHour, 0, 23),
    biasBars: integer(options.biasBars, DEFAULTS.biasBars, 1, 8),
    accumulationBars: integer(options.accumulationBars, DEFAULTS.accumulationBars, 3, 10),
    maxAccumulationAtr: finite(options.maxAccumulationAtr ?? DEFAULTS.maxAccumulationAtr, DEFAULTS.maxAccumulationAtr, 0.5, 10),
    sweepBufferAtr: finite(options.sweepBufferAtr ?? DEFAULTS.sweepBufferAtr, DEFAULTS.sweepBufferAtr, 0, 1),
    stopBufferAtr: finite(options.stopBufferAtr ?? DEFAULTS.stopBufferAtr, DEFAULTS.stopBufferAtr, 0, 2),
  }
  if (settings.entryHour <= settings.sessionOpenHour) {
    throw new Error("Power of 3 entry hour must be after the same-day session open")
  }

  const bars = normalizeBars(candles)
  const intervalMs = inferIntervalMs(bars)
  const intervalSeconds = intervalMs / 1000
  const readZoned = makeZonedReader(settings.timeZone)
  const atrSeries = wilderAtrSeries(bars, 14)
  const asOfMs = options.asOf instanceof Date
    ? options.asOf.getTime()
    : options.asOf ?? Date.now()
  const completed = bars.map((bar) => bar.time * 1000 + intervalMs <= asOfMs)

  const groups = new Map<string, IndexedBar[]>()
  bars.forEach((bar, index) => {
    const parts = readZoned(bar.time)
    const group = groups.get(parts.key) ?? []
    group.push({ bar, index, parts })
    groups.set(parts.key, group)
  })

  const sessions: PowerOf3Session[] = []
  const groupKeys = [...groups.keys()]
  const latestKey = groupKeys[groupKeys.length - 1]
  const openMinutes = settings.sessionOpenHour * 60
  const entryMinutes = settings.entryHour * 60

  for (const key of groupKeys) {
    const group = groups.get(key)!
    const openPosition = group.findIndex((entry) => entry.parts.minutes === openMinutes)
    // A partial cache window must not invent a session open from its first bar.
    if (openPosition < 0) continue
    const entries = group.slice(openPosition)
    const openBar = entries[0].bar
    const entryWindow = entries.find((entry) => entry.parts.minutes === entryMinutes)
    const isPastSession = key !== latestKey

    const session: PowerOf3Session = {
      key,
      openTime: openBar.time,
      openPrice: openBar.open,
      entryWindowTime: entryWindow?.bar.time ?? null,
      bias: "waiting",
      biasTime: null,
      biasClose: null,
      expectedPath: "Open → ? → ?",
      accumulation: null,
      manipulation: null,
      trade: null,
      distribution: null,
      status: "waiting",
      reason: "Waiting for the session opening drive.",
    }

    if (entries.length < settings.biasBars || entries.slice(0, settings.biasBars).some((entry) => !completed[entry.index])) {
      session.reason = `Waiting for ${settings.biasBars} completed opening candles.`
      sessions.push(session)
      continue
    }

    const biasBar = entries[settings.biasBars - 1]
    session.biasTime = biasBar.bar.time
    session.biasClose = biasBar.bar.close
    session.bias = biasBar.bar.close > openBar.open ? "bullish" : biasBar.bar.close < openBar.open ? "bearish" : "neutral"
    if (session.bias === "neutral") {
      session.expectedPath = "Open → range (no directional bias)"
      session.status = "no-trade"
      session.reason = "The opening drive closed exactly at the session open; bias is unresolved."
      sessions.push(session)
      continue
    }

    const bullish = session.bias === "bullish"
    session.expectedPath = bullish ? "Open → Low → High" : "Open → High → Low"
    let latestAccumulation: Po3Accumulation | null = null
    let manipulation: Po3Manipulation | null = null
    let manipulationPosition = -1

    for (let i = settings.biasBars + settings.accumulationBars; i < entries.length; i++) {
      const candidate = entries[i]
      if (!completed[candidate.index]) continue
      const atr = atrSeries[candidate.index - 1] ?? atrSeries[candidate.index]
      // The end position is exclusive: only candles before the candidate can
      // define the range that the candidate is allowed to sweep.
      const preceding = accumulationAt(entries, i, settings.accumulationBars, atr, settings.maxAccumulationAtr)
      if (!preceding) continue
      latestAccumulation = preceding

      const bar = candidate.bar
      const sweepBuffer = settings.sweepBufferAtr * atr
      if (bullish) {
        const sweepReference = Math.min(preceding.low, openBar.open)
        if (bar.low < sweepReference - sweepBuffer && bar.close > preceding.low && bar.close > bar.open) {
          manipulation = {
            time: bar.time,
            price: bar.low,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            reclaimLevel: preceding.low,
            atr,
          }
          manipulationPosition = i
          session.accumulation = preceding
          break
        }
      } else {
        const sweepReference = Math.max(preceding.high, openBar.open)
        if (bar.high > sweepReference + sweepBuffer && bar.close < preceding.high && bar.close < bar.open) {
          manipulation = {
            time: bar.time,
            price: bar.high,
            high: bar.high,
            low: bar.low,
            close: bar.close,
            reclaimLevel: preceding.high,
            atr,
          }
          manipulationPosition = i
          session.accumulation = preceding
          break
        }
      }
    }

    session.manipulation = manipulation
    if (!manipulation || manipulationPosition < 0 || !session.accumulation) {
      session.accumulation = latestAccumulation
      session.status = isPastSession ? "no-trade" : "watching"
      session.reason = latestAccumulation
        ? `Accumulation found; waiting for a ${bullish ? "low" : "high"} sweep and reclaim.`
        : "Waiting for a compressed, overlapping accumulation range."
      if (isPastSession) session.reason = `No confirmed accumulation + manipulation entry in the available ${key} data.`
      sessions.push(session)
      continue
    }

    const accumulation = session.accumulation
    const stop = bullish
      ? manipulation.price - settings.stopBufferAtr * manipulation.atr
      : manipulation.price + settings.stopBufferAtr * manipulation.atr
    const signalTime = manipulation.time + intervalSeconds
    const eligibleTime = Math.max(signalTime, entryWindow?.bar.time ?? Number.POSITIVE_INFINITY)
    const entryPosition = entries.findIndex(
      (entry, index) =>
        index > manipulationPosition &&
        entry.bar.time >= eligibleTime &&
        entry.bar.time * 1000 <= asOfMs,
    )

    if (!entryWindow || entryPosition < 0) {
      session.status = isPastSession && !entryWindow ? "no-trade" : "ready"
      session.reason = !entryWindow
        ? `Setup confirmed, but the ${String(settings.entryHour).padStart(2, "0")}:00 candle is missing. Use 1H data.`
        : signalTime < entryWindow.bar.time
          ? `A + M confirmed; entry is scheduled for the ${String(settings.entryHour).padStart(2, "0")}:00 open.`
          : "A + M confirmed; waiting for the next candle open."
      sessions.push(session)
      continue
    }

    const entryBar = entries[entryPosition].bar
    let invalidated = bullish ? entryBar.open <= stop : entryBar.open >= stop
    for (let i = manipulationPosition + 1; i < entryPosition && !invalidated; i++) {
      const bar = entries[i].bar
      invalidated = bullish ? bar.low <= stop : bar.high >= stop
    }
    if (invalidated) {
      session.status = "invalidated"
      session.reason = "Price traded through the manipulation stop before entry; no trade marked."
      sessions.push(session)
      continue
    }

    const rawTarget = bullish ? accumulation.high : accumulation.low
    const target = bullish ? (rawTarget > entryBar.open ? rawTarget : null) : rawTarget < entryBar.open ? rawTarget : null
    const risk = Math.abs(entryBar.open - stop)
    session.trade = {
      direction: session.bias as "bullish" | "bearish",
      time: entryBar.time,
      price: entryBar.open,
      stop,
      target,
      risk,
      rewardRisk: target != null && risk > 0 ? Math.abs(target - entryBar.open) / risk : null,
      signalTime,
      entryType: entryWindow.bar.time === entryBar.time ? "entry-window-open" : "next-candle-open",
    }
    session.status = "entered"
    session.reason = `${bullish ? "LONG" : "SHORT"} at ${entryBar.time === entryWindow.bar.time ? `${String(settings.entryHour).padStart(2, "0")}:00 open` : "the next open"} after accumulation + manipulation.`

    // Distribution is a separate, closed-candle confirmation. It never changes
    // the already-triggered entry and therefore cannot introduce look-ahead.
    for (let i = entryPosition; i < entries.length; i++) {
      const entry = entries[i]
      if (!completed[entry.index]) continue
      const level = bullish ? accumulation.high : accumulation.low
      const confirmed = bullish ? entry.bar.close > level : entry.bar.close < level
      if (!confirmed) continue
      session.distribution = { time: entry.bar.time, price: entry.bar.close, level }
      session.status = "distributing"
      session.reason = `Distribution confirmed by a close beyond the accumulation ${bullish ? "high" : "low"}.`
      break
    }

    sessions.push(session)
  }

  return {
    sessions,
    tradeCount: sessions.filter((session) => session.trade).length,
    intervalMinutes: Math.max(1, Math.round(intervalMs / 60000)),
    settings,
  }
}

export function formatPo3Time(time: number | null | undefined, timeZone: string): string {
  if (!time) return "—"
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(time * 1000))
  } catch {
    return "—"
  }
}
