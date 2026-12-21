"use client"

import { useEffect, useRef } from "react"
import { collapseLabelCollisions, collapseMarkerLabels, layoutChartLabels, type ChartLabelCandidate } from "@/lib/chartLabels"
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  LineSeries,
  ColorType,
  LineStyle,
  type IChartApi,
  type ISeriesPrimitive,
  type IPriceLine,
  type IPrimitivePaneView,
  type UTCTimestamp,
  type CandlestickData,
  type LineData,
  type Time,
} from "lightweight-charts"

import { dedupeMarkers, type ChartMarker } from "@/lib/chartMarkers"
import { liveSpotChartPresentation } from "@/lib/liveChart"
import {
  selectChartLiveCandle,
  type LiveCandleInterval,
} from "@/lib/liveCandleModel"
import { useOptionalCurrentQuoteState, utcClock } from "./CurrentQuotes"
import { useOptionalLiveCandleState } from "./LiveCandles"
export type { ChartMarker } from "@/lib/chartMarkers"

export interface ChartCandle {
  time: number // unix seconds
  open: number
  high: number
  low: number
  close: number
}

export interface ChartPriceLine {
  price: number
  color?: string
  title?: string
  lineStyle?: LineStyle
  /** Default true; PO3 disables axis tags because its values are in the trade card. */
  axisLabelVisible?: boolean
}

export interface ZoneSpec {
  /** origin time (unix seconds); zones extend to `to` (or right edge) */
  from?: number
  /** end time (unix seconds); defaults to the chart's right edge */
  to?: number
  /** full-width band instead of a bounded zone */
  band?: boolean
  top: number
  bottom: number
  /** rgba / hex fill */
  color: string
  /** multi-layer "heatmap" fill (1 = flat, 3 = core + 2 soft layers) */
  layers?: number
}

export interface ContourSpec {
  /** full-width glowing band */
  top: number
  bottom: number
  /** core color (bright) — drawn in the middle of the band */
  color: string
  /** soft outer glow — same hue accepted */
  glow?: string
  /** 1 = subtle, 2 = strong (brighter) */
  strength?: 1 | 2
}

export interface TrendLineSpec {
  fromTime: number
  fromPrice: number
  toTime: number
  toPrice: number
  color?: string
  /** 1 = solid-ish, 2 = dashed */
  dashed?: boolean
  width?: number
  /** Optional canvas label drawn at the start of the line. */
  label?: string
  /** Optional canvas-label opacity. Default: 0.8. */
  labelOpacity?: number
  /** Higher-priority labels win collision placement. */
  labelPriority?: number
}

export interface ChartVerticalLine {
  time: number
  color?: string
  title?: string
  /** Higher-priority titles win measured label collisions. */
  labelPriority?: number
  dashed?: boolean
  width?: number
}

export interface ChartEMA {
  color: string
  data: Array<{ time: number; value: number }>
  width?: number
  title?: string
}

export interface RibbonSpec {
  top: Array<{ time: number; value: number }>
  bottom: Array<{ time: number; value: number }>
  topColor?: string
  bottomColor?: string
}

export interface ChartTheme {
  /** solid or vertical gradient background */
  background?: { type: "solid"; color: string } | { type: "gradient"; topColor: string; bottomColor: string }
  textColor?: string
  gridColor?: string
  borderColor?: string
  crosshairColor?: string
  upColor?: string
  downColor?: string
  upBorder?: string
  downBorder?: string
  upWick?: string
  downWick?: string
  priceLineColor?: string
}

interface Props {
  data: ChartCandle[]
  markers?: ChartMarker[]
  lines?: ChartPriceLine[]
  zones?: ZoneSpec[]
  contours?: ContourSpec[]
  emas?: ChartEMA[]
  ribbon?: RibbonSpec | null
  trendLines?: TrendLineSpec[]
  verticalLines?: ChartVerticalLine[]
  height?: number
  title?: string
  theme?: ChartTheme
  /** suppress the default last-close price line (e.g. when the caller draws an ENTRY line over it) */
  hidePriceLine?: boolean
  /** suppress the automatic last-price axis badge when labels are managed by the caller */
  lastValueVisible?: boolean
  /** reserve space at both edges for the first and last time-axis labels on narrow charts */
  preserveEdgeSpace?: boolean
  /** pixels reserved after the last bar so latest-bar marker labels are not clipped */
  rightOffsetPixels?: number
  /** Add the shared normalized XAU/USD spot quote as a separate live reference line. */
  liveSpot?: boolean
  /** Show a provider-verified forming candle on a separate visual series. */
  liveCandleInterval?: LiveCandleInterval
}

/* ------------------------------------------------------------------ */
/* shared ctx + drawing helpers                                        */
/* ------------------------------------------------------------------ */

interface ChartCtx {
  chart: IChartApi
  series: any
}

function hexAlpha(hex: string, alpha: number): string {
  const m = hex.replace('#', '')
  const r = parseInt(m.slice(0, 2), 16)
  const g = parseInt(m.slice(2, 4), 16)
  const b = parseInt(m.slice(4, 6), 16)
  if (!isFinite(r) || !isFinite(g) || !isFinite(b)) return hex
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function drawZonesInto(context: CanvasRenderingContext2D, ctx: ChartCtx, zones: ZoneSpec[], mediaSize: { width: number; height: number }) {
  const { chart, series } = ctx
  const scale = chart.timeScale()
  for (const zone of zones) {
    try {
      const y1 = series.priceToCoordinate(zone.top)
      const y2 = series.priceToCoordinate(zone.bottom)
      if (y1 == null || y2 == null) continue
      const yTop = Math.max(-2, Math.min(y1, y2))
      const yBot = Math.min(mediaSize.height + 2, Math.max(y1, y2))
      const height = yBot - yTop
      if (height < 2) continue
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

      const layers = Math.max(1, Math.min(zone.layers ?? 1, 3))
      context.save()
      if (layers === 1) {
        context.fillStyle = zone.color
        context.fillRect(x1, yTop, x2 - x1, height)
      } else {
        // heatmap: widen + soften on the outer layers, brighten the core
        const coreHeight = height * 0.45
        const coreTop = yTop + (height - coreHeight) / 2
        context.fillStyle = zone.color
        context.globalAlpha = 0.55
        context.fillRect(x1, yTop, x2 - x1, height)
        context.globalAlpha = 0.45
        const midH = height * 0.75
        const midTop = yTop + (height - midH) / 2
        context.fillRect(x1, midTop, x2 - x1, midH)
        context.globalAlpha = 0.8
        context.fillRect(x1, coreTop, x2 - x1, coreHeight)
        context.globalAlpha = 1
        context.strokeStyle = zone.color
        context.lineWidth = 1
        context.globalAlpha = 0.6
        context.strokeRect(x1 + 0.5, yTop + 0.5, x2 - x1 - 1, height - 1)
      }
      context.restore()
    } catch {
      // ignore
    }
  }
}

function drawContoursInto(context: CanvasRenderingContext2D, ctx: ChartCtx, contours: ContourSpec[], mediaSize: { width: number; height: number }) {
  const { series } = ctx
  for (const c of contours) {
    try {
      const y1 = series.priceToCoordinate(c.top)
      const y2 = series.priceToCoordinate(c.bottom)
      if (y1 == null || y2 == null) continue
      const yTop = Math.max(-2, Math.min(y1, y2))
      const yBot = Math.min(mediaSize.height + 2, Math.max(y1, y2))
      const height = yBot - yTop
      if (height < 4) continue
      const midY = (yTop + yBot) / 2
      const rx = mediaSize.width * 0.62

      const base = c.color ?? "#f5c542"
      // three nested horizontal glows — outer very dim, core bright
      const rings: Array<[number, number]> = c.strength === 2 ? [[0.9, 0.10], [0.6, 0.18], [0.34, 0.85]] : [[0.8, 0.07], [0.55, 0.14], [0.3, 0.55]]
      for (const [ry, alpha] of rings) {
        context.save()
        context.globalAlpha = alpha
        const ryPx = (height / 2) * ry + 6
        const gradient = context.createRadialGradient(mediaSize.width / 2, midY, 0, mediaSize.width / 2, midY, Math.max(rx, mediaSize.height * 0.9))
        gradient.addColorStop(0, base)
        gradient.addColorStop(0.35, base + "cc")
        gradient.addColorStop(0.75, base + "33")
        gradient.addColorStop(1, "rgba(0,0,0,0)")
        context.fillStyle = gradient
        context.beginPath()
        context.ellipse(mediaSize.width / 2, midY, rx, ryPx, 0, 0, Math.PI * 2)
        context.fill()
        context.restore()
      }
    } catch {
      // ignore
    }
  }
}

function drawTrendLinesInto(context: CanvasRenderingContext2D, ctx: ChartCtx, lines: TrendLineSpec[], mediaSize: { width: number; height: number }) {
  const { chart, series } = ctx
  const scale = chart.timeScale()
  const labelCandidates: ChartLabelCandidate[] = []
  context.save()
  context.font = "9px 'JetBrains Mono', monospace"

  // Draw every line first, then place labels in a separate collision pass.
  lines.forEach((line, index) => {
    try {
      const x1 = scale.timeToCoordinate(line.fromTime as Time)
      const x2 = scale.timeToCoordinate(line.toTime as Time)
      if (x1 == null || x2 == null) return
      const y1 = series.priceToCoordinate(line.fromPrice)
      const y2 = series.priceToCoordinate(line.toPrice)
      if (y1 == null || y2 == null) return
      context.save()
      context.strokeStyle = line.color ?? "rgba(96, 165, 250, 0.55)"
      context.lineWidth = line.width ?? 1
      if (line.dashed !== false) context.setLineDash([7, 6])
      context.beginPath()
      context.moveTo(Math.max(0, Math.min(x1, mediaSize.width)), Math.max(0, Math.min(y1, mediaSize.height)))
      context.lineTo(Math.max(0, Math.min(x2, mediaSize.width)), Math.max(0, Math.min(y2, mediaSize.height)))
      context.stroke()
      context.restore()

      if (line.label) {
        const width = context.measureText(line.label).width + 8
        const height = 13
        labelCandidates.push({
          index,
          text: line.label,
          x: x1 + 4,
          y: y1 - height - 5,
          width,
          height,
          opacity: line.labelOpacity,
          priority: line.labelPriority,
        })
      }
    } catch {
      // A single off-scale line must not suppress the remaining overlays.
    }
  })

  const placed = layoutChartLabels(labelCandidates, mediaSize)
  for (const label of placed) {
    const line = lines[label.index]
    context.save()
    context.globalAlpha = label.opacity
    context.fillStyle = "rgba(5, 8, 14, 0.88)"
    context.fillRect(label.x, label.y, label.width, label.height)
    context.fillStyle = line.color ?? "rgba(226, 232, 240, 0.8)"
    context.textBaseline = "middle"
    context.fillText(label.text, label.x + 4, label.y + label.height / 2)
    context.restore()
  }
  context.restore()
}

function drawVerticalLinesInto(
  context: CanvasRenderingContext2D,
  ctx: ChartCtx,
  lines: ChartVerticalLine[],
  mediaSize: { width: number; height: number },
) {
  const scale = ctx.chart.timeScale()
  const labelCandidates: ChartLabelCandidate[] = []
  context.save()
  context.font = "9px 'JetBrains Mono', monospace"
  lines.forEach((line, index) => {
    try {
      const rawX = scale.timeToCoordinate(line.time as Time)
      if (rawX == null) return
      const x = Math.max(0, Math.min(rawX, mediaSize.width))
      context.save()
      context.strokeStyle = line.color ?? "rgba(148, 163, 184, 0.28)"
      context.lineWidth = line.width ?? 1
      if (line.dashed !== false) context.setLineDash([4, 5])
      context.beginPath()
      context.moveTo(x, 0)
      context.lineTo(x, mediaSize.height)
      context.stroke()
      context.restore()
      if (line.title) {
        labelCandidates.push({
          index,
          text: line.title,
          x: rawX + 3,
          y: 3,
          width: context.measureText(line.title).width + 8,
          height: 15,
          opacity: 1,
          priority: line.labelPriority,
        })
      }
    } catch {
      // A single off-scale line must not suppress the remaining overlays.
    }
  })
  for (const label of collapseLabelCollisions(labelCandidates, mediaSize)) {
    const line = lines[label.index]
    context.save()
    context.globalAlpha = label.opacity
    context.fillStyle = "rgba(5, 8, 14, 0.82)"
    context.fillRect(label.x, label.y, label.width, label.height)
    context.fillStyle = line.color ?? "#94a3b8"
    context.textBaseline = "middle"
    context.fillText(label.text, label.x + 4, label.y + label.height / 2)
    context.restore()
  }
  context.restore()
}

/* ------------------------------------------------------------------ */
/* primitives                                                         */
/* ------------------------------------------------------------------ */

class ZonePane implements IPrimitivePaneView {
  constructor(
    private zones: ZoneSpec[],
    private contours: ContourSpec[],
    private trendLines: TrendLineSpec[],
    private verticalLines: ChartVerticalLine[],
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
            drawContoursInto(context, ctx, this.contours, mediaSize)
            drawTrendLinesInto(context, ctx, this.trendLines, mediaSize)
            drawVerticalLinesInto(context, ctx, this.verticalLines, mediaSize)
          })
        } catch {
          // ignore
        }
      },
    }
  }
}

class ZonePrimitive implements ISeriesPrimitive<Time> {
  private ctx: ChartCtx | null = null
  private pane: ZonePane

  constructor(
    zones: ZoneSpec[] = [],
    contours: ContourSpec[] = [],
    trendLines: TrendLineSpec[] = [],
    verticalLines: ChartVerticalLine[] = [],
  ) {
    this.pane = new ZonePane(zones, contours, trendLines, verticalLines, () => this.ctx)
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

/** Update only the live reference when a quote arrives; never rebuild the chart. */
function syncLivePriceLine(
  chart: IChartApi,
  series: any,
  existing: IPriceLine | null,
  price: number | null,
  label: string,
  bars: ChartCandle[],
): IPriceLine | null {
  if (price == null) {
    if (existing) series.removePriceLine(existing)
    return null
  }

  const line = existing ?? series.createPriceLine({
    price,
    color: "#00f0ff",
    lineWidth: 2,
    lineStyle: LineStyle.Solid,
    axisLabelVisible: true,
    title: label,
  })
  line.applyOptions({ price, title: label })

  // Keep a current quote outside the candle range visible without resetting
  // a time range the user has already chosen.
  const priceScale = chart.priceScale("right")
  const visible = priceScale.getVisibleRange()
  if (!visible) {
    const prices = [...bars.flatMap((bar) => [bar.open, bar.high, bar.low, bar.close]), price]
    const low = Math.min(...prices)
    const high = Math.max(...prices)
    const margin = Math.max((high - low) * 0.05, high * 0.001)
    priceScale.setVisibleRange({ from: low - margin, to: high + margin })
  } else if (price < visible.from || price > visible.to) {
    const margin = Math.max((visible.to - visible.from) * 0.05, price * 0.001)
    priceScale.setVisibleRange({
      from: Math.min(visible.from, price - margin),
      to: Math.max(visible.to, price + margin),
    })
  }
  return line
}

export default function CandleChart({
  data,
  markers = [],
  lines = [],
  zones = [],
  contours = [],
  emas = [],
  ribbon = null,
  trendLines = [],
  verticalLines = [],
  height = 300,
  title,
  theme,
  hidePriceLine = false,
  lastValueVisible = true,
  preserveEdgeSpace = false,
  rightOffsetPixels = 0,
  liveSpot = false,
  liveCandleInterval,
}: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<any>(null)
  const liveSeriesRef = useRef<any>(null)
  const cleanDataRef = useRef<ChartCandle[]>([])
  const livePriceLineRef = useRef<IPriceLine | null>(null)
  const formingMode = liveCandleInterval != null
  const quoteMode = liveSpot && !formingMode
  const quoteState = useOptionalCurrentQuoteState()
  const live = liveSpotChartPresentation(quoteState?.data, quoteState?.refreshFailed ?? false, utcClock)
  const livePrice = quoteMode ? live.price : null
  const livePriceLabel = live.label
  const livePriceStatus = quoteMode ? live.status : null
  const livePriceBadge = quoteMode ? (
    <div
      className={`chart-live-price${live.stale ? " is-stale" : ""}${live.unavailable ? " is-unavailable" : ""}`}
      role="status"
      aria-label="XAU/USD spot quote shown on chart"
    >
      {data.length > 0 ? <span className="chart-candle-state">CLOSED XAU/USD CANDLES</span> : null}
      <span>{livePriceLabel}</span>
      <strong>{livePrice == null ? "— —" : `$${livePrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`}</strong>
      <span>{livePriceStatus}</span>
    </div>
  ) : null

  const liveCandleState = useOptionalLiveCandleState()
  const liveCandlePayload = liveCandleInterval
    ? liveCandleState?.data[liveCandleInterval]
    : undefined
  const closedHistoryForLive = data
    .filter((candle) => candle && isFinite(candle.time) && candle.time > 0)
    .map((candle) => ({ time: candle.time }))
    .sort((a, b) => a.time - b.time)
  const liveCandleSelection = liveCandleInterval
    ? selectChartLiveCandle(liveCandlePayload, liveCandleInterval, closedHistoryForLive)
    : null
  const formingCandle = liveCandleSelection?.candle ?? null
  const liveCandleBadge = liveCandleInterval ? (
    <div
      className={`chart-live-price chart-forming-candle${formingCandle ? "" : " is-unavailable"}`}
      role="status"
      aria-label="XAU/USD forming candle shown on chart"
    >
      <span className="chart-candle-state">{data.length > 0 ? "CACHED CLOSED XAU/USD" : "NO CACHED CLOSED CANDLES"} · {liveCandleInterval.toUpperCase()}</span>
      <span>FORMING XAU/USD {liveCandleInterval.toUpperCase()} · TWELVE DATA SPOT</span>
      {formingCandle ? (
        <>
          <strong>${formingCandle.close.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
          <span>O {formingCandle.open.toFixed(2)} · H {formingCandle.high.toFixed(2)} · L {formingCandle.low.toFixed(2)} · C {formingCandle.close.toFixed(2)}</span>
          <span>FORMING · FETCHED {utcClock(liveCandlePayload?.fetchedAt ?? "")} · BAR OPEN {utcClock(formingCandle.time)}</span>
        </>
      ) : (
        <>
          <strong>— —</strong>
          <span>{liveCandleSelection?.error ?? "Loading forming candle"}</span>
        </>
      )}
    </div>
  ) : null
  const statusBadge = formingMode ? liveCandleBadge : livePriceBadge

  useEffect(() => {
    if (!ref.current || (data.length === 0 && !formingMode)) return

    const container = ref.current
    const t = theme ?? {}
    const background = t.background ?? { type: "solid" as const, color: "#0d1420" }
    const edgeOffsetForWidth = (width: number) => {
      if (!preserveEdgeSpace) return 0
      const count = Math.max(1, data.length)
      const pixelsPerBar = Math.max(1, width - 72) / count
      const maxOffset = Math.max(1, Math.floor(count * 0.2))
      return Math.min(maxOffset, Math.max(1, Math.ceil(48 / pixelsPerBar)))
    }

    const chart = createChart(container, {
      width: container.clientWidth,
      height,
      layout: {
        background:
          background.type === "gradient"
            ? { type: ColorType.VerticalGradient, topColor: background.topColor, bottomColor: background.bottomColor }
            : { type: ColorType.Solid, color: background.color },
        textColor: t.textColor ?? "#93a1b5",
        fontSize: 11,
        fontFamily: "'JetBrains Mono', 'Fira Code', ui-monospace, Menlo, monospace",
      },
      grid: {
        vertLines: { color: t.gridColor ?? "rgba(120, 144, 170, 0.08)" },
        horzLines: { color: t.gridColor ?? "rgba(120, 144, 170, 0.08)" },
      },
      crosshair: {
        vertLine: { color: t.crosshairColor ?? "rgba(56, 217, 255, 0.30)", style: LineStyle.Dashed },
        horzLine: { color: t.crosshairColor ?? "rgba(56, 217, 255, 0.30)", style: LineStyle.Dashed },
      },
      rightPriceScale: { borderColor: t.borderColor ?? "#1e293b" },
      timeScale: {
        borderColor: t.borderColor ?? "#1e293b",
        timeVisible: true,
        secondsVisible: false,
        ...(preserveEdgeSpace || rightOffsetPixels <= 0
          ? { rightOffset: edgeOffsetForWidth(container.clientWidth) }
          : { rightOffsetPixels }),
      },
      handleScroll: true,
      handleScale: true,
    })
    chartRef.current = chart

    const series = chart.addSeries(CandlestickSeries, {
      upColor: t.upColor ?? "#2dd4bf",
      downColor: t.downColor ?? "#fb7185",
      borderUpColor: t.upBorder ?? "#159e8c",
      borderDownColor: t.downBorder ?? "#be1239",
      wickUpColor: t.upWick ?? t.upColor ?? "#2dd4bf",
      wickDownColor: t.downWick ?? t.downColor ?? "#fb7185",
      priceLineColor: t.priceLineColor ?? "#f5c542",
      priceLineStyle: LineStyle.Dotted,
      priceLineVisible: !hidePriceLine && !liveSpot && !formingMode,
      // Live charts use an explicitly labeled reference instead of an
      // unlabeled cached-last-close axis badge.
      lastValueVisible: lastValueVisible && !hidePriceLine && !liveSpot && !formingMode,
    })
    seriesRef.current = series

    const cleanData = dedupeBars(
      data.filter(
        (d) => d && isFinite(d.open) && isFinite(d.high) && isFinite(d.low) && isFinite(d.close) && d.time > 0,
      ),
    )
    cleanDataRef.current = cleanData
    series.setData(
      cleanData.map((d) => ({
        time: d.time as UTCTimestamp,
        open: d.open,
        high: d.high,
        low: d.low,
        close: d.close,
      })) as CandlestickData<UTCTimestamp>[],
    )

    // Keep the forming candle separate from the cached closed-candle series.
    // Clearing or replacing this series cannot alter analysis or cached bars.
    const liveSeries = formingMode
      ? chart.addSeries(CandlestickSeries, {
          upColor: "#f5c542",
          downColor: "#fb923c",
          borderUpColor: "#f5c542",
          borderDownColor: "#fb923c",
          wickUpColor: "#f5c542",
          wickDownColor: "#fb923c",
          priceLineVisible: false,
          lastValueVisible: false,
          priceScaleId: "right",
        })
      : null
    liveSeriesRef.current = liveSeries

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

    // Primitive layers (drawn behind candles, above background)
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
    if (zones.length || contours.length || trendLines.length || verticalLines.length) {
      try {
        const zp = new ZonePrimitive(zones, contours, trendLines, verticalLines)
        primitives.push(zp)
        series.attachPrimitive(zp)
      } catch {
        // ignore
      }
    }

    const cleanMarkers = cleanData.length
      ? layoutMarkers(markers, cleanData, container.clientWidth)
      : []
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
        axisLabelVisible: line.axisLabelVisible ?? true,
        title: line.title ?? "",
      })
    }

    const fitTimeRange = (width: number) => {
      if (!cleanData.length) return
      if (!preserveEdgeSpace) {
        chart.timeScale().fitContent()
        return
      }
      const offset = edgeOffsetForWidth(width)
      chart.timeScale().setVisibleLogicalRange({ from: -offset, to: cleanData.length - 1 + offset })
    }
    fitTimeRange(container.clientWidth)

    // Quote-only mode retains its explicitly labeled horizontal reference.
    // Forming-candle mode never substitutes that quote for an OHLC candle.
    if (quoteMode) {
      livePriceLineRef.current = syncLivePriceLine(
        chart,
        series,
        livePriceLineRef.current,
        livePrice,
        livePriceLabel,
        cleanData,
      )
    }

    const observer = new ResizeObserver(() => {
      const w = container.clientWidth
      if (w <= 0) return
      chart.applyOptions({
        width: w,
        timeScale: preserveEdgeSpace || rightOffsetPixels <= 0
          ? { rightOffset: edgeOffsetForWidth(w) }
          : { rightOffsetPixels },
      })
      fitTimeRange(w)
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
      seriesRef.current = null
      liveSeriesRef.current = null
      cleanDataRef.current = []
      livePriceLineRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(data), JSON.stringify(markers), JSON.stringify(lines), JSON.stringify(zones), JSON.stringify(contours), JSON.stringify(emas), JSON.stringify(ribbon), JSON.stringify(trendLines), JSON.stringify(verticalLines), JSON.stringify(theme), height, hidePriceLine, lastValueVisible, preserveEdgeSpace, rightOffsetPixels, liveSpot, liveCandleInterval])

  useEffect(() => {
    if (!quoteMode || !chartRef.current || !seriesRef.current) return
    livePriceLineRef.current = syncLivePriceLine(
      chartRef.current,
      seriesRef.current,
      livePriceLineRef.current,
      livePrice,
      livePriceLabel,
      cleanDataRef.current,
    )
  }, [quoteMode, livePrice, livePriceLabel])

  useEffect(() => {
    if (!liveCandleInterval || !chartRef.current || !liveSeriesRef.current) return
    const chart = chartRef.current
    const liveSeries = liveSeriesRef.current
    const visibleTime = chart.timeScale().getVisibleLogicalRange()
    const priceScale = chart.priceScale("right")
    const visiblePrice = priceScale.getVisibleRange()
    const selection = selectChartLiveCandle(
      liveCandlePayload,
      liveCandleInterval,
      cleanDataRef.current,
    )
    const candle = selection.candle
    liveSeries.setData(candle ? [{
      time: Math.floor(Date.parse(candle.time) / 1000) as UTCTimestamp,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
    }] : [])

    // A live refresh must not undo a user's pan or zoom. If there was no
    // visible range yet (empty cached history), fit only to initialize it.
    if (visibleTime) chart.timeScale().setVisibleLogicalRange(visibleTime)
    else if (candle || cleanDataRef.current.length) chart.timeScale().fitContent()
    if (visiblePrice) priceScale.setVisibleRange(visiblePrice)
  }, [liveCandleInterval, liveCandlePayload, data])

  if (data.length === 0 && !formingMode) {
    return (
      <div className="chart-empty" style={{ height }}>
        <p>No candles yet — press <strong>Run scan</strong> in the header, or let the daily cron rescan.</p>
        {statusBadge}
      </div>
    )
  }

  return (
    <figure className="chart-figure">
      {title ? <figcaption>{title}</figcaption> : null}
      <div ref={ref} className="chart-container" style={{ height }} />
      {statusBadge}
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

function layoutMarkers(markers: ChartMarker[], bars: ChartCandle[], width: number) {
  const differences = bars.slice(1).map((bar, index) => bar.time - bars[index].time).filter((value) => value > 0).sort((a, b) => a - b)
  const intervalSeconds = differences.length ? differences[Math.floor(differences.length / 2)] : 3600
  const domain = bars.length ? { firstTime: bars[0].time, lastTime: bars[bars.length - 1].time } : undefined
  // Reserve the right price scale and collapse edge labels conservatively on narrow screens.
  const pixelsPerBar = Math.max(1, width - 72) / Math.max(1, bars.length)
  const collapsed = collapseMarkerLabels(markers, intervalSeconds, pixelsPerBar, domain)
  // Keep distinct events at one timestamp; dedupe only identical visual markers.
  return dedupeMarkers(collapsed)
}
