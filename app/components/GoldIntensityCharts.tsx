"use client"

import { useEffect, useRef } from "react"
import {
  ColorType,
  HistogramSeries,
  LineSeries,
  LineStyle,
  createChart,
  type IChartApi,
  type LogicalRange,
  type MouseEventParams,
  type Time,
  type UTCTimestamp,
} from "lightweight-charts"
import { formatEatClock, formatUtcClock, isLondonNyOverlap } from "@/lib/gold-intensity/math"
import type { GoldVenueBarRow } from "@/lib/gold-intensity/types"

export interface GoldIntensityChartsProps {
  bars: GoldVenueBarRow[]
  selectedBucketTs: string | null
  onSelectBucketTs: (bucketTs: string | null) => void
}

function toUtcTimestamp(iso: string): UTCTimestamp {
  return Math.floor(Date.parse(iso) / 1000) as UTCTimestamp
}

/** Axis ticks labeled in UTC (HH:MM UTC); crosshair tooltip carries dual UTC | EAT. */
function fmtAxisTime(time: Time): string {
  if (typeof time !== "number") return ""
  return formatUtcClock(time)
}

/** Insert a whitespace point between non-contiguous 5m buckets so line series
 * break cleanly across market closures and missing data instead of bridging them. */
function withGapBreaks<T extends { time: UTCTimestamp }>(
  points: T[],
  intervalSec = 300,
): Array<T | { time: UTCTimestamp }> {
  if (points.length <= 1) return points
  const out: Array<T | { time: UTCTimestamp }> = [points[0]]
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1].time
    const curr = points[i].time
    if (curr - prev > intervalSec) {
      out.push({ time: (prev + intervalSec) as UTCTimestamp })
    }
    out.push(points[i])
  }
  return out
}

function baseChartOptions(width: number, height: number, showTimeAxis: boolean) {
  return {
    width: Math.max(width, 280),
    height,
    layout: {
      background: { type: ColorType.Solid as const, color: "#080d17" },
      textColor: "#8fa0b8",
      fontFamily: '"JetBrains Mono", "Fira Code", monospace',
      fontSize: 10,
    },
    grid: {
      vertLines: { color: "rgba(148, 163, 184, 0.06)" },
      horzLines: { color: "rgba(148, 163, 184, 0.06)" },
    },
    crosshair: {
      vertLine: { color: "rgba(0, 240, 255, 0.45)", width: 1 as const, style: LineStyle.Dashed },
      horzLine: { color: "rgba(148, 163, 184, 0.3)", width: 1 as const, style: LineStyle.Dashed },
    },
    rightPriceScale: {
      borderColor: "#1e293b",
      scaleMargins: { top: 0.14, bottom: 0.08 },
    },
    timeScale: {
      visible: showTimeAxis,
      borderColor: "#1e293b",
      timeVisible: true,
      secondsVisible: false,
      tickMarkFormatter: (t: Time) => fmtAxisTime(t),
    },
    localization: {
      timeFormatter: (t: Time) => {
        if (typeof t !== "number") return ""
        return `${formatUtcClock(t)} | ${formatEatClock(t)}`
      },
    },
  }
}

export default function GoldIntensityCharts({
  bars,
  selectedBucketTs,
  onSelectBucketTs,
}: GoldIntensityChartsProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const volRef = useRef<HTMLDivElement | null>(null)
  const intRef = useRef<HTMLDivElement | null>(null)
  const sizeRef = useRef<HTMLDivElement | null>(null)
  const onSelectRef = useRef(onSelectBucketTs)
  onSelectRef.current = onSelectBucketTs

  useEffect(() => {
    const volEl = volRef.current
    const intEl = intRef.current
    const sizeEl = sizeRef.current
    const wrapEl = wrapRef.current
    if (!volEl || !intEl || !sizeEl || !wrapEl || bars.length === 0) return

    const initialWidth = wrapEl.clientWidth || 720
    const timeToBucket = new Map<number, string>()
    for (const b of bars) {
      timeToBucket.set(Math.floor(Date.parse(b.bucket_ts) / 1000), b.bucket_ts)
    }

    const volChart = createChart(volEl, baseChartOptions(initialWidth, 176, true))
    const intChart = createChart(intEl, {
      ...baseChartOptions(initialWidth, 176, true),
      leftPriceScale: {
        visible: true,
        borderColor: "#1e293b",
        scaleMargins: { top: 0.14, bottom: 0.08 },
      },
    })
    const sizeChart = createChart(sizeEl, baseChartOptions(initialWidth, 160, true))

    // 1) Normalized Volume (V_m in troy oz)
    const futuresVolSeries = volChart.addSeries(HistogramSeries, {
      title: "GC V_m (oz)",
      priceFormat: { type: "volume" },
      priceLineVisible: false,
    })
    const gldVolSeries = volChart.addSeries(LineSeries, {
      title: "GLD V_m (oz)",
      color: "#f5c542",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
    })

    futuresVolSeries.setData(
      bars.map((b) => {
        const overlap = isLondonNyOverlap(b.bucket_ts)
        const activeColor = b.lbma_window
          ? "rgba(245, 158, 11, 0.85)"
          : overlap
            ? "rgba(245, 197, 66, 0.72)"
            : "rgba(34, 211, 238, 0.65)"
        return b.futures_vol_oz != null
          ? { time: toUtcTimestamp(b.bucket_ts), value: b.futures_vol_oz, color: activeColor }
          : { time: toUtcTimestamp(b.bucket_ts) }
      }),
    )

    // Leave whitespace gaps when GLD is inactive and across missing 5m buckets so lines break cleanly.
    gldVolSeries.setData(
      withGapBreaks(
        bars.map((b) =>
          b.gld_active && b.gld_vol_oz != null
            ? { time: toUtcTimestamp(b.bucket_ts), value: b.gld_vol_oz }
            : { time: toUtcTimestamp(b.bucket_ts) },
        ),
      ),
    )

    // 2) Trading Intensity (I_m oz/min & R_m ratio)
    const intensitySeries = intChart.addSeries(HistogramSeries, {
      title: "I_m (oz/min)",
      priceScaleId: "right",
      priceFormat: { type: "price", precision: 0, minMove: 1 },
      priceLineVisible: false,
    })
    const relRatioSeries = intChart.addSeries(LineSeries, {
      title: "R_m (20d slot)",
      priceScaleId: "left",
      color: "#a78bfa",
      lineWidth: 2,
      priceLineVisible: false,
      lastValueVisible: true,
    })

    intensitySeries.setData(
      bars.map((b) => {
        const overlap = isLondonNyOverlap(b.bucket_ts)
        const color =
          b.regime === "MANIPULATION"
            ? "rgba(255, 42, 109, 0.82)"
            : b.regime === "DISTRIBUTION"
              ? "rgba(45, 212, 191, 0.82)"
              : b.regime === "ACCUMULATION"
                ? "rgba(56, 189, 248, 0.82)"
                : overlap
                  ? "rgba(245, 197, 66, 0.52)"
                  : "rgba(45, 212, 191, 0.35)"
        return b.futures_intensity != null
          ? { time: toUtcTimestamp(b.bucket_ts), value: b.futures_intensity, color }
          : { time: toUtcTimestamp(b.bucket_ts) }
      }),
    )

    relRatioSeries.setData(
      withGapBreaks(
        bars.map((b) =>
          b.futures_rel_intensity != null
            ? { time: toUtcTimestamp(b.bucket_ts), value: b.futures_rel_intensity }
            : { time: toUtcTimestamp(b.bucket_ts) },
        ),
      ),
    )

    relRatioSeries.createPriceLine({ price: 1.0, color: "rgba(148, 163, 184, 0.45)", lineStyle: LineStyle.Dotted, lineWidth: 1, axisLabelVisible: true, title: "1.0×" })
    relRatioSeries.createPriceLine({ price: 1.25, color: "rgba(56, 189, 248, 0.45)", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "ACC" })
    relRatioSeries.createPriceLine({ price: 1.5, color: "rgba(45, 212, 191, 0.45)", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "DIST" })
    relRatioSeries.createPriceLine({ price: 1.8, color: "rgba(255, 42, 109, 0.45)", lineStyle: LineStyle.Dashed, lineWidth: 1, axisLabelVisible: false, title: "MANIP" })

    // 3) Estimated Trade Size (avgSizeOz + sizeMode tint)
    const sizeSeries = sizeChart.addSeries(HistogramSeries, {
      title: "avgSize (oz)",
      priceFormat: { type: "price", precision: 1, minMove: 0.1 },
      priceLineVisible: false,
    })

    sizeSeries.setData(
      bars.map((b) => {
        const color =
          b.size_mode === "EXACT_PRINT"
            ? "rgba(56, 189, 248, 0.85)"
            : b.avg_size_oz != null
              ? "rgba(251, 191, 36, 0.72)"
              : "rgba(100, 116, 139, 0.35)"
        return b.avg_size_oz != null
          ? { time: toUtcTimestamp(b.bucket_ts), value: b.avg_size_oz, color }
          : { time: toUtcTimestamp(b.bucket_ts) }
      }),
    )

    // Lookup actual finite values per timestamp so crosshair sync never sends NaN.
    const seriesValueMaps: Array<Map<number, number>> = [
      new Map(),
      new Map(),
      new Map(),
    ]
    for (const b of bars) {
      const t = Math.floor(Date.parse(b.bucket_ts) / 1000)
      if (b.futures_vol_oz != null && Number.isFinite(b.futures_vol_oz)) seriesValueMaps[0].set(t, b.futures_vol_oz)
      if (b.futures_intensity != null && Number.isFinite(b.futures_intensity)) seriesValueMaps[1].set(t, b.futures_intensity)
      if (b.avg_size_oz != null && Number.isFinite(b.avg_size_oz)) seriesValueMaps[2].set(t, b.avg_size_oz)
    }

    const allCharts: IChartApi[] = [volChart, intChart, sizeChart]
    let syncingRange = false
    let syncingCross = false

    const rangeHandlers = allCharts.map((source) => {
      const handler = (range: LogicalRange | null) => {
        if (!range || syncingRange) return
        syncingRange = true
        for (const target of allCharts) {
          if (target !== source) target.timeScale().setVisibleLogicalRange(range)
        }
        syncingRange = false
      }
      source.timeScale().subscribeVisibleLogicalRangeChange(handler)
      return { source, handler }
    })

    const crossHandlers = allCharts.map((source) => {
      const handler = (param: MouseEventParams<Time>) => {
        if (syncingCross) return
        syncingCross = true
        if (param.time && typeof param.time === "number") {
          const bucket = timeToBucket.get(param.time) ?? null
          onSelectRef.current(bucket)
          for (let j = 0; j < allCharts.length; j++) {
            const target = allCharts[j]
            if (target === source) continue
            const targetVal = seriesValueMaps[j].get(param.time)
            const targetSeries = j === 0 ? futuresVolSeries : j === 1 ? intensitySeries : sizeSeries
            if (targetVal !== undefined) {
              target.setCrosshairPosition(targetVal, param.time, targetSeries)
            } else {
              target.clearCrosshairPosition()
            }
          }
        } else {
          onSelectRef.current(null)
          for (const target of allCharts) {
            if (target !== source) target.clearCrosshairPosition()
          }
        }
        syncingCross = false
      }
      source.subscribeCrosshairMove(handler)
      return { source, handler }
    })

    // Fit recent bars neatly on mount.
    volChart.timeScale().fitContent()

    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width
      if (!w || w < 100) return
      const width = Math.floor(w)
      for (const c of allCharts) c.applyOptions({ width })
    })
    ro.observe(wrapEl)

    return () => {
      ro.disconnect()
      for (const { source, handler } of rangeHandlers) {
        source.timeScale().unsubscribeVisibleLogicalRangeChange(handler)
      }
      for (const { source, handler } of crossHandlers) {
        source.unsubscribeCrosshairMove(handler)
      }
      for (const c of allCharts) c.remove()
    }
  }, [bars])

  const hasRelData = bars.some((b) => b.futures_rel_intensity != null)
  const hasSizeData = bars.some((b) => b.avg_size_oz != null)

  if (bars.length === 0) {
    return (
      <div className="gi-charts-empty" role="status">
        <strong>No 5-minute venue bars available yet.</strong> Charts appear automatically once scheduled ingestion stores the first completed bar.
        <details>
          <summary>Setup details</summary>
          Apply the Supabase migration and trigger ingestion via <code>POST /api/gold-intensity/ingest</code> or <strong>Sync now</strong> (table: <code>gold_venue_bars_5m</code>).
        </details>
      </div>
    )
  }

  return (
    <div className="gi-charts-stack" ref={wrapRef} data-selected-ts={selectedBucketTs ?? ""}>
      <div className="gi-chart-block">
        <div className="gi-chart-label">
          <span>1 · NORMALIZED VOLUME (V_m · TROY OZ)</span>
          <small>
            <i className="gi-dot gi-dot-cyan" /> COMEX GC (100 oz/contract)
            <i className="gi-dot gi-dot-gold" /> GLD (active NY hours only)
            <i className="gi-dot gi-dot-amber" /> LBMA Fix Window
          </small>
        </div>
        <div className="gi-chart-canvas" ref={volRef} />
      </div>

      <div className="gi-chart-block">
        <div className="gi-chart-label">
          <span>2 · TRADING INTENSITY (I_m OZ/MIN &amp; R_m 20D SLOT RATIO)</span>
          <small>
            <i className="gi-dot gi-dot-teal" /> I_m (right)
            <i className="gi-dot gi-dot-violet" /> R_m (left, null &lt; 5 samples)
          </small>
        </div>
        <div className="gi-chart-canvas" ref={intRef} />
        {!hasRelData ? (
          <div className="gi-chart-note">R_m line warming up — needs ≥5 prior trading days per 5-minute slot.</div>
        ) : null}
      </div>

      <div className="gi-chart-block">
        <div className="gi-chart-label">
          <span>3 · ESTIMATED TRADE SIZE (avgSizeOz · sizeMode)</span>
          <small>
            <i className="gi-dot gi-dot-blue" /> EXACT_PRINT
            <i className="gi-dot gi-dot-amber" /> BAR_PROXY
            <span className="gi-overlap-key">07:30–09:30 NY (DST-aware) overlap highlighted gold</span>
          </small>
        </div>
        <div className="gi-chart-canvas" ref={sizeRef} />
        {!hasSizeData ? (
          <div className="gi-chart-note">No average-size data — Yahoo GC=F bars carry volume, not trade count (see readout 03). Only fully closed 5-minute bars are published.</div>
        ) : null}
      </div>
    </div>
  )
}
