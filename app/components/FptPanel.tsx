"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { LineStyle } from "lightweight-charts"
import CandleChart, {
  type ChartCandle,
  type ChartMarker,
  type ChartPriceLine,
  type ChartTheme,
  type ChartVerticalLine,
  type ZoneSpec,
} from "@/app/components/CandleChart"
import {
  analyzeFpt,
  computeFptMetrics,
  FPT_SETUP_DEFS,
  FPT_STRATEGY_ID,
  fptSensitivity,
  resolveFptConfig,
  simulateFptPortfolio,
  splitFptInOut,
  walkForwardFptOptimized,
  type FptConfig,
  type FptDay,
  type FptSubsetMetrics,
  type FptTrade,
  type FptWalkForwardResult,
} from "@/lib/fpt"
import { fptMarketState } from "@/lib/fptFreshness"
import { mergeSpotBarLists, summarizeSpotCoverage, type SpotCoverage } from "@/lib/spotHistory"
import { formatClockBorama, formatClockNy, type M2Bar } from "@/lib/module2"

const FPT_THEME: ChartTheme = {
  background: { type: "solid", color: "#070b14" },
  textColor: "#8fa0b8",
  gridColor: "rgba(148, 163, 184, 0.05)",
  borderColor: "#1c2637",
  crosshairColor: "rgba(148, 163, 184, 0.3)",
  upColor: "#22d3ee",
  downColor: "#f472b6",
  upBorder: "#67e8f9",
  downBorder: "#f9a8d4",
  upWick: "#22d3ee",
  downWick: "#f472b6",
  priceLineColor: "#38bdf8",
}

export interface FptPanelProps {
  initialBars: M2Bar[]
  initialProvider?: string | null
  initialFetchedAt?: string | null
  initialError?: string | null
}

function money(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function signed(v: number | null | undefined, digits = 2): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}`
}

function pf(v: number): string {
  if (!Number.isFinite(v)) return v > 0 ? "∞" : "—"
  return v.toFixed(2)
}

function fmtTz(epochSec: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSec * 1000))
}

function clocks(epochSec: number | null | undefined): string {
  if (epochSec == null) return "—"
  return `NY ${fmtTz(epochSec, "America/New_York")} · UTC ${fmtTz(epochSec, "UTC")} · Mogadishu ${fmtTz(epochSec, "Africa/Mogadishu")}`
}

function subsetRow(label: string, m: FptSubsetMetrics) {
  return (
    <tr key={label}>
      <td>{label}</td>
      <td>{m.trades}</td>
      <td>{m.wins}</td>
      <td>{m.losses}</td>
      <td>{m.trades ? `${(m.winRate * 100).toFixed(1)}%` : "—"}</td>
      <td>{pf(m.profitFactor)}</td>
      <td>{signed(m.netR)}</td>
      <td>{m.trades ? signed(m.avgR) : "—"}</td>
    </tr>
  )
}

const HIST_PRESETS = [
  { id: "latest", label: "Latest feed (shared)", seconds: 0 },
  { id: "1M", label: "Last 1 month", seconds: 31 * 86400 },
  { id: "3M", label: "Last 3 months", seconds: 92 * 86400 },
  { id: "6M", label: "Last 6 months", seconds: 183 * 86400 },
  { id: "12M", label: "Last 12 months", seconds: 366 * 86400 },
] as const
type HistPresetId = (typeof HIST_PRESETS)[number]["id"]
/** Tail-refresh window: recent enough to stay cheap, wide enough to heal any recent holes. */
const TAIL_REFRESH_SECONDS = 35 * 86400

function inferIntervalLocal(bars: M2Bar[]): number {
  const diffs: number[] = []
  for (let i = 1; i < bars.length && diffs.length < 200; i++) {
    const d = bars[i].time - bars[i - 1].time
    if (d > 0) diffs.push(d)
  }
  if (!diffs.length) return 300
  diffs.sort((a, b) => a - b)
  return diffs[Math.floor(diffs.length / 2)]
}

function fmtDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return "0m"
  const mins = Math.round(sec / 60)
  if (mins < 60) return `${mins}m`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h}h ${m}m` : `${h}h`
}

function stateChipClass(state: string): string {
  return `fpt-state-chip fpt-state-${state.toLowerCase().replace(/\s+/g, "-")}`
}

export default function FptPanel({ initialBars, initialProvider, initialFetchedAt, initialError }: FptPanelProps) {
  const [bars, setBars] = useState<M2Bar[]>(() => (Array.isArray(initialBars) ? initialBars : []))
  const [applied, setApplied] = useState<FptConfig>(() => resolveFptConfig())
  const [draft, setDraft] = useState<FptConfig>(() => resolveFptConfig())
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const [replayStep, setReplayStep] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [chartTradeKey, setChartTradeKey] = useState<string | null>(null)
  const playTimer = useRef<ReturnType<typeof setInterval> | null>(null)
  const [coverage, setCoverage] = useState<SpotCoverage | null>(null)
  const [histPreset, setHistPreset] = useState<HistPresetId>("latest")
  const [refreshing, setRefreshing] = useState(false)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [lastRefreshedAt, setLastRefreshedAt] = useState<string | null>(initialFetchedAt ?? null)
  const [autoRefresh, setAutoRefresh] = useState(true)
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000))
  const refreshingRef = useRef(false)
  const barsRef = useRef<M2Bar[]>(bars)
  const playingRef = useRef(false)
  const replayStepRef = useRef<number | null>(null)

  const full = useMemo(() => analyzeFpt(bars, applied, { instrument: "XAU/USD", provider: initialProvider ?? "cTrader" }), [bars, applied, initialProvider])
  const datesDesc = useMemo(() => full.days.map((d) => d.sessionDate).reverse(), [full.days])
  const selectedDay: FptDay | null = useMemo(() => {
    if (!full.days.length) return null
    if (selectedDate) {
      const found = full.days.find((d) => d.sessionDate === selectedDate)
      if (found) return found
    }
    return full.days[full.days.length - 1]
  }, [full.days, selectedDate])

  const dayBars = useMemo<M2Bar[]>(() => {
    if (!selectedDay) return []
    return bars.filter((b) => b.time >= selectedDay.windowStart && b.time < selectedDay.windowEnd)
  }, [bars, selectedDay])

  const replayAnalysis = useMemo(() => {
    if (replayStep == null || !selectedDay) return null
    const cutoffIdx = bars.findIndex((b) => b.time >= selectedDay.windowStart) + Math.max(1, replayStep)
    if (cutoffIdx <= 0) return null
    return analyzeFpt(bars.slice(0, cutoffIdx), applied, { instrument: "XAU/USD", provider: initialProvider ?? "cTrader" })
  }, [bars, replayStep, selectedDay, applied, initialProvider])

  const displayDay: FptDay | null = useMemo(() => {
    if (!selectedDay) return null
    if (!replayAnalysis) return selectedDay
    return replayAnalysis.days.find((d) => d.sessionDate === selectedDay.sessionDate) ?? selectedDay
  }, [replayAnalysis, selectedDay])

  const chartBars: ChartCandle[] = useMemo(() => {
    const slice = replayStep == null ? dayBars : dayBars.slice(0, Math.max(1, replayStep))
    return slice.map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }))
  }, [dayBars, replayStep])

  const chartTimes = useMemo(() => new Set(chartBars.map((b) => b.time)), [chartBars])

  const selectedTrade: FptTrade | null = useMemo(() => {
    if (!displayDay) return null
    const trades = displayDay.setups.map((s) => s.trade).filter((t): t is FptTrade => t != null)
    if (!trades.length) return null
    if (chartTradeKey) {
      const found = trades.find((t) => `${t.setupId}@${t.entryTime}` === chartTradeKey)
      if (found) return found
    }
    return trades[0]
  }, [displayDay, chartTradeKey])

  const chartExtra = useMemo(() => {
    const lines: ChartPriceLine[] = []
    const zones: ZoneSpec[] = []
    const markers: ChartMarker[] = []
    const verticalLines: ChartVerticalLine[] = []
    if (!displayDay) return { lines, zones, markers, verticalLines }
    const inChart = (t: number) => chartTimes.has(t)
    if (displayDay.r6) lines.push({ price: displayDay.r6.price, color: "#f59e0b", title: "R6 spot · 18:00 NY", lineStyle: LineStyle.Solid })
    if (displayDay.r8) lines.push({ price: displayDay.r8.price, color: "#38bdf8", title: "R8 spot · 20:00 NY", lineStyle: LineStyle.Solid })
    if (displayDay.midpoint != null) lines.push({ price: displayDay.midpoint, color: "#94a3b8", title: "Midpoint", lineStyle: LineStyle.Dashed, axisLabelVisible: false })
    if (displayDay.prior24High != null) lines.push({ price: displayDay.prior24High, color: "#fb923c", title: "Prior-24h High", lineStyle: LineStyle.Dotted, axisLabelVisible: false })
    if (displayDay.prior24Low != null) lines.push({ price: displayDay.prior24Low, color: "#cbd5e1", title: "Prior-24h Low", lineStyle: LineStyle.Dotted, axisLabelVisible: false })
    if (displayDay.r6 && displayDay.r8 && displayDay.r6.price !== displayDay.r8.price) {
      zones.push({
        top: Math.max(displayDay.r6.price, displayDay.r8.price),
        bottom: Math.min(displayDay.r6.price, displayDay.r8.price),
        color: "rgba(245, 158, 11, 0.08)",
        from: displayDay.windowStart,
        to: displayDay.windowEnd,
      })
    }
    verticalLines.push({ time: displayDay.windowStart, color: "#f59e0b", title: "18:00 NY · R6 spot", dashed: true, labelPriority: 20 })
    if (displayDay.r8) verticalLines.push({ time: displayDay.r8.time, color: "#38bdf8", title: "20:00 NY · R8 spot", dashed: true, labelPriority: 18 })
    verticalLines.push({ time: displayDay.windowEnd, color: "#f43f5e", title: `${applied.sessionEndHour}:00 NY end`, dashed: true, labelPriority: 16 })
    for (const e of displayDay.bosEvents) {
      if (!inChart(e.time)) continue
      markers.push({
        time: e.time,
        position: e.direction === "bullish" ? "belowBar" : "aboveBar",
        shape: e.direction === "bullish" ? "arrowUp" : "arrowDown",
        color: e.direction === "bullish" ? "#22d3ee" : "#f472b6",
        text: "BOS",
        size: 0.9,
      })
    }
    for (const s of displayDay.setups) {
      const t = s.trade
      if (!t) continue
      if (inChart(t.entryTime)) {
        markers.push({
          time: t.entryTime,
          position: t.direction === "bullish" ? "belowBar" : "aboveBar",
          shape: "square",
          color: t.direction === "bullish" ? "#34d399" : "#fb7185",
          text: "ENTRY",
          size: 1.1,
        })
      }
      if (inChart(t.exitTime)) {
        markers.push({
          time: t.exitTime,
          position: "inBar",
          shape: "circle",
          color: t.resultR >= 0 ? "#34d399" : "#fb7185",
          text: `${signed(t.resultR)}R`,
          size: 0.9,
        })
      }
    }
    if (selectedTrade) {
      lines.push({ price: selectedTrade.stopPrice, color: "#f43f5e", title: "SL", lineStyle: LineStyle.Dashed })
      lines.push({ price: selectedTrade.targetPrice, color: "#34d399", title: "TP", lineStyle: LineStyle.Dashed })
    }
    return { lines, zones, markers, verticalLines }
  }, [displayDay, chartTimes, selectedTrade, applied.sessionEndHour])

  const latestDay = full.days[full.days.length - 1] ?? null
  const lastBar = bars[bars.length - 1] ?? null
  const latestIsLive = latestDay != null && lastBar != null && lastBar.time >= latestDay.windowStart && lastBar.time < latestDay.windowEnd

  const derivedCoverage = useMemo(() => {
    if (!bars.length) return null
    const iv = full.intervalSeconds > 0 ? full.intervalSeconds : inferIntervalLocal(bars)
    return summarizeSpotCoverage(bars, bars[0].time, bars[bars.length - 1].time + iv, { intervalSec: iv })
  }, [bars, full.intervalSeconds])
  const shownCoverage = coverage ?? derivedCoverage
  const marketState = fptMarketState({
    lastBarTime: lastBar?.time ?? null,
    intervalSec: full.intervalSeconds > 0 ? full.intervalSeconds : 300,
    nowSec,
    viewingHistorical: selectedDay != null && latestDay != null && selectedDay.sessionDate !== latestDay.sessionDate,
  })

  const inOut = useMemo(() => splitFptInOut(full.trades, 0.3), [full.trades])
  const inMetrics = useMemo(() => computeFptMetrics(inOut.inSample), [inOut.inSample])
  const outMetrics = useMemo(() => computeFptMetrics(inOut.outOfSample), [inOut.outOfSample])
  const portfolio = useMemo(() => simulateFptPortfolio(full.trades), [full.trades])
  const sensitivity = useMemo(
    () => fptSensitivity(bars, applied, [0.1, 0.25, 0.5, 1.0], { instrument: "XAU/USD", provider: initialProvider ?? "cTrader" }),
    [bars, applied, initialProvider],
  )
  // Equity shown in the dashboard is the single-position PORTFOLIO curve
  // (accepted trades only) — never the overlapping independent-trade sum.
  const equity = portfolio.equity
  const equityPath = useMemo(() => {
    if (equity.length < 2) return null
    let peak = 0
    let cum = 0
    const dd: number[] = []
    for (const p of equity) {
      cum = p.cumR
      peak = Math.max(peak, cum)
      dd.push(peak - cum)
    }
    const cumValues = equity.map((p) => p.cumR)
    const min = Math.min(0, ...cumValues)
    const max = Math.max(0, ...cumValues)
    const span = max - min || 1
    const W = 640
    const H = 150
    const y = (v: number) => H - 8 - ((v - min) / span) * (H - 16)
    const pts = equity.map((p, i) => `${(i / (equity.length - 1)) * W},${y(p.cumR)}`).join(" ")
    const ddPts = dd.map((v, i) => `${(i / (dd.length - 1)) * W},${y(-v)}`).join(" ")
    return { pts, ddPts, zeroY: y(0), W, H }
  }, [equity])

  const [wfStatus, setWfStatus] = useState<"idle" | "running" | "done" | "error">("idle")
  const [wfResult, setWfResult] = useState<FptWalkForwardResult | null>(null)
  const [wfError, setWfError] = useState<string | null>(null)
  const runWalkForward = () => {
    if (wfStatus === "running") return
    setWfStatus("running")
    setWfError(null)
    // Defer so the "running" state paints before the synchronous validation.
    setTimeout(() => {
      try {
        const cappedBars = bars.length > 30000 ? bars.slice(-30000) : bars
        const res = walkForwardFptOptimized(cappedBars, applied, {
          folds: 3,
          thresholds: [0.1, 0.25, 0.5],
          minTrainTrades: 5,
          meta: { instrument: "XAU/USD", provider: initialProvider ?? "cTrader" },
        })
        setWfResult(res)
        setWfStatus("done")
      } catch (err) {
        setWfError(err instanceof Error ? err.message : "Walk-forward validation failed")
        setWfStatus("error")
      }
    }, 30)
  }

  useEffect(() => {
    if (!playing) return
    playTimer.current = setInterval(() => {
      setReplayStep((prev) => {
        const cur = prev ?? 1
        if (cur >= dayBars.length) {
          setPlaying(false)
          return prev
        }
        return cur + 1
      })
    }, 350)
    return () => {
      if (playTimer.current) clearInterval(playTimer.current)
    }
  }, [playing, dayBars.length])

  useEffect(() => {
    barsRef.current = bars
  }, [bars])
  useEffect(() => {
    playingRef.current = playing
  }, [playing])
  useEffect(() => {
    replayStepRef.current = replayStep
  }, [replayStep])
  useEffect(() => {
    const id = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 30000)
    return () => clearInterval(id)
  }, [])

  const fetchRange = async (fromSec: number, toSec: number): Promise<{ bars: M2Bar[]; coverage: SpotCoverage | null }> => {
    const res = await fetch(`/api/fpt?from=${fromSec}&to=${toSec}&maxBars=150000`, { cache: "no-store" })
    const payload = (await res.json().catch(() => null)) as {
      ok?: boolean
      bars?: unknown
      coverage?: SpotCoverage | null
      error?: string | null
    } | null
    if (!res.ok || !payload || payload.ok !== true || !Array.isArray(payload.bars) || payload.bars.length === 0) {
      throw new Error(payload?.error || `Spot feed request failed (HTTP ${res.status})`)
    }
    const clean: M2Bar[] = []
    for (const item of payload.bars as Array<Record<string, unknown>>) {
      const time = Number(item.time)
      const open = Number(item.open)
      const high = Number(item.high)
      const low = Number(item.low)
      const close = Number(item.close)
      if (![time, open, high, low, close].every((v) => Number.isFinite(v))) continue
      if (open <= 0 || high <= 0 || low <= 0 || close <= 0) continue
      if (high < Math.max(open, close, low) || low > Math.min(open, close, high)) continue
      clean.push({ time, open, high, low, close })
    }
    if (!clean.length) throw new Error("Spot feed returned no usable bars — previous data kept.")
    return { bars: clean, coverage: payload.coverage ?? null }
  }

  const applyFetched = (incoming: M2Bar[], cov: SpotCoverage | null) => {
    // Merge, never blind-replace: timestamps deduplicated, order preserved,
    // and a failed/empty response above leaves existing bars untouched.
    setBars((prev) => mergeSpotBarLists(prev, incoming))
    if (cov) setCoverage(cov)
    setLastRefreshedAt(new Date().toISOString())
    setRefreshError(null)
  }

  const refreshTail = async () => {
    if (refreshingRef.current) return // never overlap refresh requests
    refreshingRef.current = true
    setRefreshing(true)
    try {
      const now = Math.floor(Date.now() / 1000)
      const { bars: incoming, coverage: cov } = await fetchRange(now - TAIL_REFRESH_SECONDS, now)
      applyFetched(incoming, cov)
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : "Refresh failed — previous data kept.")
    } finally {
      refreshingRef.current = false
      setRefreshing(false)
    }
  }

  const loadPreset = async () => {
    if (refreshingRef.current) return
    const preset = HIST_PRESETS.find((x) => x.id === histPreset)
    if (!preset || preset.seconds === 0) {
      void refreshTail()
      return
    }
    refreshingRef.current = true
    setRefreshing(true)
    try {
      const now = Math.floor(Date.now() / 1000)
      const { bars: incoming, coverage: cov } = await fetchRange(now - preset.seconds, now)
      applyFetched(incoming, cov)
    } catch (err) {
      setRefreshError(err instanceof Error ? err.message : "History load failed — previous data kept.")
    } finally {
      refreshingRef.current = false
      setRefreshing(false)
    }
  }

  // Auto-refresh the tail every 2 minutes while mounted (the server caches the
  // recent window, so this is cheap). Paused during replay so scrubbing a
  // historical session is never disturbed.
  useEffect(() => {
    if (!autoRefresh) return
    const id = setInterval(() => {
      if (playingRef.current || replayStepRef.current != null) return
      void refreshTail()
    }, 120000)
    return () => clearInterval(id)
    // refreshTail reads only refs/setters, so mount-once semantics are safe here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoRefresh])

  const applyConfig = () => {
    setApplied(resolveFptConfig(draft))
    setReplayStep(null)
    setPlaying(false)
  }

  const numField = (label: string, key: keyof FptConfig, step: string, hint: string) => (
    <label className="fpt-field">
      <span>{label}</span>
      <input
        type="number"
        step={step}
        value={String(draft[key] as number)}
        onChange={(e) => setDraft((d) => ({ ...d, [key]: Number(e.target.value) }))}
      />
      <small>{hint}</small>
    </label>
  )

  if (!bars.length) {
    return (
      <section className="fpt-panel" id="fair-price-theory" aria-label="FPT Fair Price Theory">
        <div className="fpt-head">
          <h2>FPT — Fair Price Theory</h2>
          <span className="fpt-id">{FPT_STRATEGY_ID}</span>
        </div>
        <div className="fpt-card fpt-error">
          <strong>NO SPOT BARS LOADED</strong>
          <p>{initialError ?? "cTrader XAU/USD history is unavailable right now. FPT suppresses every signal until valid bars load — nothing is invented."}</p>
          <p className="fpt-note">NEWS DATA UNAVAILABLE — no verified economic calendar is wired into this site, so FPT runs without a news filter and does not claim otherwise.</p>
          <button type="button" className="fpt-btn" onClick={() => void refreshTail()} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Try refresh now"}
          </button>
          {refreshError ? <p className="fpt-note fpt-warn">{refreshError}</p> : null}
        </div>
      </section>
    )
  }

  const m = full.metrics
  const replayCutoffTime = replayStep != null && chartBars.length ? chartBars[chartBars.length - 1].time : null

  return (
    <section className="fpt-panel" id="fair-price-theory" aria-label="FPT Fair Price Theory">
      <div className="fpt-head">
        <div>
          <h2>FPT — Fair Price Theory</h2>
          <p className="fpt-sub">
            Independent research strategy on 18:00 / 20:00 New York fair-price references · spot XAU/USD only (never mixed with
            GC=F futures) · simulated signals only — no live orders.
          </p>
        </div>
        <span className="fpt-id">{FPT_STRATEGY_ID}</span>
      </div>

      {/* ---------- A. Fair Price Overview ---------- */}
      <div className="fpt-card">
        <h3>Fair Price Overview {latestDay ? `· session ${latestDay.sessionDate}${latestDay.isSundayReopen ? " · Sunday reopen" : ""}` : ""}</h3>
        <div className="fpt-overview-grid">
          <div><span>Current price (last closed bar)</span><strong>{money(lastBar?.close)}</strong><small>{lastBar ? clocks(lastBar.time) : "—"}</small></div>
          <div><span>R6 · 18:00 NY spot open ({formatClockNy(lastBar?.time)} NY now)</span><strong>{money(latestDay?.r6?.price)}</strong><small>{latestDay?.r6 ? clocks(latestDay.r6.time) : "missing bar — suppressed"}</small></div>
          <div><span>R8 · 20:00 NY spot Asian open</span><strong>{money(latestDay?.r8?.price)}</strong><small>{latestDay?.r8 ? clocks(latestDay.r8.time) : "missing bar — suppressed"}</small></div>
          <div><span>Fair-price midpoint</span><strong>{money(latestDay?.midpoint)}</strong><small>{latestDay?.r6 && latestDay?.r8 ? `R6 ${money(latestDay.r6.price)} · R8 ${money(latestDay.r8.price)}` : "needs both references"}</small></div>
          <div><span>Reference difference (R8 − R6)</span><strong>{latestDay?.referenceDiff != null ? signed(latestDay.referenceDiff) : "—"}</strong><small>{`abs ${latestDay?.absReferenceDiff != null ? latestDay.absReferenceDiff.toFixed(2) : "—"}`}</small></div>
          <div><span>Normalized displacement</span><strong>{latestDay?.normalizedDisplacement != null ? `${latestDay.normalizedDisplacement.toFixed(3)}×ATR` : "—"}</strong><small>{`ATR(${applied.atrPeriod}) at R8: ${latestDay?.atrAtR8 != null ? latestDay.atrAtR8.toFixed(2) : "—"} · threshold ${applied.displacementThresholdAtr}×`}</small></div>
          <div><span>Classification</span><strong className={`fpt-chip-class-${latestDay?.classification.startsWith("NEAR") ? "near" : latestDay?.classification.startsWith("DISPLACED") ? "far" : "invalid"}`}>{latestDay?.classification ?? "—"}</strong><small>{latestIsLive ? "Session incomplete in loaded bars (still forming)" : "Session complete in loaded bars"}</small></div>
          <div><span>Market data state</span><strong><span className={stateChipClass(marketState)}>{marketState}</span></strong><small>{`last bar ${lastBar ? `${formatClockNy(lastBar.time)} NY` : "—"} · UTC ${lastBar ? fmtTz(lastBar.time, "UTC") : "—"} · Borama ${lastBar ? formatClockBorama(lastBar.time) : "—"} · ${initialProvider ?? "cTrader"} · ${bars.length} bars · fetched ${lastRefreshedAt ?? "—"}`}</small></div>
        </div>
        <p className="fpt-note">
          NEWS DATA UNAVAILABLE — no verified economic calendar is wired into this site, so FPT applies no news blackout and does not
          claim to be news-filtered. References use America/New_York with automatic DST; times above are shown in NY, UTC and
          Africa/Mogadishu without any hardcoded offset. A missing 18:00/20:00 bar suppresses every setup that depends on it.
        </p>
        {initialError ? <p className="fpt-note fpt-warn">Feed note: {initialError}</p> : null}
      </div>

      {/* ---------- Market data, freshness & history coverage ---------- */}
      <div className="fpt-card">
        <h3>Market data &amp; history coverage</h3>
        <div className="fpt-replay-row">
          <span className={stateChipClass(marketState)}>{marketState}</span>
          <span className="fpt-replay-state">
            {lastBar ? `Latest closed bar ${clocks(lastBar.time)} · ${formatClockBorama(lastBar.time)} Borama` : "No bars loaded"}
          </span>
        </div>
        <div className="fpt-replay-row">
          <label className="fpt-field fpt-field-inline">
            <span>History range</span>
            <select value={histPreset} onChange={(e) => setHistPreset(e.target.value as HistPresetId)}>
              {HIST_PRESETS.map((x) => (
                <option key={x.id} value={x.id}>{x.label}</option>
              ))}
            </select>
          </label>
          <button type="button" className="fpt-btn" onClick={() => void loadPreset()} disabled={refreshing}>
            {refreshing ? "Loading…" : "Load history range"}
          </button>
          <button type="button" className="fpt-btn" onClick={() => void refreshTail()} disabled={refreshing}>
            {refreshing ? "Refreshing…" : "Refresh latest bars"}
          </button>
          <label className="fpt-check-inline">
            <input type="checkbox" checked={autoRefresh} onChange={(e) => setAutoRefresh(e.target.checked)} /> Auto-refresh every 2 min
          </label>
        </div>
        {refreshError ? <p className="fpt-note fpt-warn">Refresh failed — previous bars kept. {refreshError}</p> : null}
        {shownCoverage ? (
          <div className="fpt-overview-grid">
            <div><span>Bars loaded</span><strong>{bars.length.toLocaleString("en-US")}</strong><small>{`actual ${shownCoverage.from != null ? fmtTz(shownCoverage.from, "UTC") : "—"} → ${shownCoverage.to != null ? fmtTz(shownCoverage.to, "UTC") : "—"} UTC · requested ${fmtTz(shownCoverage.requestedFrom, "UTC")} → ${fmtTz(shownCoverage.requestedTo, "UTC")} UTC`}</small></div>
            <div><span>Coverage</span><strong>{shownCoverage.complete ? "COMPLETE" : "INCOMPLETE / PARTIAL"}</strong><small>{shownCoverage.truncated ? "Retrieval hit the safety bar cap — the requested range is NOT fully covered." : shownCoverage.complete ? "Requested range fully covered by contiguous bars." : "Requested range is not fully covered — see missing candles below. Nothing was invented to fill them."}</small></div>
            <div><span>Missing-data gaps</span><strong>{shownCoverage.gapCount}</strong><small>{`longest ${fmtDuration(shownCoverage.longestGapSec)} · ${shownCoverage.expectedBreaks} expected market breaks (17:00–18:00 NY daily / weekends) excluded`}</small></div>
            <div><span>Provider</span><strong>{initialProvider ?? "cTrader"}</strong><small>{`XAU/USD spot 5m, closed bars only · updated ${lastRefreshedAt ?? "—"}`}</small></div>
          </div>
        ) : null}
        {shownCoverage && shownCoverage.gaps.length ? (
          <p className="fpt-note fpt-warn">
            Missing candles detected (left missing, never fabricated):{" "}
            {shownCoverage.gaps.slice(0, 3).map((g) => `${fmtTz(g.from, "UTC")} → ${fmtTz(g.to, "UTC")} UTC (${g.missingBars} bars)`).join(" · ")}
            {shownCoverage.gapCount > 3 ? ` · +${shownCoverage.gapCount - 3} more` : ""}
          </p>
        ) : null}
        <p className="fpt-note">
          Only closed candles generate confirmed signals — a forming candle never does. Refresh merges new bars into the loaded set
          (deduplicated by timestamp, chronological order preserved) and never replaces valid data with an empty or failed response.
          Deep-history loads use safe pagination on the same cTrader spot database; coverage above always reflects what was
          actually retrieved.
        </p>
      </div>

      {/* ---------- Session selector + replay controls ---------- */}
      <div className="fpt-card">
        <h3>Session inspector &amp; historical replay</h3>
        <div className="fpt-replay-row">
          <label className="fpt-field fpt-field-inline">
            <span>Trading day</span>
            <select
              value={selectedDay?.sessionDate ?? ""}
              onChange={(e) => {
                setSelectedDate(e.target.value)
                setReplayStep(null)
                setPlaying(false)
                setChartTradeKey(null)
              }}
            >
              {datesDesc.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </label>
          <button type="button" className="fpt-btn" onClick={() => { setReplayStep(1); setPlaying(true) }}>▶ Replay day</button>
          <button type="button" className="fpt-btn" onClick={() => setPlaying(false)}>⏸ Pause</button>
          <button type="button" className="fpt-btn" onClick={() => { setReplayStep(null); setPlaying(false) }}>Full day</button>
        </div>
        <div className="fpt-replay-row">
          <input
            type="range"
            min={1}
            max={Math.max(1, dayBars.length)}
            value={replayStep ?? dayBars.length}
            onChange={(e) => { setReplayStep(Number(e.target.value)); setPlaying(false) }}
            aria-label="Replay position within selected day"
          />
          <span className="fpt-replay-state">
            {replayStep == null
              ? `Full day · ${dayBars.length} bars`
              : `Bar ${replayStep}/${dayBars.length} · as of ${replayCutoffTime != null ? clocks(replayCutoffTime) : "—"} (recomputed from bars available at that bar only — no future data)`}
          </span>
        </div>
      </div>

      {/* ---------- B. Chart ---------- */}
      <div className="fpt-card">
        <h3>Chart — {selectedDay ? `session ${selectedDay.sessionDate}` : ""}{replayStep != null ? " (replay)" : ""}</h3>
        {chartBars.length ? (
          <CandleChart
            title={`XAU/USD spot — FPT session ${selectedDay?.sessionDate ?? ""}`}
            data={chartBars}
            markers={chartExtra.markers}
            lines={chartExtra.lines}
            zones={chartExtra.zones}
            verticalLines={chartExtra.verticalLines}
            theme={FPT_THEME}
            height={320}
            preserveEdgeSpace
          />
        ) : (
          <p className="fpt-note">No bars inside this session window in the loaded history.</p>
        )}
        <p className="fpt-note">
          Amber = R6 (18:00 NY), sky = R8 (20:00 NY), grey dashed = midpoint, shaded band = R6–R8 fair-price zone. BOS arrows are
          confirmed close-breaks (or wick if configured). ENTRY squares and EXIT circles come from the engine&apos;s simulated trades;
          dashed SL/TP lines show the trade selected in Strategy Signals below.
        </p>
      </div>

      {/* ---------- C. Strategy Signals ---------- */}
      <div className="fpt-card">
        <h3>Strategy Signals — {displayDay?.sessionDate ?? ""}</h3>
        {displayDay ? (
          <div className="fpt-signals">
            {displayDay.setups.map((s) => (
              <article key={s.setupId} className={`fpt-signal fpt-signal-${s.status}`}>
                <header>
                  <strong>{s.label}</strong>
                  <span className="fpt-status">{s.status.toUpperCase()}</span>
                </header>
                <p className="fpt-signal-meta">
                  {s.direction ? `Direction: ${s.direction}` : "Direction: —"}
                  {s.targetLabel ? ` · Target: ${s.targetLabel}` : ""}
                  {s.rejectReason ? ` · Reason: ${s.rejectReason}` : ""}
                </p>
                <ul className="fpt-checks">
                  {s.checks.map((c, i) => (
                    <li key={i} className={c.passed ? "pass" : "fail"}>
                      <span>{c.passed ? "✓" : "✗"} {c.name}</span>
                      <small>{c.detail}</small>
                    </li>
                  ))}
                </ul>
                {s.trade ? (
                  <div className="fpt-trade-box">
                    <span>Entry {money(s.trade.entryPrice)} · Stop {money(s.trade.stopPrice)} · TP {money(s.trade.targetPrice)}</span>
                    <span>Risk {s.trade.risk.toFixed(2)} · Planned RR {s.trade.rewardRisk.toFixed(2)} · {s.trade.closed ? `Result ${signed(s.trade.resultR)}R (${s.trade.exitReason})` : `Mark ${signed(s.trade.resultR)}R UNREALISED — still open at data end (${s.trade.exitReason})`}</span>
                    <button
                      type="button"
                      className="fpt-btn fpt-btn-small"
                      onClick={() => setChartTradeKey(`${s.trade!.setupId}@${s.trade!.entryTime}`)}
                    >
                      Show SL/TP on chart
                    </button>
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        ) : (
          <p className="fpt-note">No session available in the loaded bars.</p>
        )}
        {displayDay && displayDay.setups.every((s) => s.status === "no-setup" || s.status === "disabled") ? (
          <p className="fpt-note"><strong>NO-TRADE:</strong> no FPT setup triggered in this session (see failed checks above — every signal needs its evidence).</p>
        ) : null}
      </div>

      {/* ---------- Open / unresolved positions ---------- */}
      <div className="fpt-card">
        <h3>Open positions (unresolved at data end)</h3>
        {full.openTrades.length ? (
          <>
            <p className="fpt-note">
              {full.openTrades.length} trade(s) never reached a verified exit (stop-loss, take-profit, or a genuinely completed
              session end) inside the loaded bars. They are marked at their last observable price and EXCLUDED from every
              closed-trade statistic below.
            </p>
            <div className="fpt-unresolved-list">
              {full.openTrades.map((t) => (
                <div key={`${t.setupId}@${t.entryTime}`} className="fpt-unresolved-item">
                  <strong>{FPT_SETUP_DEFS.find((d) => d.id === t.setupId)?.label ?? t.setupId}</strong>
                  <span>{t.sessionDate} · {t.direction}</span>
                  <span>Entry {money(t.entryPrice)} · {clocks(t.entryTime)}</span>
                  <span>Mark {money(t.exitPrice)} (last observable close) · Unrealised {signed(t.resultR)}R</span>
                  <span>Stop {money(t.stopPrice)} · Target {money(t.targetPrice)} — exit unverified, still open</span>
                </div>
              ))}
            </div>
          </>
        ) : (
          <p className="fpt-note">No unresolved positions — every trade in the loaded bars reached a verified exit.</p>
        )}
      </div>

      {/* ---------- D. Session Analysis ---------- */}
      {displayDay ? (
        <div className="fpt-card">
          <h3>Session Analysis — {displayDay.sessionDate}</h3>
          <table className="fpt-table">
            <tbody>
              <tr><td>R6 · 18:00 NY spot reference</td><td>{money(displayDay.r6?.price)}<small>{displayDay.r6 ? clocks(displayDay.r6.time) : " bar missing"}</small></td></tr>
              <tr><td>R8 · 20:00 NY spot reference</td><td>{money(displayDay.r8?.price)}<small>{displayDay.r8 ? clocks(displayDay.r8.time) : " bar missing"}</small></td></tr>
              <tr><td>Midpoint · Difference · Normalized</td><td>{money(displayDay.midpoint)} · {displayDay.referenceDiff != null ? signed(displayDay.referenceDiff) : "—"} · {displayDay.normalizedDisplacement != null ? `${displayDay.normalizedDisplacement.toFixed(3)}×ATR(${applied.atrPeriod})` : "—"}</td></tr>
              <tr><td>Classification</td><td>{displayDay.classification}</td></tr>
              <tr><td>18:00 opening gap</td><td>{displayDay.gap6 ? `${signed(displayDay.gap6.size)} (${displayDay.gap6.direction}, ${displayDay.gap6.status}, prev close ${money(displayDay.gap6.previousClose)})` : "no previous bar — not invented"}</td></tr>
              <tr><td>20:00 opening gap</td><td>{displayDay.gap8 ? `${signed(displayDay.gap8.size)} (${displayDay.gap8.direction}, ${displayDay.gap8.status}, prev close ${money(displayDay.gap8.previousClose)})` : "no previous bar — not invented"}</td></tr>
              <tr><td>Prior-24h liquidity high / low</td><td>{money(displayDay.prior24High)} / {money(displayDay.prior24Low)}</td></tr>
              <tr><td>Opening bias</td><td>{displayDay.openingBias ?? "unresolved"}{displayDay.openingBiasTime != null ? <small>{clocks(displayDay.openingBiasTime)}</small> : null}</td></tr>
              <tr><td>Confirmed BOS events</td><td>{displayDay.bosEvents.length ? displayDay.bosEvents.map((e) => `${e.direction} @ ${fmtTz(e.time, "UTC")}Z lvl ${e.level.toFixed(2)}`).join(" · ") : "none"}</td></tr>
              <tr><td>Session window</td><td>{clocks(displayDay.windowStart)} → {clocks(displayDay.windowEnd)}</td></tr>
            </tbody>
          </table>
        </div>
      ) : null}

      {/* ---------- F. Configuration ---------- */}
      <details className="fpt-card" open>
        <summary className="fpt-summary">Strategy Configuration — active values shown; changing a setting + Apply re-runs the analysis above</summary>
        <div className="fpt-config-grid">
          {numField("Displacement threshold (×ATR)", "displacementThresholdAtr", "0.05", "Near/far classification. Research default 0.25 — not an established optimum.")}
          {numField("Reversion displacement (×ATR)", "reversionDisplacementAtr", "0.05", "Arms reversion setups B/D.")}
          {numField("ATR period (bars)", "atrPeriod", "1", "Wilder ATR on loaded bars.")}
          {numField("Opening bars after R6", "openingBars", "1", "Bias evaluated at this bar's close vs R6.")}
          {numField("Pivot length (bars/side)", "pivotLength", "1", "Fractal confirmation lag = this many bars.")}
          <label className="fpt-field">
            <span>Break mode</span>
            <select value={draft.breakMode} onChange={(e) => setDraft((d) => ({ ...d, breakMode: e.target.value === "wick" ? "wick" : "close" }))}>
              <option value="close">close (default)</option>
              <option value="wick">wick</option>
            </select>
            <small>Close-breaks confirm BOS; wick mode is informational comparison.</small>
          </label>
          {numField("Stop buffer (×ATR)", "stopBufferAtr", "0.05", "Beyond pivot/extreme anchor.")}
          {numField("Minimum reward/risk", "minRewardRisk", "0.1", "After spread+slippage costs.")}
          {numField("Spread ($/oz)", "spread", "0.05", "Full spread assumption.")}
          {numField("Slippage per side ($/oz)", "slippage", "0.05", "Per-side execution allowance.")}
          {numField("Session end hour (NY)", "sessionEndHour", "1", "Force-exit hour NY time.")}
          {numField("Gap tolerance ($/oz)", "gapTolerance", "0.01", "Below this an opening move is no gap.")}
        </div>
        <div className="fpt-toggles">
          <label><input type="checkbox" checked={draft.includeSundayReopen} onChange={(e) => setDraft((d) => ({ ...d, includeSundayReopen: e.target.checked }))} /> Include Sunday-reopen sessions</label>
          {(Object.keys(draft.enabledSetups) as Array<keyof FptConfig["enabledSetups"]>).map((id) => (
            <label key={id}>
              <input
                type="checkbox"
                checked={draft.enabledSetups[id]}
                onChange={(e) => setDraft((d) => ({ ...d, enabledSetups: { ...d.enabledSetups, [id]: e.target.checked } }))}
              /> {id}
            </label>
          ))}
        </div>
        <button type="button" className="fpt-btn" onClick={applyConfig}>Apply configuration &amp; re-run</button>
        <p className="fpt-note">
          Active configuration: threshold {applied.displacementThresholdAtr}×ATR({applied.atrPeriod}) · reversion {applied.reversionDisplacementAtr}× ·
          opening {applied.openingBars} bars · pivot {applied.pivotLength} · {applied.breakMode} breaks · stop buffer {applied.stopBufferAtr}× ·
          minRR {applied.minRewardRisk} · spread {applied.spread} + slippage {applied.slippage}/side · end {applied.sessionEndHour}:00 NY ·
          Sunday {" "}
          {applied.includeSundayReopen ? "included" : "excluded"}. No parameter was tuned on the full history; use the sensitivity table below
          to see how fragile results are instead.
        </p>
      </details>

      {/* ---------- G. Performance Dashboard ---------- */}
      <div className="fpt-card">
        <h3>Performance Dashboard — simulated backtest on loaded bars</h3>
        <p className="fpt-note">
          {full.barCount} bars · {full.firstBarTime != null ? fmtTz(full.firstBarTime, "UTC") : "—"} → {full.lastBarTime != null ? fmtTz(full.lastBarTime, "UTC") : "—"} UTC ·
          instrument XAU/USD spot · provider {initialProvider ?? "cTrader"} · {full.days.length} sessions · costs spread {applied.spread} +
          slippage {applied.slippage}/side · <strong>hypothetical research results, not account profit.</strong>
        </p>
        <div className="fpt-overview-grid">
          <div><span>Closed trades</span><strong>{m.trades}</strong><small>{m.wins}W · {m.losses}L</small></div>
          <div><span>Unresolved (excluded)</span><strong>{m.unresolved}</strong><small>still open at data end — not in any win/loss statistic</small></div>
          <div><span>Win rate</span><strong>{m.trades ? `${(m.winRate * 100).toFixed(1)}%` : "—"}</strong><small>sample size matters — see caveat</small></div>
          <div><span>Profit factor</span><strong>{pf(m.profitFactor)}</strong><small>gross W / gross L (R)</small></div>
          <div><span>Net R · Avg R</span><strong>{signed(m.netR)}</strong><small>{m.trades ? `${signed(m.avgR)} avg` : "no trades"}</small></div>
          <div><span>Max drawdown</span><strong>{m.maxDrawdownR.toFixed(2)}R</strong><small>closed-trade equity</small></div>
          <div><span>Max consec. losses</span><strong>{m.maxConsecLosses}</strong><small>avg hold {m.avgHoldingBars.toFixed(1)} bars</small></div>
          <div><span>Avg excursion</span><strong>{m.avgMaeR.toFixed(2)}R MAE</strong><small>{m.avgMfeR.toFixed(2)}R MFE</small></div>
          <div><span>Expectancy</span><strong>{m.trades ? `${signed(m.avgR)}R/trade` : "—"}</strong><small>netR / trades</small></div>
        </div>
        {equityPath ? (
          <>
            <p className="fpt-note">Equity curve = single-position portfolio (accepted closed trades only). The per-setup table below is independent attribution and may overlap.</p>
            <svg className="fpt-equity" viewBox={`0 0 ${equityPath.W} ${equityPath.H}`} role="img" aria-label="Portfolio cumulative R equity curve and drawdown">
              <line x1="0" y1={equityPath.zeroY} x2={equityPath.W} y2={equityPath.zeroY} stroke="#334155" strokeDasharray="4 4" />
              <polyline points={equityPath.ddPts} fill="none" stroke="#fb7185" strokeWidth="1.5" opacity="0.8" />
              <polyline points={equityPath.pts} fill="none" stroke="#22d3ee" strokeWidth="2" />
            </svg>
          </>
        ) : (
          <p className="fpt-note">Portfolio equity curve appears once at least two accepted closed trades exist.</p>
        )}
        <table className="fpt-table">
          <thead>
            <tr><th>Split</th><th>Trades</th><th>W</th><th>L</th><th>Win%</th><th>PF</th><th>NetR</th><th>AvgR</th></tr>
          </thead>
          <tbody>
            {subsetRow("Long", m.long)}
            {subsetRow("Short", m.short)}
            {subsetRow("6PM continuation (A)", m.bySetup["fpt-6pm-continuation"])}
            {subsetRow("6PM reversion (B)", m.bySetup["fpt-6pm-reversion"])}
            {subsetRow("Asian continuation (C)", m.bySetup["fpt-asian-continuation"])}
            {subsetRow("Asian reversion (D)", m.bySetup["fpt-asian-reversion"])}
            {subsetRow("All continuation (A+C)", m.continuation)}
            {subsetRow("All reversion (B+D)", m.reversion)}
            {subsetRow("6PM family (A+B)", m.session6pm)}
            {subsetRow("Asian family (C+D)", m.asian)}
            {subsetRow("Sunday reopen", m.sunday)}
            {subsetRow("Weekday", m.weekday)}
          </tbody>
        </table>
        <h4>Portfolio — single-position policy (the combined view)</h4>
        <p className="fpt-note">
          Accepted {portfolio.accepted.length} of {full.trades.length} candidate trades; skipped {portfolio.skipped.length} overlapping
          signal(s) that would have double-counted account risk. Each accepted trade risks 1R; a second full allocation is never
          given to a position that overlaps an open one. The split tables above remain per-setup independent attribution.
        </p>
        <table className="fpt-table">
          <thead><tr><th>Portfolio</th><th>Closed trades</th><th>W</th><th>L</th><th>Win%</th><th>PF</th><th>NetR</th><th>AvgR</th></tr></thead>
          <tbody>{subsetRow("Portfolio (accepted)", portfolio.metrics)}</tbody>
        </table>
        {portfolio.skipped.length ? (
          <p className="fpt-note">
            Skipped overlapping signals by setup: {FPT_SETUP_DEFS.map((d) => `${d.label}: ${portfolio.skipped.filter((sk) => sk.trade.setupId === d.id).length}`).join(" · ")}
          </p>
        ) : null}
        <h4>In-sample / out-of-sample (chronological 70/30 by session date{inOut.oosStartDate ? `, OOS from ${inOut.oosStartDate}` : ""})</h4>
        <table className="fpt-table">
          <thead><tr><th>Segment</th><th>Trades</th><th>W</th><th>L</th><th>Win%</th><th>PF</th><th>NetR</th><th>AvgR</th></tr></thead>
          <tbody>
            {subsetRow("In-sample", inMetrics)}
            {subsetRow("Out-of-sample", outMetrics)}
          </tbody>
        </table>
        <h4>Walk-forward validation — train → select → lock → test</h4>
        <p className="fpt-note">
          Genuine walk-forward optimisation: for each fold the displacement threshold is selected using ONLY the training window
          (grid 0.10 / 0.25 / 0.50 ×ATR — highest train net R among values with at least 5 closed train trades, ties prefer the
          smaller threshold), locked, and only then evaluated on the following unseen segment. Test outcomes never influence that
          fold's selection, and test segments are disjoint so no trade appears twice. Runs on the most recent 30,000 bars as a
          performance guard{bars.length > 30000 ? ` (capped from ${bars.length.toLocaleString("en-US")} loaded)` : ""}.
        </p>
        <button type="button" className="fpt-btn" onClick={runWalkForward} disabled={wfStatus === "running"}>
          {wfStatus === "running" ? "Running walk-forward…" : "Run walk-forward validation"}
        </button>
        {wfStatus === "error" && wfError ? <p className="fpt-note fpt-warn">{wfError}</p> : null}
        {wfResult ? (
          <table className="fpt-table">
            <thead><tr><th>Fold</th><th>Train ends</th><th>Test window</th><th>Locked ×ATR</th><th>Selection</th><th>Train trades</th><th>Test trades</th><th>NetR</th><th>AvgR</th></tr></thead>
            <tbody>
              {wfResult.folds.length ? wfResult.folds.map((f) => (
                <tr key={f.fold}>
                  <td>{f.fold}</td><td>{f.trainEndDate}</td><td>{f.testStartDate} → {f.testEndDate}</td>
                  <td>{f.selectedThresholdAtr}</td><td>{f.selection}</td><td>{f.trainTrades}</td>
                  <td>{f.metrics.trades}</td><td>{signed(f.metrics.netR)}</td><td>{f.metrics.trades ? signed(f.metrics.avgR) : "—"}</td>
                </tr>
              )) : <tr><td colSpan={9}>Not enough sessions in the loaded bars for walk-forward folds (need at least 4).</td></tr>}
              <tr>
                <td colSpan={6}><strong>Aggregate out-of-sample</strong></td>
                <td>{wfResult.aggregate.trades}</td><td>{signed(wfResult.aggregate.netR)}</td><td>{wfResult.aggregate.trades ? signed(wfResult.aggregate.avgR) : "—"}</td>
              </tr>
            </tbody>
          </table>
        ) : wfStatus === "idle" ? (
          <p className="fpt-note">Not run yet — the fixed-parameter in-sample/out-of-sample split above is the default view. Validation runs on demand and never tunes on the full history.</p>
        ) : null}
        <h4>Threshold sensitivity (no best-value picking — fragility check)</h4>
        <table className="fpt-table">
          <thead><tr><th>Threshold ×ATR</th><th>Trades</th><th>Win%</th><th>PF</th><th>NetR</th><th>AvgR</th></tr></thead>
          <tbody>
            {sensitivity.map((row) => (
              <tr key={row.thresholdAtr}>
                <td>{row.thresholdAtr}</td><td>{row.metrics.trades}</td>
                <td>{row.metrics.trades ? `${(row.metrics.winRate * 100).toFixed(1)}%` : "—"}</td>
                <td>{pf(row.metrics.profitFactor)}</td><td>{signed(row.metrics.netR)}</td>
                <td>{row.metrics.trades ? signed(row.metrics.avgR) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="fpt-note">
          <strong>Confidence limitation:</strong> {m.trades} closed simulated trades (+ {m.unresolved} unresolved excluded from stats) over {full.days.length} sessions is a research sample, not
          statistical proof. Every metric above is recomputed from the individual trade records the engine produces — change any
          configuration and the whole dashboard (including past sessions) is recomputed under the new setting, with the setting
          printed in the Configuration section.
        </p>
      </div>
    </section>
  )
}
