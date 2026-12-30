/**
 * Keep cached scan overlays visible and aligned on the candles a chart draws.
 *
 * The dashboard's four spot panes draw candles from fresher cTrader database spot
 * history (`resolveLiveChartHistory`) while their zone, liquidity, wave, and
 * signal rows come from the last cached Supabase scan. Overlay information must
 * stay visible in that mode instead of being blanked, and every timestamp drawn
 * through lightweight-charts must exist on a rendered bar so markers, zones,
 * and trend lines are not silently dropped (or throw inside marker lookup).
 *
 * - Price levels (`lines`) and liquidity contour bands (`contours`) are price
 *   coordinates and are drawn unchanged regardless of candle source.
 * - EMA lines and ribbons carrying `period` are recomputed on the drawn closed
 *   candles only (never the forming bar), so they reach the latest closed
 *   provider candle rather than stopping at the cached snapshot's end.
 * - Markers align to closed bars that exist on the main candlestick series.
 *   Zones, trend lines, and vertical lines align to timestamps on the chart's
 *   time scale (`timeToCoordinate` requires an exact time scale point).
 */

import { emaOf } from "./indicators"
import type { ChartMarker } from "./chartMarkers"
import type {
  ChartCandle,
  ChartEMA,
  ChartPriceLine,
  ChartVerticalLine,
  ContourSpec,
  RibbonSpec,
  TrendLineSpec,
  ZoneSpec,
} from "../app/components/CandleChart"

/** Sorted, deduplicated positive bar times. */
export function barTimes(bars: ChartCandle[]): number[] {
  return [...new Set(bars.map((b) => b.time).filter((t) => Number.isFinite(t) && t > 0))].sort((a, b) => a - b)
}

/** Nearest value in `times` (sorted ascending, non-empty); clamps to ends. */
export function nearestBarTime(times: readonly number[], target: number): number {
  if (target <= times[0]) return times[0]
  const last = times[times.length - 1]
  if (target >= last) return last
  let lo = 0
  let hi = times.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (times[mid] < target) lo = mid
    else hi = mid
  }
  return target - times[lo] <= times[hi] - target ? times[lo] : times[hi]
}

/** Median positive spacing between adjacent bars (seconds). */
export function medianBarStep(times: readonly number[]): number {
  const diffs: number[] = []
  for (let i = 1; i < times.length; i++) {
    const d = times[i] - times[i - 1]
    if (d > 0) diffs.push(d)
  }
  if (!diffs.length) return 3600
  diffs.sort((a, b) => a - b)
  return diffs[Math.floor(diffs.length / 2)]
}

function uniqueSorted(values: number[]): number[] {
  return [...new Set(values)].sort((a, b) => a - b)
}

function timeScalePoints(closedTimes: number[], formingTime?: number | null): number[] {
  if (formingTime != null && Number.isFinite(formingTime) && formingTime > 0 && closedTimes.length) {
    return uniqueSorted([...closedTimes, formingTime])
  }
  return closedTimes
}

/**
 * Map cached markers onto closed bars that exist on the main candlestick
 * series. Markers already on a drawn closed bar keep their exact time; markers
 * close to the window (within one bar spacing, e.g. a cached snapshot slightly
 * ahead of the provider window's last closed bar) snap to the nearest drawn
 * closed bar. Events far outside the drawn window are omitted instead of being
 * piled onto the first/last candle.
 */
export function alignMarkersToBars(markers: ChartMarker[], closedBars: ChartCandle[]): ChartMarker[] {
  const closedTimes = barTimes(closedBars)
  if (!closedTimes.length) return []
  const timeSet = new Set(closedTimes)
  const step = medianBarStep(closedTimes)
  const minT = closedTimes[0] - step
  const maxT = closedTimes[closedTimes.length - 1] + step

  const out: ChartMarker[] = []
  for (const marker of markers) {
    if (!marker || !Number.isFinite(marker.time) || marker.time <= 0) continue
    if (marker.time < minT || marker.time > maxT) continue
    const t = timeSet.has(marker.time) ? marker.time : nearestBarTime(closedTimes, marker.time)
    out.push(t === marker.time ? marker : { ...marker, time: t })
  }
  return out.sort((a, b) => a.time - b.time)
}

/**
 * Keep zones' price bounds untouched and align their optional time bounds to
 * drawn bars so `timeToCoordinate` resolves. Zones starting before the drawn
 * window keep their original `from` (drawn from the left canvas edge), and open
 * zones (`to` omitted or >= last bar) extend to the right edge as designed.
 */
export function alignZonesToBars(zones: ZoneSpec[], closedBars: ChartCandle[]): ZoneSpec[] {
  const times = barTimes(closedBars)
  if (!times.length) return zones
  const firstTime = times[0]
  const lastTime = times[times.length - 1]
  const timeSet = new Set(times)
  return zones.map((z) => {
    const next: ZoneSpec = { ...z }
    if (z.from != null && Number.isFinite(z.from) && z.from >= firstTime && z.from <= lastTime && !timeSet.has(z.from)) {
      next.from = nearestBarTime(times, z.from)
    }
    if (z.to != null && Number.isFinite(z.to) && z.to >= firstTime && z.to <= lastTime && !timeSet.has(z.to)) {
      next.to = nearestBarTime(times, z.to)
    }
    return next
  })
}

/** Snap trend-line endpoints to time scale points (`timeToCoordinate` needs exact points). */
export function alignTrendLinesToBars(
  lines: TrendLineSpec[],
  closedBars: ChartCandle[],
  formingTime?: number | null,
): TrendLineSpec[] {
  const times = timeScalePoints(barTimes(closedBars), formingTime)
  if (!times.length) return lines
  return lines.map((line) => ({
    ...line,
    fromTime: nearestBarTime(times, line.fromTime),
    toTime: nearestBarTime(times, line.toTime),
  }))
}

export function alignVerticalLinesToBars(
  lines: ChartVerticalLine[],
  closedBars: ChartCandle[],
  formingTime?: number | null,
): ChartVerticalLine[] {
  const times = timeScalePoints(barTimes(closedBars), formingTime)
  if (!times.length) return lines
  return lines.map((line) => ({ ...line, time: nearestBarTime(times, line.time) }))
}

/**
 * Recompute EMAs on the closed bars drawn on the main series. Only closed bars
 * are passed in by CandleChart, so EMAs never treat the forming candle as
 * confirmed data. Callers without `period` keep their supplied `data` as-is.
 */
export function computeEmasForBars(emas: ChartEMA[], closedBars: ChartCandle[]): ChartEMA[] {
  if (!closedBars.length) return emas
  return emas.map((ema) => {
    if (ema.period != null && Number.isFinite(ema.period) && ema.period >= 1) {
      return { ...ema, data: emaOf(closedBars, Math.round(ema.period)) }
    }
    return ema
  })
}

/** Recompute ribbon bands on drawn closed bars when periods are supplied. */
export function computeRibbonForBars(ribbon: RibbonSpec | null, closedBars: ChartCandle[]): RibbonSpec | null {
  if (!ribbon || !closedBars.length) return ribbon
  if (ribbon.topPeriod != null && ribbon.bottomPeriod != null && ribbon.topPeriod >= 1 && ribbon.bottomPeriod >= 1) {
    return {
      ...ribbon,
      top: emaOf(closedBars, Math.round(ribbon.topPeriod)),
      bottom: emaOf(closedBars, Math.round(ribbon.bottomPeriod)),
    }
  }
  return ribbon
}

export interface OverlayInputs {
  markers?: ChartMarker[]
  lines?: ChartPriceLine[]
  zones?: ZoneSpec[]
  contours?: ContourSpec[]
  emas?: ChartEMA[]
  ribbon?: RibbonSpec | null
  trendLines?: TrendLineSpec[]
  verticalLines?: ChartVerticalLine[]
}

export interface ResolvedOverlays {
  markers: ChartMarker[]
  lines: ChartPriceLine[]
  zones: ZoneSpec[]
  contours: ContourSpec[]
  emas: ChartEMA[]
  ribbon: RibbonSpec | null
  trendLines: TrendLineSpec[]
  verticalLines: ChartVerticalLine[]
}

/**
 * Resolve the overlays CandleChart draws for `cleanBars` (the exact deduped,
 * valid closed bars fed to the main candlestick series) and `formingTime`.
 * When `cachedOverlays` is false (PO3, Module 2), inputs pass through untouched.
 */
export function resolveDisplayedOverlays(
  input: OverlayInputs,
  cleanBars: ChartCandle[],
  formingTime: number | null,
  cachedOverlays: boolean,
): ResolvedOverlays {
  const markers = input.markers ?? []
  const lines = input.lines ?? []
  const zones = input.zones ?? []
  const contours = input.contours ?? []
  const emas = input.emas ?? []
  const ribbon = input.ribbon ?? null
  const trendLines = input.trendLines ?? []
  const verticalLines = input.verticalLines ?? []
  if (!cachedOverlays) {
    return { markers, lines, zones, contours, emas, ribbon, trendLines, verticalLines }
  }
  return {
    markers: alignMarkersToBars(markers, cleanBars),
    // Lightweight Charts draws each native price-line tag independently;
    // close BOS/CHoCH levels therefore overprint one another. Keep the lines,
    // hide those native tags, and expose every name and price in CandleChart's
    // wrapped readout. Non-cached PO3/M2 charts keep their existing behavior.
    lines: lines.map((line) => ({ ...line, axisLabelVisible: false })),
    zones: alignZonesToBars(zones, cleanBars),
    contours,
    emas: computeEmasForBars(emas, cleanBars),
    ribbon: computeRibbonForBars(ribbon, cleanBars),
    trendLines: alignTrendLinesToBars(trendLines, cleanBars, formingTime),
    verticalLines: alignVerticalLinesToBars(verticalLines, cleanBars, formingTime),
  }
}
