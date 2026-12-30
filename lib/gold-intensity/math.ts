/**
 * Pure mathematical engine for the 4-Venue Gold Volume & Trading Intensity module.
 *
 * Fixed bar interval: dtMinutes = 5 (300 seconds).
 * Zero network I/O, zero mutations, strictly causal baselines.
 *
 * Venues:
 *  1. COMEX Futures (GC / GC=F) — 1 contract = 100 troy oz.
 *  2. Spot Gold (XAU/USD) — quote/tick count N_spot only (avgSizeOz = null).
 *  3. Gold ETF (GLD) — active only 09:30–16:00 America/New_York excl. NYSE holidays.
 *  4. LBMA Gold Price Auctions — window flags only (10:25–10:40 AM, 14:55–15:10 PM Europe/London).
 */

import type {
  GoldRegime,
  GoldVenueBarRow,
  HistoricalBarBaseline,
  LbmaWindow,
  RawVenueBar,
  SizeMode,
} from "./types"

export const DT_MINUTES = 5
export const INTERVAL_SECONDS = DT_MINUTES * 60
export const INTERVAL_MS = INTERVAL_SECONDS * 1000
export const COMEX_OZ_PER_CONTRACT = 100
export const DEFAULT_GLD_OZ_PER_SHARE = 0.0915
export const DEFAULT_EPSILON = 1e-9
export const MIN_SLOT_SAMPLES = 5
export const SLOT_LOOKBACK_DAYS = 20

const NY_TZ = "America/New_York"
const LONDON_TZ = "Europe/London"
const EAT_TZ = "Africa/Mogadishu" // Fixed UTC+3 year-round (East Africa Time).

const NY_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

const LONDON_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: LONDON_TZ,
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

const UTC_CLOCK_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

const EAT_CLOCK_FORMATTER = new Intl.DateTimeFormat("en-GB", {
  timeZone: EAT_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})

/** Read configurable GLD ounces-per-share constant (env: NEXT_PUBLIC_GLD_OZ_PER_SHARE). */
export function getGldOzPerShare(raw?: string | number | null): number {
  const source = raw !== undefined ? raw : process.env.NEXT_PUBLIC_GLD_OZ_PER_SHARE
  if (source == null || source === "") return DEFAULT_GLD_OZ_PER_SHARE
  const parsed = typeof source === "number" ? source : Number(source)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_GLD_OZ_PER_SHARE
}

function toDate(ts: Date | string | number): Date {
  if (ts instanceof Date) return new Date(ts.getTime())
  if (typeof ts === "number") {
    // Treat numbers < 1e12 as Unix seconds, otherwise milliseconds.
    return new Date(Math.abs(ts) < 1e12 ? ts * 1000 : ts)
  }
  const value = ts.trim().replace(" ", "T")
  const normalized = value
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
    .replace(/([+-]\d{2})$/, "$1:00")
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(normalized)
  return new Date(/[T]\d{2}:/.test(normalized) && !hasZone ? `${normalized}Z` : normalized)
}

function isFiniteNonNegative(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
}

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value)
}

/** Floor epoch seconds down to the nearest 5-minute UTC boundary. */
export function floorTo5mEpochSec(epochSec: number): number {
  return Math.floor(epochSec / INTERVAL_SECONDS) * INTERVAL_SECONDS
}

/** Floor a timestamp to its UTC 5-minute bucket ISO string. */
export function floorTo5mBucket(ts: Date | string | number): string {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) throw new Error(`Invalid timestamp: ${String(ts)}`)
  const floored = Math.floor(d.getTime() / INTERVAL_MS) * INTERVAL_MS
  return new Date(floored).toISOString()
}

/** Epoch ms of 00:00:00.000 UTC on the UTC calendar day containing `ts`. */
export function startOfUtcDayMs(ts: Date | string | number): number {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return NaN
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())
}

/**
 * Verified-bars cutoff: the start of the current 5m bucket. Earlier buckets
 * have elapsed and can be published; the bucket containing `nowMs` is still
 * forming and remains held back. This keeps same-day closed prices current
 * without weakening the closed-candle requirement.
 */
export function verifiedCutoffMs(nowMs: number = Date.now()): number {
  const ms = toDate(nowMs).getTime()
  return Number.isFinite(ms) ? Math.floor(ms / INTERVAL_MS) * INTERVAL_MS : NaN
}

/** True only for an aligned 5m bucket whose full interval has elapsed. */
export function isVerifiedBucket(bucketTs: Date | string | number, nowMs: number = Date.now()): boolean {
  const ms = toDate(bucketTs).getTime()
  const now = toDate(nowMs).getTime()
  return Number.isFinite(ms) && Number.isFinite(now) &&
    ms % INTERVAL_MS === 0 && ms + INTERVAL_MS <= now
}

/** Extract UTC date key ("YYYY-MM-DD") for grouping distinct trading days. */
export function utcDateKey(ts: Date | string | number): string {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) throw new Error(`Invalid timestamp: ${String(ts)}`)
  return d.toISOString().slice(0, 10)
}

/** Extract UTC 5-minute clock slot ("HH:MM"). */
export function utcSlotKey(ts: Date | string | number): { hour: number; minute: number; key: string } {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) throw new Error(`Invalid timestamp: ${String(ts)}`)
  const floored = new Date(Math.floor(d.getTime() / INTERVAL_MS) * INTERVAL_MS)
  const hour = floored.getUTCHours()
  const minute = floored.getUTCMinutes()
  return {
    hour,
    minute,
    key: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`,
  }
}

/* ================================================================== */
/* Timezone, Holiday, GLD Equity Hours, LBMA Auction & Overlap Flags   */
/* ================================================================== */

function getParts(formatter: Intl.DateTimeFormat, d: Date): Record<string, string> {
  const out: Record<string, string> = {}
  for (const p of formatter.formatToParts(d)) {
    if (p.type !== "literal") out[p.type] = p.value
  }
  return out
}

function nthWeekdayOfMonth(year: number, month: number, targetDow: number, n: number): number {
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const offset = (targetDow - firstDow + 7) % 7
  return 1 + offset + (n - 1) * 7
}

function lastWeekdayOfMonth(year: number, month: number, targetDow: number): number {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const lastDow = new Date(Date.UTC(year, month - 1, daysInMonth)).getUTCDay()
  const offset = (lastDow - targetDow + 7) % 7
  return daysInMonth - offset
}

/** Anonymous Gregorian Easter Sunday algorithm (UTC midnight). */
function easterSundayUtc(year: number): Date {
  const a = year % 19
  const b = Math.floor(year / 100)
  const c = year % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  const day = ((h + l - 7 * m + 114) % 31) + 1
  return new Date(Date.UTC(year, month - 1, day))
}

function dateIso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
}

function observedFixedHoliday(year: number, month: number, day: number, observeSaturdayOnFriday = true): string | null {
  const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  if (dow === 6) {
    if (!observeSaturdayOnFriday) return null
    const prev = new Date(Date.UTC(year, month - 1, day - 1))
    return prev.toISOString().slice(0, 10)
  }
  if (dow === 0) {
    const next = new Date(Date.UTC(year, month - 1, day + 1))
    return next.toISOString().slice(0, 10)
  }
  return dateIso(year, month, day)
}

/**
 * Full-day U.S. equity (NYSE) holidays for a given Gregorian year.
 * Includes: New Year's Day (no Fri Dec 31 observance per NYSE Rule 7.2),
 * MLK Day, Presidents' Day, Good Friday, Memorial Day, Juneteenth,
 * Independence Day, Labor Day, Thanksgiving Day, Christmas Day.
 */
export function usEquityHolidaysForYear(year: number): Set<string> {
  const set = new Set<string>()
  const add = (iso: string | null) => {
    if (iso) set.add(iso)
  }

  add(observedFixedHoliday(year, 1, 1, false))
  add(dateIso(year, 1, nthWeekdayOfMonth(year, 1, 1, 3))) // MLK Day: 3rd Mon Jan
  add(dateIso(year, 2, nthWeekdayOfMonth(year, 2, 1, 3))) // Presidents' Day: 3rd Mon Feb

  const easter = easterSundayUtc(year)
  const goodFriday = new Date(easter.getTime() - 2 * 86_400_000)
  add(goodFriday.toISOString().slice(0, 10))

  add(dateIso(year, 5, lastWeekdayOfMonth(year, 5, 1))) // Memorial Day: last Mon May
  if (year >= 2022) {
    add(observedFixedHoliday(year, 6, 19, true)) // Juneteenth
  }
  add(observedFixedHoliday(year, 7, 4, true)) // Independence Day
  add(dateIso(year, 9, nthWeekdayOfMonth(year, 9, 1, 1))) // Labor Day: 1st Mon Sep
  add(dateIso(year, 11, nthWeekdayOfMonth(year, 11, 4, 4))) // Thanksgiving: 4th Thu Nov
  add(observedFixedHoliday(year, 12, 25, true)) // Christmas Day
  return set
}

export function isUsEquityHoliday(year: number, month: number, day: number): boolean {
  return usEquityHolidaysForYear(year).has(dateIso(year, month, day))
}

/**
 * True when the 5-minute bar starts inside regular U.S. equity hours:
 * 09:30 <= NY time < 16:00, Mon–Fri, excluding NYSE full-day holidays.
 * DST-safe via Intl.DateTimeFormat("America/New_York").
 */
export function isGldMarketActive(ts: Date | string | number): boolean {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return false
  const parts = getParts(NY_FORMATTER, d)
  const weekday = parts.weekday
  if (weekday === "Sat" || weekday === "Sun") return false
  const year = Number(parts.year)
  const month = Number(parts.month)
  const day = Number(parts.day)
  if (isUsEquityHoliday(year, month, day)) return false
  const hour = Number(parts.hour) % 24
  const minute = Number(parts.minute)
  const mins = hour * 60 + minute
  return mins >= 9 * 60 + 30 && mins < 16 * 60
}

/**
 * Detect LBMA Gold Price auction windows in Europe/London (handles GMT/BST automatically):
 *  - AM Fix: 10:25 <= London time < 10:40 (5m bars: 10:25, 10:30, 10:35)
 *  - PM Fix: 14:55 <= London time < 15:10 (5m bars: 14:55, 15:00, 15:05)
 * Weekends always return null.
 */
export function detectLbmaWindow(ts: Date | string | number): LbmaWindow {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return null
  const parts = getParts(LONDON_FORMATTER, d)
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return null
  const hour = Number(parts.hour) % 24
  const minute = Number(parts.minute)
  const mins = hour * 60 + minute
  if (mins >= 10 * 60 + 25 && mins < 10 * 60 + 40) return "AM"
  if (mins >= 14 * 60 + 55 && mins < 15 * 60 + 10) return "PM"
  return null
}

/**
 * Highlight the London/New York overlap window: 07:30–09:30 America/New_York
 * (12:30–14:30 UTC / 15:30–17:30 EAT in winter; shifts with US DST to
 * 11:30–13:30 UTC / 14:30–16:30 EAT in summer).
 */
export function isLondonNyOverlap(ts: Date | string | number): boolean {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return false
  const parts = getParts(NY_FORMATTER, d)
  if (parts.weekday === "Sat" || parts.weekday === "Sun") return false
  const hour = Number(parts.hour) % 24
  const minute = Number(parts.minute)
  const mins = hour * 60 + minute
  return mins >= 7 * 60 + 30 && mins < 9 * 60 + 30
}

export function formatUtcTime(ts: Date | string | number): string {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return "—"
  const p = getParts(UTC_CLOCK_FORMATTER, d)
  return `${p.year}-${p.month}-${p.day} ${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute} UTC`
}

export function formatEatTime(ts: Date | string | number): string {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return "—"
  const p = getParts(EAT_CLOCK_FORMATTER, d)
  return `${p.year}-${p.month}-${p.day} ${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute} EAT`
}

export function formatEatClock(ts: Date | string | number): string {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return "—"
  const p = getParts(EAT_CLOCK_FORMATTER, d)
  return `${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute} EAT`
}

export function formatUtcClock(ts: Date | string | number): string {
  const d = toDate(ts)
  if (!Number.isFinite(d.getTime())) return "—"
  const p = getParts(UTC_CLOCK_FORMATTER, d)
  return `${String(Number(p.hour) % 24).padStart(2, "0")}:${p.minute} UTC`
}

/* ================================================================== */
/* Per-Venue Volume, Intensity & Estimated Trade Size                  */
/* ================================================================== */

export interface FuturesMetricsInput {
  contracts?: number | null
  /**
   * Actual COMEX futures trade count for the bar. When absent (null), the
   * futures trade count and average trade size stay honestly unavailable —
   * spot tick counts must NEVER be substituted as a futures transaction
   * denominator (PR #15 data-integrity fix).
   */
  tradeCount?: number | null
  exactPrintSizesOz?: number[] | null
  dtMinutes?: number
}

export interface FuturesMetrics {
  volOz: number | null
  intensity: number | null
  avgSizeOz: number | null
  sizeMode: SizeMode | null
  effectiveContracts: number | null
  effectiveTradeCount: number | null
}

/**
 * COMEX Futures (GC):
 *  - EXACT_PRINT: exact sum of trade sizes (oz) when tick prints are available.
 *  - BAR_PROXY: V = barContracts * 100, avgSizeOz = (barContracts * 100) / Math.max(N, 1)
 *    when the ACTUAL futures trade count N is supplied. When N is absent,
 *    avgSizeOz and effectiveTradeCount are null — spot tick counts are never
 *    used as a futures transaction denominator.
 */
export function computeFuturesMetrics(input: FuturesMetricsInput): FuturesMetrics {
  const dt = input.dtMinutes ?? DT_MINUTES
  if (!Number.isFinite(dt) || dt <= 0) throw new Error("dtMinutes must be positive")

  const prints = input.exactPrintSizesOz?.filter(isFiniteNonNegative) ?? null
  if (prints && prints.length > 0) {
    const volOz = prints.reduce((acc, s) => acc + s, 0)
    const count = prints.length
    return {
      volOz,
      intensity: volOz / dt,
      avgSizeOz: volOz / count,
      sizeMode: "EXACT_PRINT",
      effectiveContracts: isFiniteNonNegative(input.contracts)
        ? input.contracts
        : volOz / COMEX_OZ_PER_CONTRACT,
      effectiveTradeCount: count,
    }
  }

  if (!isFiniteNonNegative(input.contracts)) {
    return {
      volOz: null,
      intensity: null,
      avgSizeOz: null,
      sizeMode: null,
      effectiveContracts: null,
      effectiveTradeCount: isFiniteNonNegative(input.tradeCount) ? Math.round(input.tradeCount) : null,
    }
  }

  const volOz = input.contracts * COMEX_OZ_PER_CONTRACT
  const explicitN = isFiniteNonNegative(input.tradeCount) ? input.tradeCount : undefined

  return {
    volOz,
    intensity: volOz / dt,
    // Only the actual futures trade count may serve as the denominator.
    // A missing count leaves avgSizeOz honestly null (never spot ticks).
    avgSizeOz: explicitN !== undefined ? volOz / Math.max(explicitN, 1) : null,
    sizeMode: "BAR_PROXY",
    effectiveContracts: input.contracts,
    effectiveTradeCount: explicitN !== undefined ? Math.round(explicitN) : null,
  }
}

export interface SpotMetrics {
  tickCount: number | null
  tickIntensity: number | null
  avgSizeOz: null
}

/** Spot Gold (XAU/USD): tracks quote frequency only; avgSizeOz is always null. */
export function computeSpotMetrics(tickCount: number | null | undefined, dtMinutes = DT_MINUTES): SpotMetrics {
  if (!Number.isFinite(dtMinutes) || dtMinutes <= 0) throw new Error("dtMinutes must be positive")
  if (!isFiniteNonNegative(tickCount)) {
    return { tickCount: null, tickIntensity: null, avgSizeOz: null }
  }
  const n = Math.round(tickCount)
  return {
    tickCount: n,
    tickIntensity: n / dtMinutes,
    avgSizeOz: null,
  }
}

export interface GldMetricsInput {
  bucketTs: Date | string | number
  shares?: number | null
  exactPrintShares?: number[] | null
  ozPerShare?: number | null
  dtMinutes?: number
}

export interface GldMetrics {
  active: boolean
  volOz: number | null
  intensity: number | null
  effectiveShares: number | null
}

/**
 * Gold ETF (GLD): active only during regular U.S. equity hours (09:30–16:00 NY,
 * excluding market holidays). Outside hours, active=false and volume/intensity are
 * null so zeros never dilute slot denominators.
 */
export function computeGldMetrics(input: GldMetricsInput): GldMetrics {
  const dt = input.dtMinutes ?? DT_MINUTES
  if (!Number.isFinite(dt) || dt <= 0) throw new Error("dtMinutes must be positive")

  const active = isGldMarketActive(input.bucketTs)
  if (!active) {
    return {
      active: false,
      volOz: null,
      intensity: null,
      effectiveShares: null,
    }
  }

  const ozPerShare =
    isFiniteNumber(input.ozPerShare) && input.ozPerShare > 0
      ? input.ozPerShare
      : getGldOzPerShare()

  const prints = input.exactPrintShares?.filter(isFiniteNonNegative) ?? null
  let effectiveShares: number | null = null
  if (prints && prints.length > 0) {
    effectiveShares = prints.reduce((acc, s) => acc + s, 0)
  } else if (isFiniteNonNegative(input.shares)) {
    effectiveShares = input.shares
  }

  if (effectiveShares == null) {
    return { active: true, volOz: null, intensity: null, effectiveShares: null }
  }

  const volOz = effectiveShares * ozPerShare
  return {
    active: true,
    volOz,
    intensity: volOz / dt,
    effectiveShares,
  }
}

/* ================================================================== */
/* Time-of-Day Relative Intensity (R_m)                                */
/* ================================================================== */

export interface RelativeIntensityOptions {
  minSamples?: number
  lookbackDays?: number
  epsilon?: number
}

/**
 * R_m = I_m / max(meanSlotIntensity_20d, epsilon)
 * Returns null if currentIntensity is null or fewer than `minSamples` (default 5)
 * finite historical samples exist for this UTC 5-minute clock slot.
 */
export function computeRelativeIntensity(
  currentIntensity: number | null | undefined,
  historicalSlotIntensities: ReadonlyArray<number | null | undefined>,
  options: RelativeIntensityOptions = {},
): number | null {
  if (!isFiniteNonNegative(currentIntensity)) return null
  const minSamples = options.minSamples ?? MIN_SLOT_SAMPLES
  const lookback = options.lookbackDays ?? SLOT_LOOKBACK_DAYS
  const epsilon = options.epsilon ?? DEFAULT_EPSILON

  const valid = historicalSlotIntensities.filter(isFiniteNonNegative)
  const window = valid.length > lookback ? valid.slice(valid.length - lookback) : valid
  if (window.length < minSamples) return null

  const meanSlot = window.reduce((acc, v) => acc + v, 0) / window.length
  return currentIntensity / Math.max(meanSlot, epsilon)
}

/* ================================================================== */
/* Basis, Candle Efficiency & AMD Regime Classifier                    */
/* ================================================================== */

export interface BasisResult {
  basisUsd: number | null
  basisDelta: number | null
}

export function computeBasis(
  futuresPrice: number | null | undefined,
  spotPrice: number | null | undefined,
  prevBasisUsd: number | null | undefined = null,
): BasisResult {
  const basisUsd =
    isFiniteNumber(futuresPrice) && isFiniteNumber(spotPrice)
      ? futuresPrice - spotPrice
      : null
  const basisDelta =
    basisUsd != null && isFiniteNumber(prevBasisUsd)
      ? basisUsd - prevBasisUsd
      : null
  return { basisUsd, basisDelta }
}

export interface CandleEfficiency {
  range: number
  bodyRatio: number
  rangeRatio: number | null
}

export function computeCandleEfficiency(
  candle: { open: number; high: number; low: number; close: number },
  atr20: number | null | undefined,
): CandleEfficiency {
  const range = Math.max(candle.high - candle.low, 0.01)
  const bodyRatio = Math.abs(candle.close - candle.open) / range
  const rangeRatio = isFiniteNumber(atr20) ? range / Math.max(atr20, 0.01) : null
  return { range, bodyRatio, rangeRatio }
}

export interface RegimeClassifierInput {
  relFutures: number | null | undefined
  relSpot?: number | null | undefined
  relGld?: number | null | undefined
  gldActive: boolean
  avgSizeOz: number | null | undefined
  avgSizeOzMean20: number | null | undefined
  open: number | null | undefined
  high: number | null | undefined
  low: number | null | undefined
  close: number | null | undefined
  atr20: number | null | undefined
  priorHigh20: number | null | undefined
  priorLow20: number | null | undefined
}

/**
 * Deterministic AMD regime classifier for a closed 5-minute bar:
 *  - MANIPULATION: (R_futures >= 1.8 || R_spot >= 1.8), wicks beyond prior 20-bar
 *    high or low, closes back inside that prior range, and bodyRatio <= 0.45.
 *  - DISTRIBUTION: R_futures >= 1.5, rangeRatio >= 1.15, bodyRatio >= 0.55,
 *    and if GLD is active, R_gld >= 1.2.
 *  - ACCUMULATION: R_futures >= 1.25, avgSizeOz > 20-bar mean, rangeRatio <= 0.85.
 *  - NEUTRAL: all other bars.
 */
export function classifyRegime(input: RegimeClassifierInput): GoldRegime {
  if (
    !isFiniteNumber(input.open) ||
    !isFiniteNumber(input.high) ||
    !isFiniteNumber(input.low) ||
    !isFiniteNumber(input.close)
  ) {
    return "NEUTRAL"
  }

  const { bodyRatio, rangeRatio } = computeCandleEfficiency(
    { open: input.open, high: input.high, low: input.low, close: input.close },
    input.atr20,
  )

  const relF = isFiniteNumber(input.relFutures) ? input.relFutures : null
  const relS = isFiniteNumber(input.relSpot) ? input.relSpot : null
  const relG = isFiniteNumber(input.relGld) ? input.relGld : null

  // MANIPULATION: heavy intensity sweep beyond prior 20-bar range that rejects back inside.
  if (
    ((relF != null && relF >= 1.8) || (relS != null && relS >= 1.8)) &&
    isFiniteNumber(input.priorHigh20) &&
    isFiniteNumber(input.priorLow20) &&
    bodyRatio <= 0.45
  ) {
    const closeInside = input.close <= input.priorHigh20 && input.close >= input.priorLow20
    const sweptHigh = input.high > input.priorHigh20
    const sweptLow = input.low < input.priorLow20
    if (closeInside && (sweptHigh || sweptLow)) {
      return "MANIPULATION"
    }
  }

  // DISTRIBUTION: expansion bar with strong body; when GLD is open it must confirm.
  if (
    relF != null &&
    relF >= 1.5 &&
    rangeRatio != null &&
    rangeRatio >= 1.15 &&
    bodyRatio >= 0.55 &&
    (!input.gldActive || (relG != null && relG >= 1.2))
  ) {
    return "DISTRIBUTION"
  }

  // ACCUMULATION: elevated futures intensity with larger-than-average trade size in a tight range.
  if (
    relF != null &&
    relF >= 1.25 &&
    isFiniteNumber(input.avgSizeOz) &&
    isFiniteNumber(input.avgSizeOzMean20) &&
    input.avgSizeOz > input.avgSizeOzMean20 &&
    rangeRatio != null &&
    rangeRatio <= 0.85
  ) {
    return "ACCUMULATION"
  }

  return "NEUTRAL"
}

/* ================================================================== */
/* Causal Rolling Pipeline over Merged 5m Bars                         */
/* ================================================================== */

function simpleMean(values: number[]): number | null {
  if (values.length === 0) return null
  return values.reduce((acc, v) => acc + v, 0) / values.length
}

function pushRolling<T>(arr: T[], item: T, maxLen: number) {
  arr.push(item)
  if (arr.length > maxLen) arr.shift()
}

interface SlotBucketSample {
  utcDate: string
  value: number
}

function recordSlotSample(
  map: Map<string, SlotBucketSample[]>,
  slot: string,
  utcDate: string,
  value: number | null | undefined,
) {
  if (!isFiniteNonNegative(value)) return
  let list = map.get(slot)
  if (!list) {
    list = []
    map.set(slot, list)
  }
  const existing = list.find((s) => s.utcDate === utcDate)
  if (existing) {
    existing.value = value
  } else {
    list.push({ utcDate, value })
    if (list.length > SLOT_LOOKBACK_DAYS + 5) list.shift()
  }
}

function priorSlotValues(
  map: Map<string, SlotBucketSample[]>,
  slot: string,
  currentUtcDate: string,
): number[] {
  const list = map.get(slot)
  if (!list) return []
  return list
    .filter((s) => s.utcDate < currentUtcDate)
    .slice(-SLOT_LOOKBACK_DAYS)
    .map((s) => s.value)
}

export interface ComputeBarsOptions {
  /** Prior historical rows from Supabase used strictly for causal baselines. */
  history?: HistoricalBarBaseline[]
  gldOzPerShare?: number
  dtMinutes?: number
  epsilon?: number
  /**
   * When set, raw bars whose 5m interval has not fully elapsed are dropped
   * unverified — see `verifiedCutoffMs`. Omit to compute every
   * bar supplied (pure-math callers/tests).
   */
  nowMs?: number
}

/**
 * Compute full normalized GoldVenueBarRow records causally across `rawBars`,
 * seeded with optional prior `history` rows from Supabase.
 */
export function computeGoldVenueBars(
  rawBars: RawVenueBar[],
  options: ComputeBarsOptions = {},
): GoldVenueBarRow[] {
  const dt = options.dtMinutes ?? DT_MINUTES
  const ozPerShare =
    isFiniteNumber(options.gldOzPerShare) && options.gldOzPerShare > 0
      ? options.gldOzPerShare
      : getGldOzPerShare()
  const epsilon = options.epsilon ?? DEFAULT_EPSILON

  // Deduplicate & sort raw bars ascending by floored 5m UTC bucket.
  // When `nowMs` is set, drop only buckets that are still forming.
  const cutoffMs = options.nowMs !== undefined ? verifiedCutoffMs(options.nowMs) : null
  const rawMap = new Map<string, RawVenueBar>()
  for (const bar of rawBars) {
    const bucket = floorTo5mBucket(bar.bucketTs)
    if (cutoffMs !== null && Date.parse(bucket) >= cutoffMs) continue
    rawMap.set(bucket, { ...bar, bucketTs: bucket })
  }
  const sortedRaw = [...rawMap.values()].sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))
  if (sortedRaw.length === 0) return []

  const firstTargetMs = Date.parse(sortedRaw[0].bucketTs)

  // Rolling causal state seeded from history rows strictly before firstTargetMs.
  const futuresSlotMap = new Map<string, SlotBucketSample[]>()
  const spotSlotMap = new Map<string, SlotBucketSample[]>()
  const gldSlotMap = new Map<string, SlotBucketSample[]>()

  const recentRanges: number[] = [] // True ranges for ATR(20)
  const recentHighs: number[] = []
  const recentLows: number[] = []
  const recentAvgSizes: number[] = []
  let prevClose: number | null = null
  let prevBasisUsd: number | null = null

  const historySorted = [...(options.history ?? [])]
    .map((h) => ({ ...h, bucketTs: floorTo5mBucket(h.bucketTs) }))
    .filter((h) => Date.parse(h.bucketTs) < firstTargetMs)
    .sort((a, b) => a.bucketTs.localeCompare(b.bucketTs))

  for (const h of historySorted) {
    const slot = utcSlotKey(h.bucketTs).key
    const day = utcDateKey(h.bucketTs)
    recordSlotSample(futuresSlotMap, slot, day, h.futuresIntensity)
    recordSlotSample(spotSlotMap, slot, day, h.spotTickIntensity)
    if (h.gldActive === true) {
      recordSlotSample(gldSlotMap, slot, day, h.gldIntensity)
    }

    const hi = isFiniteNumber(h.futuresHigh) ? h.futuresHigh : h.spotHigh
    const lo = isFiniteNumber(h.futuresLow) ? h.futuresLow : h.spotLow
    const cl = isFiniteNumber(h.futuresClose) ? h.futuresClose : h.spotClose

    if (isFiniteNumber(hi) && isFiniteNumber(lo) && isFiniteNumber(cl)) {
      const tr =
        prevClose != null
          ? Math.max(hi - lo, Math.abs(hi - prevClose), Math.abs(lo - prevClose))
          : hi - lo
      pushRolling(recentRanges, tr, 20)
      pushRolling(recentHighs, hi, 20)
      pushRolling(recentLows, lo, 20)
      prevClose = cl
    }
    if (isFiniteNumber(h.avgSizeOz)) {
      pushRolling(recentAvgSizes, h.avgSizeOz, 20)
    }
    if (isFiniteNumber(h.basisUsd)) {
      prevBasisUsd = h.basisUsd
    }
  }

  const results: GoldVenueBarRow[] = []

  for (const bar of sortedRaw) {
    const slot = utcSlotKey(bar.bucketTs).key
    const day = utcDateKey(bar.bucketTs)

    const futures = computeFuturesMetrics({
      contracts: bar.futuresContracts,
      tradeCount: bar.futuresTradeCount,
      exactPrintSizesOz: bar.futuresExactPrintSizesOz,
      dtMinutes: dt,
    })

    const spot = computeSpotMetrics(bar.spotTickCount, dt)

    const gld = computeGldMetrics({
      bucketTs: bar.bucketTs,
      shares: bar.gldShares,
      exactPrintShares: bar.gldExactPrintShares,
      ozPerShare,
      dtMinutes: dt,
    })

    const lbmaWindow = detectLbmaWindow(bar.bucketTs)

    const futuresRelIntensity = computeRelativeIntensity(
      futures.intensity,
      priorSlotValues(futuresSlotMap, slot, day),
      { epsilon },
    )
    const spotRelIntensity = computeRelativeIntensity(
      spot.tickIntensity,
      priorSlotValues(spotSlotMap, slot, day),
      { epsilon },
    )
    const gldRelIntensity = gld.active
      ? computeRelativeIntensity(gld.intensity, priorSlotValues(gldSlotMap, slot, day), { epsilon })
      : null

    const basis = computeBasis(bar.futuresClose, bar.spotClose, prevBasisUsd)

    // Use futures OHLC for AMD regime evaluation when available; fallback to spot OHLC.
    const refOpen = isFiniteNumber(bar.futuresOpen) ? bar.futuresOpen : bar.spotOpen
    const refHigh = isFiniteNumber(bar.futuresHigh) ? bar.futuresHigh : bar.spotHigh
    const refLow = isFiniteNumber(bar.futuresLow) ? bar.futuresLow : bar.spotLow
    const refClose = isFiniteNumber(bar.futuresClose) ? bar.futuresClose : bar.spotClose

    const atr20 = recentRanges.length > 0 ? simpleMean(recentRanges) : null
    const priorHigh20 = recentHighs.length > 0 ? Math.max(...recentHighs) : null
    const priorLow20 = recentLows.length > 0 ? Math.min(...recentLows) : null
    const avgSizeOzMean20 = recentAvgSizes.length > 0 ? simpleMean(recentAvgSizes) : null

    const regime = classifyRegime({
      relFutures: futuresRelIntensity,
      relSpot: spotRelIntensity,
      relGld: gldRelIntensity,
      gldActive: gld.active,
      avgSizeOz: futures.avgSizeOz,
      avgSizeOzMean20,
      open: refOpen,
      high: refHigh,
      low: refLow,
      close: refClose,
      atr20,
      priorHigh20,
      priorLow20,
    })

    results.push({
      bucket_ts: bar.bucketTs,
      spot_open: isFiniteNumber(bar.spotOpen) ? bar.spotOpen : null,
      spot_high: isFiniteNumber(bar.spotHigh) ? bar.spotHigh : null,
      spot_low: isFiniteNumber(bar.spotLow) ? bar.spotLow : null,
      spot_close: isFiniteNumber(bar.spotClose) ? bar.spotClose : null,
      futures_open: isFiniteNumber(bar.futuresOpen) ? bar.futuresOpen : null,
      futures_high: isFiniteNumber(bar.futuresHigh) ? bar.futuresHigh : null,
      futures_low: isFiniteNumber(bar.futuresLow) ? bar.futuresLow : null,
      futures_close: isFiniteNumber(bar.futuresClose) ? bar.futuresClose : null,
      gld_close: isFiniteNumber(bar.gldClose) ? bar.gldClose : null,
      basis_usd: basis.basisUsd,
      basis_delta: basis.basisDelta,
      futures_contracts: futures.effectiveContracts,
      futures_trade_count: futures.effectiveTradeCount,
      spot_tick_count: spot.tickCount,
      gld_shares: gld.effectiveShares,
      gld_trade_count: isFiniteNonNegative(bar.gldTradeCount) ? Math.round(bar.gldTradeCount) : null,
      size_mode: futures.sizeMode,
      gld_active: gld.active,
      lbma_window: lbmaWindow,
      futures_vol_oz: futures.volOz,
      futures_intensity: futures.intensity,
      futures_rel_intensity: futuresRelIntensity,
      spot_tick_intensity: spot.tickIntensity,
      spot_rel_intensity: spotRelIntensity,
      gld_vol_oz: gld.volOz,
      gld_intensity: gld.intensity,
      gld_rel_intensity: gldRelIntensity,
      avg_size_oz: futures.avgSizeOz,
      regime,
    })

    // Advance causal rolling state AFTER classifying the current closed bar.
    recordSlotSample(futuresSlotMap, slot, day, futures.intensity)
    recordSlotSample(spotSlotMap, slot, day, spot.tickIntensity)
    if (gld.active) {
      recordSlotSample(gldSlotMap, slot, day, gld.intensity)
    }

    if (isFiniteNumber(refHigh) && isFiniteNumber(refLow) && isFiniteNumber(refClose)) {
      const tr =
        prevClose != null
          ? Math.max(refHigh - refLow, Math.abs(refHigh - prevClose), Math.abs(refLow - prevClose))
          : refHigh - refLow
      pushRolling(recentRanges, tr, 20)
      pushRolling(recentHighs, refHigh, 20)
      pushRolling(recentLows, refLow, 20)
      prevClose = refClose
    }
    if (isFiniteNumber(futures.avgSizeOz)) {
      pushRolling(recentAvgSizes, futures.avgSizeOz, 20)
    }
    if (basis.basisUsd != null) {
      prevBasisUsd = basis.basisUsd
    }
  }

  return results
}
