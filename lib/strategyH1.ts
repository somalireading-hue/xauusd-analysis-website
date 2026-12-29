/**
 * Strategy Blueprint live H1 series.
 *
 * The stored `public.xauusd_analysis_candles` H1 rows are written by the
 * paginated broker backfill, which lags (and stopped entirely over the
 * Christmas 2026 break). The minute sync (`public.xauusd_candles`, M1) keeps
 * running every minute, so the honest way to stay live is:
 *
 *   stored H1 history  +  H1 bars rolled up from real M1 minutes  +  forming H1
 *
 * Rules kept deliberately strict so nothing is ever fabricated:
 *  - A rolled-up bucket only becomes a CLOSED H1 bar once the hour has fully
 *    elapsed AND at least `minCoverage` of its minutes are actually stored.
 *    Coverage is reported per bar instead of being hidden.
 *  - Stored broker H1 rows always win over a rolled-up duplicate.
 *  - The current hour is returned separately as `forming` and is never used
 *    for signal evaluation (evaluating a partial bar would repaint signals).
 *  - Gaps are reported, and classified as market closure vs. real data gap.
 */

import type { SpotBar } from "./ctraderSpot"

export const HOUR_SECONDS = 3600
/** 0.9 → a 60-minute hour needs 54 real minutes before it may close. */
export const DEFAULT_MIN_COVERAGE = 0.9

export interface StrategyH1Bar {
  /** ISO hour start, UTC. */
  ts: string
  o: number
  h: number
  l: number
  c: number
  /** Minutes of that hour actually present in the M1 feed (60 = complete). */
  minutes: number
  /** Rolled up from M1 inside the app rather than read from stored H1. */
  derived: boolean
  forming: boolean
}

export interface StrategyGap {
  from: string
  to: string
  hours: number
  kind: "market" | "data"
}

export interface StrategyH1Health {
  closedBars: number
  storedBars: number
  derivedBars: number
  lastClosedAt: string | null
  lastTickAt: string | null
  formingMinutes: number
  gaps: StrategyGap[]
  sourceError: string | null
}

export interface StrategyH1Series {
  closed: StrategyH1Bar[]
  forming: StrategyH1Bar | null
  health: StrategyH1Health
  /** Server clock used to build the series (ms). */
  builtAtMs: number
}

export const EMPTY_SERIES: StrategyH1Series = {
  closed: [],
  forming: null,
  health: {
    closedBars: 0,
    storedBars: 0,
    derivedBars: 0,
    lastClosedAt: null,
    lastTickAt: null,
    formingMinutes: 0,
    gaps: [],
    sourceError: null,
  },
  builtAtMs: 0,
}

function iso(seconds: number): string {
  return new Date(seconds * 1000).toISOString()
}

function validOhlc(bar: { o: number; h: number; l: number; c: number }): boolean {
  const { o, h, l, c } = bar
  if (![o, h, l, c].every((v) => Number.isFinite(v) && v > 0)) return false
  return h >= Math.max(o, c, l) && l <= Math.min(o, c, h)
}

interface Bucket {
  start: number
  minutes: Map<number, { o: number; h: number; l: number; c: number }>
}

function bucketizeM1(m1: SpotBar[]): Map<number, Bucket> {
  const out = new Map<number, Bucket>()
  for (const bar of m1) {
    if (!Number.isFinite(bar.time) || bar.time % 60 !== 0) continue
    if (!validOhlc({ o: bar.open, h: bar.high, l: bar.low, c: bar.close })) continue
    const start = Math.floor(bar.time / HOUR_SECONDS) * HOUR_SECONDS
    const bucket = out.get(start) ?? { start, minutes: new Map() }
    bucket.minutes.set(bar.time, { o: bar.open, h: bar.high, l: bar.low, c: bar.close })
    out.set(start, bucket)
  }
  return out
}

function barFromBucket(bucket: Bucket, derived: boolean, forming: boolean): {
  bar: StrategyH1Bar
  complete: boolean
} {
  const minutes = [...bucket.minutes.entries()].sort((a, b) => a[0] - b[0])
  const first = minutes[0][1]
  const last = minutes[minutes.length - 1][1]
  return {
    complete: minutes.length >= 60,
    bar: {
      ts: iso(bucket.start),
      o: first.o,
      h: Math.max(...minutes.map(([, m]) => m.h)),
      l: Math.min(...minutes.map(([, m]) => m.l)),
      c: last.c,
      minutes: minutes.length,
      derived,
      forming,
    },
  }
}

/**
 * Is the window that starts at `fromSec` inside a known XAU/USD closure?
 * Fri 20:00 UTC → Sun 22:00 UTC weekend, plus the 24–26 Dec Christmas block.
 * Anything else is reported as a real data gap, never silently smoothed.
 */
export function isMarketClosure(fromSec: number): boolean {
  const d = new Date(fromSec * 1000)
  const day = d.getUTCDay() // 0 Sun … 6 Sat
  const hour = d.getUTCHours()
  const month = d.getUTCMonth() + 1
  const date = d.getUTCDate()
  if (month === 12 && date >= 24 && date <= 26) return true
  if (day === 6) return true
  if (day === 5 && hour >= 20) return true
  if (day === 0 && hour < 22) return true
  if (day === 0 && hour >= 22) return false
  return false
}

export interface BuildH1Options {
  nowMs: number
  /** How many closed H1 bars to keep. */
  history?: number
  minCoverage?: number
}

export interface BuildH1Input {
  /** Stored broker H1 bars (may be stale — that is exactly why we roll up). */
  stored: SpotBar[]
  /** Stored M1 minutes. */
  m1: SpotBar[]
}

export function buildH1Series(
  { stored, m1 }: BuildH1Input,
  { nowMs, history = 400, minCoverage = DEFAULT_MIN_COVERAGE }: BuildH1Options,
): StrategyH1Series {
  const nowSec = Math.floor(nowMs / 1000)
  const coverage = Math.min(1, Math.max(0.1, minCoverage))
  /** Minimum real minutes an hour needs before it may close. */
  const minMinutes = Math.max(1, Math.ceil(60 * coverage))

  const storedBars = new Map<number, StrategyH1Bar>()
  for (const bar of stored) {
    if (!Number.isFinite(bar.time) || bar.time % HOUR_SECONDS !== 0) continue
    if (!validOhlc({ o: bar.open, h: bar.high, l: bar.low, c: bar.close })) continue
    const closed = bar.time + HOUR_SECONDS <= nowSec
    if (!closed) continue
    storedBars.set(bar.time, {
      ts: iso(bar.time),
      o: bar.open,
      h: bar.high,
      l: bar.low,
      c: bar.close,
      minutes: 60,
      derived: false,
      forming: false,
    })
  }

  const buckets = bucketizeM1(m1)
  let forming: StrategyH1Bar | null = null
  for (const bucket of [...buckets.values()].sort((a, b) => a.start - b.start)) {
    const ended = bucket.start + HOUR_SECONDS <= nowSec
    if (!ended) {
      if (bucket.start <= nowSec) {
        const { bar } = barFromBucket(bucket, true, true)
        forming = bar
      }
      continue
    }
    if (storedBars.has(bucket.start)) continue // broker row is authoritative
    if (bucket.minutes.size < minMinutes) continue // too sparse to be an honest bar
    const { bar } = barFromBucket(bucket, true, false)
    storedBars.set(bucket.start, bar)
  }

  const closed = [...storedBars.values()].sort(
    (a, b) => Date.parse(a.ts) - Date.parse(b.ts),
  )
  const window = closed.slice(-history)

  const gaps: StrategyGap[] = []
  for (let i = 1; i < window.length; i += 1) {
    const prev = Date.parse(window[i - 1].ts) / 1000
    const cur = Date.parse(window[i].ts) / 1000
    const missingHours = Math.round((cur - prev) / HOUR_SECONDS) - 1
    if (missingHours <= 0) continue
    gaps.push({
      from: iso(prev + HOUR_SECONDS),
      to: iso(cur),
      hours: missingHours,
      kind: isMarketClosure(prev + HOUR_SECONDS) ? "market" : "data",
    })
  }

  const m1Newest = m1.reduce<number>((max, bar) => (bar.time > max ? bar.time : max), 0)

  return {
    closed: window,
    forming,
    health: {
      closedBars: window.length,
      storedBars: window.filter((b) => !b.derived).length,
      derivedBars: window.filter((b) => b.derived).length,
      lastClosedAt: window.length ? window[window.length - 1].ts : null,
      lastTickAt: m1Newest ? iso(m1Newest + 60) : null,
      formingMinutes: forming?.minutes ?? 0,
      gaps: gaps.slice(-4),
      sourceError: null,
    },
    builtAtMs: nowMs,
  }
}

/**
 * Read stored H1 + M1 and build the live series. Never throws: a failed read
 * is reported through `health.sourceError` so the page can be honest instead
 * of rendering an empty chart.
 */
export async function loadStrategyH1Series(
  supabase: unknown,
  nowMs: number,
  opts: { history?: number; m1Limit?: number } = {},
): Promise<StrategyH1Series> {
  const history = opts.history ?? 400
  const m1Limit = opts.m1Limit ?? 6000
  const { readCtraderAnalysisBars, readCtraderM1Bars } = await import("./ctraderSpot")

  const storedRead = await readCtraderAnalysisBars(supabase as never, "H1", history)
  const m1Read = await readCtraderM1Bars(supabase as never, m1Limit)

  const errors = [storedRead.error, m1Read.error].filter((e): e is string => Boolean(e))
  const series = buildH1Series(
    { stored: storedRead.bars, m1: m1Read.bars },
    { nowMs, history },
  )
  if (errors.length) series.health.sourceError = errors.join(" · ")
  return series
}
