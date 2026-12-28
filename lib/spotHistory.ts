/**
 * Pure helpers for paginated spot-history retrieval (FPT long-history workflow
 * and its tests). No I/O lives here: the server fetcher in lib/module2Server.ts
 * injects a page-fetch function; everything about ordering, deduplication,
 * gap detection and coverage accounting is decided in this file so it can be
 * verified deterministically with synthetic datasets larger than 5,000 bars.
 *
 * Provider discipline is unchanged: bars come from the existing cTrader
 * database path (single environment, chosen by pickCtraderEnvironment) with
 * the Twelve Data service only as an emergency fallback when the database has
 * nothing usable. Sources are never mixed within one payload.
 */

import { nyWallParts, type M2Bar } from "./module2"

/** Union two bar lists by timestamp. Overlay entries win at equal timestamps. Invalid rows are dropped. */
export function mergeSpotBarLists(base: M2Bar[], overlay: M2Bar[]): M2Bar[] {
  const byTime = new Map<number, M2Bar>()
  for (const b of [...base, ...overlay]) {
    if (!b || !Number.isFinite(b.time)) continue
    const { time, open, high, low, close } = b
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue
    if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue
    byTime.set(Math.floor(time), { time: Math.floor(time), open, high, low, close })
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time)
}

export interface SpotGap {
  /** Last present bar start before the hole. */
  from: number
  /** First present bar start after the hole. */
  to: number
  missingBars: number
}

export interface SpotGapReport {
  /** Non-expected holes only (market breaks excluded). */
  gaps: SpotGap[]
  /** Number of recognised market breaks (daily 17:00-18:00 NY, Fri 17:00 -> Sun 18:00 NY). */
  expectedBreaks: number
  /** Longest non-expected hole in seconds (missing span, excluding the bar interval itself). */
  longestGapSec: number
}

/**
 * A hole is an expected market break when the first missing bar starts exactly
 * at a 17:00 America/New_York close and trading resumes at the next open:
 * 18:00 the same NY date Mon-Thu (daily break), or Sunday >= 18:00 after a
 * Friday close (weekend). DST is handled by nyWallParts (real NY wall clock,
 * never a hardcoded offset).
 */
function isExpectedBreak(lastPresentTime: number, nextPresentTime: number, intervalSec: number): boolean {
  const a = nyWallParts(lastPresentTime + intervalSec)
  const b = nyWallParts(nextPresentTime)
  if (a.hour !== 17 || a.minute !== 0) return false
  if (a.weekday >= 1 && a.weekday <= 4 && b.date === a.date && b.hour === 18 && b.minute === 0) return true
  if (a.weekday === 5 && b.weekday === 0 && b.hour >= 18) return true
  return false
}

export function detectSpotGaps(bars: M2Bar[], intervalSec: number): SpotGapReport {
  const gaps: SpotGap[] = []
  let expectedBreaks = 0
  let longestGapSec = 0
  for (let i = 1; i < bars.length; i++) {
    const from = bars[i - 1].time
    const to = bars[i].time
    const diff = to - from
    if (diff <= intervalSec) continue
    if (isExpectedBreak(from, to, intervalSec)) {
      expectedBreaks++
      continue
    }
    longestGapSec = Math.max(longestGapSec, diff - intervalSec)
    gaps.push({ from, to, missingBars: Math.max(1, Math.round(diff / intervalSec) - 1) })
  }
  return { gaps, expectedBreaks, longestGapSec }
}

export interface PagedFetchResult {
  bars: M2Bar[]
  /** True when every page up to the end of the range was retrieved without error or truncation. */
  complete: boolean
  /** True when retrieval stopped because maxBars was reached before the range ended. */
  truncated: boolean
  pagesFetched: number
  error: string | null
}

/**
 * Drive a paginated fetcher until a short page (end of range), maxBars, or an
 * error. Bars are deduplicated/sorted and clipped to [fromSec, toSec). On a
 * provider error the bars gathered so far are returned with complete=false —
 * partial retrieval is reported, never silently presented as complete.
 */
export async function fetchPagedSpotBars(
  fetchPage: (offset: number, limit: number) => Promise<M2Bar[]>,
  opts: { pageSize?: number; maxBars: number; fromSec: number; toSec: number; intervalSec?: number },
): Promise<PagedFetchResult> {
  const pageSize = Math.min(5000, Math.max(1, Math.floor(opts.pageSize ?? 1000)))
  const maxBars = Math.max(1, Math.floor(opts.maxBars))
  const raw: M2Bar[] = []
  let offset = 0
  let pagesFetched = 0
  let truncated = false
  let error: string | null = null

  while (raw.length < maxBars) {
    let page: M2Bar[]
    try {
      page = await fetchPage(offset, pageSize)
    } catch (err) {
      error = err instanceof Error ? err.message : String(err)
      break
    }
    pagesFetched++
    if (!Array.isArray(page) || page.length === 0) break
    raw.push(...page)
    offset += page.length
    if (page.length < pageSize) break
  }
  if (raw.length >= maxBars) truncated = true

  const merged = mergeSpotBarLists([], raw).filter((b) => b.time >= opts.fromSec && b.time < opts.toSec)
  const complete = !truncated && error == null
  return { bars: merged, complete, truncated, pagesFetched, error }
}

export interface SpotCoverage {
  requestedFrom: number
  requestedTo: number
  /** Actual first bar start, or null when no bars were retrieved. */
  from: number | null
  /** Actual coverage end (last bar start + interval), or null when empty. */
  to: number | null
  count: number
  gapCount: number
  longestGapSec: number
  /** Sample of non-expected gaps (capped) for display. */
  gaps: SpotGap[]
  expectedBreaks: number
  truncated: boolean
  /** True only when the requested range is fully covered by contiguous bars. */
  complete: boolean
}

export function summarizeSpotCoverage(
  bars: M2Bar[],
  requestedFrom: number,
  requestedTo: number,
  opts: { intervalSec?: number; truncated?: boolean } = {},
): SpotCoverage {
  const intervalSec = opts.intervalSec ?? 300
  const truncated = opts.truncated ?? false
  if (!bars.length) {
    return {
      requestedFrom,
      requestedTo,
      from: null,
      to: null,
      count: 0,
      gapCount: 0,
      longestGapSec: 0,
      gaps: [],
      expectedBreaks: 0,
      truncated,
      complete: false,
    }
  }
  const report = detectSpotGaps(bars, intervalSec)
  const first = bars[0].time
  const lastEnd = bars[bars.length - 1].time + intervalSec
  const coversStart = first <= requestedFrom + intervalSec
  const coversEnd = lastEnd >= requestedTo - intervalSec
  return {
    requestedFrom,
    requestedTo,
    from: first,
    to: lastEnd,
    count: bars.length,
    gapCount: report.gaps.length,
    longestGapSec: report.longestGapSec,
    gaps: report.gaps.slice(0, 25),
    expectedBreaks: report.expectedBreaks,
    truncated,
    complete: !truncated && report.gaps.length === 0 && coversStart && coversEnd,
  }
}
