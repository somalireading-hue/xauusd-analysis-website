"use client"

import { useEffect, useRef } from "react"
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  ColorType,
  LineStyle,
  type IChartApi,
  type ISeriesPrimitive,
  type IPrimitivePaneView,
  type SeriesMarker,
  type UTCTimestamp,
  type CandlestickData,
  type LineData,
  type Time,
} from "lightweight-charts"

export interface ChartCandle {
  time: number // unix seconds
  open: number
  high: number
  low: number
  close: number
}

export interface ChartMarker {
  time: number
  position: "aboveBar" | "belowBar" | "inBar"
  shape: "circle" | "square" | "arrowUp" | "arrowDown"
  color: string
  text?: string
}

export interface ChartPriceLine {
  price: number
  color?: string
  title?: string
  lineStyle?: LineStyle
}

export interface ZoneSpec {
  /** origin time (unix seconds); zones extend to `to` (or right edge) */
  from?: number
  /** end time (unix seconds); defaults to the chart's right edge */
  to?: number
  /** full-width band (liquidity contour) instead of a bounded zone */
  band?: boolean
  top: number
  bottom: number
  /** rgba / hex fill (alpha baked into the color) */
  color: string
}

export interface ChartEMA {
  color: string
  data: Array<{ time: number; value: number }>
  width?: number
  title?: string
}

export interface RibbonSpec {
  /** aligned [time, value] pairs — the upper path of the ribbon */
  top: Array<{ time: number; value: number }>
  /** aligned [time, value] pairs — the lower path of the ribbon */
  bottom: Array<{ time: number; value: number }>
  /** gradient stops, top -> bottom */
  topColor?: string
  bottomColor?: string
}

interface Props {
  data: ChartCandle[]
  markers?: ChartMarker[]
  lines?: ChartPriceLine[]
  zones?: ZoneSpec[]
  emas?: ChartEMA[]
  ribbon?: RibbonSpec | null
  height?: number
  title?: string
}

/* ------------------------------------------------------------------ */
/* Zone + ribbon primitives                                            */
/* ------------------------------------------------------------------ */

interface ChartCtx {
  chart: IChartApi
  series: any
}

class ZonePane implements IPrimitivePaneView {
  constructor(
    private zones: ZoneSpec[],
    private getCtx: () => ChartCtx | null,
  ) {}

  zOrder() {
    return "bottom" as const
  }

  renderer() {
    return {
      draw: () => {},
      drawBackground: (target: any) => {
        try {
          const ctx = this.getCtx()
          if (!ctx) return
          target.useMediaCoordinateSpace(({ context, mediaSize }: any) => {
            drawZonesInto(context, ctx, this.zones, mediaSize)
          })
        } catch {
          // ignore
        }
      },
    }
  }
}

function drawZonesInto(context: CanvasRenderingContext2D, ctx: ChartCtx, zones: ZoneSpec[], mediaSize: { width: number; height: number }) {
  const { chart, series } = ctx
  const scale = chart.timeScale()
  for (const zone of zones) {
    try {
      const y1 = series.priceToCoordinate(zone.top)
      const y2 = series.priceToCoordinate(zone.bottom)
      if (y1 == null || y2 == null) continue
      const yTop = Math.max(0, Math.min(y1, y2))
      const yBot = Math.min(mediaSize.height, Math.max(y1, y2))
      if (yBot - yTop < 2) continue
      let x1 = 0
      let x2 = mediaSize.width
      if (!zone.band) {
        if (zone.from != null) {
          const x = scale.timeToCoordinate(zone.from as Time)
          x1 = x == null ? 0 : Math.max(0, Math.min(x, mediaSize.width))
        }
        if (zone.to != null) {
          const x = scale.timeToCoordinate(zone.to as Time)
          x2 = x == null ? mediaSize.width : Math.max(x1, Math.min(x, mediaSize.width))
        }
      }
      if (x2 - x1 < 2) continue
      context.save()
      context.fillStyle = zone.color
      context.fillRect(x1, yTop, x2 - x1, yBot - yTop)
      context.restore()
    } catch {
      // ignore
    }
  }
}

class ZonePrimitive implements ISeriesPrimitive<Time> {
  private ctx: ChartCtx | null = null
  private pane: ZonePane

  constructor(zones: ZoneSpec[]) {
    this.pane = new ZonePane(zones, () => this.ctx)
  }

  attached(param: { chart: IChartApi; series: any }) {
    this.ctx = { chart: param.chart, series: param.series }
  }

  detached() {
    this.ctx = null
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.pane]
  }
}

/* ------------------------------------------------------------------ */
/* Ribbon: gradient fill between two EMA-like paths                    */
/* ------------------------------------------------------------------ */

class RibbonPane implements IPrimitivePaneView {
  constructor(
    private ribbon: RibbonSpec,
    private getCtx: () => ChartCtx | null,
  ) {}

  zOrder() {
    return "bottom" as const
  }

  renderer() {
    return {
      draw: () => {},
      drawBackground: (target: any) => {
        try {
          const ctx = this.getCtx()
          if (!ctx) return
          target.useMediaCoordinateSpace(({ context, mediaSize }: any) => {
            const { chart, series } = ctx
            const scale = chart.timeScale()
            const top = this.ribbon.top
            const bottom = this.ribbon.bottom
            if (!top?.length || !bottom?.length) return
            const topColor = this.ribbon.topColor ?? "rgba(34, 211, 238, 0.30)"
            const bottomColor = this.ribbon.bottomColor ?? "rgba(167, 139, 250, 0.28)"

            const xs: number[] = []
            const topYs: number[] = []
            const botYs: number[] = []
            const n = Math.min(top.length, bottom.length)
            for (let i = 0; i < n; i++) {
              const x = scale.timeToCoordinate(top[i].time as Time)
              if (x == null) continue
              const yT = series.priceToCoordinate(top[i].value)
              const yB = series.priceToCoordinate(bottom[i].value)
              if (yT == null || yB == null) continue
              xs.push(Math.max(0, Math.min(x, mediaSize.width)))
              topYs.push(Math.max(0, Math.min(yT, mediaSize.height)))
              botYs.push(Math.max(0, Math.min(yB, mediaSize.height)))
            }
            if (xs.length < 2) return
            const gradient = context.createLinearGradient(0, 0, 0, mediaSize.height)
            gradient.addColorStop(0, topColor)
            gradient.addColorStop(1, bottomColor)
            context.save()
            context.beginPath()
            context.moveTo(xs[0], topYs[0])
            for (let i = 1; i < xs.length; i++) context.lineTo(xs[i], topYs[i])
            for (let i = xs.length - 1; i >= 0; i--) context.lineTo(xs[i], botYs[i])
            context.closePath()
            context.fillStyle = gradient
            context.fill()
            context.restore()
          })
        } catch {
          // ignore
        }
      },
    }
  }
}

class RibbonPrimitive implements ISeriesPrimitive<Time> {
  private ctx: ChartCtx | null = null
  private pane: RibbonPane

  constructor(ribbon: RibbonSpec) {
    this.pane = new RibbonPane(ribbon, () => this.ctx)
  }

  attached(param: { chart: IChartApi; series: any }) {
    this.ctx = { chart: param.chart, series: param.series }
  }

  detached() {
    this.ctx = null
  }

  paneViews(): readonly IPrimitivePaneView[] {
    return [this.pane]
  }
}

/* ------------------------------------------------------------------ */
/* Chart                                                               */
/* ------------------------------------------------------------------ */

export default function CandleChart({
  data,
  markers = [],
  lines = [],
  zones = [],
  emas = [],
  ribbon = null,
  height = 300,
  title,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)

  useEffect(() => {
    if (!ref.current || data.length === 0) return

    const container = ref.current
    const chart = createChart(container, {
      width: container.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: "#0d1420" },
        textColor: "#93a1b5",
        fontSize: 11,
        fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, Menlo, monospace",
      },
      grid: {
        vertLines: { color: "rgba(120, 144, 170, 0.08)" },
        horzLines: { color: "rgba(120, 144, 170, 0.08)" },
      },
      crosshair: {
        vertLine: { color: "rgba(56, 217, 255, 0.35)", style: LineStyle.Dashed },
        horzLine: { color: "rgba(56, 217, 255, 0.35)", style: LineStyle.Dashed },
      },
      rightPriceScale: { borderColor: "#1e293b" },
      timeScale: {
        borderColor: "#1e293b",
        timeVisible: true,
        secondsVisible: false,
      },
      handleScroll: true,
      handleScale: true,
    })
    chartRef.current = chart

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#2dd4bf",
      downColor: "#fb7185",
      borderUpColor: "#159e8c",
      borderDownColor: "#be1239",
      wickUpColor: "#2dd4bf",
      wickDownColor: "#fb7185",
      priceLineColor: "#f5c542",
      priceLineStyle: LineStyle.Dotted,
    })

    const cleanData = dedupeBars(
      data.filter(
        (d) => d && isFinite(d.open) && isFinite(d.high) && isFinite(d.low) && isFinite(d.close) && d.time > 0,
      ),
    )
    series.setData(
      cleanData.map((d) => ({
        time: d.time as UTCTimestamp,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
      })) as CandlestickData<UTCTimestamp>[],
    )

    // EMA line series (drawn above the candles, below markers)
    for (const ema of emas) {
      if (!ema.data.length) continue
      const ls = chart.addSeries(LineSeries, {
        color: ema.color,
        lineWidth: (ema.width ?? 1.5) as any,
        priceLineVisible: false,
        lastValueVisible: false,
        crosshairMarkerVisible: false,
        lineStyle: LineStyle.Solid,
      })
      ls.setData(
        ema.data
          .filter((p) => p && isFinite(p.value) && p.time > 0)
          .map((p) => ({ time: p.time as UTCTimestamp, value: p.value })) as LineData<UTCTimestamp>[],
      )
    }

    // Primitive layers — attached to the candle series; drawn behind it
    const primitives: ISeriesPrimitive<Time>[] = []
    if (ribbon && ribbon.top?.length) {
      try {
        const rp = new RibbonPrimitive(ribbon)
        primitives.push(rp)
        series.attachPrimitive(rp)
      } catch {
        // ignore
      }
    }
    if (zones.length) {
      try {
        const zp = new ZonePrimitive(zones)
        primitives.push(zp)
        series.attachPrimitive(zp)
      } catch {
        // ignore
      }
    }

    const cleanMarkers = dedupeMarkers(markers)
    const markerPlugin = cleanMarkers.length ? createSeriesMarkers(series, cleanMarkers) : null

    const seenLines = new Set<number>()
    for (const line of lines) {
      if (!isFinite(line.price) || seenLines.has(line.price)) continue
      seenLines.add(line.price)
      series.createPriceLine({
        price: line.price,
        color: line.color ?? "#f5c542",
        lineStyle: line.lineStyle ?? LineStyle.Dashed,
        lineWidth: 1,
        axisLabelVisible: true,
        title: line.title ?? "",
      })
    }

    chart.timeScale().fitContent()

    const observer = new ResizeObserver(() => {
      const w = container.clientWidth
      if (w > 0) chart.applyOptions({ width: w })
    })
    observer.observe(container)

    return () => {
      observer.disconnect()
      markerPlugin?.detach()
      for (const p of primitives) {
        try {
          series.detachPrimitive(p)
        } catch {
          // ignore
        }
      }
      chart.remove()
      chartRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(data), JSON.stringify(markers), JSON.stringify(lines), JSON.stringify(zones), JSON.stringify(emas), JSON.stringify(ribbon), height])

  if (data.length === 0) {
    return (
      <div className="chart-empty" style={{ height }}>
        <p>No candles yet — press <strong>Run scan</strong> in the header, or let the daily cron rescan.</p>
      </div>
    )
  }

  return (
    <figure className="chart-figure">
      {title ? <figcaption>{title}</figcaption> : null}
      <div ref={ref} className="chart-container" style={{ height }} />
    </figure>
  )
}

function dedupeBars(bars: ChartCandle[]): ChartCandle[] {
  const seen = new Set<number>()
  const out: ChartCandle[] = []
  for (const b of [...bars].sort((a, b) => a.time - b.time)) {
    if (seen.has(b.time)) continue
    seen.add(b.time)
    out.push(b)
  }
  return out
}

function dedupeMarkers(markers: ChartMarker[]): SeriesMarker<UTCTimestamp>[] {
  const seen = new Set<number>()
  const out: SeriesMarker<UTCTimestamp>[] = []
  for (const m of markers) {
    if (!isFinite(m.time) || seen.has(m.time)) continue
    seen.add(m.time)
    out.push({
      time: m.time as UTCTimestamp,
      position: m.position,
      shape: m.shape,
      color: m.color,
      text: m.text,
    } as SeriesMarker<UTCTimestamp>)
  }
  return out.sort((a, b) => a.time - b.time)
}
