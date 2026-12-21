/**
 * Rules-based 10:00 Power of 3 (Accumulation -> Manipulation -> Distribution).
 *
 * A/M/D are independent, causal phases. A closed wick break records M; reclaim
 * is tracked separately and gates only the next-open entry. Forming candles can
 * be shown as pending, but never confirm bias, A/M/D, or a stop/entry.
 */

import { wilderAtrSeries, type OhlcBar } from "./indicators"

export const PO3_TIMEZONES = ["UTC", "America/New_York", "Africa/Nairobi", "Europe/London"] as const
export const PO3_ATR_PERIOD = 14

export type Po3Bias = "bullish" | "bearish" | "neutral" | "waiting"
export type Po3Status = "waiting" | "watching" | "ready" | "entered" | "distributing" | "invalidated" | "no-trade" | "bias-conflict"
export type Po3PhaseStatus = "pending" | "active" | "confirmed" | "awaiting-reclaim" | "reclaimed" | "bias-conflict" | "no-trade"

export interface PowerOf3Options {
  timeZone?: string
  /** Same-calendar-day session open, in the selected timezone. Default: 0. */
  sessionOpenHour?: number
  /** Entry filter only, in the selected timezone. Default: 10. */
  entryHour?: number
  /** Completed candles used for the opening-drive bias. Default: 3. */
  biasBars?: number
  /** Rolling candles used to identify a compressed range. Default: 4. */
  accumulationBars?: number
  /** Maximum accumulation range as a multiple of ATR(14). Default: 2.5. */
  maxAccumulationAtr?: number
  /** Minimum accumulation width as a multiple of ATR(14). Default: 0.1. */
  minAccumulationAtr?: number
  /** Optional additional sweep buffer. Default: 0 (any wick break counts). */
  sweepBufferAtr?: number
  /** Stop buffer beyond the manipulation extreme, in ATR. Default: 0.10. */
  stopBufferAtr?: number
  /** Include weekend cache rows. Default: false for the weekday PO3 session map. */
  includeWeekends?: boolean
  /** Add detailed per-session JSON diagnostics. Default: false. */
  debug?: boolean
  /** Unix milliseconds, or a Date. Primarily useful for deterministic tests. */
  asOf?: number | Date
}

export interface Po3Phase {
  status: Po3PhaseStatus
  time: number | null
  price: number | null
  reason: string
}

export interface Po3Accumulation {
  startTime: number
  endTime: number
  startIndex: number
  endIndex: number
  high: number
  low: number
  range: number
  atr: number
  atrMultiple: number
  threshold: number
  minWidth: number
  missingCandles: number
  barCount: number
  status: "confirmed"
  reason: string
}

export interface Po3PendingReclaim {
  time: number
  price: number
  level: number
  closed: false
}

export interface Po3Manipulation {
  /** First closed candle that broke the expected range edge. */
  time: number
  /** Candle carrying the current sweep extreme (may extend before reclaim). */
  extremeTime: number
  /** Wick price on the first break candle; this never moves with later extremes. */
  sweepPrice: number
  /** Current sweep extreme: low for bullish, high for bearish; drives the stop. */
  price: number
  high: number
  low: number
  close: number
  /** Accumulation edge used for the sweep and reclaim. */
  reclaimLevel: number
  atr: number
  stop: number
  status: "pending" | "awaiting-reclaim" | "reclaimed"
  reason: string
  reclaimTime: number | null
  reclaimPrice: number | null
  pendingReclaim: Po3PendingReclaim | null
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
  status: "confirmed"
  reason: string
}

export interface Po3Conflict {
  time: number
  price: number
  level: number
  close: number
  side: "high" | "low"
  reclaimed: boolean
  reason: string
}

export interface Po3DebugCandle extends OhlcBar {
  index: number
  isoTime: string
  closed: boolean
  forming: boolean
}

export interface Po3DebugAccumulation {
  candidateIndex: number
  startIndex: number
  endIndex: number
  startTime: string
  endTime: string
  high: number
  low: number
  width: number
  atr: number
  atrPeriod: number
  threshold: number
  minWidth: number
  missingCandles: number
  pass: boolean
  failReasons: string[]
  evaluated: boolean
}

export interface Po3DebugBreak {
  candle: Po3DebugCandle
  side: "expected" | "counter-bias"
  rangeEdge: number
  reference: number
  buffer: number
  wick: number
  close: number
  closeBackThroughRange: boolean
  evaluated: boolean
  pending: boolean
}

export interface Po3SessionDebug {
  sessionDate: string
  timeZone: string
  utcBounds: { start: string; end: string }
  candles: Po3DebugCandle[]
  biasCandles: Po3DebugCandle[]
  biasResult: { bias: Po3Bias; time: string | null; close: number | null; open: number }
  atrPeriod: number
  expectedSweepSide: "high" | "low" | null
  accumulationWindows: Po3DebugAccumulation[]
  levelBreaks: Po3DebugBreak[]
  sweepExtreme: number | null
  reclaimCandle: { time: string; price: number; level: number; closed: boolean } | null
  manipulationRecorded: boolean
  reason: string
}

export interface PowerOf3Session {
  key: string
  openTime: number
  openPrice: number
  entryWindowTime: number | null
  candleCount: number
  closedCandleCount: number
  formingCandleCount: number
  bias: Po3Bias
  biasTime: number | null
  biasClose: number | null
  expectedPath: string
  accumulation: Po3Accumulation | null
  manipulation: Po3Manipulation | null
  pendingManipulation: Po3Manipulation | null
  conflicts: Po3Conflict[]
  trade: Po3Trade | null
  distribution: Po3Distribution | null
  phases: { A: Po3Phase; M: Po3Phase; D: Po3Phase }
  status: Po3Status
  reason: string
  debug?: Po3SessionDebug
}

export interface PowerOf3Result {
  /** Eligible chart bars: no future timestamps and no weekend sessions by default. */
  candles: OhlcBar[]
  asOf: number
  sessions: PowerOf3Session[]
  tradeCount: number
  intervalMinutes: number
  debug: boolean
  settings: {
    timeZone: string
    sessionOpenHour: number
    entryHour: number
    biasBars: number
    accumulationBars: number
    maxAccumulationAtr: number
    minAccumulationAtr: number
    sweepBufferAtr: number
    stopBufferAtr: number
    includeWeekends: boolean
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

interface AccumulationEvaluation {
  value: Po3Accumulation | null
  candidateIndex: number
  startIndex: number
  endIndex: number
  startTime: number
  endTime: number
  high: number
  low: number
  width: number
  atr: number
  threshold: number
  minWidth: number
  missingCandles: number
  failReasons: string[]
}

const DEFAULTS = {
  timeZone: "UTC",
  sessionOpenHour: 0,
  entryHour: 10,
  biasBars: 3,
  accumulationBars: 4,
  maxAccumulationAtr: 2.5,
  minAccumulationAtr: 0.1,
  sweepBufferAtr: 0,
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

function nextKey(key: string): string {
  return new Date(Date.parse(`${key}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10)
}

function weekendKey(key: string): boolean {
  const day = new Date(`${key}T00:00:00Z`).getUTCDay()
  return day === 0 || day === 6
}

/** Convert a local calendar boundary to UTC without assuming a fixed offset. */
function zonedBoundary(key: string, hour: number, timeZone: string): number {
  const hh = String(hour).padStart(2, "0")
  const desired = Date.parse(`${key}T${hh}:00:00Z`)
  if (timeZone === "UTC") return desired
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
  let guess = desired
  for (let i = 0; i < 5; i++) {
    const values: Record<string, number> = {}
    for (const part of formatter.formatToParts(new Date(guess))) {
      if (part.type !== "literal") values[part.type] = Number(part.value)
    }
    const represented = Date.parse(
      `${values.year}-${String(values.month).padStart(2, "0")}-${String(values.day).padStart(2, "0")}T${String(values.hour === 24 ? 0 : values.hour).padStart(2, "0")}:${String(values.minute).padStart(2, "0")}:00Z`,
    )
    const correction = desired - represented
    guess += correction
    if (correction === 0) break
  }
  return guess
}

function bodyOverlaps(a: OhlcBar, b: OhlcBar): boolean {
  const aLow = Math.min(a.open, a.close)
  const aHigh = Math.max(a.open, a.close)
  const bLow = Math.min(b.open, b.close)
  const bHigh = Math.max(b.open, b.close)
  return Math.max(aLow, bLow) <= Math.min(aHigh, bHigh)
}

function evaluateAccumulation(
  entries: IndexedBar[],
  endPosition: number,
  count: number,
  atr: number,
  maxAtrMultiple: number,
  minAtrMultiple: number,
  intervalSeconds: number,
  completed: boolean[],
): AccumulationEvaluation {
  const startPosition = endPosition - count
  const candidate = entries[endPosition]
  const window = startPosition >= 0 ? entries.slice(startPosition, endPosition) : []
  const high = window.length ? Math.max(...window.map((entry) => entry.bar.high)) : Number.NaN
  const low = window.length ? Math.min(...window.map((entry) => entry.bar.low)) : Number.NaN
  const width = high - low
  const threshold = maxAtrMultiple * atr
  const minWidth = minAtrMultiple * atr
  const failReasons: string[] = []
  let missingCandles = 0

  if (startPosition < 0 || window.length !== count || !candidate) {
    failReasons.push(`incomplete ${count}-bar window`)
  }
  if (!Number.isFinite(atr) || atr <= 0) failReasons.push("ATR(14) is unavailable")
  if (window.length === count) {
    if (!(width >= minWidth)) failReasons.push(`width ${width.toFixed(5)} is below minimum ${minWidth.toFixed(5)} (${minAtrMultiple}×ATR rule)`)
    if (width > threshold) failReasons.push(`width ${width.toFixed(5)} exceeds maximum ${threshold.toFixed(5)}`)
    const netTravel = Math.abs(window[window.length - 1].bar.close - window[0].bar.open)
    if (netTravel > width * 0.65) failReasons.push(`net travel ${netTravel.toFixed(5)} exceeds 65% of width`)
    let overlaps = 0
    for (let i = 1; i < window.length; i++) {
      if (bodyOverlaps(window[i - 1].bar, window[i].bar)) overlaps++
    }
    if (overlaps < Math.max(1, count - 2)) failReasons.push(`only ${overlaps} overlapping body pairs`)
    if (window.some((entry) => !completed[entry.index])) failReasons.push("accumulation contains a forming candle")
  }
  if (candidate && startPosition >= 0) {
    for (let i = startPosition + 1; i <= endPosition; i++) {
      const previous = entries[i - 1]?.bar
      const current = entries[i]?.bar
      if (!previous || !current) continue
      const gap = current.time - previous.time
      if (gap !== intervalSeconds) missingCandles += Math.max(1, Math.round(gap / intervalSeconds) - 1)
    }
    if (missingCandles > 0) failReasons.push(`${missingCandles} missing candle(s) in window/candidate sequence`)
  }

  const base = {
    candidateIndex: candidate?.index ?? -1,
    startIndex: window[0]?.index ?? -1,
    endIndex: window[window.length - 1]?.index ?? -1,
    startTime: window[0]?.bar.time ?? 0,
    endTime: window[window.length - 1]?.bar.time ?? 0,
    high,
    low,
    width,
    atr,
    threshold,
    minWidth,
    missingCandles,
    failReasons,
  }
  if (failReasons.length) return { value: null, ...base }

  const reason = `${count} closed overlapping bars; width ${width.toFixed(5)} is within ${minWidth.toFixed(5)}–${threshold.toFixed(5)} (ATR ${atr.toFixed(5)}).`
  return {
    ...base,
    failReasons,
    value: {
      startTime: base.startTime,
      endTime: base.endTime,
      startIndex: base.startIndex,
      endIndex: base.endIndex,
      high,
      low,
      range: width,
      atr,
      atrMultiple: width / atr,
      threshold,
      minWidth,
      missingCandles,
      barCount: count,
      status: "confirmed",
      reason,
    },
  }
}

const iso = (time: number | null): string | null => time == null ? null : new Date(time * 1000).toISOString()

export function analyzePowerOf3(candles: OhlcBar[], options: PowerOf3Options = {}): PowerOf3Result {
  const settings = {
    timeZone: options.timeZone ?? DEFAULTS.timeZone,
    sessionOpenHour: integer(options.sessionOpenHour, DEFAULTS.sessionOpenHour, 0, 23),
    entryHour: integer(options.entryHour, DEFAULTS.entryHour, 0, 23),
    biasBars: integer(options.biasBars, DEFAULTS.biasBars, 1, 8),
    accumulationBars: integer(options.accumulationBars, DEFAULTS.accumulationBars, 3, 10),
    maxAccumulationAtr: finite(options.maxAccumulationAtr ?? DEFAULTS.maxAccumulationAtr, DEFAULTS.maxAccumulationAtr, 0.5, 10),
    minAccumulationAtr: finite(options.minAccumulationAtr ?? DEFAULTS.minAccumulationAtr, DEFAULTS.minAccumulationAtr, 0, 2),
    sweepBufferAtr: finite(options.sweepBufferAtr ?? DEFAULTS.sweepBufferAtr, DEFAULTS.sweepBufferAtr, 0, 1),
    stopBufferAtr: finite(options.stopBufferAtr ?? DEFAULTS.stopBufferAtr, DEFAULTS.stopBufferAtr, 0, 2),
    includeWeekends: options.includeWeekends ?? false,
  }
  if (settings.entryHour <= settings.sessionOpenHour) {
    throw new Error("Power of 3 entry hour must be after the same-day session open")
  }
  if (settings.minAccumulationAtr > settings.maxAccumulationAtr) {
    throw new Error("Power of 3 minimum accumulation ATR cannot exceed its maximum")
  }

  const debugEnabled = options.debug ?? false
  const bars = normalizeBars(candles)
  const intervalMs = inferIntervalMs(bars)
  const intervalSeconds = intervalMs / 1000
  const readZoned = makeZonedReader(settings.timeZone)
  const atrSeries = wilderAtrSeries(bars, PO3_ATR_PERIOD)
  const asOfMs = options.asOf instanceof Date ? options.asOf.getTime() : options.asOf ?? Date.now()
  const completed = bars.map((bar) => bar.time * 1000 + intervalMs <= asOfMs)
  const eligible = bars
    .map((bar, index) => ({ bar, index, parts: readZoned(bar.time) }))
    .filter((entry) => entry.bar.time * 1000 <= asOfMs && (settings.includeWeekends || !weekendKey(entry.parts.key)))

  const groups = new Map<string, IndexedBar[]>()
  for (const entry of eligible) {
    const group = groups.get(entry.parts.key) ?? []
    group.push(entry)
    groups.set(entry.parts.key, group)
  }

  const openMinutes = settings.sessionOpenHour * 60
  const entryMinutes = settings.entryHour * 60
  const groupKeys = [...groups.keys()].filter((key) => groups.get(key)!.some((entry) => entry.parts.minutes === openMinutes))
  const sessions: PowerOf3Session[] = []

  for (const key of groupKeys) {
    const group = groups.get(key)!
    const openPosition = group.findIndex((entry) => entry.parts.minutes === openMinutes)
    const entries = group.slice(openPosition)
    const openBar = entries[0].bar
    const entryWindow = entries.find((entry) => entry.parts.minutes === entryMinutes)
    const scheduledEntryTime = zonedBoundary(key, settings.entryHour, settings.timeZone) / 1000
    const sessionEndMs = zonedBoundary(nextKey(key), settings.sessionOpenHour, settings.timeZone)
    const isPastSession = sessionEndMs <= asOfMs
    const closedCandleCount = entries.filter((entry) => completed[entry.index]).length
    const formingCandleCount = entries.length - closedCandleCount
    const phase = (status: Po3PhaseStatus, reason: string, time: number | null = null, price: number | null = null): Po3Phase => ({ status, time, price, reason })
    const session: PowerOf3Session = {
      key,
      openTime: openBar.time,
      openPrice: openBar.open,
      entryWindowTime: entryWindow?.bar.time ?? null,
      candleCount: entries.length,
      closedCandleCount,
      formingCandleCount,
      bias: "waiting",
      biasTime: null,
      biasClose: null,
      expectedPath: "Open → ? → ?",
      accumulation: null,
      manipulation: null,
      pendingManipulation: null,
      conflicts: [],
      trade: null,
      distribution: null,
      phases: {
        A: phase("pending", `A waits for ${settings.biasBars} closed opening-drive candles.`),
        M: phase("pending", "M is not evaluated until bias and accumulation are confirmed."),
        D: phase("pending", "D is not evaluated until manipulation is confirmed."),
      },
      status: "waiting",
      reason: `Waiting for ${settings.biasBars} closed opening candles; this session has ${closedCandleCount}.`,
    }

    const debugCandle = (entry: IndexedBar): Po3DebugCandle => ({
      ...entry.bar,
      index: entry.index,
      isoTime: new Date(entry.bar.time * 1000).toISOString(),
      closed: completed[entry.index],
      forming: !completed[entry.index],
    })
    if (debugEnabled) {
      const start = zonedBoundary(key, settings.sessionOpenHour, settings.timeZone)
      const end = zonedBoundary(nextKey(key), settings.sessionOpenHour, settings.timeZone)
      session.debug = {
        sessionDate: key,
        timeZone: settings.timeZone,
        utcBounds: { start: new Date(start).toISOString(), end: new Date(end).toISOString() },
        candles: entries.map(debugCandle),
        biasCandles: entries.slice(0, settings.biasBars).map(debugCandle),
        biasResult: { bias: "waiting", time: null, close: null, open: openBar.open },
        atrPeriod: PO3_ATR_PERIOD,
        expectedSweepSide: null,
        accumulationWindows: [],
        levelBreaks: [],
        sweepExtreme: null,
        reclaimCandle: null,
        manipulationRecorded: false,
        reason: session.reason,
      }
    }

    const finish = () => {
      if (session.debug) {
        session.debug.biasResult = { bias: session.bias, time: iso(session.biasTime), close: session.biasClose, open: openBar.open }
        session.debug.expectedSweepSide = session.bias === "bullish" ? "low" : session.bias === "bearish" ? "high" : null
        session.debug.sweepExtreme = session.manipulation?.price ?? session.pendingManipulation?.price ?? null
        const reclaimTime = session.manipulation?.reclaimTime ?? session.manipulation?.pendingReclaim?.time ?? null
        const reclaimPrice = session.manipulation?.reclaimPrice ?? session.manipulation?.pendingReclaim?.price ?? null
        const reclaimLevel = session.manipulation?.reclaimLevel ?? session.manipulation?.pendingReclaim?.level ?? null
        session.debug.reclaimCandle = reclaimTime != null && reclaimPrice != null && reclaimLevel != null
          ? { time: new Date(reclaimTime * 1000).toISOString(), price: reclaimPrice, level: reclaimLevel, closed: session.manipulation?.reclaimTime != null }
          : null
        session.debug.manipulationRecorded = Boolean(session.manipulation)
        session.debug.reason = session.reason
      }
      sessions.push(session)
    }

    if (entries.length < settings.biasBars || entries.slice(0, settings.biasBars).some((entry) => !completed[entry.index])) {
      session.reason = `Bias needs ${settings.biasBars} closed opening candles; ${Math.min(entries.length, settings.biasBars)} are present and ${entries.slice(0, settings.biasBars).filter((entry) => completed[entry.index]).length} are closed.`
      session.phases.A = phase("pending", session.reason)
      finish()
      continue
    }

    const biasBar = entries[settings.biasBars - 1]
    session.biasTime = biasBar.bar.time
    session.biasClose = biasBar.bar.close
    session.bias = biasBar.bar.close > openBar.open ? "bullish" : biasBar.bar.close < openBar.open ? "bearish" : "neutral"
    if (session.bias === "neutral") {
      session.expectedPath = "Open → range (no directional bias)"
      session.status = "no-trade"
      session.reason = `Bias is unresolved: candle ${settings.biasBars} closed at ${biasBar.bar.close}, exactly the session open ${openBar.open}.`
      session.phases.A = phase("no-trade", session.reason)
      finish()
      continue
    }

    const bullish = session.bias === "bullish"
    const expectedSide = bullish ? "low" : "high"
    session.expectedPath = bullish ? "Open → Low → High" : "Open → High → Low"
    session.phases.A = phase("active", `Searching for ${settings.accumulationBars} closed overlapping bars with width ${settings.minAccumulationAtr}–${settings.maxAccumulationAtr}×ATR(14).`)

    let latestAccumulation: Po3Accumulation | null = null
    let latestEvaluation: AccumulationEvaluation | null = null
    let manipulation: Po3Manipulation | null = null
    let manipulationPosition = -1
    let reclaimPosition = -1
    let pendingManipulation: Po3Manipulation | null = null

    const accumulationReason = (accumulation: Po3Accumulation, locked = false) =>
      `A confirmed ${iso(accumulation.startTime)}–${iso(accumulation.endTime)} at ${accumulation.low.toFixed(5)}–${accumulation.high.toFixed(5)}; width ${accumulation.range.toFixed(5)}, ATR(14) ${accumulation.atr.toFixed(5)}, limits ${accumulation.minWidth.toFixed(5)}–${accumulation.threshold.toFixed(5)}${locked ? "; locked for this M" : ""}.`

    const makeManipulation = (entry: IndexedBar, accumulation: Po3Accumulation, pending: boolean): Po3Manipulation => {
      const bar = entry.bar
      const price = bullish ? bar.low : bar.high
      const reclaimed = bullish ? bar.close > accumulation.low : bar.close < accumulation.high
      const stop = bullish ? price - settings.stopBufferAtr * accumulation.atr : price + settings.stopBufferAtr * accumulation.atr
      const status = pending ? "pending" : reclaimed ? "reclaimed" : "awaiting-reclaim"
      const reason = pending
        ? `Forming ${expectedSide} wick at ${price.toFixed(5)} broke ${accumulation.low.toFixed(5)}–${accumulation.high.toFixed(5)}; M is pending the candle close.`
        : reclaimed
          ? `${expectedSide === "high" ? "High" : "Low"} swept at ${price.toFixed(5)} and the same closed candle reclaimed ${ (bullish ? accumulation.low : accumulation.high).toFixed(5)}.`
          : `${expectedSide === "high" ? "High" : "Low"} swept at ${price.toFixed(5)}; awaiting a closed candle back ${bullish ? "above" : "below"} ${(bullish ? accumulation.low : accumulation.high).toFixed(5)}.`
      return {
        time: bar.time,
        extremeTime: bar.time,
        sweepPrice: price,
        price,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        reclaimLevel: bullish ? accumulation.low : accumulation.high,
        atr: accumulation.atr,
        stop,
        status,
        reason,
        reclaimTime: !pending && reclaimed ? bar.time : null,
        reclaimPrice: !pending && reclaimed ? bar.close : null,
        pendingReclaim: pending && reclaimed ? { time: bar.time, price: bar.close, level: bullish ? accumulation.low : accumulation.high, closed: false } : null,
      }
    }

    const recordBreaks = (entry: IndexedBar, accumulation: Po3Accumulation, evaluated: boolean) => {
      const bar = entry.bar
      const buffer = settings.sweepBufferAtr * accumulation.atr
      const expectedLevel = bullish ? accumulation.low : accumulation.high
      const counterLevel = bullish ? accumulation.high : accumulation.low
      const expectedReference = bullish ? expectedLevel - buffer : expectedLevel + buffer
      const expectedWick = bullish ? bar.low : bar.high
      const counterWick = bullish ? bar.high : bar.low
      const expectedBroken = bullish ? expectedWick < expectedReference : expectedWick > expectedReference
      const counterBroken = bullish ? counterWick > counterLevel : counterWick < counterLevel
      const record = (side: "expected" | "counter-bias") => {
        if (!session.debug) return
        const expected = side === "expected"
        const level = expected ? expectedLevel : counterLevel
        const wick = expected ? expectedWick : counterWick
        session.debug!.levelBreaks.push({
          candle: debugCandle(entry),
          side,
          rangeEdge: level,
          reference: expected ? expectedReference : level,
          buffer: expected ? buffer : 0,
          wick,
          close: bar.close,
          closeBackThroughRange: expected
            ? bullish ? bar.close > level : bar.close < level
            : bullish ? bar.close < level : bar.close > level,
          evaluated,
          pending: !evaluated,
        })
      }
      if (expectedBroken) record("expected")
      if (counterBroken) record("counter-bias")
      return { expectedBroken, counterBroken, expectedLevel, counterLevel, expectedWick, counterWick }
    }

    const logConflict = (entry: IndexedBar, level: number, price: number) => {
      const side = bullish ? "high" : "low"
      const reclaimed = bullish ? entry.bar.close < level : entry.bar.close > level
      session.conflicts.push({
        time: entry.bar.time,
        price,
        level,
        close: entry.bar.close,
        side,
        reclaimed,
        reason: `Bias conflict at ${iso(entry.bar.time)}: ${session.bias} bias expected a ${expectedSide} sweep, but the ${side} wick ${price.toFixed(5)} broke ${level.toFixed(5)}${reclaimed ? " and reclaimed" : ""}. No counter-bias entry is allowed.`,
      })
    }

    const firstCandidate = settings.biasBars + settings.accumulationBars
    for (let i = firstCandidate; i < entries.length; i++) {
      const candidate = entries[i]
      const atr = atrSeries[candidate.index - 1] ?? atrSeries[candidate.index]
      const evaluation = evaluateAccumulation(entries, i, settings.accumulationBars, atr, settings.maxAccumulationAtr, settings.minAccumulationAtr, intervalSeconds, completed)
      latestEvaluation = evaluation
      if (session.debug) {
        session.debug.accumulationWindows.push({
          candidateIndex: evaluation.candidateIndex,
          startIndex: evaluation.startIndex,
          endIndex: evaluation.endIndex,
          startTime: iso(evaluation.startTime) ?? "",
          endTime: iso(evaluation.endTime) ?? "",
          high: evaluation.high,
          low: evaluation.low,
          width: evaluation.width,
          atr: evaluation.atr,
          atrPeriod: PO3_ATR_PERIOD,
          threshold: evaluation.threshold,
          minWidth: evaluation.minWidth,
          missingCandles: evaluation.missingCandles,
          pass: Boolean(evaluation.value),
          failReasons: evaluation.failReasons,
          evaluated: completed[candidate.index],
        })
      }
      const accumulation = evaluation.value
      if (!accumulation) continue
      const closed = completed[candidate.index]
      const breaks = recordBreaks(candidate, accumulation, closed)
      latestAccumulation = accumulation
      session.accumulation = accumulation
      session.phases.A = phase("confirmed", accumulationReason(accumulation), accumulation.endTime, accumulation.high)

      if (!closed) {
        if (breaks.expectedBroken) {
          pendingManipulation = makeManipulation(candidate, accumulation, true)
          session.pendingManipulation = pendingManipulation
          session.phases.M = phase("pending", pendingManipulation.reason, pendingManipulation.time, pendingManipulation.sweepPrice)
        }
        continue
      }

      if (breaks.counterBroken) logConflict(candidate, breaks.counterLevel, breaks.counterWick)

      if (breaks.expectedBroken) {
        manipulation = makeManipulation(candidate, accumulation, false)
        manipulationPosition = i
        if (manipulation.reclaimTime != null) reclaimPosition = i
        pendingManipulation = null
        session.pendingManipulation = null
        session.accumulation = accumulation
        session.phases.A = phase("confirmed", accumulationReason(accumulation, true), accumulation.endTime, accumulation.high)
        break
      }
    }

    session.pendingManipulation = pendingManipulation
    if (!manipulation || manipulationPosition < 0 || !session.accumulation) {
      session.manipulation = null
      session.accumulation = latestAccumulation
      if (pendingManipulation) {
        session.status = "watching"
        session.reason = pendingManipulation.reason
        session.phases.M = phase("pending", pendingManipulation.reason, pendingManipulation.time, pendingManipulation.sweepPrice)
      } else if (session.conflicts.length) {
        const conflict = session.conflicts[session.conflicts.length - 1]
        session.status = "bias-conflict"
        session.reason = `${conflict.reason} Expected-bias M was not confirmed; no entry was marked.`
        session.phases.M = phase("bias-conflict", session.reason, conflict.time, conflict.price)
      } else if (latestAccumulation) {
        const level = bullish ? latestAccumulation.low : latestAccumulation.high
        session.status = isPastSession ? "no-trade" : "watching"
        session.reason = `M not set: no closed ${expectedSide} wick broke the latest candidate edge ${level.toFixed(5)}. Last confirmed A was ${latestAccumulation.low.toFixed(5)}–${latestAccumulation.high.toFixed(5)} (${iso(latestAccumulation.startTime)}–${iso(latestAccumulation.endTime)}).`
        session.phases.M = phase(isPastSession ? "no-trade" : "active", session.reason)
      } else {
        const failure = latestEvaluation?.failReasons.length
          ? latestEvaluation.failReasons.join("; ")
          : `only ${closedCandleCount} closed candles; at least ${settings.biasBars + settings.accumulationBars} are needed before a sweep candidate.`
        session.status = isPastSession ? "no-trade" : "watching"
        session.reason = `A not confirmed, so M/entry were not evaluated: ${failure}.`
        session.phases.A = phase(isPastSession ? "no-trade" : "active", session.reason, latestEvaluation?.endTime ?? null, Number.isFinite(latestEvaluation?.high) ? latestEvaluation!.high : null)
        session.phases.M = phase("pending", `M not set because A failed: ${failure}`)
      }
      session.phases.D = phase("pending", "D not recorded because expected-bias M was not confirmed.")
      finish()
      continue
    }

    const accumulation = session.accumulation
    session.manipulation = manipulation

    // Extend the extreme and/or confirm reclaim using only later closed candles.
    for (let i = manipulationPosition + 1; i < entries.length && manipulation.status === "awaiting-reclaim"; i++) {
      const entry = entries[i]
      const closed = completed[entry.index]
      const breaks = recordBreaks(entry, accumulation, closed)
      if (!closed) {
        if (breaks.expectedBroken) {
          session.pendingManipulation = makeManipulation(entry, accumulation, true)
        }
        const bar = entry.bar
        const formingReclaim = bullish ? bar.close > manipulation.reclaimLevel : bar.close < manipulation.reclaimLevel
        if (formingReclaim) {
          manipulation.pendingReclaim = { time: bar.time, price: bar.close, level: manipulation.reclaimLevel, closed: false }
        }
        continue
      }

      // A later close resolves any forming sweep/reclaim display. Confirmed M
      // and its original timestamp/price remain untouched.
      session.pendingManipulation = null
      manipulation.pendingReclaim = null
      if (breaks.counterBroken) logConflict(entry, breaks.counterLevel, breaks.counterWick)
      const bar = entry.bar
      if (breaks.expectedBroken) {
        const extendsExtreme = bullish ? bar.low < manipulation.price : bar.high > manipulation.price
        if (extendsExtreme) {
          manipulation.price = bullish ? bar.low : bar.high
          manipulation.extremeTime = bar.time
          manipulation.high = Math.max(manipulation.high, bar.high)
          manipulation.low = Math.min(manipulation.low, bar.low)
          manipulation.close = bar.close
          manipulation.stop = bullish
            ? manipulation.price - settings.stopBufferAtr * manipulation.atr
            : manipulation.price + settings.stopBufferAtr * manipulation.atr
        }
      }
      const reclaimed = bullish ? bar.close > manipulation.reclaimLevel : bar.close < manipulation.reclaimLevel
      if (reclaimed) {
        manipulation.status = "reclaimed"
        manipulation.reclaimTime = bar.time
        manipulation.reclaimPrice = bar.close
        manipulation.pendingReclaim = null
        manipulation.reason = `M recorded at ${manipulation.sweepPrice.toFixed(5)} (${iso(manipulation.time)}); sweep extreme ${manipulation.price.toFixed(5)} (${iso(manipulation.extremeTime)}); closed back ${bullish ? "above" : "below"} ${manipulation.reclaimLevel.toFixed(5)} at ${iso(bar.time)} (${bar.close.toFixed(5)}). Entry is evaluated only after this close.`
        reclaimPosition = i
      }
    }

    if (manipulation.status === "awaiting-reclaim") {
      const pending = manipulation.pendingReclaim
      manipulation.reason = `M recorded at ${manipulation.sweepPrice.toFixed(5)} (${iso(manipulation.time)}); sweep extreme ${manipulation.price.toFixed(5)} (${iso(manipulation.extremeTime)}), awaiting close back ${bullish ? "above" : "below"} ${manipulation.reclaimLevel.toFixed(5)}${pending ? `; forming candle is at ${pending.price.toFixed(5)} but reclaim is pending its close` : ""}.`
      session.status = isPastSession ? "no-trade" : "watching"
      session.reason = `${isPastSession ? "No entry: the session ended without reclaim. " : "A confirmed; "}${manipulation.reason}`
      session.phases.M = phase("awaiting-reclaim", session.reason, manipulation.time, manipulation.sweepPrice)
    } else {
      session.phases.M = phase("reclaimed", manipulation.reason, manipulation.time, manipulation.sweepPrice)
      session.status = "ready"
      session.reason = manipulation.reason
    }

    // The 10:00 rule gates entry only. M and reclaim above are already recorded.
    if (manipulation.status === "reclaimed" && reclaimPosition >= 0) {
      const signalTime = manipulation.reclaimTime! + intervalSeconds
      const eligibleTime = Math.max(signalTime, scheduledEntryTime)
      // Never skip a missing 10:00/next candle and enter at a later open.
      const entryPosition = entries.findIndex(
        (entry, index) => index > reclaimPosition && entry.bar.time === eligibleTime &&
          entry.bar.time * 1000 <= asOfMs && completed[entry.index],
      )
      if (entryPosition < 0) {
        const entryCandidate = entries.find(
          (entry, index) => index > reclaimPosition && entry.bar.time === eligibleTime && entry.bar.time * 1000 <= asOfMs,
        )
        const awaitingClose = entryCandidate != null && !completed[entryCandidate.index]
        const awaitingOpen = eligibleTime * 1000 > asOfMs
        session.status = (awaitingOpen || awaitingClose) && !isPastSession ? "ready" : "no-trade"
        session.reason = awaitingClose
          ? `${manipulation.reason} Entry is pending: the required entry candle at ${iso(eligibleTime)} is still forming and cannot confirm an entry, stop, or target.`
          : awaitingOpen
            ? signalTime < scheduledEntryTime
              ? `${manipulation.reason} Entry is scheduled for the ${String(settings.entryHour).padStart(2, "0")}:00 open; M was not delayed by the entry window.`
              : `${manipulation.reason} Entry awaits the next candle open at ${iso(eligibleTime)}.`
            : !entryWindow && signalTime <= scheduledEntryTime
              ? `${manipulation.reason} No entry: the ${String(settings.entryHour).padStart(2, "0")}:00 candle is missing from the 1H data.`
              : `${manipulation.reason} No entry: the required next-open candle at ${iso(eligibleTime)} is missing or not fully elapsed.`
      } else {
        const entryBar = entries[entryPosition].bar
        const stop = manipulation.stop
        let invalidated = bullish ? entryBar.open <= stop : entryBar.open >= stop
        for (let i = reclaimPosition + 1; i < entryPosition && !invalidated; i++) {
          const entry = entries[i]
          if (!completed[entry.index]) continue
          invalidated = bullish ? entry.bar.low <= stop : entry.bar.high >= stop
        }
        if (invalidated) {
          session.status = "invalidated"
          session.reason = `${manipulation.reason} No entry: price traded through the sweep stop ${stop.toFixed(5)} before the next eligible open.`
        } else {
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
            entryType: scheduledEntryTime === entryBar.time && signalTime <= scheduledEntryTime ? "entry-window-open" : "next-candle-open",
          }
          session.status = "entered"
          session.reason = `${manipulation.reason} ${bullish ? "LONG" : "SHORT"} marked at ${entryBar.open.toFixed(5)} (${iso(entryBar.time)}), stop ${stop.toFixed(5)}.`
        }
      }
    }

    // D has its own timestamp/price/status and never rewrites M or the entry.
    const distributionLevel = bullish ? accumulation.high : accumulation.low
    for (let i = manipulationPosition; i < entries.length; i++) {
      const entry = entries[i]
      if (!completed[entry.index]) continue
      const confirmed = bullish ? entry.bar.close > distributionLevel : entry.bar.close < distributionLevel
      if (!confirmed) continue
      const reason = `D confirmed at ${iso(entry.bar.time)}: closed ${entry.bar.close.toFixed(5)} beyond accumulation ${bullish ? "high" : "low"} ${distributionLevel.toFixed(5)}.`
      session.distribution = { time: entry.bar.time, price: entry.bar.close, level: distributionLevel, status: "confirmed", reason }
      session.phases.D = phase("confirmed", reason, entry.bar.time, entry.bar.close)
      break
    }
    if (!session.distribution) {
      const reason = isPastSession
        ? `D not confirmed: the session ended without a closed candle beyond accumulation ${bullish ? "high" : "low"} ${distributionLevel.toFixed(5)}.`
        : manipulation.status === "reclaimed"
          ? `D active: watching for a closed candle beyond accumulation ${bullish ? "high" : "low"} ${distributionLevel.toFixed(5)}.`
          : "D pending: M has swept but has not reclaimed; no distribution confirmed."
      session.phases.D = phase(isPastSession ? "no-trade" : manipulation.status === "reclaimed" ? "active" : "pending", reason)
    }
    if (session.distribution) {
      const entryStateReason = session.reason
      session.status = "distributing"
      session.reason = `${session.distribution.reason}${session.trade ? ` Entry remains ${session.trade.direction === "bullish" ? "LONG" : "SHORT"} at ${session.trade.price.toFixed(5)} with stop ${session.trade.stop.toFixed(5)}.` : ` Entry state: ${entryStateReason}`}`
    }

    finish()
  }

  return {
    candles: eligible.map((entry) => entry.bar),
    asOf: asOfMs,
    sessions,
    tradeCount: sessions.filter((session) => session.trade).length,
    intervalMinutes: Math.max(1, Math.round(intervalMs / 60000)),
    debug: debugEnabled,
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
