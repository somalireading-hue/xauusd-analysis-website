/**
 * M1 → M5 / M15 aggregation for the intelligence engines.
 *
 * cTrader stores M1 candles; the bias engine needs M15 and the confirmation
 * engine needs M5. Aggregation is reliable ONLY for complete buckets:
 *  - A bucket is complete when its end time is at or before `nowMs`.
 *  - The forming (incomplete) bucket is always dropped — an unfinished
 *    candle is never a confirmed candle.
 *  - Buckets with missing M1 minutes are still emitted but flagged via
 *    `missingMinutes`, so callers can judge continuity honestly.
 *  - Tick volume is summed and stays labelled tick volume.
 */

import type { OhlcBar } from "../indicators"

export interface M1Input {
  ts: string
  o: number
  h: number
  l: number
  c: number
  volume: number | null
}

export interface ResampledBar extends OhlcBar {
  /** Sum of cTrader tick volume in the bucket (broker quote updates). */
  tickVolume: number | null
  /** M1 minutes missing from this bucket (0 = fully continuous). */
  missingMinutes: number
  /** M1 bars that contributed to this bucket. */
  sourceBars: number
}

export interface ResampleResult {
  bars: ResampledBar[]
  /** Buckets skipped because they were still forming at `nowMs`. */
  formingDropped: number
  /** Total M1 minutes missing across the emitted range. */
  missingMinutes: number
}

const MINUTE_MS = 60_000

function toMs(ts: string): number {
  const t = Date.parse(ts)
  return Number.isFinite(t) ? t : NaN
}

/**
 * Aggregate M1 bars into `bucketMinutes`-minute UTC buckets.
 * Input may be unsorted/duplicated; output is sorted, deduped, and contains
 * only completed buckets.
 */
export function resampleM1(
  m1: M1Input[],
  bucketMinutes: number,
  nowMs: number,
): ResampleResult {
  const bucketMs = bucketMinutes * MINUTE_MS
  if (!Number.isFinite(bucketMs) || bucketMs <= 0) {
    throw new Error("bucketMinutes must be positive")
  }

  // Dedupe by minute timestamp (last write wins), drop invalid rows.
  const byMinute = new Map<number, M1Input>()
  for (const row of m1) {
    const ms = toMs(row.ts)
    if (!Number.isFinite(ms)) continue
    if (![row.o, row.h, row.l, row.c].every(Number.isFinite)) continue
    if (row.h < row.l) continue
    byMinute.set(Math.floor(ms / MINUTE_MS) * MINUTE_MS, row)
  }
  const minutes = [...byMinute.keys()].sort((a, b) => a - b)

  interface Bucket {
    startMs: number
    open: number
    high: number
    low: number
    close: number
    tickVolume: number
    hasVolume: boolean
    sourceBars: number
    lastMinuteMs: number
  }
  const buckets = new Map<number, Bucket>()
  for (const ms of minutes) {
    const startMs = Math.floor(ms / bucketMs) * bucketMs
    const row = byMinute.get(ms)!
    let b = buckets.get(startMs)
    if (!b) {
      b = {
        startMs,
        open: row.o,
        high: row.h,
        low: row.l,
        close: row.c,
        tickVolume: 0,
        hasVolume: false,
        sourceBars: 0,
        lastMinuteMs: ms,
      }
      buckets.set(startMs, b)
    }
    b.high = Math.max(b.high, row.h)
    b.low = Math.min(b.low, row.l)
    b.close = row.c
    b.lastMinuteMs = ms
    b.sourceBars += 1
    if (typeof row.volume === "number" && Number.isFinite(row.volume)) {
      b.tickVolume += row.volume
      b.hasVolume = true
    }
  }

  const bars: ResampledBar[] = []
  let formingDropped = 0
  let missingMinutes = 0
  for (const startMs of [...buckets.keys()].sort((a, b) => a - b)) {
    const b = buckets.get(startMs)!
    const bucketEndMs = startMs + bucketMs
    if (bucketEndMs > nowMs) {
      // Still forming — never emit as a confirmed candle.
      formingDropped += 1
      continue
    }
    const expected = bucketMinutes
    const missing = Math.max(0, expected - b.sourceBars)
    missingMinutes += missing
    bars.push({
      time: Math.floor(startMs / 1000),
      open: b.open,
      high: b.high,
      low: b.low,
      close: b.close,
      tickVolume: b.hasVolume ? b.tickVolume : null,
      missingMinutes: missing,
      sourceBars: b.sourceBars,
    })
  }

  return { bars, formingDropped, missingMinutes }
}

/** Convenience: completed M15 bars (bias timeframe). */
export function resampleM15(m1: M1Input[], nowMs: number): ResampleResult {
  return resampleM1(m1, 15, nowMs)
}

/** Convenience: completed M5 bars (confirmation timeframe). */
export function resampleM5(m1: M1Input[], nowMs: number): ResampleResult {
  return resampleM1(m1, 5, nowMs)
}
