/**
 * Module 2 — NY-midnight Power of 3 engine (separate from lib/powerOf3.ts).
 *
 * Source: "Inside The Circle Module 2" (@silkyXBT, 3rd ed., community PDF — not
 * official ICT). Fixed clocks are IANA America/New_York (DST-safe), never fixed
 * UTC-4 and never a 00:00 UTC session open.
 *
 * Time convention: `time` is bar-open time in Unix seconds on a 5-minute (300s)
 * grid. Only bars with `time + 300 <= asOf` are used. Backtest and live map run
 * the exact same closed-candle simulation: signals on closed 5m bars, market
 * fills at the next contiguous 5m open, SL-first on each management bar, flat
 * before the lunch exit hour (default 12:00 NY). Max 1 entered trade per NY day.
 *
 * Unwritten PDF items (Daily Bias formula, Asian clock hours, exact pool list,
 * Turtle Soup diagram, FVG SL tail cut off in JPG, "pip" scale on XAUUSD) are
 * explicit, configurable settings here — never silently claimed as verbatim PDF.
 */

import { wilderAtrSeries } from "./indicators"

export const M2_TZ = "America/New_York"
/** Borama (Somalia) is UTC+3 all year; Africa/Mogadishu shares that exact offset. */
export const M2_BORAMA_TZ = "Africa/Mogadishu"
export const M2_INTERVAL_SECONDS = 300
export const M2_ASIAN_START_HOUR = 19 // 19:00 -> 00:00 New York (ICT Asian range)
export const M2_MIN_ASIAN_BARS = 48 // of 60 five-minute slots (matches 346d study)
export const M2_MIN_DAILY_BARS = 60 // Mon–Fri 00:00–24:00 NY min 5m bars (Fri ~17h OK)
export const M2_MIN_LO_BARS = 20 // prior LO 02:00–05:00 NY min 5m bars
export const M2_MIN_NY_BARS = 60 // prior NY 07:00–16:00 NY min 5m bars

export interface M2Bar {
  time: number
  open: number
  high: number
  low: number
  close: number
}

export type M2Direction = "bullish" | "bearish"
export type M2Branch = "stophunt" | "fvg"
export type M2PoolGroup = "pdhl" | "lo" | "ny"
export type M2BiasSource = "prev-daily" | "prev-4h" | "d4h-agree" | "manual"
export type M2ModelFilter = "both" | "fvg" | "stophunt"
export type M2FvgTimeframe = "5m" | "15m" | "30m"
export type M2FvgEntry = "mss" | "limit-ce"
/** Which sweep arms the FVG branch: Asian must sweep a prior-day pool (current rule), or London must sweep the Asian range. */
export type M2FvgSweepMode = "asian-pool" | "london-range"
export type M2StTrigger = "mss" | "turtle-soup"
export type M2SlAnchor = "judas-extreme" | "fvg-edge"
export type M2TargetMode = "ch11" | "fixed-r" | "liquidity" | "adr5"

export interface Module2Options {
  biasSource?: M2BiasSource
  manualBias?: M2Direction
  models?: M2ModelFilter
  fvgTimeframe?: M2FvgTimeframe
  fvgEntry?: M2FvgEntry
  fvgSweepMode?: M2FvgSweepMode
  stTrigger?: M2StTrigger
  judasEndHour?: number
  exitHour?: number
  requireOpenCross?: boolean
  quietPools?: M2PoolGroup[]
  fvgPools?: M2PoolGroup[]
  fvgAnyPoolSide?: boolean
  skipPreMidnightFvgTouch?: boolean
  slAnchor?: M2SlAnchor
  stopBufferAtr?: number
  targetMode?: M2TargetMode
  targetR?: number
  tp1Usd?: number
  tp2Usd?: number
  costPerOz?: number
  /** Unix seconds; omitted uses the latest closed bar close time in the input. */
  asOf?: number
}

export interface ResolvedModule2Options {
  biasSource: M2BiasSource
  manualBias: M2Direction
  models: M2ModelFilter
  fvgTimeframe: M2FvgTimeframe
  fvgEntry: M2FvgEntry
  fvgSweepMode: M2FvgSweepMode
  stTrigger: M2StTrigger
  judasEndHour: number
  exitHour: number
  requireOpenCross: boolean
  quietPools: M2PoolGroup[]
  fvgPools: M2PoolGroup[]
  fvgAnyPoolSide: boolean
  skipPreMidnightFvgTouch: boolean
  slAnchor: M2SlAnchor
  stopBufferAtr: number
  targetMode: M2TargetMode
  targetR: number
  tp1Usd: number
  tp2Usd: number
  costPerOz: number
}

export const DEFAULT_MODULE2_OPTIONS: ResolvedModule2Options = {
  biasSource: "prev-daily",
  manualBias: "bearish",
  models: "both",
  fvgTimeframe: "15m",
  fvgEntry: "mss",
  fvgSweepMode: "asian-pool",
  stTrigger: "mss",
  judasEndHour: 5,
  exitHour: 12,
  requireOpenCross: true,
  quietPools: ["pdhl"],
  fvgPools: ["pdhl"],
  fvgAnyPoolSide: false,
  skipPreMidnightFvgTouch: false,
  slAnchor: "judas-extreme",
  stopBufferAtr: 0.5,
  targetMode: "ch11",
  targetR: 2,
  tp1Usd: 25,
  tp2Usd: 45,
  costPerOz: 0.45,
}

const POOL_KEYS: readonly M2PoolGroup[] = ["pdhl", "lo", "ny"]

function clamp(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(max, Math.max(min, value))
    : fallback
}

function poolList(value: unknown, fallback: M2PoolGroup[]): M2PoolGroup[] {
  if (!Array.isArray(value)) return [...fallback]
  return POOL_KEYS.filter((key) => value.includes(key))
}

export function resolveModule2Options(input: Partial<Module2Options> = {}): ResolvedModule2Options {
  const d = DEFAULT_MODULE2_OPTIONS
  const judasEndHour = Math.round(clamp(input.judasEndHour, d.judasEndHour, 1, 10))
  const exitHour = Math.round(clamp(input.exitHour, d.exitHour, 5, 16))
  const safeExitHour = exitHour > judasEndHour ? exitHour : Math.min(16, judasEndHour + 1)
  const oneOf = <T extends string>(val: unknown, list: readonly T[], fallback: T): T =>
    typeof val === "string" && (list as readonly string[]).includes(val) ? (val as T) : fallback
  const tp1Usd = clamp(input.tp1Usd, d.tp1Usd, 0.1, 1000)
  return {
    biasSource: oneOf(input.biasSource, ["prev-daily", "prev-4h", "d4h-agree", "manual"] as const, d.biasSource),
    manualBias: input.manualBias === "bullish" ? "bullish" : input.manualBias === "bearish" ? "bearish" : d.manualBias,
    models: oneOf(input.models, ["both", "fvg", "stophunt"] as const, d.models),
    fvgTimeframe: oneOf(input.fvgTimeframe, ["5m", "15m", "30m"] as const, d.fvgTimeframe),
    fvgEntry: oneOf(input.fvgEntry, ["mss", "limit-ce"] as const, d.fvgEntry),
    fvgSweepMode: oneOf(input.fvgSweepMode, ["asian-pool", "london-range"] as const, d.fvgSweepMode),
    stTrigger: oneOf(input.stTrigger, ["mss", "turtle-soup"] as const, d.stTrigger),
    judasEndHour,
    exitHour: safeExitHour,
    requireOpenCross: typeof input.requireOpenCross === "boolean" ? input.requireOpenCross : d.requireOpenCross,
    quietPools: poolList(input.quietPools, d.quietPools),
    fvgPools: poolList(input.fvgPools, d.fvgPools),
    fvgAnyPoolSide: Boolean(input.fvgAnyPoolSide),
    skipPreMidnightFvgTouch: Boolean(input.skipPreMidnightFvgTouch),
    slAnchor: oneOf(input.slAnchor, ["judas-extreme", "fvg-edge"] as const, d.slAnchor),
    stopBufferAtr: clamp(input.stopBufferAtr, d.stopBufferAtr, 0, 5),
    targetMode: oneOf(input.targetMode, ["ch11", "fixed-r", "liquidity", "adr5"] as const, d.targetMode),
    targetR: clamp(input.targetR, d.targetR, 0.25, 20),
    tp1Usd,
    tp2Usd: clamp(input.tp2Usd, d.tp2Usd, tp1Usd, 2000),
    costPerOz: clamp(input.costPerOz, d.costPerOz, 0, 10),
  }
}

/* ------------------------------------------------------------------ */
/* Civil date & IANA New York helpers                                  */
/* ------------------------------------------------------------------ */

const nyFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: M2_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  weekday: "short",
})

const WEEKDAY_NUM: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }

export interface NyWallParts {
  date: string
  weekday: number // 0 Sun .. 6 Sat in New York
  hour: number
  minute: number
  minutesOfDay: number
}

function readZoned(epochMs: number): { y: number; m: number; d: number; h: number; min: number; s: number; wd: number } {
  const rec: Record<string, string> = {}
  for (const part of nyFmt.formatToParts(new Date(epochMs))) {
    if (part.type !== "literal") rec[part.type] = part.value
  }
  return {
    y: Number(rec.year),
    m: Number(rec.month),
    d: Number(rec.day),
    h: Number(rec.hour) % 24,
    min: Number(rec.minute),
    s: Number(rec.second),
    wd: WEEKDAY_NUM[rec.weekday] ?? 0,
  }
}

export function nyWallParts(epochSec: number): NyWallParts {
  const z = readZoned(Math.floor(epochSec) * 1000)
  const date = `${String(z.y).padStart(4, "0")}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`
  return { date, weekday: z.wd, hour: z.h, minute: z.min, minutesOfDay: z.h * 60 + z.min }
}

export function weekdayOfDate(dateStr: string): number {
  const [y, m, d] = dateStr.split("-").map(Number)
  return new Date(Date.UTC(y, (m || 1) - 1, d || 1)).getUTCDay()
}

export function isWeekdayDate(dateStr: string): boolean {
  const wd = weekdayOfDate(dateStr)
  return wd >= 1 && wd <= 5
}

export function isValidDateKey(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split("-").map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function addDaysDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split("-").map(Number)
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10)
}

export function priorWeekdayDate(dateStr: string): string {
  let cur = addDaysDate(dateStr, -1)
  while (!isWeekdayDate(cur)) cur = addDaysDate(cur, -1)
  return cur
}

function offsetMsAt(epochMs: number): number {
  const sec = Math.floor(epochMs / 1000)
  const z = readZoned(sec * 1000)
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.min, z.s) - sec * 1000
}

/** Exact epoch (seconds) for local New York wall-clock date/time. */
export function nyEpoch(dateStr: string, hour: number, minute = 0): number {
  const [y, m, d] = dateStr.split("-").map(Number)
  const wallAsUtcMs = Date.UTC(y, m - 1, d, hour, minute, 0)
  const first = wallAsUtcMs - offsetMsAt(wallAsUtcMs)
  const second = wallAsUtcMs - offsetMsAt(first)
  const result = Math.round(second / 1000)
  // Nonexistent wall times (02:00-02:59 on US spring-forward days) resolve to
  // the 01:xx EST instant above; map them forward to the first valid time
  // (03:xx EDT) so window boundaries (e.g. London Open 02:00) stay airtight.
  const w = nyWallParts(result)
  return w.hour === hour && w.minute === minute ? result : result + 3600
}

export function formatClockNy(epochSec: number | null | undefined): string {
  if (epochSec == null || !Number.isFinite(epochSec)) return "—"
  const w = nyWallParts(epochSec)
  return `${String(w.hour).padStart(2, "0")}:${String(w.minute).padStart(2, "0")}`
}

export function formatClockBorama(epochSec: number | null | undefined): string {
  if (epochSec == null || !Number.isFinite(epochSec)) return "—"
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone: M2_BORAMA_TZ,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(epochSec * 1000))
  } catch {
    return formatClockNy((epochSec ?? 0) + 8 * 3600)
  }
}

export function formatDateTimeNy(epochSec: number | null | undefined): string {
  if (epochSec == null || !Number.isFinite(epochSec)) return "—"
  return `${nyWallParts(epochSec).date} ${formatClockNy(epochSec)} NY`
}

/* ------------------------------------------------------------------ */
/* Input normalization & aggregation                                  */
/* ------------------------------------------------------------------ */

/** Sort, deduplicate and validate 5m bars, dropping forming bars relative to asOf. */
export function prepareModule2Bars(input: M2Bar[], asOf?: number): M2Bar[] {
  const cutoff = asOf ?? Number.POSITIVE_INFINITY
  const byTime = new Map<number, M2Bar>()
  for (const b of input) {
    if (!b || !Number.isFinite(b.time) || !Number.isFinite(b.open) || !Number.isFinite(b.high) ||
        !Number.isFinite(b.low) || !Number.isFinite(b.close)) continue
    if (b.time % M2_INTERVAL_SECONDS !== 0 || b.time + M2_INTERVAL_SECONDS > cutoff) continue
    if (b.open <= 0 || b.high <= 0 || b.low <= 0 || b.close <= 0) continue
    if (b.high < Math.max(b.open, b.close, b.low) || b.low > Math.min(b.open, b.close, b.high)) continue
    if (!byTime.has(b.time)) byTime.set(b.time, b)
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time)
}

export interface WindowStat {
  count: number
  high: number
  low: number
  open: number
  close: number
  firstTime: number
  lastTime: number
}

function statsBetween(sorted: M2Bar[], startSec: number, endSec: number): WindowStat | null {
  const from = lowerBound(sorted, startSec)
  let first: M2Bar | null = null
  let last: M2Bar | null = null
  let count = 0
  let high = -Infinity
  let low = Infinity
  for (let i = from; i < sorted.length; i++) {
    const b = sorted[i]
    if (b.time >= endSec) break
    if (!first) first = b
    last = b
    count++
    if (b.high > high) high = b.high
    if (b.low < low) low = b.low
  }
  if (!first || !last || count === 0) return null
  return { count, high, low, open: first.open, close: last.close, firstTime: first.time, lastTime: last.time }
}

function lowerBound(sorted: M2Bar[], targetTime: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid].time < targetTime) lo = mid + 1
    else hi = mid
  }
  return lo
}

function upperBoundTime(sorted: M2Bar[], maxTimeSec: number): number {
  let lo = 0
  let hi = sorted.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (sorted[mid].time <= maxTimeSec) lo = mid + 1
    else hi = mid
  }
  return lo
}

function findTimeIndex(sorted: M2Bar[], timeSec: number): number {
  const i = lowerBound(sorted, timeSec)
  return i < sorted.length && sorted[i].time === timeSec ? i : -1
}

/* ------------------------------------------------------------------ */
/* FVG series (5m native, or complete 15m/30m buckets from 5m)          */
/* ------------------------------------------------------------------ */

interface FvgBar extends M2Bar {
  fvgSeconds: number
}

export function fvgSecondsFor(tf: M2FvgTimeframe): number {
  return tf === "5m" ? 300 : tf === "15m" ? 900 : 1800
}

/**
 * Complete NY-wall-clock-aligned buckets built strictly from whole contiguous
 * 5m bars. 19:00 NY is an exact multiple of 1800s from epoch in both EST and
 * EDT (19:00 EST = 00:00 UTC; 19:00 EDT = 23:00 UTC), so 15m and 30m buckets sit
 * cleanly inside 19:00–00:00 NY without partial boundary buckets.
 */
function buildFvgSeries(asian5m: M2Bar[], seconds: number): FvgBar[] {
  const buckets = new Map<number, M2Bar[]>()
  for (const b of asian5m) {
    const key = Math.floor(b.time / seconds) * seconds
    const list = buckets.get(key)
    if (list) list.push(b)
    else buckets.set(key, [b])
  }
  const perBucket = seconds / M2_INTERVAL_SECONDS
  const out: FvgBar[] = []
  const keys = [...buckets.keys()].sort((a, b) => a - b)
  for (const key of keys) {
    const list = buckets.get(key)!
    const complete = list.length === perBucket && list.every((b, idx) => b.time === key + idx * M2_INTERVAL_SECONDS)
    if (!complete) continue
    let high = list[0].high
    let low = list[0].low
    for (const b of list) {
      if (b.high > high) high = b.high
      if (b.low < low) low = b.low
    }
    out.push({
      time: key,
      open: list[0].open,
      high,
      low,
      close: list[list.length - 1].close,
      fvgSeconds: seconds,
    })
  }
  return out
}

export interface M2SelectedFvg {
  timeframe: M2FvgTimeframe
  direction: M2Direction
  lo: number
  hi: number
  mid: number
  width: number
  b1Time: number
  confirmTime: number // b3 close time (epoch seconds)
  preMidnightWickTapped: boolean
  preMidnightPiercedFar: boolean
  preMidnightExtreme: number | null
  distanceToOpen: number
}

export interface M2PoolView {
  group: M2PoolGroup
  label: string
  high: number | null
  low: number | null
  meta: string
  highSweptInAsian: boolean
  lowSweptInAsian: boolean
  quietOk: boolean
}

export interface M2BranchSetup {
  eligible: boolean
  reasons: string[]
  summary: string
}

export interface M2BiasView {
  direction: M2Direction | null
  source: M2BiasSource
  detail: string
  dailyBias: M2Direction | null
  fourHourBias: M2Direction | null
  dailyText: string
  fourHourText: string
}

export interface M2Context {
  dayKey: string
  prevDay: string
  asianStart: number
  midnight: number
  judasEnd: number
  exitTime: number
  asOf: number
  phase: "pre-asian" | "asian" | "judas" | "distribution" | "after-lunch"
  asianComplete: boolean
  asian: {
    high: number | null
    low: number | null
    mid: number | null
    width: number | null
    count: number
    expected: number
  }
  midO: number | null
  pools: {
    pdh: number | null
    pdl: number | null
    loHigh: number | null
    loLow: number | null
    nyHigh: number | null
    nyLow: number | null
    weekHigh: number | null
    weekLow: number | null
    pdBars: number
  }
  bias: M2BiasView
  adr5: number | null
  adr5Detail: string
  fvgCandidates: number
  selectedFvg: M2SelectedFvg | null
  fvgRejectNote: string
  poolStatus: M2PoolView[]
  fvgSweptLabels: string[]
  stophunt: M2BranchSetup
  fvg: M2BranchSetup
}

/* ------------------------------------------------------------------ */
/* Trade & result structures                                          */
/* ------------------------------------------------------------------ */

export interface M2ExitLeg {
  time: number // exit bar open time (Unix seconds)
  price: number
  fraction: number // fraction of original position closed on this leg
  label: string
}

export interface M2Trade {
  dayKey: string
  branch: M2Branch
  branchLabel: string
  direction: M2Direction
  dirSign: number // +1 long, -1 short
  entryStyle: string
  signalTime: number // bar open time of signal bar (or limit placement bar time)
  entryTime: number // entry bar open time
  entryPrice: number
  stopPrice: number
  riskUsd: number // $/oz from entry to original stop
  costPerOz: number
  atr5: number
  judasExtreme: number
  targetLabel: string
  status: "open" | "closed"
  legs: M2ExitLeg[]
  remainingFraction: number
  tp1Hit: boolean
  exitTime: number | null
  exitPrice: number | null
  exitReason: string | null
  markPrice: number | null
  lastEvalTime: number
  fvg: { timeframe: M2FvgTimeframe; lo: number; hi: number; mid: number } | null
}

export interface M2WorkingOrder {
  branch: "fvg"
  direction: M2Direction
  limitPrice: number
  stopPrice: number
  placedTime: number
  cancelTime: number
  label: string
}

export interface M2BranchResult {
  branch: M2Branch
  label: string
  enabled: boolean
  setupEligible: boolean
  statusLabel: string
  detail: string
  trade: M2Trade | null
  workingOrder?: M2WorkingOrder
  pendingEntryNote?: string
}

export interface M2DayAnalysis {
  dayKey: string
  asOf: number
  context: M2Context
  branches: M2BranchResult[]
  trade: M2Trade | null
  workingOrder: M2WorkingOrder | null
  statusLabel: string
  summaryReason: string
}

export function tradeGrossMovePerOz(t: M2Trade): number {
  let move = 0
  for (const leg of t.legs) move += leg.fraction * t.dirSign * (leg.price - t.entryPrice)
  if (t.status === "open") {
    const mark = t.markPrice ?? t.entryPrice
    move += t.remainingFraction * t.dirSign * (mark - t.entryPrice)
  }
  return move
}

export function tradeNetMovePerOz(t: M2Trade): number {
  return tradeGrossMovePerOz(t) - t.costPerOz
}

export function tradeNetR(t: M2Trade): number {
  return t.riskUsd > 0 ? tradeNetMovePerOz(t) / t.riskUsd : 0
}

/* ------------------------------------------------------------------ */
/* Context builder                                                    */
/* ------------------------------------------------------------------ */

interface InternalContextBundle {
  context: M2Context
  allClosed: M2Bar[] // closed 5m up to asOf, sorted ascending (time + 300 <= asOf)
  simBars: M2Bar[] // allClosed restricted to [midnight, exitTime)
}

function directionFromDiff(a: number, b: number): M2Direction | null {
  if (a > b) return "bullish"
  if (a < b) return "bearish"
  return null
}

export interface Module2EngineBase {
  allClosed: M2Bar[]
  prevDay: string
  asianStart: number
  midnight: number
  asian5m: M2Bar[]
  asianStat: WindowStat | null
  arH: number | null
  arL: number | null
  midO: number | null
  pd: WindowStat | null
  pdReady: boolean
  pdh: number | null
  pdl: number | null
  loHigh: number | null
  loLow: number | null
  nyHigh: number | null
  nyLow: number | null
  weekHigh: number | null
  weekLow: number | null
  adr5: number | null
  adr5Detail: string
  dailyBias: M2Direction | null
  dailyText: string
  fourHourBias: M2Direction | null
  fourHourText: string
  poolStatus: M2PoolView[]
  poolByGroup: Map<M2PoolGroup, M2PoolView>
}

/**
 * Bias-independent day statistics (Asian range, prior-day/LO/NY/week pools,
 * ADR(5), raw daily & 4H bias candidates). Computed once per (bars, day, asOf)
 * and shared by every combination in the full-space engine; buildContextBundle
 * composes identical results from this base.
 */
export function computeDayBase(prepared: M2Bar[], dayKey: string, asOf: number): Module2EngineBase {

  const allClosed = prepared.slice(0, upperBoundTime(prepared, Math.floor(asOf) - M2_INTERVAL_SECONDS))
  // Prior trading day for daily bias + PDH/PDL + prev London/NY pools: walk
  // back from the prior weekday to the last NY day carrying at least
  // M2_MIN_DAILY_BARS closed 5m bars. A holiday/closure prior day (e.g. Fri
  // 2026-12-25 Christmas, Thu 2026-01-01 New Year) would otherwise blank
  // every bias/pool as "not ready". Cap: 10 weekday hops; if none qualifies,
  // keep the last tried date with pdReady=false (existing semantics).
  // ctx.prevDay / pool meta strings expose the date actually used.
  let prevDay = priorWeekdayDate(dayKey)
  let pd = statsBetween(allClosed, nyEpoch(prevDay, 0, 0), nyEpoch(addDaysDate(prevDay, 1), 0, 0))
  for (let hop = 0; hop < 10 && !(pd && pd.count >= M2_MIN_DAILY_BARS); hop++) {
    prevDay = priorWeekdayDate(prevDay)
    pd = statsBetween(allClosed, nyEpoch(prevDay, 0, 0), nyEpoch(addDaysDate(prevDay, 1), 0, 0))
  }
  const asianStart = nyEpoch(addDaysDate(dayKey, -1), M2_ASIAN_START_HOUR, 0)
  const midnight = nyEpoch(dayKey, 0, 0)

  // Pre-midnight windows only inspect bars opening before midnightEpoch. Every
  // 5m bar with time < midnightEpoch also closed at <= midnightEpoch, so once
  // asOf >= midnightEpoch this context is frozen and cannot use future bars.
  const asian5m = allClosed.filter((b) => b.time >= asianStart && b.time < midnight)
  const asianStat = statsBetween(asian5m, asianStart, midnight)
  const arH = asianStat ? asianStat.high : null
  const arL = asianStat ? asianStat.low : null

  const midIdx = findTimeIndex(allClosed, midnight)
  const midO = midIdx >= 0 ? allClosed[midIdx].open : null

  const pdReady = pd !== null && pd.count >= M2_MIN_DAILY_BARS
  const pdh = pdReady && pd ? pd.high : null
  const pdl = pdReady && pd ? pd.low : null

  const lo = statsBetween(allClosed, nyEpoch(prevDay, 2, 0), nyEpoch(prevDay, 5, 0))
  const nyS = statsBetween(allClosed, nyEpoch(prevDay, 7, 0), nyEpoch(prevDay, 16, 0))
  const loHigh = lo && lo.count >= M2_MIN_LO_BARS ? lo.high : null
  const loLow = lo && lo.count >= M2_MIN_LO_BARS ? lo.low : null
  const nyHigh = nyS && nyS.count >= M2_MIN_NY_BARS ? nyS.high : null
  const nyLow = nyS && nyS.count >= M2_MIN_NY_BARS ? nyS.low : null

  // Prior Mon–Sun week (Monday 00:00 NY to next Monday 00:00 NY).
  const weekdayHere = weekdayOfDate(dayKey)
  const offsetToMonday = (weekdayHere + 6) % 7
  const thisMonday = addDaysDate(dayKey, -offsetToMonday)
  const prevMonday = addDaysDate(thisMonday, -7)
  const wk = statsBetween(allClosed, nyEpoch(prevMonday, 0, 0), nyEpoch(thisMonday, 0, 0))
  const weekHigh = wk && wk.count >= 60 ? wk.high : null
  const weekLow = wk && wk.count >= 60 ? wk.low : null

  // ADR(5): mean H–L of last 5 Mon–Fri NY days strictly before dayKey.
  const adrDays: string[] = []
  let cur = dayKey
  for (let k = 0; k < 5; k++) {
    cur = priorWeekdayDate(cur)
    adrDays.push(cur)
  }
  const adrRanges: number[] = []
  for (const d of adrDays) {
    const st = statsBetween(allClosed, nyEpoch(d, 0, 0), nyEpoch(addDaysDate(d, 1), 0, 0))
    if (st && st.count >= M2_MIN_DAILY_BARS) adrRanges.push(st.high - st.low)
  }
  const adr5 = adrRanges.length === 5 ? adrRanges.reduce((a, b) => a + b, 0) / 5 : null
  const adr5Detail = adr5 != null
    ? `Mean H–L of prior 5 Mon–Fri NY days (${adrDays.slice().reverse().map((d) => d.slice(5)).join(", ")}) = $${adr5.toFixed(2)}`
    : `ADR(5) needs 5 prior Mon–Fri NY days with ≥${M2_MIN_DAILY_BARS} 5m bars each (have ${adrRanges.length}/5)`

  const dailyBias = pdReady && pd ? directionFromDiff(pd.close, pd.open) : null
  const dailyText = pd && pdReady
    ? `Prior NY day ${prevDay} O ${pd.open.toFixed(2)} → C ${pd.close.toFixed(2)} (${pd.count} bars)`
    : `Prior NY day ${prevDay} incomplete (${pd?.count ?? 0} bars — need ≥${M2_MIN_DAILY_BARS})`

  // Last closed NY-aligned 4H buckets before midnight (each with >=6 closed 5m bars).
  const fourHourBuckets: Array<{ start: number; end: number; close: number }> = []
  for (let back = 3; back >= 1; back--) {
    const d = addDaysDate(dayKey, -back)
    for (const h of [0, 4, 8, 12, 16, 20]) {
      const start = nyEpoch(d, h, 0)
      const end = h === 20 ? nyEpoch(addDaysDate(d, 1), 0, 0) : nyEpoch(d, h + 4, 0)
      if (end > midnight) continue
      const st = statsBetween(allClosed, start, end)
      if (st && st.count >= 6) fourHourBuckets.push({ start, end, close: st.close })
    }
  }
  fourHourBuckets.sort((a, b) => a.start - b.start)
  const bLast = fourHourBuckets[fourHourBuckets.length - 1] ?? null
  const bPrev = fourHourBuckets[fourHourBuckets.length - 2] ?? null
  const fourHourBias = bLast && bPrev ? directionFromDiff(bLast.close, bPrev.close) : null
  const fourHourText = bLast && bPrev
    ? `Last closed 4H ${formatClockNy(bLast.start)}–${formatClockNy(bLast.end)} NY C ${bLast.close.toFixed(2)} vs prior 4H C ${bPrev.close.toFixed(2)}`
    : "Need two NY-aligned 4H buckets (≥6 closed 5m bars each) before midnight"

  const poolStatus: M2PoolView[] = [
    {
      group: "pdhl",
      label: "PDH / PDL",
      high: pdh,
      low: pdl,
      meta: `${prevDay} NY 00:00–24:00 [${pd?.count ?? 0} bars]`,
      highSweptInAsian: arH != null && pdh != null ? arH > pdh : false,
      lowSweptInAsian: arL != null && pdl != null ? arL < pdl : false,
      quietOk: arH != null && arL != null && pdh != null && pdl != null ? arH <= pdh && arL >= pdl : false,
    },
    {
      group: "lo",
      label: "Prev London 02–05 NY",
      high: loHigh,
      low: loLow,
      meta: `${prevDay} 02:00–05:00 NY (${lo?.count ?? 0} bars, need ≥${M2_MIN_LO_BARS})`,
      highSweptInAsian: arH != null && loHigh != null ? arH > loHigh : false,
      lowSweptInAsian: arL != null && loLow != null ? arL < loLow : false,
      quietOk: arH != null && arL != null && loHigh != null && loLow != null ? arH <= loHigh && arL >= loLow : false,
    },
    {
      group: "ny",
      label: "Prev NY 07–16 NY",
      high: nyHigh,
      low: nyLow,
      meta: `${prevDay} 07:00–16:00 NY (${nyS?.count ?? 0} bars, need ≥${M2_MIN_NY_BARS})`,
      highSweptInAsian: arH != null && nyHigh != null ? arH > nyHigh : false,
      lowSweptInAsian: arL != null && nyLow != null ? arL < nyLow : false,
      quietOk: arH != null && arL != null && nyHigh != null && nyLow != null ? arH <= nyHigh && arL >= nyLow : false,
    },
  ]
  const poolByGroup = new Map(poolStatus.map((p) => [p.group, p]))

  return { allClosed, prevDay, asianStart, midnight, asian5m, asianStat, arH, arL, midO, pd, pdReady, pdh, pdl, loHigh, loLow, nyHigh, nyLow, weekHigh, weekLow, adr5, adr5Detail, dailyBias, dailyText, fourHourBias, fourHourText, poolStatus, poolByGroup }
}

function resolveBias(
  base: Module2EngineBase,
  opts: ResolvedModule2Options,
): { biasDirection: M2Direction | null; biasDetail: string } {
  const { dailyBias, dailyText, pd, pdReady, prevDay, fourHourBias, fourHourText } = base

  let biasDirection: M2Direction | null = null
  let biasDetail = ""
  switch (opts.biasSource) {
    case "prev-daily":
      biasDirection = dailyBias
      biasDetail = dailyBias
        ? `${dailyText} → ${dailyBias}`
        : pd && pdReady ? `Prior NY day ${prevDay} doji (O == C ${pd.open.toFixed(2)}) → no bias` : `Prior daily bias not ready: ${dailyText}`
      break
    case "prev-4h":
      biasDirection = fourHourBias
      biasDetail = fourHourBias ? `${fourHourText} → ${fourHourBias}` : fourHourText
      break
    case "d4h-agree":
      biasDirection = dailyBias && dailyBias === fourHourBias ? dailyBias : null
      biasDetail = biasDirection
        ? `Daily (${dailyBias}) and last closed 4H (${fourHourBias}) agree → ${biasDirection}`
        : `Daily (${dailyBias ?? "n/a"}) and 4H (${fourHourBias ?? "n/a"}) do not both agree → no bias`
      break
    case "manual":
      biasDirection = opts.manualBias
      biasDetail = `Manual bias selected: ${opts.manualBias} (PDF leaves Daily Bias to your HTF read)`
      break
  }

  return { biasDirection, biasDetail }
}

function fvgPoolSweep(
  base: Module2EngineBase,
  biasDirection: M2Direction | null,
  pools: M2PoolGroup[],
  anyPoolSide: boolean,
): { labels: string[]; missing: string[]; swept: boolean } {
  const { arH, arL, poolByGroup } = base

  const fvgSweptLabels: string[] = []
  let fvgPoolDataMissing: string[] = []
  for (const g of pools) {
    const pv = poolByGroup.get(g)!
    const hasLevel = pv.high != null && pv.low != null
    if (!hasLevel) fvgPoolDataMissing.push(pv.label)
    if (arH != null && arL != null && pv.high != null && pv.low != null && biasDirection != null) {
      const sweptHere = anyPoolSide
        ? arH > pv.high || arL < pv.low
        : biasDirection === "bullish"
          ? arL < pv.low
          : arH > pv.high
      if (sweptHere) fvgSweptLabels.push(pv.group === "pdhl" ? (biasDirection === "bullish" ? "PDL side" : "PDH") : pv.label)
    }
  }
  const fvgPoolSwept = pools.length > 0 && fvgPoolDataMissing.length === 0 && fvgSweptLabels.length > 0

  return { labels: fvgSweptLabels, missing: fvgPoolDataMissing, swept: fvgPoolSwept }
}

interface FvgCandidateSelection {
  chosenFvg: M2SelectedFvg | null
  rejectNote: string
  candidatesCount: number
}

const fvgCandidateMemo = new WeakMap<object, Map<string, FvgCandidateSelection>>()

/** Asian FVG candidate scan for one (bias direction, timeframe, skip-touch) — memoized per base. */
function selectFvgCandidate(
  base: Module2EngineBase,
  biasDirection: M2Direction | null,
  tf: M2FvgTimeframe,
  skipTouch: boolean,
): FvgCandidateSelection {
  const memoKey = `${biasDirection ?? "none"}|${tf}|${skipTouch ? 1 : 0}`
  let perBase = fvgCandidateMemo.get(base)
  if (!perBase) {
    perBase = new Map()
    fvgCandidateMemo.set(base, perBase)
  }
  const hit = perBase.get(memoKey)
  if (hit) return hit
  const { asian5m, asianStart, midnight, allClosed, midO, asianStat } = base

  const fvgSec = fvgSecondsFor(tf)
  const series = buildFvgSeries(asian5m, fvgSec)
  const candidates: M2SelectedFvg[] = []
  let skippedClosedThrough = 0
  let skippedOffSide = 0
  let skippedWick = 0
  if (biasDirection) {
    for (let i = 2; i < series.length; i++) {
      const b1 = series[i - 2]
      const b2 = series[i - 1]
      const b3 = series[i]
      if (b2.time !== b1.time + fvgSec || b3.time !== b2.time + fvgSec) continue
      if (b1.time < asianStart || b3.time + fvgSec > midnight) continue
      let lo = 0
      let hi = 0
      // Bullish FVG: b3.low > b1.high and middle bar closes up -> zone [b1.high, b3.low].
      // Bearish FVG: b3.high < b1.low and middle bar closes down -> zone [b3.high, b1.low].
      if (biasDirection === "bullish") {
        if (!(b3.low > b1.high && b2.close > b2.open)) continue
        lo = b1.high
        hi = b3.low
      } else {
        if (!(b3.high < b1.low && b2.close < b2.open)) continue
        lo = b3.high
        hi = b1.low
      }
      if (midO != null) {
        if (biasDirection === "bullish" && lo > midO) { skippedOffSide++; continue }
        if (biasDirection === "bearish" && hi < midO) { skippedOffSide++; continue }
      }
      const b3Close = b3.time + fvgSec
      let closedThrough = false
      let wickTapped = false
      let piercedFar = false
      let extreme: number | null = null
      const startScan = lowerBound(allClosed, b3Close)
      for (let k = startScan; k < allClosed.length; k++) {
        const cb = allClosed[k]
        if (cb.time >= midnight) break
        if (biasDirection === "bullish" ? cb.close < lo : cb.close > hi) closedThrough = true
        if (cb.low <= hi && cb.high >= lo) wickTapped = true
        if (biasDirection === "bullish") {
          extreme = extreme == null ? cb.low : Math.min(extreme, cb.low)
          if (cb.low < lo) piercedFar = true
        } else {
          extreme = extreme == null ? cb.high : Math.max(extreme, cb.high)
          if (cb.high > hi) piercedFar = true
        }
      }
      if (closedThrough) { skippedClosedThrough++; continue }
      if (skipTouch && wickTapped) { skippedWick++; continue }
      const dist = midO == null ? 0 : midO > hi ? midO - hi : midO < lo ? lo - midO : 0
      candidates.push({
        timeframe: tf,
        direction: biasDirection,
        lo,
        hi,
        mid: (lo + hi) / 2,
        width: hi - lo,
        b1Time: b1.time,
        confirmTime: b3Close,
        preMidnightWickTapped: wickTapped,
        preMidnightPiercedFar: piercedFar,
        preMidnightExtreme: extreme,
        distanceToOpen: dist,
      })
    }
  }
  candidates.sort((a, b) => a.distanceToOpen - b.distanceToOpen || b.confirmTime - a.confirmTime || a.hi - b.hi)
  const chosenFvg = candidates[0] ?? null

  let fvgRejectNote = ""
  if (!chosenFvg) {
    if (!biasDirection) fvgRejectNote = "No daily bias direction yet"
    else if (!asianStat || asianStat.count < M2_MIN_ASIAN_BARS) fvgRejectNote = "Asian session does not have enough closed 5m bars yet"
    else {
      const parts: string[] = []
      if (skippedClosedThrough) parts.push(`${skippedClosedThrough} closed-through before midnight`)
      if (skippedOffSide) parts.push(`${skippedOffSide} on wrong side of O`)
      if (skippedWick) parts.push(`${skippedWick} already wick-tapped pre-midnight (skipped by setting)`)
      fvgRejectNote = parts.length
        ? `No qualifying Asian ${tf} FVG (${parts.join(", ")})`
        : `No bias-aligned Asian ${tf} FVG formed inside 19:00–00:00 NY`
    }
  }

  const result: FvgCandidateSelection = { chosenFvg, rejectNote: fvgRejectNote, candidatesCount: candidates.length }
  perBase.set(memoKey, result)
  return result
}


/** First 5m bar in [start,end) whose wick takes out `level` on the counter-bias side (London sweep). No close-back requirement — mirrors the Asian pool-sweep definition. */
function findLondonSweepBar(allClosed: M2Bar[], start: number, end: number, level: number, bullish: boolean): M2Bar | null {
  for (const b of allClosed) {
    if (b.time < start) continue
    if (b.time >= end) break
    if (bullish ? b.low < level : b.high > level) return b
  }
  return null
}

function londonWindowStats(allClosed: M2Bar[], start: number, end: number): { high: number | null; low: number | null; count: number } {
  let high: number | null = null
  let low: number | null = null
  let count = 0
  for (const b of allClosed) {
    if (b.time < start) continue
    if (b.time >= end) break
    count++
    high = high == null ? b.high : Math.max(high, b.high)
    low = low == null ? b.low : Math.min(low, b.low)
  }
  return { high, low, count }
}

const londonFvgMemo = new WeakMap<object, Map<string, FvgCandidateSelection>>()

/**
 * Post-sweep FVG candidate scan (London mode): same inequalities, Daily-Open
 * side rule and closest-to-O choice as the Asian scan, but candidates must
 * fully confirm after the London sweep bar closes and are invalidated by a
 * close through the far edge any time before the exit cutoff.
 */
function selectLondonFvgCandidate(
  base: Module2EngineBase,
  biasDirection: M2Direction | null,
  tf: M2FvgTimeframe,
  skipTouch: boolean,
  sweepBar: M2Bar,
  londonStart: number,
  exitTime: number,
): FvgCandidateSelection {
  const memoKey = `${biasDirection ?? "none"}|${tf}|${skipTouch ? 1 : 0}|${sweepBar.time}`
  let perBase = londonFvgMemo.get(base)
  if (!perBase) {
    perBase = new Map()
    londonFvgMemo.set(base, perBase)
  }
  const hit = perBase.get(memoKey)
  if (hit) return hit
  const { allClosed, midO } = base
  const sweepClose = sweepBar.time + M2_INTERVAL_SECONDS
  const series = buildFvgSeries(allClosed.filter((b) => b.time >= londonStart && b.time < exitTime), fvgSecondsFor(tf))
  const candidates: M2SelectedFvg[] = []
  let skippedClosedThrough = 0
  let skippedOffSide = 0
  let skippedWick = 0
  if (biasDirection) {
    for (let i = 2; i < series.length; i++) {
      const b1 = series[i - 2]
      const b2 = series[i - 1]
      const b3 = series[i]
      const fvgSec = fvgSecondsFor(tf)
      if (b2.time !== b1.time + fvgSec || b3.time !== b2.time + fvgSec) continue
      if (b1.time < londonStart || b3.time + fvgSec > exitTime) continue
      if (b3.time + fvgSec <= sweepClose) continue // must confirm after the sweep bar closes (no look-ahead)
      let lo = 0
      let hi = 0
      if (biasDirection === "bullish") {
        if (!(b3.low > b1.high && b2.close > b2.open)) continue
        lo = b1.high
        hi = b3.low
      } else {
        if (!(b3.high < b1.low && b2.close < b2.open)) continue
        lo = b3.high
        hi = b1.low
      }
      if (midO != null) {
        if (biasDirection === "bullish" && lo > midO) { skippedOffSide++; continue }
        if (biasDirection === "bearish" && hi < midO) { skippedOffSide++; continue }
      }
      const b3Close = b3.time + fvgSec
      let closedThrough = false
      let wickTapped = false
      let piercedFar = false
      let extreme: number | null = null
      const startScan = lowerBound(allClosed, b3Close)
      for (let k = startScan; k < allClosed.length; k++) {
        const cb = allClosed[k]
        if (cb.time >= exitTime) break
        if (biasDirection === "bullish" ? cb.close < lo : cb.close > hi) closedThrough = true
        if (cb.low <= hi && cb.high >= lo) wickTapped = true
        if (biasDirection === "bullish") {
          extreme = extreme == null ? cb.low : Math.min(extreme, cb.low)
          if (cb.low < lo) piercedFar = true
        } else {
          extreme = extreme == null ? cb.high : Math.max(extreme, cb.high)
          if (cb.high > hi) piercedFar = true
        }
      }
      if (closedThrough) { skippedClosedThrough++; continue }
      if (skipTouch && wickTapped) { skippedWick++; continue }
      const dist = midO == null ? 0 : midO > hi ? midO - hi : midO < lo ? lo - midO : 0
      candidates.push({
        timeframe: tf,
        direction: biasDirection,
        lo,
        hi,
        mid: (lo + hi) / 2,
        width: hi - lo,
        b1Time: b1.time,
        confirmTime: b3Close,
        preMidnightWickTapped: wickTapped,
        preMidnightPiercedFar: piercedFar,
        preMidnightExtreme: extreme,
        distanceToOpen: dist,
      })
    }
  }
  candidates.sort((a, b) => a.distanceToOpen - b.distanceToOpen || b.confirmTime - a.confirmTime || a.hi - b.hi)
  const chosenFvg = candidates[0] ?? null

  let fvgRejectNote = ""
  if (!chosenFvg) {
    if (!biasDirection) fvgRejectNote = "No daily bias direction yet"
    else {
      const parts: string[] = []
      if (skippedClosedThrough) parts.push(`${skippedClosedThrough} closed-through before entry`)
      if (skippedOffSide) parts.push(`${skippedOffSide} on wrong side of O`)
      if (skippedWick) parts.push(`${skippedWick} already wick-tapped (skipped by setting)`)
      fvgRejectNote = parts.length
        ? `No qualifying post-sweep London ${tf} FVG (${parts.join(", ")})`
        : `No bias-aligned ${tf} FVG formed after the London sweep`
    }
  }

  const result: FvgCandidateSelection = { chosenFvg, rejectNote: fvgRejectNote, candidatesCount: candidates.length }
  perBase.set(memoKey, result)
  return result
}

export type Module2BundleScope = "full" | "stophunt" | "fvg"

/* ------------------------------------------------------------------ */
/* "Why no signal?" diagnostic gates (additive tracing only — when no  */
/* sink is supplied, evaluation is byte-for-byte the original logic).  */
/* Gates are emitted at the exact decision points that already produce */
/* the engine's reasons/details, carrying the same local prices/times. */
/* ------------------------------------------------------------------ */

export type M2DiagCategory = "data" | "setup" | "entry" | "config"

export interface M2DiagGate {
  code: string
  label: string
  category: M2DiagCategory
  detail: string
  /** Relevant price level from the deciding evaluation state (e.g. swept level, FVG CE), if any. */
  price: number | null
  /** Epoch sec of the relevant candle / window boundary, if any. */
  time: number | null
  /** Structured pool-sweep context; populated only on the `fvg-no-pool-sweep` gate. */
  sweep?: M2DiagSweepInfo
}

/** Bias/pool/window facts behind an `fvg-no-pool-sweep` block, from evaluation locals. */
export interface M2DiagSweepInfo {
  biasDirection: M2Direction | null
  anyPoolSide: boolean
  requiredSide: "highs" | "lows" | "either"
  poolLabel: string
  poolHigh: number | null
  poolLow: number | null
  requiredLevel: number | null
  /** Asian search window bounds (epoch sec): [windowStart, windowEnd). */
  windowStart: number
  windowEnd: number
  windowHigh: number | null
  windowLow: number | null
  /** True if the required level was in fact crossed inside the window (should never happen on this gate). */
  crossed: boolean
}

export type M2GateSink = (gate: M2DiagGate, branch: "stophunt" | "fvg") => void

/** Why the bias is null: input data incomplete (data) vs market gave no direction (setup). */
function biasBlockKind(base: Module2EngineBase, opts: ResolvedModule2Options): "data" | "setup" {
  const fourHourDataMissing = base.fourHourText.startsWith("Need two")
  switch (opts.biasSource) {
    case "prev-daily":
      // pdReady && no daily bias can only be a doji prior day (close == open).
      return base.pdReady ? "setup" : "data"
    case "prev-4h":
      return fourHourDataMissing ? "data" : "setup"
    case "d4h-agree":
      return !base.pdReady || fourHourDataMissing ? "data" : "setup"
    default:
      return "setup"
  }
}

/** First Asian 5m bar that took out `level` (diagnostic price/time enrichment only). */
function firstAsianCrossTime(base: Module2EngineBase, level: number, above: boolean): number | null {
  for (const b of base.asian5m) {
    if (above ? b.high > level : b.low < level) return b.time
  }
  return null
}

function buildContextBundleFromBase(
  base: Module2EngineBase,
  dayKey: string,
  opts: ResolvedModule2Options,
  asOf: number,
  stamps?: { judasEnd: number; exitTime: number },
  scope: Module2BundleScope = "full",
  trace?: M2GateSink,
): InternalContextBundle {
  const { allClosed, prevDay, asianStart, midnight, asianStat, arH, arL, midO, pd, pdReady, pdh, pdl, loHigh, loLow, nyHigh, nyLow, weekHigh, weekLow, adr5, adr5Detail, dailyBias, fourHourBias, dailyText, fourHourText, poolStatus, poolByGroup } = base
  const judasEnd = stamps?.judasEnd ?? nyEpoch(dayKey, opts.judasEndHour, 0)
  const exitTime = stamps?.exitTime ?? nyEpoch(dayKey, opts.exitHour, 0)
  const asianComplete = asOf >= midnight


  const phase: M2Context["phase"] = asOf < asianStart
    ? "pre-asian"
    : asOf < midnight
      ? "asian"
      : asOf < judasEnd
        ? "judas"
        : asOf < exitTime
          ? "distribution"
          : "after-lunch"

  const { biasDirection, biasDetail } = resolveBias(base, opts)

  const wantFvgSelection = scope !== "stophunt"
  const isLondonFvg = opts.fvgSweepMode === "london-range"
  const londonStart = nyEpoch(dayKey, 2, 0)
  const londonEnd = nyEpoch(dayKey, 5, 0)
  const londonRequiredLevel = biasDirection === "bullish" ? arL : biasDirection === "bearish" ? arH : null
  const londonSweepBar = isLondonFvg && wantFvgSelection && biasDirection && londonRequiredLevel != null
    ? findLondonSweepBar(allClosed, londonStart, londonEnd, londonRequiredLevel, biasDirection === "bullish")
    : null
  const londonStats = isLondonFvg ? londonWindowStats(allClosed, londonStart, londonEnd) : { high: null, low: null, count: 0 }
  const fvgSweep = wantFvgSelection && !isLondonFvg
    ? fvgPoolSweep(base, biasDirection, opts.fvgPools, opts.fvgAnyPoolSide)
    : { labels: [] as string[], missing: [] as string[], swept: false }
  const fvgSweptLabels = isLondonFvg && londonSweepBar
    ? [`London swept ${biasDirection === "bullish" ? "ARL" : "ARH"} (Asian range)`]
    : fvgSweep.labels
  const fvgPoolDataMissing = fvgSweep.missing
  const fvgPoolSwept = isLondonFvg ? londonSweepBar != null : fvgSweep.swept
  const fvgSel = !wantFvgSelection
    ? null
    : isLondonFvg
      ? londonSweepBar
        ? selectLondonFvgCandidate(base, biasDirection, opts.fvgTimeframe, opts.skipPreMidnightFvgTouch, londonSweepBar, londonStart, exitTime)
        : { chosenFvg: null, rejectNote: "London 02:00–05:00 NY did not sweep the Asian range counter-bias side", candidatesCount: 0 }
      : selectFvgCandidate(base, biasDirection, opts.fvgTimeframe, opts.skipPreMidnightFvgTouch)
  const chosenFvg = fvgSel?.chosenFvg ?? null
  const fvgRejectNote = fvgSel?.rejectNote ?? ""
  const candidatesCount = fvgSel?.candidatesCount ?? 0


  const stReasons: string[] = []
  if (!asianComplete) {
    stReasons.push(`Asian 19:00–00:00 NY still forming (${asianStat?.count ?? 0}/60 5m bars closed so far)`)
    trace?.({ code: "asian-forming", label: "Asian session still forming", category: "data", detail: `${asianStat?.count ?? 0}/60 5m bars closed so far in 19:00–00:00 NY`, price: null, time: asianStart }, "stophunt")
    trace?.({ code: "asian-forming", label: "Asian session still forming", category: "data", detail: `${asianStat?.count ?? 0}/60 5m bars closed so far in 19:00–00:00 NY`, price: null, time: asianStart }, "fvg")
  } else if (!asianStat || asianStat.count < M2_MIN_ASIAN_BARS) {
    stReasons.push(`Asian has ${asianStat?.count ?? 0}/60 5m bars (need ≥${M2_MIN_ASIAN_BARS})`)
    trace?.({ code: "asian-bars", label: "Too few Asian bars", category: "data", detail: `Asian has ${asianStat?.count ?? 0}/60 5m bars (need ≥${M2_MIN_ASIAN_BARS})`, price: null, time: asianStart }, "stophunt")
    trace?.({ code: "asian-bars", label: "Too few Asian bars", category: "data", detail: `Asian has ${asianStat?.count ?? 0}/60 5m bars (need ≥${M2_MIN_ASIAN_BARS})`, price: null, time: asianStart }, "fvg")
  }
  if (!biasDirection) {
    stReasons.push(`Daily bias: ${biasDetail}`)
    const kind = biasBlockKind(base, opts)
    const gate: M2DiagGate = kind === "data"
      ? { code: "bias-data", label: "No bias — input data incomplete", category: "data", detail: biasDetail, price: null, time: midnight }
      : { code: "bias-none", label: "No bias — market gave no direction", category: "setup", detail: biasDetail, price: null, time: midnight }
    trace?.(gate, "stophunt")
    trace?.(gate, "fvg")
  }
  if (asianComplete && midO == null) {
    stReasons.push("00:00 NY 5m bar (O) not closed in dataset yet")
    trace?.({ code: "open-bar-missing", label: "No 00:00 NY open bar", category: "data", detail: "00:00 NY 5m bar (Daily Open O) not closed in dataset yet", price: null, time: midnight }, "stophunt")
    trace?.({ code: "open-bar-missing", label: "No 00:00 NY open bar", category: "data", detail: "00:00 NY 5m bar (Daily Open O) not closed in dataset yet", price: null, time: midnight }, "fvg")
  }
  for (const g of opts.quietPools) {
    const pv = poolByGroup.get(g)!
    if (arH == null || arL == null || pv.high == null || pv.low == null) {
      stReasons.push(`${pv.label} unavailable for quiet check (${pv.meta})`)
      trace?.({ code: "quiet-pool-data", label: "Quiet-check pool level missing", category: "data", detail: `${pv.label} unavailable for quiet check (${pv.meta})`, price: null, time: midnight }, "stophunt")
    } else if (!pv.quietOk) {
      const side = pv.highSweptInAsian ? `above ${pv.high.toFixed(2)} by $${(arH - pv.high).toFixed(2)}` : `below ${pv.low.toFixed(2)} by $${(pv.low - arL).toFixed(2)}`
      stReasons.push(`Asian was not quiet: AR swept ${pv.label} (${side})`)
      const level = pv.highSweptInAsian ? pv.high : pv.low
      trace?.({ code: "quiet-swept", label: "Asian not quiet — pool swept pre-midnight", category: "setup", detail: `Asian range took out ${pv.label} (${side}) before midnight`, price: level, time: firstAsianCrossTime(base, level, pv.highSweptInAsian) ?? midnight }, "stophunt")
    }
  }

  const fvgReasons: string[] = []
  if (!asianComplete) fvgReasons.push(`Asian 19:00–00:00 NY still forming (${asianStat?.count ?? 0}/60 closed so far)`)
  else if (!asianStat || asianStat.count < M2_MIN_ASIAN_BARS) fvgReasons.push(`Asian has ${asianStat?.count ?? 0}/60 5m bars (need ≥${M2_MIN_ASIAN_BARS})`)
  if (!biasDirection) fvgReasons.push(`Daily bias: ${biasDetail}`)
  if (asianComplete && midO == null) fvgReasons.push("00:00 NY 5m bar (O) not closed in dataset yet")
  if (isLondonFvg) {
    if (biasDirection && !londonSweepBar) {
      const bullSideL = biasDirection === "bullish"
      fvgReasons.push(`London 02:00–05:00 NY did not sweep ${bullSideL ? "Asian low" : "Asian high"} (counter-bias side of the Asian range)`)
      const fmtLvlL = (v: number | null) => (v != null ? v.toFixed(2) : "—")
      const crossedL = bullSideL
        ? londonStats.low != null && londonRequiredLevel != null && londonStats.low < londonRequiredLevel
        : londonStats.high != null && londonRequiredLevel != null && londonStats.high > londonRequiredLevel
      trace?.({ code: "london-no-sweep", label: "No London sweep of Asian range", category: "setup",
        detail: `London 02:00–05:00 NY did not sweep ${bullSideL ? "lows below" : "highs above"} the Asian range${londonRequiredLevel != null ? ` (${londonRequiredLevel.toFixed(2)})` : ""}` +
          ` · bias ${biasDirection} · Asian high ${fmtLvlL(arH)} / low ${fmtLvlL(arL)} · required ${bullSideL ? `low < ${fmtLvlL(londonRequiredLevel)}` : `high > ${fmtLvlL(londonRequiredLevel)}`} · window ${formatDateTimeNy(londonStart)} → ${formatClockNy(londonEnd)} NY · London high ${fmtLvlL(londonStats.high)} / low ${fmtLvlL(londonStats.low)} · crossed: ${crossedL ? "YES" : "no"}`,
        price: londonRequiredLevel, time: londonEnd,
        sweep: { biasDirection, anyPoolSide: false, requiredSide: bullSideL ? "lows" : "highs", poolLabel: "Asian range", poolHigh: arH, poolLow: arL, requiredLevel: londonRequiredLevel, windowStart: londonStart, windowEnd: londonEnd, windowHigh: londonStats.high, windowLow: londonStats.low, crossed: crossedL } }, "fvg")
    }
  } else if (opts.fvgPools.length === 0) {
    fvgReasons.push("Select at least one FVG liquidity pool group")
    trace?.({ code: "fvg-no-pools", label: "No FVG pool group selected", category: "config", detail: "Select at least one FVG liquidity pool group", price: null, time: midnight }, "fvg")
  } else if (fvgPoolDataMissing.length > 0) {
    fvgReasons.push(`Selected FVG pool level missing: ${fvgPoolDataMissing.join(", ")}`)
    trace?.({ code: "fvg-pool-data", label: "FVG pool level missing", category: "data", detail: `Selected FVG pool level missing: ${fvgPoolDataMissing.join(", ")}`, price: null, time: midnight }, "fvg")
  } else if (!fvgPoolSwept) {
    fvgReasons.push(opts.fvgAnyPoolSide
      ? "Asian 19:00–00:00 did not take out any selected liquidity pool (FVG branch needs a pool sweep)"
      : `Asian 19:00–00:00 did not sweep counter-bias liquidity (${biasDirection === "bullish" ? "lows below" : "highs above"} of selected pools)`)
    const pv0 = poolByGroup.get(opts.fvgPools[0])!
    const bullSide = biasDirection === "bullish"
    const level = bullSide ? pv0.low : pv0.high
    const crossedRequired = opts.fvgAnyPoolSide
      ? (arH != null && pv0.high != null && arH > pv0.high) || (arL != null && pv0.low != null && arL < pv0.low)
      : bullSide
        ? arL != null && level != null && arL < level
        : arH != null && level != null && arH > level
    const fmtLvl = (v: number | null) => (v != null ? v.toFixed(2) : "—")
    const sweepDetail = `Asian 19:00–00:00 NY did not sweep ${bullSide ? "lows below" : "highs above"} ${pv0.label}${level != null ? ` (${level.toFixed(2)})` : ""}` +
      ` · bias ${biasDirection ?? "none"} · ${pv0.label} high ${fmtLvl(pv0.high)} / low ${fmtLvl(pv0.low)} · required ${opts.fvgAnyPoolSide ? "sweep either side" : bullSide ? `low < ${fmtLvl(level)}` : `high > ${fmtLvl(level)}`} · window ${formatDateTimeNy(asianStart)} → ${formatClockNy(midnight)} NY · Asian high ${fmtLvl(arH)} / low ${fmtLvl(arL)} · crossed: ${crossedRequired ? "YES" : "no"}`
    trace?.({ code: "fvg-no-pool-sweep", label: "No counter-bias pool sweep in Asian", category: "setup", detail: sweepDetail, price: level, time: level != null ? firstAsianCrossTime(base, level, !bullSide) ?? midnight : midnight,
      sweep: { biasDirection, anyPoolSide: opts.fvgAnyPoolSide, requiredSide: opts.fvgAnyPoolSide ? "either" : bullSide ? "lows" : "highs", poolLabel: pv0.label, poolHigh: pv0.high, poolLow: pv0.low, requiredLevel: level, windowStart: asianStart, windowEnd: midnight, windowHigh: arH, windowLow: arL, crossed: crossedRequired } }, "fvg")
  }
  if (!chosenFvg) {
    fvgReasons.push(fvgRejectNote || "No FVG candidate")
    trace?.({ code: "fvg-no-candidate", label: "No qualifying Asian FVG", category: "setup", detail: fvgRejectNote || "No FVG candidate", price: null, time: midnight }, "fvg")
  }

  const stOk = stReasons.length === 0
  const fvgOk = fvgReasons.length === 0

  const context: M2Context = {
    dayKey,
    prevDay,
    asianStart,
    midnight,
    judasEnd,
    exitTime,
    asOf,
    phase,
    asianComplete,
    asian: {
      high: arH,
      low: arL,
      mid: arH != null && arL != null ? (arH + arL) / 2 : null,
      width: arH != null && arL != null ? arH - arL : null,
      count: asianStat?.count ?? 0,
      expected: 60,
    },
    midO,
    pools: { pdh, pdl, loHigh, loLow, nyHigh, nyLow, weekHigh, weekLow, pdBars: pd?.count ?? 0 },
    bias: {
      direction: biasDirection,
      source: opts.biasSource,
      detail: biasDetail,
      dailyBias,
      fourHourBias,
      dailyText,
      fourHourText,
    },
    adr5,
    adr5Detail,
    fvgCandidates: candidatesCount,
    selectedFvg: chosenFvg,
    fvgRejectNote,
    poolStatus,
    fvgSweptLabels,
    stophunt: {
      eligible: stOk,
      reasons: stReasons,
      summary: stOk
        ? `Asian stayed inside selected pools; Judas must sweep Asian ${biasDirection === "bullish" ? "low (ARL)" : "high (ARH)"}${opts.requireOpenCross ? ` and cross O (${midO?.toFixed(2)}) counter-bias` : ""}, then ${opts.stTrigger === "mss" ? "5m MSS close" : "Turtle Soup close back inside AR"}`
        : stReasons[0] ?? "Stophunt conditions not met",
    },
    fvg: {
      eligible: fvgOk,
      reasons: fvgReasons,
      summary: fvgOk && chosenFvg
        ? (isLondonFvg
          ? `London swept the Asian range counter-bias side → post-sweep ${chosenFvg.timeframe} ${chosenFvg.direction} FVG ${chosenFvg.lo.toFixed(2)}–${chosenFvg.hi.toFixed(2)} (CE ${chosenFvg.mid.toFixed(2)})`
          : `Asian swept ${fvgSweptLabels.join(" + ")} → ${chosenFvg.timeframe} ${chosenFvg.direction} FVG ${chosenFvg.lo.toFixed(2)}–${chosenFvg.hi.toFixed(2)} (CE ${chosenFvg.mid.toFixed(2)})`) +
          `${chosenFvg.preMidnightWickTapped ? " · wick tapped pre-midnight" : ""}`
        : fvgReasons[0] ?? "FVG branch conditions not met",
    },
  }

  const simBars = allClosed.filter((b) => b.time >= midnight && b.time < exitTime)
  return { context, allClosed, simBars }
}

function buildContextBundle(
  prepared: M2Bar[],
  dayKey: string,
  opts: ResolvedModule2Options,
  asOf: number,
  stamps?: { judasEnd: number; exitTime: number },
  scope: Module2BundleScope = "full",
  trace?: M2GateSink,
): InternalContextBundle {
  return buildContextBundleFromBase(computeDayBase(prepared, dayKey, asOf), dayKey, opts, asOf, stamps, scope, trace)
}

/* ------------------------------------------------------------------ */
/* Position management (shared by live map & backtest)                */
/* ------------------------------------------------------------------ */

interface PlanStep {
  price: number | null
  fraction: number
  closesRest: boolean
  label: string
}

interface ManagementConfig {
  steps: PlanStep[]
  targetLabel: string
}

function buildManagementConfig(
  direction: M2Direction,
  entry: number,
  stop: number,
  ctx: M2Context,
  opts: ResolvedModule2Options,
): ManagementConfig {
  const posDir = direction === "bullish" ? 1 : -1
  const risk = Math.abs(entry - stop)
  const fmtExit = `${String(opts.exitHour).padStart(2, "0")}:00 NY`
  switch (opts.targetMode) {
    case "ch11":
      return {
        steps: [
          { price: entry + posDir * opts.tp1Usd, fraction: 0.25, closesRest: false, label: `Ch 11 partial +$${opts.tp1Usd}/oz (25%)` },
          { price: entry + posDir * opts.tp2Usd, fraction: 0.75, closesRest: true, label: `Ch 11 main +$${opts.tp2Usd}/oz (remaining 75%)` },
        ],
        targetLabel: `Ch 11: 25% @ +$${opts.tp1Usd}/oz, 75% @ +$${opts.tp2Usd}/oz, flat ${fmtExit}`,
      }
    case "fixed-r":
      return {
        steps: [{ price: entry + posDir * opts.targetR * risk, fraction: 1, closesRest: true, label: `${opts.targetR}R target` }],
        targetLabel: `Fixed ${opts.targetR}R ($${(opts.targetR * risk).toFixed(2)}/oz), flat ${fmtExit}`,
      }
    case "liquidity": {
      const candidates: Array<{ label: string; price: number | null }> = direction === "bullish"
        ? [
            { label: "Asian High (ARH)", price: ctx.asian.high },
            { label: "PDH", price: ctx.pools.pdh },
            { label: "Prior Week High", price: ctx.pools.weekHigh },
          ]
        : [
            { label: "Asian Low (ARL)", price: ctx.asian.low },
            { label: "PDL", price: ctx.pools.pdl },
            { label: "Prior Week Low", price: ctx.pools.weekLow },
          ]
      const ahead = candidates
        .filter((c): c is { label: string; price: number } => c.price != null && posDir * (c.price - entry) > 0)
        .sort((a, b) => posDir * (a.price - entry) - posDir * (b.price - entry))
      const chosen = ahead[0] ?? null
      return {
        steps: chosen ? [{ price: chosen.price, fraction: 1, closesRest: true, label: `Liquidity target: ${chosen.label}` }] : [],
        targetLabel: chosen
          ? `Ch 11 liquidity target ${chosen.label} (${chosen.price.toFixed(2)}), flat ${fmtExit}`
          : `No Ch 11 liquidity pool ahead of entry — SL or ${fmtExit} flat`,
      }
    }
    case "adr5": {
      const level = ctx.adr5 != null && ctx.midO != null ? ctx.midO + posDir * ctx.adr5 : null
      const ahead = level != null && posDir * (level - entry) > 0
      return {
        steps: ahead && level != null ? [{ price: level, fraction: 0.7, closesRest: false, label: `5 ADR ref (70% off) @ ${level.toFixed(2)}` }] : [],
        targetLabel: ahead
          ? `70% off at O ± ADR5 (${level!.toFixed(2)}), rest SL / ${fmtExit} (our formula, not TradingView purple band)`
          : level != null
            ? `5 ADR ref (${level.toFixed(2)}) already passed at entry — SL / ${fmtExit} flat`
            : `5 ADR unavailable (ADR5 missing) — SL / ${fmtExit} flat`,
      }
    }
  }
}

interface ManageArgs {
  dayKey: string
  direction: M2Direction
  entrySimIndex: number
  entryPrice: number
  stopPrice: number
  signalBarTime: number // bar open time of signal/placement bar (for markers)
  judasExtreme: number
  atr5: number
  entryStyle: string
  branch: M2Branch
  fvgMeta: { timeframe: M2FvgTimeframe; lo: number; hi: number; mid: number } | null
  ctx: M2Context
  simBars: M2Bar[]
  opts: ResolvedModule2Options
  simCutoff: number // epoch seconds: bars must also satisfy time + 300 <= simCutoff
}

function managePosition(a: ManageArgs): M2Trade {
  const cfg = buildManagementConfig(a.direction, a.entryPrice, a.stopPrice, a.ctx, a.opts)
  const legs: M2ExitLeg[] = []
  let rem = 1
  let stepIdx = 0
  let tp1Hit = false
  let status: "open" | "closed" = "open"
  let exitTime: number | null = null
  let exitReason: string | null = null
  let lastBar: M2Bar | null = null

  for (let i = a.entrySimIndex; i < a.simBars.length; i++) {
    const b = a.simBars[i]
    if (b.time + M2_INTERVAL_SECONDS > a.simCutoff) break
    lastBar = b
    const slHit = a.direction === "bullish" ? b.low <= a.stopPrice : b.high >= a.stopPrice
    if (slHit) {
      const reason = legs.length > 0 ? "Stop loss on remaining position (SL-first, after earlier partial)" : "Stop loss"
      legs.push({ time: b.time, price: a.stopPrice, fraction: rem, label: reason })
      rem = 0
      status = "closed"
      exitTime = b.time
      exitReason = reason
      break
    }
    while (stepIdx < cfg.steps.length) {
      const st = cfg.steps[stepIdx]
      if (st.price == null) { stepIdx++; continue }
      const hit = a.direction === "bullish" ? b.high >= st.price : b.low <= st.price
      if (!hit) break
      const frac = st.closesRest ? rem : Math.min(rem, st.fraction)
      legs.push({ time: b.time, price: st.price, fraction: frac, label: st.label })
      if (stepIdx === 0) tp1Hit = true
      rem = st.closesRest ? 0 : Math.max(0, rem - frac)
      stepIdx++
      if (rem <= 1e-9 || st.closesRest) {
        status = "closed"
        exitTime = b.time
        exitReason = st.label
        break
      }
    }
    if (status === "closed") break
  }

  if (status === "open" && a.simCutoff >= a.ctx.exitTime) {
    const closeBar = lastBar
    const price = closeBar ? closeBar.close : a.entryPrice
    const label = `Lunch close before ${String(a.opts.exitHour).padStart(2, "0")}:00 NY`
    legs.push({ time: closeBar ? closeBar.time : a.ctx.exitTime - M2_INTERVAL_SECONDS, price, fraction: rem, label })
    rem = 0
    status = "closed"
    exitTime = closeBar ? closeBar.time : a.ctx.exitTime - M2_INTERVAL_SECONDS
    exitReason = label
  }

  const legFracSum = legs.reduce((s, l) => s + l.fraction, 0)
  const weightedExit = status === "closed" && legs.length && legFracSum > 0
    ? legs.reduce((s, l) => s + l.price * l.fraction, 0) / legFracSum
    : null

  return {
    dayKey: a.dayKey,
    branch: a.branch,
    branchLabel: a.branch === "fvg" ? `FVG (${a.opts.fvgTimeframe})` : `Stophunt (${a.opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"})`,
    direction: a.direction,
    dirSign: a.direction === "bullish" ? 1 : -1,
    entryStyle: a.entryStyle,
    signalTime: a.signalBarTime,
    entryTime: a.simBars[a.entrySimIndex].time,
    entryPrice: a.entryPrice,
    stopPrice: a.stopPrice,
    riskUsd: Math.abs(a.entryPrice - a.stopPrice),
    costPerOz: a.opts.costPerOz,
    atr5: a.atr5,
    judasExtreme: a.judasExtreme,
    targetLabel: cfg.targetLabel,
    status,
    legs,
    remainingFraction: status === "closed" ? 0 : rem,
    tp1Hit,
    exitTime,
    exitPrice: weightedExit,
    exitReason,
    markPrice: status === "closed" ? null : (lastBar?.close ?? a.entryPrice),
    lastEvalTime: lastBar ? lastBar.time : a.simBars[a.entrySimIndex].time,
    fvg: a.fvgMeta,
  }
}

/* ------------------------------------------------------------------ */
/* Branch simulators                                                  */
/* ------------------------------------------------------------------ */

function mssClose(bars: M2Bar[], gi: number, direction: M2Direction): boolean {
  if (gi < 3) return false
  const s = bars[gi]
  const p1 = bars[gi - 1]
  const p2 = bars[gi - 2]
  const p3 = bars[gi - 3]
  if (p1.time !== s.time - 300 || p2.time !== s.time - 600 || p3.time !== s.time - 900) return false
  if (direction === "bullish") return s.close > Math.max(p1.high, p2.high, p3.high)
  return s.close < Math.min(p1.low, p2.low, p3.low)
}

function atrAtIndex(atrArr: number[], allClosed: M2Bar[], gi: number): number {
  if (gi >= 0 && gi < atrArr.length && Number.isFinite(atrArr[gi]) && atrArr[gi] > 0) return atrArr[gi]
  return Math.max(1, gi >= 0 && gi < allClosed.length ? allClosed[gi].high - allClosed[gi].low : 3)
}

function simulateStophunt(
  bundle: InternalContextBundle,
  opts: ResolvedModule2Options,
  asOf: number,
  trace?: M2GateSink,
): M2BranchResult {
  const { context: ctx, allClosed, simBars } = bundle
  const label = `Stophunt / Turtle Soup (5m ${opts.stTrigger === "mss" ? "MSS" : "close inside AR"})`
  const enabled = opts.models !== "fvg"
  const base = { branch: "stophunt" as const, label, enabled, setupEligible: ctx.stophunt.eligible }
  if (!enabled) return { ...base, statusLabel: "OFF", detail: "Models filter is FVG only.", trade: null }
  if (!ctx.stophunt.eligible) {
    return { ...base, statusLabel: "NO SETUP", detail: ctx.stophunt.reasons.join(" · ") || ctx.stophunt.summary, trade: null }
  }

  const direction = ctx.bias.direction as M2Direction
  const bull = direction === "bullish"
  const arL = ctx.asian.low!
  const arH = ctx.asian.high!
  const midO = ctx.midO!
  const simCutoff = Math.min(asOf, ctx.exitTime)
  const atrArr = wilderAtrSeries(allClosed, 14)

  let crossedOpen = false
  let sweptAsian = false
  let judasExtreme = bull ? Infinity : -Infinity

  for (let i = 0; i < simBars.length; i++) {
    const b = simBars[i]
    if (b.time + M2_INTERVAL_SECONDS > simCutoff) break
    if (b.time >= ctx.judasEnd) break

    if (bull) judasExtreme = Math.min(judasExtreme, b.low)
    else judasExtreme = Math.max(judasExtreme, b.high)
    if (bull ? b.low < midO : b.high > midO) crossedOpen = true
    if (bull ? b.low < arL : b.high > arH) sweptAsian = true

    const gi = findTimeIndex(allClosed, b.time)
    const signalReady =
      b.time + M2_INTERVAL_SECONDS <= ctx.judasEnd &&
      sweptAsian &&
      (!opts.requireOpenCross || crossedOpen) &&
      (opts.stTrigger === "mss"
        ? mssClose(allClosed, gi, direction)
        : (bull ? b.close > arL : b.close < arH))

    if (!signalReady) continue

    const next = gi >= 0 && gi + 1 < allClosed.length ? allClosed[gi + 1] : null
    const atr5 = atrAtIndex(atrArr, allClosed, gi)
    const buffer = opts.stopBufferAtr * atr5
    const stopApprox = bull ? judasExtreme - buffer : judasExtreme + buffer

    if (!next || next.time !== b.time + M2_INTERVAL_SECONDS || next.time + M2_INTERVAL_SECONDS > simCutoff || simBars[i + 1]?.time !== next.time) {
      trace?.({ code: "sh-entry-bar-missing", label: "Signal confirmed — entry bar missing", category: "entry", detail: `${opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"} confirmed on the ${formatDateTimeNy(b.time)} NY bar but the next 5m entry bar is absent/gapped before the cutoff`, price: stopApprox, time: b.time + M2_INTERVAL_SECONDS }, "stophunt")
      return {
        ...base,
        statusLabel: "SIGNAL — NEXT 5M OPEN",
        detail: `${direction} ${opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"} confirmed on closed 5m (${formatClockNy(b.time)}–${formatClockNy(b.time + 300)} NY). Enters at next 5m open (${formatClockNy(b.time + 300)} NY); stop ref ${stopApprox.toFixed(2)}.`,
        trade: null,
        pendingEntryNote: `Signal confirmed; entry fills at next 5m open (approx SL ${stopApprox.toFixed(2)} until fill bar closes)`,
      }
    }

    const entryPrice = next.open
    const risk = bull ? entryPrice - stopApprox : stopApprox - entryPrice
    if (!(risk > 0.0001)) {
      trace?.({ code: "sh-gap-past-stop", label: "Next open gapped past stop anchor", category: "entry", detail: "Next 5m open gapped past stop anchor; no trade taken", price: entryPrice, time: next.time }, "stophunt")
      return { ...base, statusLabel: "SKIPPED", detail: "Next 5m open gapped past stop anchor; no trade taken.", trade: null }
    }
    const trade = managePosition({
      dayKey: ctx.dayKey,
      direction,
      entrySimIndex: i + 1,
      entryPrice,
      stopPrice: stopApprox,
      signalBarTime: b.time,
      judasExtreme,
      atr5,
      entryStyle: `${opts.stTrigger === "mss" ? "5m MSS" : "Turtle Soup"} market (next 5m open)`,
      branch: "stophunt",
      fvgMeta: null,
      ctx,
      simBars,
      opts,
      simCutoff,
    })
    return {
      ...base,
      statusLabel: trade.status === "open" ? "IN POSITION" : "TRADE CLOSED",
      detail: trade.status === "open"
        ? `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (SL ${trade.stopPrice.toFixed(2)}, risk $${trade.riskUsd.toFixed(2)}/oz) — open at last closed 5m ${trade.markPrice?.toFixed(2)} (mark ${tradeNetR(trade).toFixed(2)}R net).`
        : `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (${formatClockNy(trade.entryTime)} NY) — ${trade.exitReason} → ${tradeNetR(trade).toFixed(2)}R net.`,
      trade,
    }
  }

  const windowOver = asOf >= ctx.judasEnd
  let detail: string
  if (sweptAsian) {
    detail = `Judas swept Asian ${bull ? "low" : "high"} (extreme ${judasExtreme.toFixed(2)})` +
      `${crossedOpen ? ` and crossed O (${midO.toFixed(2)}) counter-bias` : ""}; ` +
      (windowOver
        ? `no valid ${opts.stTrigger === "mss" ? "MSS" : "re-entry close"} before ${formatClockNy(ctx.judasEnd)} NY cutoff.`
        : `waiting for ${opts.stTrigger === "mss" ? "5m MSS close" : `close back inside AR`}${!crossedOpen && opts.requireOpenCross ? " (open cross still pending)" : ""}.`)
  } else {
    detail = windowOver
      ? `Judas window (00:00–${formatClockNy(ctx.judasEnd)} NY) ended without sweeping Asian ${bull ? "low ARL " + arL.toFixed(2) : "high ARH " + arH.toFixed(2)}.`
      : `Watching Judas: ${bull ? "low ARL" : "high ARH"} ${bull ? arL.toFixed(2) : arH.toFixed(2)} not swept yet in 00:00–${formatClockNy(ctx.judasEnd)} NY.`
  }
  if (trace) {
    if (!sweptAsian) trace({ code: "sh-no-sweep", label: "No Judas sweep of Asian range", category: "setup", detail, price: bull ? arL : arH, time: ctx.judasEnd }, "stophunt")
    else if (opts.requireOpenCross && !crossedOpen) trace({ code: "sh-no-cross", label: "No counter-bias cross of Daily Open", category: "setup", detail, price: midO, time: ctx.judasEnd }, "stophunt")
    else trace({ code: "sh-no-trigger", label: opts.stTrigger === "mss" ? "No 5m MSS confirmation" : "No Turtle Soup re-entry close", category: "setup", detail, price: Number.isFinite(judasExtreme) ? judasExtreme : null, time: ctx.judasEnd }, "stophunt")
  }
  return { ...base, statusLabel: windowOver ? "NO ENTRY (WINDOW OVER)" : "WATCHING JUDAS", detail, trade: null }
}

function simulateFvg(
  bundle: InternalContextBundle,
  opts: ResolvedModule2Options,
  asOf: number,
  trace?: M2GateSink,
): M2BranchResult {
  const { context: ctx, allClosed, simBars } = bundle
  const label = `FVG ${opts.fvgTimeframe} (${opts.fvgEntry === "mss" ? "5m MSS after touch" : "Limit at CE"})${opts.fvgSweepMode === "london-range" ? " · London sweep" : ""}`
  const enabled = opts.models !== "stophunt"
  const base = { branch: "fvg" as const, label, enabled, setupEligible: ctx.fvg.eligible }
  if (!enabled) return { ...base, statusLabel: "OFF", detail: "Models filter is Stophunt only.", trade: null }
  if (!ctx.fvg.eligible || !ctx.selectedFvg) {
    return { ...base, statusLabel: "NO SETUP", detail: ctx.fvg.reasons.filter(Boolean).slice(0, 3).join(" · ") || ctx.fvg.summary, trade: null }
  }

  const f = ctx.selectedFvg
  const direction = f.direction
  const bull = direction === "bullish"
  const midO = ctx.midO!
  const fvgMeta = { timeframe: f.timeframe, lo: f.lo, hi: f.hi, mid: f.mid }
  const simCutoff = Math.min(asOf, ctx.exitTime)
  const atrArr = wilderAtrSeries(allClosed, 14)
  const wickNote = f.preMidnightWickTapped
    ? opts.fvgSweepMode === "london-range"
      ? " (note: FVG wick was tapped after confirmation)"
      : " (note: FVG wick was tapped before midnight)"
    : ""
  const isLondonFvg = opts.fvgSweepMode === "london-range"
  const londonStart = nyEpoch(ctx.dayKey, 2, 0)
  const londonEnd = nyEpoch(ctx.dayKey, 5, 0)
  const londonSweepBar = isLondonFvg && ctx.asian.low != null && ctx.asian.high != null
    ? findLondonSweepBar(allClosed, londonStart, londonEnd, bull ? ctx.asian.low! : ctx.asian.high!, bull)
    : null
  const windowEnd = isLondonFvg ? ctx.exitTime : ctx.judasEnd

  if (opts.fvgEntry === "mss") {
    let crossedOpen = false
    let fvgTouched = false
    let judasExtreme = bull ? Infinity : -Infinity

    for (let i = 0; i < simBars.length; i++) {
      const b = simBars[i]
      if (b.time + M2_INTERVAL_SECONDS > simCutoff) break
      if (isLondonFvg) {
        if (b.time >= londonStart) {
          if (bull) judasExtreme = Math.min(judasExtreme, b.low)
          else judasExtreme = Math.max(judasExtreme, b.high)
        }
        if (!londonSweepBar || b.time < londonSweepBar.time) continue
        if (bull ? b.low < midO : b.high > midO) crossedOpen = true
        if (b.time + M2_INTERVAL_SECONDS >= f.confirmTime && b.low <= f.hi && b.high >= f.lo) fvgTouched = true
      } else {
        if (b.time >= ctx.judasEnd) break
        if (bull) judasExtreme = Math.min(judasExtreme, b.low)
        else judasExtreme = Math.max(judasExtreme, b.high)
        if (bull ? b.low < midO : b.high > midO) crossedOpen = true
        if (b.low <= f.hi && b.high >= f.lo) fvgTouched = true
      }

      const gi = findTimeIndex(allClosed, b.time)
      const signalReady =
        (isLondonFvg ? b.time + M2_INTERVAL_SECONDS >= f.confirmTime : b.time + M2_INTERVAL_SECONDS <= ctx.judasEnd) &&
        fvgTouched &&
        (!opts.requireOpenCross || crossedOpen) &&
        mssClose(allClosed, gi, direction)

      if (!signalReady) continue

      const next = gi >= 0 && gi + 1 < allClosed.length ? allClosed[gi + 1] : null
      const atr5 = atrAtIndex(atrArr, allClosed, gi)
      const buffer = opts.stopBufferAtr * atr5
      const anchor = opts.slAnchor === "fvg-edge" ? (bull ? f.lo : f.hi) : judasExtreme
      const stopApprox = bull ? anchor - buffer : anchor + buffer

      if (!next || next.time !== b.time + M2_INTERVAL_SECONDS || next.time + M2_INTERVAL_SECONDS > simCutoff || simBars[i + 1]?.time !== next.time) {
        trace?.({ code: "fvg-entry-bar-missing", label: "Signal confirmed — entry bar missing", category: "entry", detail: `FVG touch + MSS confirmed on the ${formatDateTimeNy(b.time)} NY bar but the next 5m entry bar is absent/gapped before the cutoff`, price: stopApprox, time: b.time + M2_INTERVAL_SECONDS }, "fvg")
        return {
          ...base,
          statusLabel: "SIGNAL — NEXT 5M OPEN",
          detail: `${direction} FVG touch + 5m MSS confirmed on closed bar (${formatClockNy(b.time)}–${formatClockNy(b.time + 300)} NY). Enters at next 5m open; SL ref ${stopApprox.toFixed(2)}.`,
          trade: null,
          pendingEntryNote: `FVG MSS signal confirmed; enters at next 5m open (SL ref ${stopApprox.toFixed(2)})`,
        }
      }
      const entryPrice = next.open
      const risk = bull ? entryPrice - stopApprox : stopApprox - entryPrice
      if (!(risk > 0.0001)) {
        trace?.({ code: "fvg-gap-past-stop", label: "Next open gapped past stop anchor", category: "entry", detail: "Next 5m open gapped past FVG stop anchor; no trade taken", price: entryPrice, time: next.time }, "fvg")
        return { ...base, statusLabel: "SKIPPED", detail: "Next 5m open gapped past FVG stop anchor; no trade taken.", trade: null }
      }
      const trade = managePosition({
        dayKey: ctx.dayKey,
        direction,
        entrySimIndex: i + 1,
        entryPrice,
        stopPrice: stopApprox,
        signalBarTime: b.time,
        judasExtreme,
        atr5,
        entryStyle: `FVG ${f.timeframe} touch + 5m MSS (next 5m open)`,
        branch: "fvg",
        fvgMeta,
        ctx,
        simBars,
        opts,
        simCutoff,
      })
      return {
        ...base,
        statusLabel: trade.status === "open" ? "IN POSITION" : "TRADE CLOSED",
        detail: trade.status === "open"
          ? `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (SL ${trade.stopPrice.toFixed(2)}, risk $${trade.riskUsd.toFixed(2)}/oz) — open at last closed 5m ${trade.markPrice?.toFixed(2)} (mark ${tradeNetR(trade).toFixed(2)}R net).`
          : `${direction === "bullish" ? "LONG" : "SHORT"} @ ${trade.entryPrice.toFixed(2)} (${formatClockNy(trade.entryTime)} NY) — ${trade.exitReason} → ${tradeNetR(trade).toFixed(2)}R net.`,
        trade,
      }
    }

    const windowOver = isLondonFvg ? asOf >= ctx.exitTime : asOf >= ctx.judasEnd
    const missingSteps: string[] = []
    if (opts.requireOpenCross && !crossedOpen) missingSteps.push(`counter-bias cross of O (${midO.toFixed(2)})`)
    if (!fvgTouched) missingSteps.push(`touch of FVG ${f.lo.toFixed(2)}–${f.hi.toFixed(2)}`)
    missingSteps.push(`5m MSS close`)
    const detail = windowOver
      ? `Window ended without FVG+MSS entry (${missingSteps.join(" / ")} not completed by ${formatClockNy(windowEnd)} NY).${wickNote}`
      : `${isLondonFvg ? "London setup" : "Judas"} needs ${missingSteps.join(" → ")}.${wickNote}`
    if (trace) {
      if (opts.requireOpenCross && !crossedOpen) trace({ code: "fvg-no-cross", label: "No counter-bias cross of Daily Open", category: "setup", detail, price: midO, time: windowEnd }, "fvg")
      else if (!fvgTouched) trace({ code: "fvg-no-touch", label: "FVG never touched in Judas window", category: "setup", detail: isLondonFvg ? `FVG ${f.lo.toFixed(2)}–${f.hi.toFixed(2)} never touched after its ${formatClockNy(f.confirmTime)} NY confirmation` : `FVG ${f.lo.toFixed(2)}–${f.hi.toFixed(2)} never touched in 00:00–${formatClockNy(ctx.judasEnd)} NY`, price: f.mid, time: windowEnd }, "fvg")
      else trace({ code: "fvg-no-mss", label: "No 5m MSS confirmation after FVG touch", category: "setup", detail, price: Number.isFinite(judasExtreme) ? judasExtreme : null, time: windowEnd }, "fvg")
    }
    return { ...base, statusLabel: windowOver ? "NO ENTRY (WINDOW OVER)" : isLondonFvg ? "WATCHING LONDON" : "WATCHING JUDAS", detail, trade: null }
  }

  // fvgEntry === "limit-ce": arm at close of first Judas bar crossing midO counter-bias.
  let order: { placedTime: number; placedBarTime: number; stopPrice: number; atr5: number } | null = null
  for (let i = 0; i < simBars.length; i++) {
    const b = simBars[i]
    if (b.time + M2_INTERVAL_SECONDS > simCutoff) break

    if (!order) {
      if (!isLondonFvg && (b.time >= ctx.judasEnd || b.time + M2_INTERVAL_SECONDS > ctx.judasEnd)) break
      if (isLondonFvg && (!londonSweepBar || b.time < londonSweepBar.time || b.time + M2_INTERVAL_SECONDS < f.confirmTime)) continue
      const crossOpen = bull ? b.low < midO : b.high > midO
      if (!crossOpen) continue
      const gi = findTimeIndex(allClosed, b.time)
      const atr5 = atrAtIndex(atrArr, allClosed, gi)
      const buffer = opts.stopBufferAtr * atr5
      // Conservative reference extreme including arming bar low/high.
      let extreme = bull ? b.low : b.high
      for (const pb of simBars) {
        if (pb.time >= b.time) break
        if (isLondonFvg && pb.time < londonStart) continue
        if (bull) extreme = Math.min(extreme, pb.low)
        else extreme = Math.max(extreme, pb.high)
      }
      const anchor = opts.slAnchor === "fvg-edge" ? (bull ? f.lo : f.hi) : extreme
      const stopPrice = bull ? anchor - buffer : anchor + buffer
      const risk = bull ? f.mid - stopPrice : stopPrice - f.mid
      if (!(risk > 0.01)) {
        trace?.({ code: "limit-anchor-invalid", label: "Limit SL anchor invalid", category: "entry", detail: "Limit SL anchor sat on wrong side of FVG CE; order skipped", price: f.mid, time: b.time + M2_INTERVAL_SECONDS }, "fvg")
        return { ...base, statusLabel: "NO LIMIT PLACED", detail: "Limit SL anchor sat on wrong side of FVG CE; order skipped.", trade: null }
      }
      order = { placedTime: b.time + M2_INTERVAL_SECONDS, placedBarTime: b.time, stopPrice, atr5 }
      continue
    }

    // Order active on bars opening after placement close and before cutoff.
    if (b.time < order.placedTime) continue
    if (!isLondonFvg && b.time >= ctx.judasEnd) break
    const limitHit = bull ? b.low <= f.mid : b.high >= f.mid
    if (!limitHit) continue

    const trade = managePosition({
      dayKey: ctx.dayKey,
      direction,
      entrySimIndex: i,
      entryPrice: f.mid,
      stopPrice: order.stopPrice,
      signalBarTime: order.placedBarTime,
      judasExtreme: bull ? f.lo : f.hi,
      atr5: order.atr5,
      entryStyle: `FVG limit at CE (${f.mid.toFixed(2)})`,
      branch: "fvg",
      fvgMeta,
      ctx,
      simBars,
      opts,
      simCutoff,
    })
    return {
      ...base,
      statusLabel: trade.status === "open" ? "IN POSITION" : "TRADE CLOSED",
      detail: trade.status === "open"
        ? `Limit filled @ ${trade.entryPrice.toFixed(2)} (SL ${trade.stopPrice.toFixed(2)}, risk $${trade.riskUsd.toFixed(2)}/oz) — open at last closed 5m ${trade.markPrice?.toFixed(2)} (mark ${tradeNetR(trade).toFixed(2)}R net).`
        : `Limit filled @ ${trade.entryPrice.toFixed(2)} (${formatClockNy(trade.entryTime)} NY) — ${trade.exitReason} → ${tradeNetR(trade).toFixed(2)}R net.`,
      trade,
    }
  }

  if (order && simCutoff < windowEnd) {
    trace?.({ code: "limit-resting", label: "Limit resting — not yet filled", category: "entry", detail: `Limit at FVG CE ${f.mid.toFixed(2)} armed and resting unfilled at the evaluation cutoff`, price: f.mid, time: order.placedTime }, "fvg")
    return {
      ...base,
      statusLabel: "LIMIT RESTING",
      detail: `Limit at FVG CE ${f.mid.toFixed(2)} active after ${formatClockNy(order.placedTime)} NY close; unfilled order cancels at ${formatClockNy(windowEnd)} NY (${formatClockBorama(windowEnd)} Borama).`,
      trade: null,
      workingOrder: {
        branch: "fvg",
        direction,
        limitPrice: f.mid,
        stopPrice: order.stopPrice,
        placedTime: order.placedTime,
        cancelTime: windowEnd,
        label: `FVG CE limit`,
      },
    }
  }

  if (trace) {
    if (order) trace({ code: "limit-unfilled", label: "Limit at CE never filled", category: "entry", detail: `Limit at FVG CE ${f.mid.toFixed(2)} armed at ${formatClockNy(order.placedTime)} NY but price never traded there before the ${formatClockNy(windowEnd)} NY cancel`, price: f.mid, time: windowEnd }, "fvg")
    else trace({ code: "limit-no-arm", label: "Limit never armed — no cross of Daily Open", category: "setup", detail: `Waiting for Judas to cross Daily Open O (${midO.toFixed(2)}) counter-bias by ${formatClockNy(windowEnd)} NY to arm limit at CE ${f.mid.toFixed(2)}`, price: midO, time: windowEnd }, "fvg")
  }
  return {
    ...base,
    statusLabel: order ? "LIMIT EXPIRED" : "WATCHING JUDAS",
    detail: order
      ? `FVG limit at CE ${f.mid.toFixed(2)} did not fill before ${formatClockNy(windowEnd)} NY and was cancelled.`
      : `Waiting for Judas to cross Daily Open O (${midO.toFixed(2)}) counter-bias (${bull ? "below" : "above"} O) by ${formatClockNy(windowEnd)} NY to arm limit at CE ${f.mid.toFixed(2)}.`,
    trade: null,
  }
}

/* ------------------------------------------------------------------ */
/* Single-day analysis & small backtest on loaded closed 5m history   */
/* ------------------------------------------------------------------ */

export function analyzePreparedDay(
  prepared: M2Bar[],
  dayKey: string,
  opts: ResolvedModule2Options,
  asOf: number,
  stamps?: { judasEnd: number; exitTime: number },
  scope: Module2BundleScope = "full",
  base?: Module2EngineBase,
  trace?: M2GateSink,
): M2DayAnalysis {
  const bundle = base
    ? buildContextBundleFromBase(base, dayKey, opts, asOf, stamps, scope, trace)
    : buildContextBundle(prepared, dayKey, opts, asOf, stamps, scope, trace)
  const branches: M2BranchResult[] = []
  if (opts.models !== "stophunt") branches.push(simulateFvg(bundle, opts, asOf, trace))
  if (opts.models !== "fvg") branches.push(simulateStophunt(bundle, opts, asOf, trace))

  const trades = branches.map((b) => b.trade).filter((t): t is M2Trade => t != null)
  trades.sort((a, b) => a.entryTime - b.entryTime || (a.branch === "fvg" ? -1 : 1))
  const trade = trades[0] ?? null
  const workingOrder = trade ? null : (branches.find((b) => b.workingOrder)?.workingOrder ?? null)

  let statusLabel = "NO SETUP"
  let summaryReason = ""
  const ctx = bundle.context
  if (trade) {
    statusLabel = trade.status === "open" ? "IN POSITION" : "TRADE CLOSED"
    summaryReason = trade.status === "open"
      ? `${trade.branchLabel}: ${trade.direction} position open from ${formatClockNy(trade.entryTime)} NY (${trade.entryPrice.toFixed(2)}), SL ${trade.stopPrice.toFixed(2)}, mark at last closed 5m (${trade.markPrice?.toFixed(2)}).`
      : `${trade.branchLabel}: ${trade.direction} closed (${trade.exitReason}), net ${tradeNetR(trade).toFixed(2)}R after $${trade.costPerOz}/oz cost.`
  } else if (branches.some((b) => b.pendingEntryNote)) {
    statusLabel = "SETUP SIGNALED"
    summaryReason = branches.find((b) => b.pendingEntryNote)?.pendingEntryNote ?? "Signal confirmed."
  } else if (workingOrder) {
    statusLabel = "LIMIT RESTING"
    summaryReason = `Limit order working at ${workingOrder.limitPrice.toFixed(2)}, SL ${workingOrder.stopPrice.toFixed(2)}, cancels ${formatClockNy(workingOrder.cancelTime)} NY.`
  } else if (!ctx.asianComplete) {
    statusLabel = ctx.phase === "pre-asian" ? "BEFORE ASIAN" : "ASIAN FORMING"
    summaryReason = `Session for NY midnight ${dayKey}: Asian 19:00–00:00 NY runs ${formatDateTimeNy(ctx.asianStart)} to ${formatDateTimeNy(ctx.midnight)} (${formatClockBorama(ctx.asianStart)}–${formatClockBorama(ctx.midnight)} Borama). Branches confirm on closed 5m bars once midnight arrives.`
  } else {
    statusLabel = asOf >= ctx.exitTime ? "NO TRADE TODAY" : "NO ENTRY YET"
    summaryReason = branches.length
      ? branches.map((b) => `${b.branch === "fvg" ? "FVG" : "Stophunt"}: ${b.statusLabel === "NO SETUP" ? b.detail : b.detail}`).join("  |  ")
      : "No models enabled."
  }

  return { dayKey, asOf, context: ctx, branches, trade, workingOrder, statusLabel, summaryReason }
}

/** Internal (validated options): full day analysis sharing a precomputed base. */
export function analyzeModule2DayWithBase(
  bars: M2Bar[],
  dayKey: string,
  opts: ResolvedModule2Options,
  asOf: number,
  base: Module2EngineBase,
  stamps?: { judasEnd: number; exitTime: number },
  scope: Module2BundleScope = "full",
): M2DayAnalysis {
  return analyzePreparedDay(prepareModule2Bars(bars), dayKey, opts, asOf, stamps, scope, base)
}

export function analyzeModule2Day(
  bars: M2Bar[],
  dayKey: string,
  options: Partial<Module2Options> = {},
  asOf?: number,
): M2DayAnalysis {
  const opts = resolveModule2Options(options)
  const prepared = prepareModule2Bars(bars)
  const latestClose = prepared.length ? prepared[prepared.length - 1].time + M2_INTERVAL_SECONDS : nyEpoch(dayKey, opts.exitHour, 0)
  const clock = asOf ?? options.asOf ?? latestClose
  return analyzePreparedDay(prepared, dayKey, opts, clock)
}

export interface M2BacktestSummary {
  daysTested: number
  tradesTaken: number
  daysNoTrade: number
  wins: number
  losses: number
  winRate: number
  avgNetR: number
  sumNetR: number
  sumGrossR: number
  profitFactor: number | null
  maxDrawdownR: number
  medianStopUsd: number | null
  tp1Rate: number
  fvgTrades: number
  stTrades: number
  firstDay: string | null
  lastDay: string | null
  costPerOz: number
  tpModeLabel: string
  universeNote: string
  noTradeReasons: Array<{ reason: string; count: number }>
  trades: M2Trade[]
}

/**
 * First data gate that keeps a weekday out of the backtest, or null when the
 * day is testable. Shared verbatim by backtestModule2 and the diagnostic so
 * both always agree on which days count (predicates unchanged).
 */
function classifyTestableDay(
  prepared: M2Bar[],
  dayKey: string,
  opts: ResolvedModule2Options,
  dataAsOf: number,
  minBarTime: number,
): M2DiagGate | null {
  const midnight = nyEpoch(dayKey, 0, 0)
  const asianStart = nyEpoch(addDaysDate(dayKey, -1), M2_ASIAN_START_HOUR, 0)
  const exitTime = nyEpoch(dayKey, opts.exitHour, 0)
  if (exitTime > dataAsOf) {
    return { code: "day-after-data", label: "Session not fully in loaded data", category: "data", detail: `Session needs bars through the ${formatClockNy(exitTime)} NY exit; loaded data ends ${formatDateTimeNy(dataAsOf)} NY`, price: null, time: exitTime }
  }
  if (exitTime <= minBarTime) {
    return { code: "day-before-data", label: "Session before loaded data", category: "data", detail: `Session ends ${formatDateTimeNy(exitTime)} NY, at or before the first loaded bar ${formatDateTimeNy(minBarTime)} NY`, price: null, time: exitTime }
  }
  const asianCount = statsBetween(prepared, asianStart, midnight)?.count ?? 0
  if (asianCount < M2_MIN_ASIAN_BARS) {
    return { code: "day-asian-bars", label: "Too few Asian-session bars", category: "data", detail: `${asianCount} of 60 5m slots present in 19:00–00:00 NY (need ≥${M2_MIN_ASIAN_BARS})`, price: null, time: asianStart }
  }
  const dayCount = statsBetween(prepared, midnight, exitTime)?.count ?? 0
  const minDayBars = opts.exitHour * 10 // 120 of 144 five-minute slots at 12h
  if (dayCount < minDayBars) {
    return { code: "day-bars", label: "Too few day-session bars", category: "data", detail: `${dayCount} 5m bars in 00:00–${formatClockNy(exitTime)} NY (need ≥${minDayBars})`, price: null, time: midnight }
  }
  if (findTimeIndex(prepared, midnight) < 0) {
    return { code: "day-open-bar", label: "No 00:00 NY bar", category: "data", detail: "No 5m bar opens at 00:00 NY (Daily Open missing)", price: null, time: midnight }
  }
  return null
}

export function backtestModule2(bars: M2Bar[], options: Partial<Module2Options> = {}): M2BacktestSummary {
  const opts = resolveModule2Options(options)
  const prepared = prepareModule2Bars(bars)
  const trades: M2Trade[] = []
  const reasonCounts = new Map<string, number>()
  const dataAsOf = prepared.length ? prepared[prepared.length - 1].time + M2_INTERVAL_SECONDS : 0

  let daysTested = 0
  let firstDay: string | null = null
  let lastDay: string | null = null

  if (prepared.length) {
    const minDate = nyWallParts(prepared[0].time).date
    const maxDate = nyWallParts(prepared[prepared.length - 1].time).date
    const minBarTime = prepared[0].time
    for (let d = minDate; d <= maxDate; d = addDaysDate(d, 1)) {
      if (!isWeekdayDate(d)) continue
      const exitTime = nyEpoch(d, opts.exitHour, 0)
      // Only sessions whose full 00:00 -> exit window has closed in data.
      if (classifyTestableDay(prepared, d, opts, dataAsOf, minBarTime)) continue

      const res = analyzePreparedDay(prepared, d, opts, exitTime)
      daysTested++
      if (res.trade && res.trade.status === "closed") {
        trades.push(res.trade)
        if (!firstDay || d < firstDay) firstDay = d
        if (!lastDay || d > lastDay) lastDay = d
      } else {
        const why = res.branches.length
          ? (res.branches.find((b) => b.enabled && b.setupEligible) ? "Setup present but no entry before cutoff" : res.branches[0].detail.slice(0, 90))
          : "No models enabled"
        reasonCounts.set(why, (reasonCounts.get(why) ?? 0) + 1)
      }
    }
  }

  trades.sort((a, b) => (a.exitTime ?? a.entryTime) - (b.exitTime ?? b.entryTime))
  const n = trades.length
  const netRs = trades.map(tradeNetR)
  const wins = netRs.filter((r) => r > 0).length
  const losses = netRs.filter((r) => r < 0).length
  const sumNetR = netRs.reduce((a, b) => a + b, 0)
  const sumGrossR = trades.reduce((s, t) => s + tradeGrossMovePerOz(t) / t.riskUsd, 0)
  const posSum = netRs.filter((r) => r > 0).reduce((a, b) => a + b, 0)
  const negSumAbs = Math.abs(netRs.filter((r) => r < 0).reduce((a, b) => a + b, 0))
  const profitFactor = negSumAbs > 0 ? posSum / negSumAbs : (posSum > 0 ? null : 0)

  let equity = 0
  let peak = 0
  let maxDrawdownR = 0
  for (const r of netRs) {
    equity += r
    if (equity > peak) peak = equity
    const dd = peak - equity
    if (dd > maxDrawdownR) maxDrawdownR = dd
  }

  const stopsSorted = trades.map((t) => t.riskUsd).sort((a, b) => a - b)
  const medianStopUsd = stopsSorted.length
    ? (stopsSorted.length % 2 ? stopsSorted[(stopsSorted.length - 1) / 2] : (stopsSorted[stopsSorted.length / 2 - 1] + stopsSorted[stopsSorted.length / 2]) / 2)
    : null

  const noTradeReasons = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)

  const sampleDay = n ? trades[0].targetLabel : buildManagementConfigLabelPreview(opts)

  return {
    daysTested,
    tradesTaken: n,
    daysNoTrade: daysTested - n,
    wins,
    losses,
    winRate: n ? (wins / n) * 100 : 0,
    avgNetR: n ? sumNetR / n : 0,
    sumNetR,
    sumGrossR,
    profitFactor,
    maxDrawdownR,
    medianStopUsd,
    tp1Rate: n ? (trades.filter((t) => t.tp1Hit).length / n) * 100 : 0,
    fvgTrades: trades.filter((t) => t.branch === "fvg").length,
    stTrades: trades.filter((t) => t.branch === "stophunt").length,
    firstDay,
    lastDay,
    costPerOz: opts.costPerOz,
    tpModeLabel: sampleDay,
    universeNote: `Completed Mon–Fri NY sessions with ≥${M2_MIN_ASIAN_BARS}/60 Asian (19:00–00:00 NY) 5m bars and ≥${opts.exitHour * 10} closed 5m bars in 00:00–${String(opts.exitHour).padStart(2, "0")}:00 NY. Signals on closed 5m; market entries next contiguous 5m open; SL-first on each bar; original SL kept; flat before ${String(opts.exitHour).padStart(2, "0")}:00 NY; $${opts.costPerOz}/oz round-trip cost subtracted once per trade. Max 1 trade/day.`,
    noTradeReasons,
    trades,
  }
}

/* ------------------------------------------------------------------ */
/* "Why no signal?" history diagnostic                                 */
/* ------------------------------------------------------------------ */

export type M2DiagFamily = "stophunt" | "fvg-mss" | "fvg-limitce"

export interface M2FamilyDiagnostic {
  family: M2DiagFamily
  outcome: "signal" | "blocked"
  /** First blocking gate when blocked (from the actual evaluation); null on signal. */
  gate: M2DiagGate | null
  /** Engine branch detail narration for the day. */
  detail: string
  trade: {
    direction: M2Direction
    entryTime: number
    entryPrice: number
    stopPrice: number
    status: "open" | "closed"
    exitTime: number | null
    exitPrice: number | null
    exitReason: string | null
  } | null
}

export interface M2DayDiagnostic {
  dayKey: string
  testable: boolean
  /** Data gate when the day is not testable (same classification the backtest applies). */
  dayGate: M2DiagGate | null
  /** Per-family outcomes; empty on non-testable days. */
  families: M2FamilyDiagnostic[]
}

export interface M2HistoryDiagnostic {
  days: M2DayDiagnostic[]
  totals: {
    weekdaysInRange: number
    testableDays: number
    dataBlockedDays: number
    perFamily: Record<M2DiagFamily, {
      signalDays: number
      blockedDays: number
      reasons: Array<{ code: string; label: string; category: M2DiagCategory; count: number }>
    }>
  }
}

/**
 * For every NY weekday in the loaded bars and each family (Stophunt, FVG-MSS,
 * FVG-LimitCE) under the given settings: either the signal (entered trade) or
 * the FIRST rule that blocked it, taken from the actual evaluation gates.
 * Days the backtest would skip surface once with their data gate. Purely
 * additive: evaluation itself is unchanged (the trace sink only observes).
 */
export function diagnoseModule2History(bars: M2Bar[], options: Partial<Module2Options> = {}): M2HistoryDiagnostic {
  const opts = resolveModule2Options(options)
  const prepared = prepareModule2Bars(bars)
  const days: M2DayDiagnostic[] = []
  const perFamily: M2HistoryDiagnostic["totals"]["perFamily"] = {
    stophunt: { signalDays: 0, blockedDays: 0, reasons: [] },
    "fvg-mss": { signalDays: 0, blockedDays: 0, reasons: [] },
    "fvg-limitce": { signalDays: 0, blockedDays: 0, reasons: [] },
  }
  const reasonMaps = new Map<M2DiagFamily, Map<string, { code: string; label: string; category: M2DiagCategory; count: number }>>()
  for (const f of ["stophunt", "fvg-mss", "fvg-limitce"] as const) reasonMaps.set(f, new Map())

  if (prepared.length) {
    const dataAsOf = prepared[prepared.length - 1].time + M2_INTERVAL_SECONDS
    const minBarTime = prepared[0].time
    const minDate = nyWallParts(prepared[0].time).date
    const maxDate = nyWallParts(prepared[prepared.length - 1].time).date
    const variants: Array<{ family: M2DiagFamily; opts: ResolvedModule2Options; scope: Module2BundleScope }> = [
      { family: "stophunt", opts: { ...opts, models: "stophunt" }, scope: "stophunt" },
      { family: "fvg-mss", opts: { ...opts, models: "fvg", fvgEntry: "mss" }, scope: "fvg" },
      { family: "fvg-limitce", opts: { ...opts, models: "fvg", fvgEntry: "limit-ce" }, scope: "fvg" },
    ]
    for (let d = minDate; d <= maxDate; d = addDaysDate(d, 1)) {
      if (!isWeekdayDate(d)) continue
      const dayGate = classifyTestableDay(prepared, d, opts, dataAsOf, minBarTime)
      if (dayGate) {
        days.push({ dayKey: d, testable: false, dayGate, families: [] })
        continue
      }
      const exitTime = nyEpoch(d, opts.exitHour, 0)
      const judasEnd = nyEpoch(d, opts.judasEndHour, 0)
      const base = computeDayBase(prepared, d, exitTime)
      const families: M2FamilyDiagnostic[] = []
      for (const v of variants) {
        const events: Array<{ gate: M2DiagGate; branch: "stophunt" | "fvg" }> = []
        const sink: M2GateSink = (gate, branch) => { events.push({ gate, branch }) }
        const res = analyzePreparedDay(prepared, d, v.opts, exitTime, { judasEnd, exitTime }, v.scope, base, sink)
        const br = res.branches[0] ?? null
        const famBranch: "stophunt" | "fvg" = v.family === "stophunt" ? "stophunt" : "fvg"
        if (br?.trade) {
          families.push({
            family: v.family,
            outcome: "signal",
            gate: null,
            detail: br.detail,
            trade: {
              direction: br.trade.direction,
              entryTime: br.trade.entryTime,
              entryPrice: br.trade.entryPrice,
              stopPrice: br.trade.stopPrice,
              status: br.trade.status,
              exitTime: br.trade.exitTime,
              exitPrice: br.trade.exitPrice,
              exitReason: br.trade.exitReason,
            },
          })
          perFamily[v.family].signalDays++
        } else {
          const gate: M2DiagGate = events.find((e) => e.branch === famBranch)?.gate
            ?? (br?.workingOrder
              ? { code: "limit-resting", label: "Limit resting — not yet filled", category: "entry", detail: br.detail, price: br.workingOrder.limitPrice, time: br.workingOrder.placedTime }
              : { code: "no-entry-recorded", label: "No entry", category: "setup", detail: br?.detail ?? "No branch result", price: null, time: null })
          families.push({ family: v.family, outcome: "blocked", gate, detail: br?.detail ?? "", trade: null })
          perFamily[v.family].blockedDays++
          const m = reasonMaps.get(v.family)!
          const cur = m.get(gate.code)
          if (cur) cur.count++
          else m.set(gate.code, { code: gate.code, label: gate.label, category: gate.category, count: 1 })
        }
      }
      days.push({ dayKey: d, testable: true, dayGate: null, families })
    }
  }

  for (const f of ["stophunt", "fvg-mss", "fvg-limitce"] as const) {
    perFamily[f].reasons = [...reasonMaps.get(f)!.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code))
  }
  const testableDays = days.filter((d) => d.testable).length
  return {
    days,
    totals: {
      weekdaysInRange: days.length,
      testableDays,
      dataBlockedDays: days.length - testableDays,
      perFamily,
    },
  }
}

function buildManagementConfigLabelPreview(opts: ResolvedModule2Options): string {
  switch (opts.targetMode) {
    case "ch11": return `Ch 11: 25% @ +$${opts.tp1Usd}/oz, 75% @ +$${opts.tp2Usd}/oz, flat ${opts.exitHour}:00 NY`
    case "fixed-r": return `Fixed ${opts.targetR}R target, flat ${opts.exitHour}:00 NY`
    case "liquidity": return `Nearest Ch 11 liquidity pool (Asia H/L, PDH/PDL, Prior Week H/L), flat ${opts.exitHour}:00 NY`
    case "adr5": return `70% at O ± ADR5 reference, rest SL or ${opts.exitHour}:00 NY flat`
  }
}

export interface M2DayOption {
  dayKey: string
  midnight: number
  label: string
  shortLabel: string
}

export function listModule2Days(bars: M2Bar[], exitHour = 12, asOf?: number): M2DayOption[] {
  const prepared = prepareModule2Bars(bars)
  if (!prepared.length) return []
  const firstDate = addDaysDate(nyWallParts(prepared[0].time).date, -1)
  const lastDate = addDaysDate(nyWallParts(prepared[prepared.length - 1].time).date, 1)
  const clock = asOf ?? (prepared[prepared.length - 1].time + M2_INTERVAL_SECONDS)
  const wdNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
  const out: M2DayOption[] = []
  for (let d = firstDate; d <= lastDate; d = addDaysDate(d, 1)) {
    if (!isWeekdayDate(d)) continue
    const asianStart = nyEpoch(addDaysDate(d, -1), M2_ASIAN_START_HOUR, 0)
    const midnight = nyEpoch(d, 0, 0)
    const exitTime = nyEpoch(d, exitHour, 0)
    const count = statsBetween(prepared, asianStart, exitTime)?.count ?? 0
    if (count === 0) continue
    let tag = "completed"
    if (clock < asianStart) tag = "upcoming"
    else if (clock < midnight) tag = "Asian live"
    else if (clock < exitTime) tag = "session open"
    out.push({
      dayKey: d,
      midnight,
      label: `${wdNames[weekdayOfDate(d)]} ${d} · ${tag}`,
      shortLabel: d,
    })
  }
  out.sort((a, b) => (a.dayKey < b.dayKey ? 1 : -1))
  return out
}

export function defaultModule2DayKey(days: M2DayOption[], asOf: number, exitHour = 12): string | null {
  if (!days.length) return null
  for (const item of days) {
    const start = nyEpoch(addDaysDate(item.dayKey, -1), M2_ASIAN_START_HOUR, 0)
    const end = nyEpoch(item.dayKey, exitHour, 0)
    if (asOf >= start && asOf < end) return item.dayKey
  }
  return days[0].dayKey
}

/* ------------------------------------------------------------------ */
/* URL query parsing / serialization                                  */
/* ------------------------------------------------------------------ */

export interface ParsedModule2Params {
  options: ResolvedModule2Options
  initialDay: string | null
  errors: string[]
}

type RawParams = Record<string, string | string[] | undefined>

function paramOne(params: RawParams, key: string): string | undefined {
  const v = params[key]
  return Array.isArray(v) ? v[0] : v
}

export function parseModule2Params(params: RawParams): ParsedModule2Params {
  const errors: string[] = []
  const raw: Partial<Module2Options> = {}

  const parseEnum = <T extends string>(key: string, values: readonly T[], assign: (v: T) => void) => {
    const v = paramOne(params, key)
    if (v === undefined) return
    if ((values as readonly string[]).includes(v)) assign(v as T)
    else errors.push(`Invalid ${key}="${v}"`)
  }
  const parseIntOpt = (key: string, min: number, max: number, assign: (v: number) => void) => {
    const v = paramOne(params, key)
    if (v === undefined || v === "") return
    const n = Number(v)
    if (Number.isInteger(n) && n >= min && n <= max) assign(n)
    else errors.push(`Invalid ${key}="${v}" (expected integer ${min}–${max})`)
  }
  const parseNumOpt = (key: string, min: number, max: number, assign: (v: number) => void) => {
    const v = paramOne(params, key)
    if (v === undefined || v === "") return
    const n = Number(v)
    if (Number.isFinite(n) && n >= min && n <= max) assign(n)
    else errors.push(`Invalid ${key}="${v}" (expected number ${min}–${max})`)
  }
  const parseBool = (key: string, assign: (v: boolean) => void) => {
    const v = paramOne(params, key)
    if (v === undefined) return
    if (v === "1" || v === "true") assign(true)
    else if (v === "0" || v === "false") assign(false)
    else errors.push(`Invalid ${key}="${v}" (expected 1 or 0)`)
  }
  const parsePools = (key: string, assign: (v: M2PoolGroup[]) => void) => {
    const v = paramOne(params, key)
    if (v === undefined) return
    if (v === "") { assign([]); return }
    const tokens = v.split(",").map((s) => s.trim()).filter(Boolean)
    const valid = tokens.filter((t): t is M2PoolGroup => (POOL_KEYS as readonly string[]).includes(t))
    if (valid.length !== tokens.length) errors.push(`Invalid ${key} pool token in "${v}"`)
    assign(valid)
  }

  parseEnum<M2BiasSource>("m2bias", ["prev-daily", "prev-4h", "d4h-agree", "manual"], (v) => { raw.biasSource = v })
  parseEnum<M2Direction>("m2dir", ["bullish", "bearish"], (v) => { raw.manualBias = v })
  parseEnum<M2ModelFilter>("m2models", ["both", "fvg", "stophunt"], (v) => { raw.models = v })
  parseEnum<M2FvgTimeframe>("m2tf", ["5m", "15m", "30m"], (v) => { raw.fvgTimeframe = v })
  parseEnum<M2FvgEntry>("m2fvgentry", ["mss", "limit-ce"], (v) => { raw.fvgEntry = v })
  parseEnum<M2StTrigger>("m2st", ["mss", "turtle-soup"], (v) => { raw.stTrigger = v })
  parseIntOpt("m2cut", 1, 10, (v) => { raw.judasEndHour = v })
  parseIntOpt("m2exit", 5, 16, (v) => { raw.exitHour = v })
  parseBool("m2openx", (v) => { raw.requireOpenCross = v })
  parsePools("m2qpool", (v) => { raw.quietPools = v })
  parsePools("m2fpool", (v) => { raw.fvgPools = v })
  parseBool("m2anyside", (v) => { raw.fvgAnyPoolSide = v })
  parseBool("m2skiptouch", (v) => { raw.skipPreMidnightFvgTouch = v })
  parseEnum<M2SlAnchor>("m2sl", ["judas-extreme", "fvg-edge"], (v) => { raw.slAnchor = v })
  parseNumOpt("m2slbuf", 0, 5, (v) => { raw.stopBufferAtr = v })
  parseEnum<M2TargetMode>("m2tm", ["ch11", "fixed-r", "liquidity", "adr5"], (v) => { raw.targetMode = v })
  parseNumOpt("m2tr", 0.25, 20, (v) => { raw.targetR = v })
  parseNumOpt("m2tp1", 0.1, 1000, (v) => { raw.tp1Usd = v })
  parseNumOpt("m2tp2", 0.1, 2000, (v) => { raw.tp2Usd = v })
  parseNumOpt("m2cost", 0, 10, (v) => { raw.costPerOz = v })

  const dayRaw = paramOne(params, "m2day")
  const initialDay = isValidDateKey(dayRaw) && isWeekdayDate(dayRaw) ? dayRaw : null
  if (dayRaw !== undefined && initialDay === null) errors.push(`Invalid m2day="${dayRaw}" (expected Mon–Fri YYYY-MM-DD)`)

  return { options: resolveModule2Options(raw), initialDay, errors }
}

export function module2OptionsToSearchParams(options: Partial<Module2Options>, dayKey?: string | null): URLSearchParams {
  const o = resolveModule2Options(options)
  const s = new URLSearchParams()
  s.set("m2bias", o.biasSource)
  if (o.biasSource === "manual") s.set("m2dir", o.manualBias)
  s.set("m2models", o.models)
  s.set("m2tf", o.fvgTimeframe)
  s.set("m2fvgentry", o.fvgEntry)
  s.set("m2st", o.stTrigger)
  s.set("m2cut", String(o.judasEndHour))
  s.set("m2exit", String(o.exitHour))
  s.set("m2openx", o.requireOpenCross ? "1" : "0")
  s.set("m2qpool", o.quietPools.join(","))
  s.set("m2fpool", o.fvgPools.join(","))
  s.set("m2anyside", o.fvgAnyPoolSide ? "1" : "0")
  s.set("m2skiptouch", o.skipPreMidnightFvgTouch ? "1" : "0")
  s.set("m2sl", o.slAnchor)
  s.set("m2slbuf", String(o.stopBufferAtr))
  s.set("m2tm", o.targetMode)
  s.set("m2tr", String(o.targetR))
  s.set("m2tp1", String(o.tp1Usd))
  s.set("m2tp2", String(o.tp2Usd))
  s.set("m2cost", String(o.costPerOz))
  if (dayKey) s.set("m2day", dayKey)
  return s
}

