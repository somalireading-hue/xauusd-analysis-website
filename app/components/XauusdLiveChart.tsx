"use client"

import { useEffect, useRef, useState } from "react"
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  createChart,
  type CandlestickData,
  type IChartApi,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts"
import {
  fetchXauusdCandles,
  subscribeXauusdCandles,
  type XauusdCandleEvent,
  type XauusdCandleRow,
  type XauusdFeedStatus,
} from "@/lib/ctraderFeed"
import { isConfigured } from "@/lib/supabase"

type ViewStatus = XauusdFeedStatus | "loading" | "unconfigured" | "error" | "empty"

function toSeconds(ts: string): number {
  return Math.floor(Date.parse(ts) / 1000)
}

function toBar(row: XauusdCandleRow): CandlestickData<UTCTimestamp> {
  return {
    time: toSeconds(row.ts) as UTCTimestamp,
    open: row.o,
    high: row.h,
    low: row.l,
    close: row.c,
  }
}

const STATUS_LABEL: Record<ViewStatus, string> = {
  loading: "LOADING",
  connecting: "CONNECTING",
  live: "LIVE",
  offline: "OFFLINE",
  unconfigured: "NOT CONFIGURED",
  error: "FEED UNAVAILABLE",
  empty: "NO CANDLES YET",
}

const STATUS_CLASS: Record<ViewStatus, string> = {
  loading: "text-muted",
  connecting: "text-amber",
  live: "text-emerald",
  offline: "text-magenta",
  unconfigured: "text-faint",
  error: "text-magenta",
  empty: "text-amber",
}

/**
 * Standalone realtime XAUUSD M1 chart fed by the cTrader minute pipeline:
 * history from public.xauusd_candles, then Supabase Realtime INSERT/UPDATE
 * events keep the last bar forming. See docs/CTRADER_SETUP.md.
 */
export default function XauusdLiveChart() {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const chartRef = useRef<IChartApi | null>(null)
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null)
  const rowsRef = useRef<Map<number, CandlestickData<UTCTimestamp>>>(new Map())

  const [status, setStatus] = useState<ViewStatus>("loading")
  const [lastPrice, setLastPrice] = useState<number | null>(null)
  const [lastBarTs, setLastBarTs] = useState<number | null>(null)
  const [hasData, setHasData] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    if (!isConfigured()) {
      setStatus("unconfigured")
      return
    }

    let disposed = false
    let detach: (() => void) | null = null
    let retryTimer: ReturnType<typeof setTimeout> | null = null

    // --- chart (created once; cleanup removes it) ---
    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: "#0f1420" },
        textColor: "#b0bed2",
        fontFamily: "JetBrains Mono, Fira Code, ui-monospace, monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "#162032" },
        horzLines: { color: "#162032" },
      },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: "#1e293b" },
      timeScale: {
        borderColor: "#1e293b",
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 4,
        barSpacing: 8,
      },
      handleScale: { axisPressedMouseMove: { time: true, price: false } },
    })
    const series = chart.addSeries(CandlestickSeries, {
      upColor: "#2dd4bf",
      downColor: "#ff2a6d",
      borderUpColor: "#2dd4bf",
      borderDownColor: "#ff2a6d",
      wickUpColor: "#2dd4bf",
      wickDownColor: "#ff2a6d",
      priceFormat: { type: "price", precision: 2, minMove: 0.01 },
    })
    chartRef.current = chart
    seriesRef.current = series

    const renderRow = (row: XauusdCandleRow) => {
      const seconds = toSeconds(row.ts)
      if (!Number.isFinite(seconds) || seconds <= 0) return
      const bar = toBar(row)
      rowsRef.current.set(seconds, bar)

      const latestTime = Math.max(...rowsRef.current.keys())
      if (seconds >= latestTime) {
        // New or forming bar: lightweight-charts update() accepts same/newer time.
        series.update(bar)
      } else {
        // An older bar arrived (e.g. backfill while open): rebuild in order.
        const ordered = [...rowsRef.current.values()].sort((a, b) => Number(a.time) - Number(b.time))
        series.setData(ordered)
      }
      setLastPrice(row.c)
      setLastBarTs(seconds)
      setHasData(true)
    }

    const handleEvent = (event: XauusdCandleEvent) => renderRow(event.row)

    const scheduleRetry = () => {
      if (disposed || retryTimer) return
      retryTimer = setTimeout(() => {
        retryTimer = null
        setReloadKey((k) => k + 1)
      }, 8_000)
    }

    const attach = () => {
      if (disposed) return
      detach?.()
      detach = subscribeXauusdCandles(handleEvent, (feedStatus) => {
        if (disposed) return
        if (feedStatus === "live") setStatus("live")
        else if (feedStatus === "offline") {
          setStatus("offline")
          scheduleRetry()
        } else setStatus("connecting")
      })
    }

    // --- initial history (bounded so users see an error + Retry, never an endless spinner) ---
    setStatus("loading")
    let historyTimer: ReturnType<typeof setTimeout> | null = null
    const historyTimeout = new Promise<never>((_, reject) => {
      historyTimer = setTimeout(() => reject(new Error("History request timed out")), 4_000)
    })
    void Promise.race([fetchXauusdCandles(500), historyTimeout])
      .then((rows) => {
        if (historyTimer) clearTimeout(historyTimer)
        if (disposed) return
        if (rows.length === 0) {
          setStatus("empty")
          attach()
          return
        }
        rowsRef.current = new Map(rows.map((row) => [toSeconds(row.ts), toBar(row)]))
        const ordered = [...rowsRef.current.values()].sort((a, b) => Number(a.time) - Number(b.time))
        series.setData(ordered)
        const newest = rows[rows.length - 1]
        setLastPrice(newest.c)
        setLastBarTs(toSeconds(newest.ts))
        setHasData(true)
        chart.timeScale().scrollToRealTime()
        attach()
      })
      .catch(() => {
        if (historyTimer) clearTimeout(historyTimer)
        if (disposed) return
        setStatus("error")
        scheduleRetry()
      })

    return () => {
      disposed = true
      detach?.()
      if (retryTimer) clearTimeout(retryTimer)
      if (historyTimer) clearTimeout(historyTimer)
      chartRef.current = null
      seriesRef.current = null
      rowsRef.current = new Map()
      chart.remove()
    }
  }, [reloadKey])

  const lastPriceLabel =
    lastPrice != null ? lastPrice.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"
  const lastBarLabel =
    lastBarTs != null
      ? new Date(lastBarTs * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC"
      : "No stored bar"

  const emptyCopy: Record<"unconfigured" | "error" | "empty" | "loading" | "connecting", { title: string; body: string }> = {
    loading: { title: "Loading M1 history", body: "Fetching verified cTrader closed-candle history. No sample prices are shown." },
    connecting: { title: "Connecting to live feed", body: "History has not arrived yet; waiting for the cTrader minute pipeline." },
    unconfigured: { title: "Live feed not configured", body: "Connect the read-only Supabase data source to receive cTrader M1 candles." },
    error: { title: "Live M1 feed is temporarily unavailable", body: "Could not reach the candle history service. Reconnecting automatically; no cached close is presented as a live price." },
    empty: { title: "No cTrader M1 candles yet", body: "The minute sync pipeline has not written its first bar. History appears automatically once ingestion runs (see docs/CTRADER_SETUP.md)." },
  }
  const overlay = emptyCopy[status as keyof typeof emptyCopy] ?? emptyCopy.loading

  return (
    <section
      className="overflow-hidden rounded-[14px] border border-slate-border bg-panel"
      aria-label="Live XAU/USD cTrader chart"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-border px-4 py-3">
        <div className="flex items-center gap-3">
          <h1 className="font-mono text-sm font-medium tracking-wide text-text">
            XAU/USD <span className="text-faint">·</span> <span className="text-cyan">cTrader M1</span>
          </h1>
          <span
            className={`inline-flex items-center gap-1.5 rounded-full border border-slate-border-soft px-2 py-1 font-mono text-[11px] tracking-widest ${STATUS_CLASS[status]}`}
            aria-live="polite"
          >
            <span
              className={`inline-block h-1.5 w-1.5 rounded-full bg-current ${
                status === "live" ? "animate-[blinkDot_1.4s_ease-in-out_infinite]" : ""
              }`}
            />
            {STATUS_LABEL[status]}
          </span>
        </div>
        <div className="flex items-center gap-4 font-mono text-xs">
          <span className="text-faint">LAST BAR {lastBarLabel}</span>
          <span className={`text-lg font-medium ${lastPrice != null ? "text-gold" : "text-faint"}`}>
            {lastPriceLabel}
          </span>
        </div>
      </header>

      <div className="relative">
        <div ref={containerRef} className="h-[540px] w-full" />
        {!hasData && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-4" role={status === "error" ? "alert" : "status"} aria-live="polite">
            <div className="max-w-md rounded-[12px] border border-slate-border-soft bg-panel-2 px-6 py-5 text-center shadow-lg">
              <p className="font-mono text-xs font-bold uppercase tracking-widest text-amber">{overlay.title}</p>
              <p className="mt-2 text-sm leading-6 text-muted">{overlay.body}</p>
              {status === "error" || status === "empty" ? (
                <button
                  type="button"
                  className="ui-btn ui-btn-primary mt-4"
                  onClick={() => setReloadKey((k) => k + 1)}
                >
                  Retry connection
                </button>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-border px-4 py-2 font-mono text-[11px] tracking-wide text-faint">
        <span>PG_CRON → CTRADER OPEN API (DATA-ONLY) → SUPABASE REALTIME</span>
        <span>UTC · M1 CLOSED-CANDLE HISTORY</span>
      </footer>
    </section>
  )
}
