"use client"

import { useEffect, useRef } from "react"
import {
  createChart,
  createSeriesMarkers,
  CandlestickSeries,
  ColorType,
  LineStyle,
  type IChartApi,
  type SeriesMarker,
  type UTCTimestamp,
  type CandlestickData,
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
}

interface Props {
  data: ChartCandle[]
  markers?: ChartMarker[]
  lines?: ChartPriceLine[]
  height?: number
  title?: string
}

export default function CandleChart({ data, markers = [], lines = [], height = 300, title }: Props) {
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
        fontFamily: "'JetBrains Mono', 'SF Mono', ui-monospace, monospace",
      },
      grid: {
        vertLines: { color: "rgba(120, 144, 170, 0.08)" },
        horzLines: { color: "rgba(120, 144, 170, 0.08)" },
      },
      crosshair: {
        vertLine: { color: "rgba(93, 200, 255, 0.35)", style: LineStyle.Dashed },
        horzLine: { color: "rgba(93, 200, 255, 0.35)", style: LineStyle.Dashed },
      },
      rightPriceScale: { borderColor: "#1f2a3a" },
      timeScale: {
        borderColor: "#1f2a3a",
        timeVisible: true,
        secondsVisible: false,
      },
      handleScroll: true,
      handleScale: true,
    })
    chartRef.current = chart

    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#3fb68f",
      downColor: "#e85d5d",
      borderUpColor: "#2c8a6c",
      borderDownColor: "#b83c3c",
      wickUpColor: "#3fb68f",
      wickDownColor: "#e85d5d",
      priceLineColor: "#f5c542",
      priceLineStyle: LineStyle.Dotted,
    })

    const cleanData = data
      .filter((d) => d && isFinite(d.open) && isFinite(d.high) && isFinite(d.low) && isFinite(d.close))
      .sort((a, b) => a.time - b.time)
      .map((d) => ({ time: d.time as UTCTimestamp, open: d.open, high: d.high, low: d.low, close: d.close }) as CandlestickData<UTCTimestamp>)
    series.setData(cleanData)

    const cleanMarkers = dedupeMarkers(markers)
    let markerPlugin: { detach: () => void } | null = null
    if (cleanMarkers.length) {
      markerPlugin = createSeriesMarkers(series, cleanMarkers)
    }

    const seenLines = new Set<number>()
    for (const line of lines) {
      if (!isFinite(line.price) || seenLines.has(line.price)) continue
      seenLines.add(line.price)
      series.createPriceLine({
        price: line.price,
        color: line.color ?? "#f5c542",
        lineStyle: LineStyle.Dashed,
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
      chart.remove()
      chartRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [JSON.stringify(data), JSON.stringify(markers), JSON.stringify(lines), height])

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

function dedupeMarkers(markers: ChartMarker[]): SeriesMarker<UTCTimestamp>[] {
  const seen = new Set<number>()
  const out: SeriesMarker<UTCTimestamp>[] = []
  for (const m of markers) {
    if (!isFinite(m.time) || seen.has(m.time)) continue
    seen.add(m.time)
    out.push({
      time: m.time as UTCTimestamp,
      position: m.position as "aboveBar" | "belowBar" | "inBar",
      shape: m.shape,
      color: m.color,
      text: m.text,
    } as SeriesMarker<UTCTimestamp>)
  }
  return out.sort((a, b) => a.time - b.time)
}
