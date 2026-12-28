"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import { LineStyle } from "lightweight-charts"
import CandleChart, {
  type ChartCandle,
  type ChartMarker,
  type ChartPriceLine,
  type ChartVerticalLine,
  type ChartTheme,
  type ZoneSpec,
} from "@/app/components/CandleChart"
import { LabelInfoTriggerButton } from "@/app/components/LabelInfoPopup"
import { M2_CHART_LABEL_GUIDE, type LabelGuideKey } from "@/lib/chartLabelGlossary"
import type { M2DataQuality } from "@/lib/module2Server"
import {
  M2_ASIAN_START_HOUR,
  M2_BORAMA_TZ,
  M2_MIN_ASIAN_BARS,
  M2_TZ,
  addDaysDate,
  analyzeModule2Day,
  backtestModule2,
  defaultModule2DayKey,
  formatClockBorama,
  formatClockNy,
  formatDateTimeNy,
  listModule2Days,
  module2OptionsToSearchParams,
  nyEpoch,
  nyWallParts,
  priorWeekdayDate,
  tradeNetR,
  weekdayOfDate,
  type M2Bar,
  type M2BranchResult,
  type M2Direction,
  type M2PoolGroup,
  type M2SlAnchor,
  type M2TargetMode,
  type Module2Options,
  type ResolvedModule2Options,
} from "@/lib/module2"
import {
  evaluateModule2Combinations,
  M2_COMBO_DELAYED_AFTER_MS,
  M2_COMBO_STALE_AFTER_MS,
  type M2CombinationResult,
} from "@/lib/module2Combinations"
import { useOptionalLiveCandleState } from "@/app/components/LiveCandles"

const M2_THEME: ChartTheme = {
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

export interface Module2PanelProps {
  initialBars: M2Bar[]
  initialAsOf: number | null
  initialFetchedAt: string | null
  initialDataQuality: M2DataQuality | null
  initialError: string | null
  initialOptions: ResolvedModule2Options
  initialDayKey: string | null
  /** Actual source of the SSR bars ("ctrader-db" primary, "twelvedata" emergency fallback). */
  initialProvider?: "ctrader-db" | "twelvedata" | null
  /** Initial expanded state; panel starts collapsed by default. */
  defaultExpanded?: boolean
}

function fmtUtc(epochSec: number | null | undefined): string {
  if (epochSec == null || !Number.isFinite(epochSec)) return "—"
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSec * 1000)) + " UTC"
}

function fmtHmsUtc(epochSec: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSec * 1000))
}

function nyZoneName(epochSec: number): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: M2_TZ, timeZoneName: "short" }).formatToParts(new Date(epochSec * 1000))
  return parts.find((p) => p.type === "timeZoneName")?.value ?? "NY"
}

function fmtHmsNy(epochSec: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: M2_TZ,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSec * 1000))
}

function fmtHmsBorama(epochSec: number): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: M2_BORAMA_TZ,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(new Date(epochSec * 1000))
}

function nyUtcOffsetHours(epochSec: number): number {
  const w = nyWallParts(epochSec)
  const [y, m, d] = w.date.split("-").map(Number)
  const asUtc = Date.UTC(y, m - 1, d, w.hour, w.minute, 0)
  return (asUtc - epochSec * 1000) / 3_600_000
}

function p2(n: number): string {
  return String(n).padStart(2, "0")
}

function money(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—"
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

const WD_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

const POOL_OPTIONS: Array<{ key: M2PoolGroup; short: string; detail: string }> = [
  { key: "pdhl", short: "PDH / PDL", detail: "Prior Mon–Fri daily H/L in 00:00–24:00 NY (Monday uses Friday — not Sunday)" },
  { key: "lo", short: "Prev London H/L", detail: "Proxy hours 02:00–05:00 NY on prior weekday (PDF says Previous Session H/L without clock hours)" },
  { key: "ny", short: "Prev NY H/L", detail: "Proxy hours 07:00–16:00 NY on prior weekday (PDF says NY H/L without clock hours)" },
]

function PoolCheckboxes({
  legend,
  values,
  onChange,
}: {
  legend: string
  values: M2PoolGroup[]
  onChange: (next: M2PoolGroup[]) => void
}) {
  const toggle = (key: M2PoolGroup) => {
    if (values.includes(key)) onChange(values.filter((v) => v !== key))
    else onChange([...values, key])
  }
  return (
    <fieldset className="m2-fieldset">
      <legend>{legend}</legend>
      <div className="m2-check-list">
        {POOL_OPTIONS.map((p) => (
          <label key={p.key} className="m2-check" title={p.detail}>
            <input type="checkbox" checked={values.includes(p.key)} onChange={() => toggle(p.key)} />
            <span>{p.short}</span>
          </label>
        ))}
      </div>
      <small className="m2-help">
        Pool hours used here (proxies — PDF lists pool names only): PDH/PDL = prior Mon–Fri 00:00–24:00 NY · Prev LO = 02:00–05:00 NY · Prev NY = 07:00–16:00 NY.
      </small>
    </fieldset>
  )
}

export default function Module2Panel({
  initialBars,
  initialAsOf,
  initialFetchedAt,
  initialDataQuality,
  initialError,
  initialOptions,
  initialDayKey,
  initialProvider = null,
  defaultExpanded = false,
}: Module2PanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const [opts, setOpts] = useState<ResolvedModule2Options>(initialOptions)
  const [bars, setBars] = useState<M2Bar[]>(initialBars)
  const [dataQuality, setDataQuality] = useState<M2DataQuality | null>(initialDataQuality)
  const [fetchedAt, setFetchedAt] = useState<string | null>(initialFetchedAt)
  const [lastFeedAsOf, setLastFeedAsOf] = useState<number | null>(initialAsOf)
  const [feedError, setFeedError] = useState<string | null>(initialError)
  const [refreshing, setRefreshing] = useState(false)
  const [provider, setProvider] = useState<"ctrader-db" | "twelvedata" | null>(initialProvider)
  const refreshingRef = useRef(false)
  const liveCandleState = useOptionalLiveCandleState()
  const [comboFilter, setComboFilter] = useState<"all" | "BUY" | "SELL" | "no-signal" | "unavailable" | "waiting">("all")
  const [comboQuery, setComboQuery] = useState("")
  const [comboSort, setComboSort] = useState<"status" | "branch" | "bias">("status")

  const initialClock = initialAsOf ?? (initialBars.length ? initialBars[initialBars.length - 1].time + 300 : nyEpoch("2026-01-05", 12, 0))
  const [nowSec, setNowSec] = useState<number>(initialClock)
  const [nowReady, setNowReady] = useState(false)

  // 1s local clock ONLY — never triggers network fetches, never pauses data.
  useEffect(() => {
    const tick = () => {
      setNowSec(Math.floor(Date.now() / 1000))
      setNowReady(true)
    }
    tick()
    const id = setInterval(tick, 1000)
    return () => clearInterval(id)
  }, [])

  const [dayKey, setDayKey] = useState<string | null>(initialDayKey)

  const dayChoices = useMemo(() => {
    const list = listModule2Days(bars, opts.exitHour, nowReady ? nowSec : undefined)
    const todayNy = nyWallParts(nowSec).date
    if (weekdayOfDate(todayNy) >= 1 && weekdayOfDate(todayNy) <= 5 && !list.some((d) => d.dayKey === todayNy)) {
      list.unshift({
        dayKey: todayNy,
        midnight: nyEpoch(todayNy, 0, 0),
        label: `Today (NY ${todayNy})`,
        shortLabel: todayNy,
      })
    }
    return list
  }, [bars, opts.exitHour, nowSec, nowReady])

  const effectiveDayKey = useMemo(() => {
    if (dayKey) return dayKey
    return initialDayKey && initialDayKey.length ? initialDayKey : defaultModule2DayKey(dayChoices, nowSec, opts.exitHour) ?? nowWallDay(nowSec)
  }, [dayKey, initialDayKey, dayChoices, nowSec, opts.exitHour])

  // Keep URL bar in sync locally via history.replaceState (never re-runs SSR or fetches).
  useEffect(() => {
    try {
      const url = new URL(window.location.href)
      for (const key of Array.from(url.searchParams.keys())) {
        if (key.startsWith("m2")) url.searchParams.delete(key)
      }
      const m2sp = module2OptionsToSearchParams(opts, effectiveDayKey)
      m2sp.forEach((v, k) => url.searchParams.set(k, v))
      window.history.replaceState(null, "", url.toString())
    } catch {
      // history API not critical
    }
  }, [opts, effectiveDayKey])

  // Simulated as-of: for historical days before today use end of data for that session so closed trades display fully;
  // for the current NY trading day use real current clock (only bars closed by asOf are used anyway).
  const simAsOf = useMemo(() => {
    const todayNy = nyWallParts(nowSec).date
    if (effectiveDayKey < todayNy) return nyEpoch(effectiveDayKey, 23, 59)
    return nowSec
  }, [effectiveDayKey, nowSec])

  const analysis = useMemo(
    () => analyzeModule2Day(bars, effectiveDayKey, opts, simAsOf),
    [bars, effectiveDayKey, opts, simAsOf],
  )
  const ctx = analysis.context

  const lastClosedAtr5 = useMemo(() => {
    // Simple Wilder-style estimate from last 14 closed 5m TRs in loaded bars for display only.
    const closed = bars.filter((b) => b.time + 300 <= simAsOf)
    if (!closed.length) return null
    const slice = closed.slice(-14)
    let sumTr = 0
    for (let i = 0; i < slice.length; i++) {
      const b = slice[i]
      const prevClose = i === 0 ? b.open : slice[i - 1].close
      sumTr += Math.max(b.high - b.low, Math.abs(b.high - prevClose), Math.abs(b.low - prevClose))
    }
    return sumTr / slice.length
  }, [bars, simAsOf])

  const stBranch = analysis.branches.find((b) => b.branch === "stophunt")
  const fvgBranch = analysis.branches.find((b) => b.branch === "fvg")
  const trade = analysis.trade
  const fvg = ctx.selectedFvg

  const [btCost, setBtCost] = useState<number>(0.3)
  const [bt, setBt] = useState<ReturnType<typeof backtestModule2> | null>(null)
  const [btRunning, setBtRunning] = useState(false)

  const setOpt = <K extends keyof ResolvedModule2Options>(key: K, value: ResolvedModule2Options[K]) => {
    setOpts((prev) => ({ ...prev, [key]: value }))
  }

  const runBacktest = () => {
    setBtRunning(true)
    // Defer one frame so button paints running state before pure CPU computation.
    setTimeout(() => {
      try {
        const summary = backtestModule2(bars, { ...opts, costPerOz: btCost })
        setBt(summary)
      } finally {
        setBtRunning(false)
      }
    }, 20)
  }

  const refreshSpot = async (silent = false) => {
    if (refreshingRef.current) return
    refreshingRef.current = true
    if (!silent) {
      setRefreshing(true)
      setFeedError(null)
    }
    try {
      const res = await fetch("/api/module2?refresh=1", { cache: "no-store" })
      const body = await res.json()
      if (!res.ok || !body || body.ok !== true || !Array.isArray(body.bars)) {
        setFeedError(typeof body?.error === "string" ? body.error : `Refresh failed (HTTP ${res.status}) — kept previous candles.`)
      } else {
        setBars(body.bars as M2Bar[])
        setDataQuality(body.dataQuality ?? null)
        setFetchedAt(typeof body.fetchedAt === "string" ? body.fetchedAt : null)
        setLastFeedAsOf(typeof body.asOf === "number" ? body.asOf : null)
        setProvider(body.provider === "ctrader-db" || body.provider === "twelvedata" ? body.provider : null)
        setFeedError(null)
        if (!silent) setBt(null) // manual refresh clears stale backtest; silent auto-refresh keeps it
      }
    } catch {
      setFeedError("Network error refreshing 5m candles — kept previous candles.")
    } finally {
      refreshingRef.current = false
      if (!silent) setRefreshing(false)
    }
  }

  // Auto-refresh closed 5m bars every 60s (server caches 45s, so this is cheap).
  // The forming candle itself comes from the shared LiveCandleProvider poller;
  // this only advances the CLOSED-bar set the engine evaluates. Paused while
  // the tab is hidden; cleaned up on unmount.
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      void refreshSpot(true)
    }, 60_000)
    return () => clearInterval(id)
    // Mount once; refreshSpot reads latest state via refs/setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const chartWindow = useMemo(() => {
    const start = ctx.asianStart
    const end = Math.min(Math.max(simAsOf, ctx.midnight), ctx.exitTime + 2 * 3600)
    const visible: ChartCandle[] = bars
      .filter((b) => b.time >= start - 2 * 3600 && b.time < end)
      .map((b) => ({ time: b.time, open: b.open, high: b.high, low: b.low, close: b.close }))

    const lines: ChartPriceLine[] = []
    const zones: ZoneSpec[] = []
    const markers: ChartMarker[] = []
    const verticalLines: ChartVerticalLine[] = [
      { time: ctx.midnight, color: "#f59e0b", title: "00:00 NY Open", dashed: true, labelPriority: 20 },
      { time: ctx.judasEnd, color: "#a78bfa", title: `${p2(opts.judasEndHour)}:00 NY Judas end`, dashed: true, labelPriority: 12 },
      { time: ctx.exitTime, color: "#f43f5e", title: `${p2(opts.exitHour)}:00 NY Lunch exit`, dashed: true, labelPriority: 18 },
      { time: ctx.asianStart, color: "#38bdf8", title: `${p2(M2_ASIAN_START_HOUR)}:00 NY Asian start`, dashed: false, labelPriority: 8 },
    ]

    if (ctx.asian.high != null && ctx.asian.low != null) {
      zones.push({
        top: ctx.asian.high,
        bottom: ctx.asian.low,
        color: "rgba(56, 189, 248, 0.07)",
        from: ctx.asianStart,
        to: ctx.midnight,
        guideKey: "m2-ar",
      })
      lines.push({ price: ctx.asian.high, color: "#38bdf8", title: "ARH", lineStyle: LineStyle.Dotted, axisLabelVisible: false })
      lines.push({ price: ctx.asian.low, color: "#38bdf8", title: "ARL", lineStyle: LineStyle.Dotted, axisLabelVisible: false })
    }
    if (ctx.midO != null) {
      lines.push({ price: ctx.midO, color: "#f59e0b", title: "O (00:00 NY)", lineStyle: LineStyle.Solid, axisLabelVisible: false })
    }
    // Module 2 PDH/PDL are NY weekday 00:00-24:00 levels (not the spot UTC-day PDH) — open the M2 pool explainer.
    if (ctx.pools.pdh != null) lines.push({ price: ctx.pools.pdh, color: "#fb923c", title: "PDH", guideKey: "m2-pools", lineStyle: LineStyle.Dashed, axisLabelVisible: false })
    if (ctx.pools.pdl != null) lines.push({ price: ctx.pools.pdl, color: "#fb923c", title: "PDL", guideKey: "m2-pools", lineStyle: LineStyle.Dashed, axisLabelVisible: false })
    if (ctx.pools.weekHigh != null) lines.push({ price: ctx.pools.weekHigh, color: "#cbd5e1", title: "Prior Wk H", guideKey: "m2-pools", lineStyle: LineStyle.Dotted, axisLabelVisible: false })
    if (ctx.pools.weekLow != null) lines.push({ price: ctx.pools.weekLow, color: "#cbd5e1", title: "Prior Wk L", guideKey: "m2-pools", lineStyle: LineStyle.Dotted, axisLabelVisible: false })

    if (fvg && ctx.fvg.eligible) {
      zones.push({
        top: fvg.hi,
        bottom: fvg.lo,
        color: fvg.direction === "bullish" ? "rgba(34, 211, 238, 0.16)" : "rgba(244, 114, 182, 0.16)",
        from: Math.max(fvg.b1Time, ctx.asianStart),
        to: ctx.exitTime,
        guideKey: "m2-fvg-zone",
      })
      lines.push({
        price: fvg.mid,
        color: fvg.direction === "bullish" ? "#67e8f9" : "#f9a8d4",
        title: `FVG ${fvg.timeframe} CE`,
        lineStyle: LineStyle.Dashed,
        axisLabelVisible: false,
      })
    }

    if (trade) {
      lines.push({ price: trade.entryPrice, color: "#22c55e", title: `Entry ${trade.entryPrice.toFixed(2)}`, lineStyle: LineStyle.Solid, axisLabelVisible: true })
      lines.push({ price: trade.stopPrice, color: "#ef4444", title: `SL ${trade.stopPrice.toFixed(2)}`, lineStyle: LineStyle.Solid, axisLabelVisible: true })
      markers.push({
        time: trade.entryTime,
        position: trade.direction === "bullish" ? "belowBar" : "aboveBar",
        shape: trade.direction === "bullish" ? "arrowUp" : "arrowDown",
        color: "#22c55e",
        text: `Entry ${money(trade.entryPrice)}`,
        size: 1.3,
      })
      for (const leg of trade.legs) {
        const isSl = leg.label.toLowerCase().includes("stop loss")
        const isLunch = leg.label.toLowerCase().includes("lunch")
        markers.push({
          time: leg.time,
          position: isSl ? (trade.direction === "bullish" ? "aboveBar" : "belowBar") : (trade.direction === "bullish" ? "aboveBar" : "belowBar"),
          shape: isSl ? "square" : "circle",
          color: isSl ? "#ef4444" : isLunch ? "#f59e0b" : "#38bdf8",
          text: isSl ? "SL" : isLunch ? "Lunch flat" : `${Math.round(leg.fraction * 100)}%`,
          size: 0.9,
        })
      }
    } else if (analysis.workingOrder) {
      lines.push({
        price: analysis.workingOrder.limitPrice,
        color: "#a78bfa",
        title: `Resting limit ${analysis.workingOrder.limitPrice.toFixed(2)}`,
        lineStyle: LineStyle.Dashed,
      })
      lines.push({ price: analysis.workingOrder.stopPrice, color: "#ef4444", title: "Planned SL", lineStyle: LineStyle.Dotted })
    }

    return { candles: visible, lines, zones, markers, verticalLines }
  }, [bars, ctx, trade, analysis.workingOrder, fvg, opts.judasEndHour, opts.exitHour, simAsOf])

  /* ---- Live connection status (real freshness only — never faked) ---- */
  const live5m = liveCandleState?.data?.["5m"] ?? null
  const lastClosedEnd = lastFeedAsOf ?? (bars.length ? bars[bars.length - 1].time + 300 : null)
  const feedAgeSec = lastClosedEnd != null ? nowSec - lastClosedEnd : null
  // ONE freshness ladder shared with the Combination Engine (constants from
  // module2Combinations): LIVE ≤10 min since last completed 5m · DELAYED
  // ≤30 min (signals still shown but explicitly labelled delayed) ·
  // OFFLINE beyond 30 min (engine suppresses every signal).
  const connTier: "green" | "amber" | "red" =
    bars.length === 0 ? "red"
    : feedAgeSec == null ? "red"
    : feedAgeSec <= M2_COMBO_DELAYED_AFTER_MS / 1000 ? "green"
    : feedAgeSec <= M2_COMBO_STALE_AFTER_MS / 1000 ? "amber"
    : "red"
  const dataAgeLabel =
    feedAgeSec == null ? "—"
    : feedAgeSec < 3600 ? `${Math.max(0, Math.floor(feedAgeSec / 60))} min`
    : `${Math.floor(feedAgeSec / 3600)}h ${Math.floor((feedAgeSec % 3600) / 60)}m`
  const fmtIsoUtc = (iso: string | null | undefined) =>
    iso ? iso.replace("T", " ").replace(".000Z", "Z") : "—"
  const providerLabel =
    provider === "ctrader-db" ? "cTrader database (stored M5 + M1 tail)"
    : provider === "twelvedata" ? "Twelve Data (emergency fallback — cTrader DB unavailable)"
    : live5m ? `Live-candle provider: ${live5m.provider}`
    : "unknown (no provider identity received yet)"

  /* ---- Combination Signal Engine (40 valid combos, existing math) ---- */
  const comboAsOf = Math.floor(simAsOf / 300) * 300
  const isTodayNy = effectiveDayKey === nyWallParts(nowSec).date
  const comboEval = useMemo(
    () =>
      evaluateModule2Combinations(bars, effectiveDayKey, opts, comboAsOf, {
        nowMs: isTodayNy ? nowSec * 1000 : undefined,
      }),
    // nowSec intentionally excluded: the stale gate re-checks whenever bars,
    // day, options or the 5m evaluation clock change — not every second.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bars, effectiveDayKey, opts, comboAsOf, isTodayNy],
  )
  const comboCounts = useMemo(() => {
    const c = { buy: 0, sell: 0, none: 0, unavailable: 0, waiting: 0 }
    for (const r of comboEval.results) {
      if (r.signal === "BUY") c.buy++
      else if (r.signal === "SELL") c.sell++
      if (r.status === "no-signal") c.none++
      else if (r.status === "unavailable") c.unavailable++
      else if (r.status === "waiting") c.waiting++
    }
    return c
  }, [comboEval])
  const comboRows = useMemo(() => {
    const q = comboQuery.trim().toLowerCase()
    const filtered = comboEval.results.filter((r) => {
      if (comboFilter === "BUY" && r.signal !== "BUY") return false
      if (comboFilter === "SELL" && r.signal !== "SELL") return false
      if (comboFilter === "no-signal" && r.status !== "no-signal") return false
      if (comboFilter === "unavailable" && r.status !== "unavailable") return false
      if (comboFilter === "waiting" && r.status !== "waiting") return false
      if (q && !r.searchText.includes(q)) return false
      return true
    })
    const statusRank = (r: M2CombinationResult) =>
      r.status === "active" ? 0 : r.status === "waiting" ? 1 : r.status === "unavailable" ? 2 : 3
    const branchRank = (r: M2CombinationResult) => (r.branch === "stophunt" ? 0 : 1)
    filtered.sort((a, b) => {
      if (comboSort === "status") {
        const d = statusRank(a) - statusRank(b)
        if (d) return d
      } else if (comboSort === "branch") {
        const d = branchRank(a) - branchRank(b)
        if (d) return d
      }
      return a.id.localeCompare(b.id)
    })
    return filtered
  }, [comboEval, comboFilter, comboQuery, comboSort])

  /* Shared Base Configuration readout — identical for all 40 combinations. */
  const poolShort = (k: M2PoolGroup) => POOL_OPTIONS.find((p) => p.key === k)?.short ?? k
  const targetLabel =
    opts.targetMode === "ch11" ? "Ch11 partials"
    : opts.targetMode === "fixed-r" ? `Fixed ${opts.targetR}R`
    : opts.targetMode === "liquidity" ? "Liquidity pools"
    : "5 ADR"
  const sharedConfigLine =
    `Quiet pools: ${opts.quietPools.map(poolShort).join(", ") || "none"} · ` +
    `O-cross: ${opts.requireOpenCross ? "required" : "off"} · ` +
    `Sweep pools: ${opts.fvgPools.map(poolShort).join(", ") || "none"} · ` +
    `Either-side sweep: ${opts.fvgAnyPoolSide ? "allowed" : "counter-bias only"} · ` +
    `Skip pre-midnight tap: ${opts.skipPreMidnightFvgTouch ? "on" : "off"} · ` +
    `SL: ${opts.slAnchor} + ${opts.stopBufferAtr}×ATR · Targets: ${targetLabel} · ` +
    `Judas to ${p2(opts.judasEndHour)}:00 NY · Flat ${p2(opts.exitHour)}:00 NY · Cost $${money(opts.costPerOz)}/oz`
  const biasRefLabel =
    opts.biasSource === "prev-daily" ? "D prior"
    : opts.biasSource === "prev-4h" ? "4H prior"
    : opts.biasSource === "d4h-agree" ? "D+4H agree"
    : `Manual ${opts.manualBias}`
  const modelsRefLabel = opts.models === "both" ? "Both branches" : opts.models === "stophunt" ? "Stophunt only" : "FVG only"

  // Borama minus NY offset hours at current clock (8h in EST, 7h in EDT)
  const boramaMinusNy = 3 - nyUtcOffsetHours(nowSec)

  const timelineSteps = buildTimeline(ctx, analysis.statusLabel, Boolean(trade), Boolean(analysis.workingOrder))

  return (
    <section className="m2-panel" id="inside-the-circle-module-2" aria-label="InsideTheCircle Module 2 engine">
      <div className="m2-panel-head">
        <div className="m2-title-wrap">
          <div className="m2-eyebrow">OWN ENGINE · SEPARATE FROM UTC PO3 · XAU/USD SPOT 5M</div>
          <h2>InsideTheCircle Module 2</h2>
          <p className="m2-subtitle">
            NY-midnight Power of 3 after <code>@silkyXBT</code> &ldquo;Inside The Circle M2&rdquo; (3rd ed., community PDF — not official ICT). Times in{" "}
            <code>America/New_York</code> (DST-aware, never fixed <code>UTC-4</code>). Closed 5m candles only; max 1 entered trade per NY day.
          </p>
        </div>
        <div className="m2-refresh-box">
          <button
            type="button"
            className="m2-btn engine-collapse-btn"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            <span className="collapse-chevron" aria-hidden="true" />
            {expanded ? "Hide Module 2" : "Show Module 2"}
          </button>
          <button type="button" className="m2-btn m2-btn-primary" onClick={() => void refreshSpot(false)} disabled={refreshing}>
            {refreshing ? "Refreshing 5m…" : "Refresh 5m spot"}
          </button>
          <small>
            {bars.length} closed 5m bars loaded · auto-refresh every 60s + live forming candle
          </small>
          {fetchedAt ? <small>Fetched: {fetchedAt.replace("T", " ").replace(".000Z", "Z")}</small> : null}
        </div>
      </div>

      {expanded ? (
      <>
      {feedError ? (
        <div className="m2-alert m2-alert-warn" role="alert">
          5m feed note: {feedError} {bars.length > 0 ? "Showing the last loaded candles below (may be stale)." : "No 5m bars available — branch cards below show missing-data reasons."}
        </div>
      ) : null}
      {dataQuality ? (
        <div className="m2-quality-line">
          Data quality (Python spot validator): {dataQuality.input_rows ?? "—"} provider rows → {bars.length} clean closed bars; excluded incomplete{" "}
          {dataQuality.excluded_incomplete_candles ?? 0}, future {dataQuality.excluded_future_candles ?? 0}; non-5m-aligned {dataQuality.unaligned_candle_times ?? 0}, duplicates {dataQuality.duplicate_candle_times ?? 0}; {dataQuality.gap_count ?? 0} session/weekend gaps (gaps are normal at breaks/weekends and never bridge FVGs).
        </div>
      ) : null}

      {/* Connection status — derived from real bar freshness, never faked */}
      <div className={`m2-conn m2-conn-${connTier}`} role="status" aria-label={`Connection ${connTier}`}>
        <span className="m2-conn-dot" aria-hidden="true" />
        <strong>
          {connTier === "green" ? "LIVE" : connTier === "amber" ? "DELAYED" : "OFFLINE"}
        </strong>
        <span>XAU/USD · 5m spot · Provider: {providerLabel}</span>
        <span>
          Latest source M1: {fmtIsoUtc(live5m?.sourceM1Time)} UTC
        </span>
        <span>
          Latest completed 5m:{" "}
          {lastClosedEnd != null
            ? `${formatClockNy(lastClosedEnd - 300)}–${formatClockNy(lastClosedEnd)} NY · age ${dataAgeLabel}`
            : "none loaded"}
        </span>
        <span>
          Forming 5m:{" "}
          {live5m?.candle
            ? `${money(live5m.candle.close)} @ ${fmtIsoUtc(live5m.candle.time)} UTC (${live5m.provider})`
            : "none right now"}
        </span>
        <span>Last successful fetch: {fmtIsoUtc(fetchedAt)} UTC</span>
        <span>Data age: {dataAgeLabel}</span>
        <span className="m2-conn-note">
          Feed: cTrader database polling of stored M1/M5 bars (1-minute sync cadence) — the forming 5m candle is
          built from M1 records, not a tick-by-tick socket feed. Thresholds: LIVE ≤10 min · DELAYED ≤30 min ·
          OFFLINE &gt;30 min (signals suppressed).
        </span>
        {connTier === "red" ? (
          <span className="m2-conn-note">Market closed or feed down — signals suppressed, nothing shown as live.</span>
        ) : comboEval.stale ? (
          <span className="m2-conn-note">Combination engine: STALE FEED — all signals suppressed until fresh bars arrive.</span>
        ) : comboEval.delayed ? (
          <span className="m2-conn-note">Combination engine: DELAYED DATA — green/red signals below are computed from delayed bars and labelled as such.</span>
        ) : null}
      </div>

      {/* Live clocks — NY, UTC, Borama */}
      <div className="m2-clocks" aria-live="off">
        <div className="m2-clock-card m2-clock-main">
          <span>New York · <code>America/New_York</code></span>
          <strong>{nowReady ? fmtHmsNy(nowSec) : formatClockNy(nowSec)}</strong>
          <small>{nyZoneName(nowSec)} · {nyWallParts(nowSec).date} ({WD_SHORT[nyWallParts(nowSec).weekday]}) · UTC{nyUtcOffsetHours(nowSec) < 0 ? "−" : "+"}{Math.abs(nyUtcOffsetHours(nowSec))}</small>
          <LabelInfoTriggerButton labelKey="m2-timezones" label="How clocks relate" className="m2-tap-link-btn" />
        </div>
        <div className="m2-clock-card">
          <span>UTC</span>
          <strong>{fmtHmsUtc(nowSec)}</strong>
          <small>Server/browser UTC reference</small>
        </div>
        <div className="m2-clock-card">
          <span>Borama · <code>Africa/Mogadishu</code></span>
          <strong>{fmtHmsBorama(nowSec)}</strong>
          <small>Fixed UTC+3 (no DST) · {boramaMinusNy === 8 ? "NY+8h (EST)" : boramaMinusNy === 7 ? "NY+7h (EDT)" : `NY${boramaMinusNy >= 0 ? "+" : ""}${boramaMinusNy}h`}</small>
        </div>
        <div className="m2-clock-card m2-clock-phase">
          <span>Phase at NY clock ({lastFeedAsOf != null && simAsOf > lastFeedAsOf + 1800 ? "live wall clock; sim uses closed bars" : "sim cutoff"})</span>
          <strong>{phaseLabel(ctx.phase)}</strong>
          <small>Sim as-of: {formatDateTimeNy(simAsOf)} NY ({fmtUtc(simAsOf)}) · Borama {formatClockBorama(simAsOf)}</small>
          <LabelInfoTriggerButton labelKey="m2-phase" label="Explain this phase" className="m2-tap-link-btn" />
        </div>
      </div>

      {/* Combination Signal Engine — 40 combinations across the ENUMERATED dimensions,
          independently evaluated. Shared Base Configuration applies to every row. */}
      <div className="m2-card m2-combo-card" id="m2-combinations">
        <div className="m2-card-head-row">
          <div>
            <h3>Combination Signal Engine · {effectiveDayKey}</h3>
            <p className="m2-dim">
              All <strong>40 combinations across the enumerated dimensions</strong> — 5 bias variants ×
              Stophunt MSS/Turtle Soup (10) + FVG 5m/15m/30m × MSS/Limit CE (30) — evaluated independently
              through the same engine math. Coverage is limited to these enumerated dimensions: pools, the
              open-cross rule, SL, targets, hours and cost are shared Base Configuration values applied
              identically to every row (strip below), so this is <em>not</em> “every possible combination of
              every setting”. Green/red appear only for a genuinely open trade; amber = waiting or
              unavailable; grey = no signal.
            </p>
          </div>
        </div>

        <div className="m2-combo-tiles" aria-label="Combination signal summary">
          <div className="m2-tile m2-tile-buy">
            <strong>{comboCounts.buy}</strong>
            <span>BUY{comboEval.delayed && !comboEval.stale ? " · delayed data" : ""}</span>
          </div>
          <div className="m2-tile m2-tile-sell">
            <strong>{comboCounts.sell}</strong>
            <span>SELL{comboEval.delayed && !comboEval.stale ? " · delayed data" : ""}</span>
          </div>
          <div className="m2-tile m2-tile-wait">
            <strong>{comboCounts.waiting}</strong>
            <span>WAITING</span>
          </div>
          <div className="m2-tile m2-tile-none">
            <strong>{comboCounts.none}</strong>
            <span>NO SIGNAL</span>
          </div>
          <div className="m2-tile m2-tile-unavail">
            <strong>{comboCounts.unavailable}</strong>
            <span>UNAVAILABLE</span>
          </div>
        </div>
        <p className="m2-shared-strip">
          <strong>Shared Base Configuration for all {comboEval.results.length} combinations:</strong>{" "}
          {sharedConfigLine} · Total combinations: {comboEval.results.length}
        </p>

        <div className="m2-combo-controls">
          <div className="m2-seg" role="group" aria-label="Filter combinations">
            <button type="button" className={comboFilter === "all" ? "active" : ""} onClick={() => setComboFilter("all")}>All</button>
            <button type="button" className={comboFilter === "BUY" ? "active" : ""} onClick={() => setComboFilter("BUY")}>BUY ({comboCounts.buy})</button>
            <button type="button" className={comboFilter === "SELL" ? "active" : ""} onClick={() => setComboFilter("SELL")}>SELL ({comboCounts.sell})</button>
            <button type="button" className={comboFilter === "no-signal" ? "active" : ""} onClick={() => setComboFilter("no-signal")}>No-signal ({comboCounts.none})</button>
            <button type="button" className={comboFilter === "waiting" ? "active" : ""} onClick={() => setComboFilter("waiting")}>Waiting ({comboCounts.waiting})</button>
            <button type="button" className={comboFilter === "unavailable" ? "active" : ""} onClick={() => setComboFilter("unavailable")}>Unavailable ({comboCounts.unavailable})</button>
          </div>
          <input
            type="search"
            className="m2-combo-search"
            placeholder="Search bias, branch, trigger…"
            value={comboQuery}
            onChange={(e) => setComboQuery(e.target.value)}
            aria-label="Search combinations"
          />
          <select
            className="m2-combo-sort"
            value={comboSort}
            onChange={(e) => setComboSort(e.target.value as "status" | "branch" | "bias")}
            aria-label="Sort combinations"
          >
            <option value="status">Sort: status first</option>
            <option value="branch">Sort: branch</option>
            <option value="bias">Sort: combination ID</option>
          </select>
        </div>

        {comboEval.stale ? (
          <div className="m2-alert m2-alert-warn" role="alert">
            Offline / stale feed — the last completed 5m candle ended {dataAgeLabel} ago (&gt;30 min), so every
            combination is shown as unavailable instead of pretending to be live. Fresh bars will
            auto-recover this automatically.
          </div>
        ) : comboEval.delayed ? (
          <div className="m2-alert m2-alert-warn" role="alert">
            Delayed market data — the latest completed 5m candle ended {dataAgeLabel} ago. Any green/red
            signals below are computed from <strong>delayed</strong> bars and are labelled as delayed; they
            refresh automatically as new bars arrive.
          </div>
        ) : null}

        <div className="m2-combo-list" aria-label="All valid combinations">
          {comboRows.map((r) => {
            const settingSummary =
              r.branch === "stophunt"
                ? `ST ${r.stTrigger === "turtle-soup" ? "Turtle Soup" : "MSS"}`
                : `FVG ${r.fvgTimeframe} ${r.fvgEntry === "limit-ce" ? "Limit CE" : "MSS"}`
            const badge =
              r.status === "active" ? r.signal
              : r.status === "waiting" ? (r.pendingDirection ? `WAITING ${r.pendingDirection === "bullish" ? "BUY" : "SELL"}` : "WAITING")
              : r.status === "unavailable" ? "UNAVAILABLE"
              : "NO SIGNAL"
            return (
              <details key={r.id} className={`m2-combo-row m2-light-${r.light}`}>
                <summary className="m2-combo-row-head">
                  <span className="m2-light-dot" aria-hidden="true" />
                  <span className={`m2-sig-badge m2-sig-${r.light}`}>{badge}</span>
                  <span className="m2-combo-id">{r.id}</span>
                  <span className="m2-combo-settings">{r.biasLabel} · {settingSummary}</span>
                  <span className="m2-combo-status">{r.statusLabel}</span>
                  <span className="m2-combo-eval">{formatDateTimeNy(r.evaluatedAt)} NY</span>
                </summary>
                <div className="m2-combo-detail">
                  <p>{r.reason}</p>
                  <div className="m2-combo-meta">
                    <span>Signal active since: {r.signalSince != null ? `${formatDateTimeNy(r.signalSince)} NY` : "—"}</span>
                    <span>Signal inactive at: {r.signalUntil != null ? `${formatDateTimeNy(r.signalUntil)} NY` : "—"}</span>
                    {r.trade ? (
                      <>
                        <span>Trade: {r.trade.direction} · entry {money(r.trade.entryPrice)} · SL {money(r.trade.stopPrice)} · {r.trade.status}</span>
                        {r.trade.status === "closed" ? (
                          <span>Exit {r.trade.exitPrice != null ? money(r.trade.exitPrice) : "—"} ({r.trade.exitReason ?? "—"}) · net {tradeNetR(r.trade).toFixed(2)}R</span>
                        ) : null}
                      </>
                    ) : null}
                    {r.workingOrder ? (
                      <span>Resting limit {money(r.workingOrder.limitPrice)} · planned SL {money(r.workingOrder.stopPrice)}</span>
                    ) : null}
                  </div>
                </div>
              </details>
            )
          })}
          {comboRows.length === 0 ? (
            <p className="m2-note-line">No combinations match the current filter/search. All {comboEval.results.length} valid combinations still exist — clear the filter to see them.</p>
          ) : null}
        </div>
        <p className="m2-dim m2-combo-foot">
          Showing {comboRows.length} of {comboEval.results.length} combinations across the enumerated
          dimensions — combinations are never silently omitted. Evaluation re-runs automatically when fresh
          closed bars arrive; identical inputs always produce identical results, so signals cannot duplicate.
        </p>
      </div>

      {/* Base Configuration — ONE consolidated settings area.
          Enumerated dimensions have NO controls here: the Combination Engine
          evaluates every variant automatically. Only genuinely shared
          settings (day, pools, open-cross) are adjustable here; risk/SL/
          targets stay in the labelled risk card below. */}
      <details className="m2-fold m2-controls-fold m2-base-config">
        <summary>
          Base Configuration · shared settings for all 40 combinations · {effectiveDayKey}
        </summary>
        <div className="m2-base-block">
          <h4 className="m2-base-h">Trading day &amp; reference view</h4>
          <div className="m2-controls">
            <div className="m2-control">
              <label htmlFor="m2-day-select">Trading day (Mon–Fri NY date)</label>
              <select id="m2-day-select" value={effectiveDayKey} onChange={(e) => setDayKey(e.target.value)}>
                {dayChoices.map((d) => (
                  <option key={d.dayKey} value={d.dayKey}>{d.label}</option>
                ))}
                {!dayChoices.some((d) => d.dayKey === effectiveDayKey) ? <option value={effectiveDayKey}>{effectiveDayKey}</option> : null}
              </select>
            </div>
          </div>
          <p className="m2-mini-note">
            Reference view for the branch cards &amp; chart below (read-only): Bias {biasRefLabel} · {modelsRefLabel} ·
            Stophunt {opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"} · FVG {opts.fvgTimeframe} {opts.fvgEntry === "limit-ce" ? "Limit CE" : "MSS"}.
            You no longer flip these by hand — the Combination Engine evaluates every variant. Deep-link parameters
            (<code>m2bias</code>, <code>m2dir</code>, <code>m2models</code>, <code>m2st</code>, <code>m2tf</code>, <code>m2fvgentry</code>) still set this reference view.{" "}
            <LabelInfoTriggerButton labelKey="m2-daily-bias" label="Explain bias variants" className="m2-tap-link-btn" />
          </p>

          <h4 className="m2-base-h">Automatically enumerated by the Combination Signal Engine (no controls needed)</h4>
          <ul className="m2-enum-list">
            <li><strong>Daily Bias (5):</strong> D prior · 4H prior · D+4H agree · Manual bullish · Manual bearish</li>
            <li><strong>Stophunt trigger (2):</strong> 5m MSS · Turtle Soup → 5 × 2 = 10 combinations</li>
            <li><strong>FVG timeframe × entry (3 × 2):</strong> 5m / 15m / 30m × MSS / Limit CE → 5 × 3 × 2 = 30 combinations</li>
          </ul>
          <p className="m2-mini-note">
            Total <strong>40 combinations across these enumerated dimensions only</strong> — not every possible combination
            of every setting. Everything below (pools, open-cross) and in the risk card is <em>shared context</em>,
            applied identically to all 40 rows.
          </p>

          <h4 className="m2-base-h">Fixed shared configuration (applies to every combination)</h4>
          <div className="m2-base-shared">
            <PoolCheckboxes legend="Asian must stay quiet vs (not take out) — Stophunt" values={opts.quietPools} onChange={(v) => setOpt("quietPools", v)} />
            <label className="m2-check m2-check-wide" title="Our backtest proxy — not an explicit Stophunt quote in the PDF">
              <input type="checkbox" checked={opts.requireOpenCross} onChange={(e) => setOpt("requireOpenCross", e.target.checked)} />
              <span>Require counter-bias cross of Daily Open O during Judas (proxy, default on)</span>
            </label>
            <small className="m2-help">
              Quiet pool defaults to <code>PDH/PDL</code> only — Asian crosses LO 02–05 or NY 07–16 levels ~46–59% of days, making multi-pool quiet too rare. Stophunt always uses Judas extreme ∓ SL buffer for SL.
            </small>
            <PoolCheckboxes legend="Asian must sweep liquidity pool(s) — FVG" values={opts.fvgPools} onChange={(v) => setOpt("fvgPools", v)} />
            <label className="m2-check m2-check-wide" title="PDF lists pool names without saying which side">
              <input type="checkbox" checked={opts.fvgAnyPoolSide} onChange={(e) => setOpt("fvgAnyPoolSide", e.target.checked)} />
              <span>Allow EITHER side pool swept in Asia (off = only counter-bias pool, matching our backtest)</span>
            </label>
            <label className="m2-check m2-check-wide">
              <input type="checkbox" checked={opts.skipPreMidnightFvgTouch} onChange={(e) => setOpt("skipPreMidnightFvgTouch", e.target.checked)} />
              <span>Skip FVGs already wick-tapped pre-midnight (our optional filter — PDF silent)</span>
            </label>
            <small className="m2-help">
              Default off = counter-bias side: for bullish bias Asian swept lows (<code>ARL &lt; PDL</code> etc.), for bearish Asian swept highs (<code>ARH &gt; PDH</code> etc.). PDF lists <code>(PDH/PDL, Previous Session H/L, NY/LO H/L)</code> without specifying side — making it configurable here as shared context.
            </small>
          </div>

          <h4 className="m2-base-h">Adjustable global risk parameters</h4>
          <p className="m2-mini-note">
            Stop-loss anchor &amp; buffer, targets, Judas/exit hours and round-trip cost live in the{' '}
            <strong>“Base Configuration · Adjustable global risk parameters”</strong> card below the branch cards.
            They are shared by all 40 combinations and never enumerated.
          </p>
        </div>
      </details>

      {/* Clock map + bias + pools */}
      <div className="m2-overview-grid">
        <div className="m2-card">
          <h3>NY / UTC / Borama session map · {effectiveDayKey}</h3>
          <div className="m2-table-wrap">
            <table className="m2-table m2-table-compact">
              <thead>
                <tr><th>Window</th><th>New York</th><th>UTC</th><th>Borama (UTC+3)</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td>Asian / Accumulation (prev civil {addDaysDate(effectiveDayKey, -1)})</td>
                  <td>19:00–00:00 NY</td>
                  <td>{fmtUtc(ctx.asianStart)} → {fmtUtc(ctx.midnight)}</td>
                  <td>{formatClockBorama(ctx.asianStart)}–{formatClockBorama(ctx.midnight)} Borama</td>
                </tr>
                <tr>
                  <td>Daily Open <code>midO</code> (00:00 NY midnight)</td>
                  <td>{formatClockNy(ctx.midnight)} NY ({nyWallParts(ctx.midnight).date.slice(5)})</td>
                  <td>{fmtUtc(ctx.midnight)}</td>
                  <td>{formatClockBorama(ctx.midnight)} Borama</td>
                </tr>
                <tr>
                  <td>Manipulation / Judas (counter-bias)</td>
                  <td>00:00–{p2(opts.judasEndHour)}:00 NY</td>
                  <td>{fmtUtc(ctx.midnight)} → {fmtUtc(ctx.judasEnd)}</td>
                  <td>{formatClockBorama(ctx.midnight)}–{formatClockBorama(ctx.judasEnd)}</td>
                </tr>
                <tr>
                  <td>Lunch flat deadline (Ch 11)</td>
                  <td>{p2(opts.exitHour)}:00 NY</td>
                  <td>{fmtUtc(ctx.exitTime)}</td>
                  <td>{formatClockBorama(ctx.exitTime)} Borama</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="m2-kv-strip">
            <div><span><LabelInfoTriggerButton labelKey="m2-ar" label="ARH" context={`Asian high (19:00–00:00 NY): ${money(ctx.asian.high)}`} className="label-tip-plain" /></span><strong>{money(ctx.asian.high)}</strong></div>
            <div><span><LabelInfoTriggerButton labelKey="m2-ar" label="ARL" context={`Asian low (19:00–00:00 NY): ${money(ctx.asian.low)}`} className="label-tip-plain" /></span><strong>{money(ctx.asian.low)}</strong></div>
            <div><span><LabelInfoTriggerButton labelKey="m2-ar" label="AR width" context={`AR width = ${ctx.asian.width != null ? `$${money(ctx.asian.width)}` : "—"} (${ctx.asian.count}/60 Asian bars)`} className="label-tip-plain" /></span><strong>{ctx.asian.width != null ? `$${money(ctx.asian.width)}` : "—"}</strong></div>
            <div><span><LabelInfoTriggerButton labelKey="m2-ar" label="Asian 5m bars" context={`Closed Asian 5m bars counted: ${ctx.asian.count} (needs ≥60)`} className="label-tip-plain" /></span><strong className={ctx.asian.count < M2_MIN_ASIAN_BARS ? "m2-bad" : "m2-ok"}>{ctx.asian.count}/60</strong></div>
            <div><span><LabelInfoTriggerButton labelKey="m2-mido" label="midO (00:00)" context={`00:00 NY open (midO): ${money(ctx.midO)}`} className="label-tip-plain" /></span><strong>{money(ctx.midO)}</strong></div>
          </div>
          <div className="m2-tap-links-row">
            <LabelInfoTriggerButton labelKey="m2-windows" label="Explain session windows" className="m2-tap-link-btn" />
            <LabelInfoTriggerButton labelKey="m2-mido" label="What is midO?" className="m2-tap-link-btn" />
          </div>
          <p className="m2-note-line">
            Asian <code>19:00–00:00 NY</code> is the standard ICT Asian range (3rd-party ICT tutorial convention) — the PDF itself never states Asian clock hours. AR bar requirement ≥{M2_MIN_ASIAN_BARS} is our data-coverage proxy. December (EST, UTC−5): 19:00 NY = 00:00 UTC next calendar day = 03:00 Borama; 00:00 NY = 05:00 UTC = 08:00 Borama; 12:00 NY = 17:00 UTC = 20:00 Borama. In July (EDT, UTC−4): 12:00 NY = 16:00 UTC = 19:00 Borama.
          </p>
        </div>

        <div className="m2-card">
          <h3>Daily Bias &amp; Liquidity Pools</h3>
          <div className="m2-bias-banner">
            <LabelInfoTriggerButton
              labelKey="m2-daily-bias"
              label={ctx.bias.direction ? ctx.bias.direction.toUpperCase() : "NO BIAS — NO TRADE"}
              context={`Bias source: ${opts.biasSource} · ${ctx.bias.detail}`}
              className={`m2-bias-pill label-tip-chip ${ctx.bias.direction ?? "none"}`}
            />
            <p>{ctx.bias.detail}</p>
          </div>
          <div className="m2-subtext">
            <div><strong>D check:</strong> {ctx.bias.dailyText}</div>
            <div><strong>4H check:</strong> {ctx.bias.fourHourText}</div>
          </div>
          <div className="m2-tap-links-row m2-pool-tap-head">
            <LabelInfoTriggerButton labelKey="m2-pools" label="Pools & PDH/PDL" className="m2-tap-link-btn" context="Module 2 uses NY-day pools (00:00–24:00 New York weekday), unlike the UTC PDH/PDL on Pane 02" />
            <LabelInfoTriggerButton labelKey="m2-daily-bias" label="Daily bias formula" className="m2-tap-link-btn" />
          </div>
          <div className="m2-table-wrap">
            <table className="m2-table m2-pool-table">
              <thead>
                <tr><th><LabelInfoTriggerButton labelKey="m2-pools" label="Pool" className="label-tip-plain" /></th><th>High / Low</th><th><LabelInfoTriggerButton labelKey="m2-pools" label="Swept in Asian?" className="label-tip-plain" /></th></tr>
              </thead>
              <tbody>
                {ctx.poolStatus.map((p) => (
                  <tr key={p.group}>
                    <td><strong>{p.label}</strong><br /><small className="m2-dim">{p.meta}</small></td>
                    <td>{money(p.high)} / {money(p.low)}</td>
                    <td>
                      {p.highSweptInAsian ? <span className="m2-tag-warn">H swept</span> : null}
                      {p.lowSweptInAsian ? <span className="m2-tag-warn">L swept</span> : null}
                      {!p.highSweptInAsian && !p.lowSweptInAsian ? <span className="m2-tag-ok">None</span> : null}
                    </td>
                  </tr>
                ))}
                <tr>
                  <td><strong>Prior Mon–Sun week H/L</strong><br /><small className="m2-dim">Proxy for Ch 11 &ldquo;Weekly H/L&rdquo; (prior Mon 00:00 → this Mon 00:00 NY)</small></td>
                  <td>{money(ctx.pools.weekHigh)} / {money(ctx.pools.weekLow)}</td>
                  <td><small className="m2-dim">Reference pool</small></td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Two branch cards */}
      <div className="m2-branches">
        <div className={`m2-card m2-branch-card ${ctx.stophunt.eligible ? "is-eligible" : ""}`}>
          <div className="m2-branch-head">
            <div>
              <LabelInfoTriggerButton labelKey="m2-stophunt" label="Branch 1 · Quiet Asian" context="Stophunt / Turtle Soup branch — meant for when Asian stayed quiet (no pool swept in 19:00–00:00 NY)" className="m2-branch-kicker label-tip-plain" />
              <h3><LabelInfoTriggerButton labelKey="m2-stophunt" label="Stophunt / Turtle Soup" className="label-tip-plain m2-h3-tip" /></h3>
            </div>
            <LabelInfoTriggerButton labelKey="m2-stophunt" label={ctx.stophunt.eligible ? "ELIGIBLE" : "NOT ELIGIBLE"} context={ctx.stophunt.summary} className={`m2-status-pill label-tip-chip ${ctx.stophunt.eligible ? "ok" : "neutral"}`} />
          </div>
          <p className="m2-branch-summary">{ctx.stophunt.summary}</p>
          {!ctx.stophunt.eligible ? (
            <ul className="m2-reasons">
              {ctx.stophunt.reasons.map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          ) : null}

          <details className="m2-fold m2-knobs-fold">
            <summary>Trigger definitions — both evaluated by the engine</summary>
          <div className="m2-mini-controls">
            <div className="m2-tap-links-row m2-knobs-tip-head">
              <LabelInfoTriggerButton labelKey="m2-st-trigger" label="5m MSS vs Turtle Soup" context="Both triggers are evaluated for every bias variant by the Combination Engine — no manual switching needed." className="m2-tap-link-btn" />
              <LabelInfoTriggerButton labelKey="m2-quiet" label="Quiet Asian rule" context={`Quiet pools currently checked (Base Configuration): ${opts.quietPools.length ? opts.quietPools.join(", ") : "NONE (fails)"}`} className="m2-tap-link-btn" />
              <LabelInfoTriggerButton labelKey="m2-judas" label="Judas window & O cross" context={`Judas window 00:00–${p2(opts.judasEndHour)}:00 NY · O-cross required: ${opts.requireOpenCross ? "yes" : "no"}`} className="m2-tap-link-btn" />
            </div>
            <p className="m2-mini-note">
              <strong>MSS (proxy):</strong> closed 5m bar closes beyond the extreme of the prior 3 contiguous closed 5m bars in bias direction.
            </p>
            <p className="m2-mini-note m2-warn-text">
              <strong>Turtle Soup (proxy):</strong> Judas broke Asian H/L and a closed 5m candle closes back inside the Asian range — exact PDF diagram mechanics were image-only (Ch 8 labels Turtle Soup &ldquo;For Confident and Expirienced traders&rdquo; [sic]). Both triggers are evaluated by the Combination Engine; this card shows the reference view ({opts.stTrigger === "mss" ? "MSS" : "Turtle Soup"}).
            </p>
            <small className="m2-help">
              Quiet pools, O-cross rule and SL buffer are shared Base Configuration settings (above) applied to all 40 combinations — currently: {sharedConfigLine}
            </small>
          </div>
          </details>
          <BranchOutcome branch={stBranch} dayTrade={trade} accent="cyan" simAsOf={simAsOf} />
        </div>

        <div className={`m2-card m2-branch-card ${ctx.fvg.eligible ? "is-eligible" : ""}`}>
          <div className="m2-branch-head">
            <div>
              <LabelInfoTriggerButton labelKey="m2-fvg-zone" label="Branch 2 · Asian swept liquidity" context="FVG Displacement Model — meant for when Asian already swept liquidity" className="m2-branch-kicker label-tip-plain" />
              <h3><LabelInfoTriggerButton labelKey="m2-fvg-zone" label="FVG Displacement Model" className="label-tip-plain m2-h3-tip" /></h3>
            </div>
            <LabelInfoTriggerButton labelKey="m2-fvg-zone" label={ctx.fvg.eligible ? "ELIGIBLE" : "NOT ELIGIBLE"} context={ctx.fvg.summary} className={`m2-status-pill label-tip-chip ${ctx.fvg.eligible ? "ok" : "neutral"}`} />
          </div>
          <p className="m2-branch-summary">{ctx.fvg.summary}</p>
          {!ctx.fvg.eligible ? (
            <ul className="m2-reasons">
              {ctx.fvg.reasons.filter(Boolean).map((r, i) => <li key={i}>{r}</li>)}
            </ul>
          ) : null}

          {fvg ? (
            <div className="m2-fvg-info">
              <div className="m2-tap-links-row">
                <LabelInfoTriggerButton labelKey="m2-fvg-zone" label="Selected FVG zone" className="m2-tap-link-btn" />
                {fvg.preMidnightWickTapped ? <LabelInfoTriggerButton labelKey="m2-premidnight" label="Pre-midnight touch flag" context={`Pre-midnight extreme ${money(fvg.preMidnightExtreme)}${fvg.preMidnightPiercedFar ? " (pierced far edge)" : ""}`} className="m2-tap-link-btn is-warn" /> : null}
              </div>
              <div className="m2-kv-strip m2-kv-compact">
                <div><span><LabelInfoTriggerButton labelKey="m2-fvg-zone" label={`Zone (${fvg.timeframe})`} context={`FVG zone lo–hi: ${money(fvg.lo)} – ${money(fvg.hi)} on ${fvg.timeframe}`} className="label-tip-plain" /></span><strong>{money(fvg.lo)} – {money(fvg.hi)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-ce" label="CE (mid)" context={`CE midpoint: ${money(fvg.mid)}`} className="label-tip-plain" /></span><strong>{money(fvg.mid)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-fvg-zone" label="Width" context={`Zone width (hi − lo): $${money(fvg.width)}`} className="label-tip-plain" /></span><strong>${money(fvg.width)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-fvg-zone" label="Confirmed at" context={`3rd candle closed (confirmed time): ${formatClockNy(fvg.confirmTime)} NY`} className="label-tip-plain" /></span><strong>{formatClockNy(fvg.confirmTime)} NY ({fmtUtc(fvg.confirmTime)})</strong></div>
              </div>
              {fvg.preMidnightWickTapped ? (
                <div className="m2-alert m2-alert-warn m2-badge-prewarn">
                  Pre-midnight FVG touch: price wicked into this FVG before 00:00 NY (extreme {money(fvg.preMidnightExtreme)}
                  {fvg.preMidnightPiercedFar ? ` — also pierced far edge ${money(fvg.direction === "bullish" ? fvg.lo : fvg.hi)}` : ""}). PDF has no pre-midnight touch rule — shown here as a warning flag, not a silent pass/fail.
                </div>
              ) : (
                <small className="m2-dim">No pre-midnight wick into this FVG since confirmation.</small>
              )}
            </div>
          ) : null}

          <details className="m2-fold m2-knobs-fold">
            <summary>FVG structure &amp; entry mechanics — all evaluated by the engine</summary>
            <div className="m2-tap-links-row">
              <LabelInfoTriggerButton labelKey="m2-fvg-entry" label="Entry modes: MSS & Limit CE" context="Both entry modes × all three timeframes are evaluated for every bias variant by the Combination Engine." className="m2-tap-link-btn" />
              <LabelInfoTriggerButton labelKey="m2-fvg-pools" label="Sweep pool rules" context={`Sweep pool groups (Base Configuration): ${opts.fvgPools.join(", ") || "none"} · Either side allowed: ${opts.fvgAnyPoolSide ? "yes" : "no (counter-bias only)"}`} className="m2-tap-link-btn" />
              <LabelInfoTriggerButton labelKey="m2-premidnight" label="Pre-midnight filter" context={`Skip wick-tapped FVGs pre-midnight: ${opts.skipPreMidnightFvgTouch ? "ON (filtered out)" : "OFF (warning flag only)"}`} className="m2-tap-link-btn" />
            </div>
          <div className="m2-mini-controls">
            <p className="m2-mini-note">
              Verbatim structure: <code>5m/15m/30m FVG</code> (all three timeframes evaluated by the engine). Bullish: <code>b3.low &gt; b1.high</code> &amp; <code>b2.c &gt; b2.o</code> → zone <code>[b1.h, b3.l]</code>, entry retrace down. Bearish: <code>b3.high &lt; b1.low</code> &amp; <code>b2.c &lt; b2.o</code> → zone <code>[b3.h, b1.l]</code>, entry retrace up. Bias side of O required. This card shows the reference view ({opts.fvgTimeframe} {opts.fvgEntry === "limit-ce" ? "Limit CE" : "MSS"}).
            </p>
            <p className="m2-mini-note">
              <strong>MSS mechanics (proxy):</strong> Judas in 00:00–{p2(opts.judasEndHour)} NY trades into FVG zone{opts.requireOpenCross ? " and crosses O counter-bias (when toggle on)" : ""}, then closed 5m bar prints bullish/bearish MSS → market entry at next contiguous 5m open.
            </p>
            <p className="m2-mini-note">
              <strong>Limit CE mechanics (our backtest proxy):</strong> order is armed at the close of the first closed 5m bar in 00:00–{p2(opts.judasEndHour)} NY whose wick crosses Daily Open <code>midO</code> counter-bias (<code>low &lt; midO</code> for longs, <code>high &gt; midO</code> for shorts). Limit rests at <code>(lo+hi)/2</code> on later bars only, never fills on its arming bar, and cancels unfilled at {p2(opts.judasEndHour)}:00 NY. SL for FVG-edge mode uses FVG far edge (not moving Judas wick).
            </p>
            <small className="m2-help">
              Sweep pools, either-side rule and the pre-midnight filter are shared Base Configuration settings (above) applied to all 40 combinations — currently: {sharedConfigLine}
            </small>
          </div>
          </details>
          <BranchOutcome branch={fvgBranch} dayTrade={trade} accent="pink" simAsOf={simAsOf} />
        </div>
      </div>

      {/* SL + Ch 11 targets & position state */}
      <div className="m2-card m2-risk-card">
        <div className="m2-card-head-row">
          <div>
            <div className="m2-eyebrow">Base Configuration · Adjustable global risk parameters — shared by all 40 combinations</div>
            <h3>Stop Loss (Ch 11 / proxy), Targets &amp; Partial Model</h3>
          </div>
          <span className="m2-tag-neutral">FVG SL clause cut off mid-sentence in PDF</span>
        </div>
        <div className="m2-tap-links-row">
          <LabelInfoTriggerButton labelKey="m2-sl" label="How SL works" context={`FVG SL anchor: ${opts.slAnchor} · Buffer: ${opts.stopBufferAtr}× ATR5`} className="m2-tap-link-btn" />
          <LabelInfoTriggerButton labelKey="m2-targets" label="Targets & XAU pip scale" context={`Target mode: ${opts.targetMode}`} className="m2-tap-link-btn" />
          <LabelInfoTriggerButton labelKey="m2-lunch" label="Lunch flat rule" context={`Flat by ${p2(opts.exitHour)}:00 NY (${formatClockBorama(ctx.exitTime)} Borama)`} className="m2-tap-link-btn" />
          <LabelInfoTriggerButton labelKey="m2-cost" label="Cost assumption" context={`Round-trip cost assumption: $${money(opts.costPerOz)}/oz`} className="m2-tap-link-btn" />
        </div>
        <div className="m2-risk-controls">
          <label className="m2-control-inline">
            <span>FVG SL anchor (Stophunt always Judas extreme)</span>
            <select value={opts.slAnchor} onChange={(e) => setOpt("slAnchor", e.target.value as M2SlAnchor)}>
              <option value="judas-extreme">Judas extreme ∓ buffer (backtest default)</option>
              <option value="fvg-edge">FVG far edge (f.lo bull / f.hi bear) ∓ buffer</option>
            </select>
          </label>
          <label className="m2-control-inline">
            <span>SL buffer = multiple × 5m ATR(14)</span>
            <div className="m2-inline-input">
              <input
                type="number"
                min={0}
                max={5}
                step={0.1}
                value={opts.stopBufferAtr}
                onChange={(e) => setOpt("stopBufferAtr", Number(e.target.value))}
              />
              <small>× ATR5 {lastClosedAtr5 != null ? `(ATR14 ≈ $${money(lastClosedAtr5)})` : "(ATR14 ≈ $3–$5 typical → 0.5× ≈ $1.5–$2.5)"}</small>
            </div>
          </label>
          <label className="m2-control-inline">
            <span>Target mode</span>
            <select value={opts.targetMode} onChange={(e) => setOpt("targetMode", e.target.value as M2TargetMode)}>
              <option value="ch11">Ch 11 ladder — 25% at partial, 75% at main target</option>
              <option value="liquidity">Ch 11 liquidity pool — nearest pool ahead (100% proxy)</option>
              <option value="adr5">5 ADR reference — 70% off at midO ± ADR(5) (approximation)</option>
              <option value="fixed-r">Fixed R multiple (backtest comparison)</option>
            </select>
          </label>
          {opts.targetMode === "fixed-r" ? (
            <label className="m2-control-inline">
              <span>Target R multiple</span>
              <input type="number" min={0.25} max={20} step={0.25} value={opts.targetR} onChange={(e) => setOpt("targetR", Number(e.target.value))} />
            </label>
          ) : null}
        </div>

        {opts.targetMode === "ch11" ? (
          <div className="m2-ch11-box">
            <div className="m2-pip-presets">
              <span className="m2-presets-label">XAU &ldquo;pip&rdquo; is undefined in PDF — pick scale or type $/oz directly:</span>
              <button
                type="button"
                className={`m2-chip ${opts.tp1Usd === 2.5 && opts.tp2Usd === 4.5 ? "active" : ""}`}
                onClick={() => setOpts((p) => ({ ...p, tp1Usd: 2.5, tp2Usd: 4.5 }))}
              >
                1 pip = $0.10 → 25p/45p = +$2.5 / +$4.5 per oz
              </button>
              <button
                type="button"
                className={`m2-chip ${opts.tp1Usd === 25 && opts.tp2Usd === 45 ? "active" : ""}`}
                onClick={() => setOpts((p) => ({ ...p, tp1Usd: 25, tp2Usd: 45 }))}
              >
                1 pip = $1.00 → 25p/45p = +$25 / +$45 per oz
              </button>
              <label className="m2-inline-field">
                25% at +$
                <input type="number" min={0.1} step={0.5} value={opts.tp1Usd} onChange={(e) => setOpt("tp1Usd", Math.max(0.1, Number(e.target.value) || 0.1))} />
                /oz
              </label>
              <label className="m2-inline-field">
                75% at +$
                <input type="number" min={0.1} step={0.5} value={opts.tp2Usd} onChange={(e) => setOpt("tp2Usd", Math.max(opts.tp1Usd, Number(e.target.value) || opts.tp1Usd))} />
                /oz
              </label>
            </div>
            <p className="m2-note-line">
              Ch 11 verbatim targets: &ldquo;20–30 pips close 25% of your position&rdquo; and &ldquo;40–50 pips close your main/final target … most of my position&rdquo; (midpoints 25 &amp; 45 pips used; remaining position modeled as the other 75%). In dollars per oz above: for 1 standard lot (100 oz), a price move of <code>$X/oz</code> = <code>$100X</code> on the position — so <code>+$2.5</code> on 25% of 1 lot = <code>$62.50</code> before costs, and <code>+$25</code> on 25% of 1 lot = <code>$625</code>. Our backtest found <code>$25/$45</code> per oz vs ~$8 SL gives ~21% win rate, whereas <code>$2.5/$4.5</code> partials can show high 70–91% hit rates that still lose after ~$8 stops. Ch 11 liquidity partials list is <code>Asia H/L, PDH, PDL, Weekly H/L</code> (Weekly H/L here = prior Mon–Sun NY week H/L).
            </p>
          </div>
        ) : null}
        {opts.targetMode === "liquidity" ? (
          <p className="m2-note-line">
            Ch 11 lists liquidity partials at <code>Asia H/L, PDH, PDL, Weekly H/L</code> (prior Mon–Sun NY H/L used for Weekly H/L). Simplification here: 100% of the position exits at the nearest selected pool ahead of entry (labeled &ldquo;liquidity target&rdquo;); if no pool is ahead, position exits at SL or lunch. PDF does not specify exact partial sizes per pool.
          </p>
        ) : null}
        {opts.targetMode === "adr5" ? (
          <p className="m2-note-line">
            Ch 11 verbatim: &ldquo;Always take 60-80% off at 5 ADR&rdquo; — falling back to the TradingView indicator <code>5 day ADR ICT Intraday Tracker</code> (orange/red band → purple) if earlier targets have not been hit. The indicator&apos;s purple-band formula is <strong>not</strong> in the PDF, so we never claim it verbatim: here ADR(5) = {ctx.adr5 != null ? `$${money(ctx.adr5)}` : "—"} ({ctx.adr5Detail}), and the reference price is <code>midO ± ADR5</code> for 70% off (60–80% midpoint). Rest stays on SL or {p2(opts.exitHour)}:00 NY flat.
          </p>
        ) : null}
        <p className="m2-note-line">
          Lunch rule verbatim (Ch 11): <em>&ldquo;if your trade target is still not hit by 12 aim to close it&rdquo;</em>. Engine is flat by <code>{p2(opts.exitHour)}:00 NY</code> ({fmtUtc(ctx.exitTime)} = {formatClockBorama(ctx.exitTime)} Borama; 12:00 NY = 17:00 UTC in winter EST, 16:00 UTC in summer EDT = 20:00 / 19:00 Borama), closing remaining fraction at the last closed 5m close before {p2(opts.exitHour)}:00 (default 11:55 bar close at 12:00 NY). Round-trip cost assumption:
          <label className="m2-inline-field m2-cost-inline">
            $<input type="number" min={0} max={10} step={0.05} value={opts.costPerOz} onChange={(e) => setOpt("costPerOz", Math.max(0, Math.min(10, Number(e.target.value) || 0)))} />/oz
          </label>
          (used for today&apos;s card and default backtest cost when you run the backtest section below).
        </p>

        {/* Day's trade card */}
        <div className="m2-day-trade">
          <div className="m2-tap-links-row">
            <LabelInfoTriggerButton labelKey="m2-day-trade" label="Day's trade & max 1/day rule" context={`Day ${effectiveDayKey} · branches: ${opts.models}`} className="m2-tap-link-btn" />
            <LabelInfoTriggerButton labelKey="m2-targets" label="Current exit plan" context={`Exit plan: ${trade ? trade.targetLabel : "Set at entry using Target mode: " + opts.targetMode}`} className="m2-tap-link-btn" />
          </div>
          <div className="m2-day-trade-head">
            <div>
              <span className="m2-branch-kicker">Selected day {effectiveDayKey} · max 1 entered trade / day</span>
              <h4>{analysis.statusLabel}</h4>
            </div>
            <span className="m2-status-pill ok-or-neutral">{ctx.phase.toUpperCase()}</span>
          </div>
          <p className="m2-branch-summary">{analysis.summaryReason}</p>

          {trade ? (
            <div className="m2-trade-body">
              <div className="m2-trade-grid">
                <div><span><LabelInfoTriggerButton labelKey="m2-day-trade" label="Branch / side" context={`Trade branch: ${trade.branchLabel} · direction ${trade.direction}`} className="label-tip-plain" /></span><strong>{trade.branchLabel} · {trade.direction === "bullish" ? "LONG" : "SHORT"}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-entry" label="Entry style" context={trade.entryStyle} className="label-tip-plain" /></span><strong>{trade.entryStyle}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-entry" label="Entry price" context={`Entry price: ${money(trade.entryPrice)}`} className="label-tip-plain" /></span><strong>{money(trade.entryPrice)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-sl" label="Initial SL" context={`Initial SL: ${money(trade.stopPrice)}`} className="label-tip-plain" /></span><strong>{money(trade.stopPrice)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-sl" label="Risk ($/oz)" context={`Initial risk per oz: $${money(trade.riskUsd)}`} className="label-tip-plain" /></span><strong>${money(trade.riskUsd)}</strong></div>
                <div><span>Entry bar (NY)</span><strong>{formatClockNy(trade.entryTime)}–{formatClockNy(trade.entryTime + 300)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-sl" label="5m ATR at signal" context={`5m ATR(14) at signal bar: $${money(trade.atr5)}`} className="label-tip-plain" /></span><strong>${money(trade.atr5)}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="m2-judas" label="Judas extreme" context={`Judas extreme price: ${money(trade.judasExtreme)}`} className="label-tip-plain" /></span><strong>{money(trade.judasExtreme)}</strong></div>
              </div>
              <p className="m2-plan-line"><strong>Exit plan:</strong> {trade.targetLabel}</p>
              {trade.legs.length ? (
                <div className="m2-table-wrap">
                  <table className="m2-table">
                    <thead>
                      <tr><th>5m bar (NY open–close)</th><th>UTC bar open</th><th>Exit price</th><th>Share of pos.</th><th>Label</th></tr>
                    </thead>
                    <tbody>
                      {trade.legs.map((l, i) => (
                        <tr key={i}>
                          <td>{formatClockNy(l.time)}–{formatClockNy(l.time + 300)} NY <small className="m2-dim">(Borama {formatClockBorama(l.time)})</small></td>
                          <td>{fmtUtc(l.time)}</td>
                          <td>{money(l.price)}</td>
                          <td>{Math.round(l.fraction * 100)}%</td>
                          <td>{l.label}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="m2-note-line">In position — no partials, SL or lunch exit triggered on closed 5m bars yet.</p>}
              <div className="m2-trade-metrics">
                <div>
                  <span><LabelInfoTriggerButton labelKey="m2-net-r" label={trade.status === "open" ? "Mark (last closed 5m)" : "Avg exit price"} context={trade.status === "open" ? "Last closed 5m candle price used to mark open position" : "Weighted average of partial exit prices"} className="label-tip-plain" /></span>
                  <strong>{money(trade.status === "open" ? trade.markPrice : trade.exitPrice)}</strong>
                </div>
                <div>
                  <span><LabelInfoTriggerButton labelKey="m2-net-r" label="Status / Remaining" context={trade.status === "open" ? `OPEN (${Math.round(trade.remainingFraction * 100)}% left)` : `CLOSED (${trade.exitReason})`} className="label-tip-plain" /></span>
                  <strong>{trade.status === "open" ? `OPEN (${Math.round(trade.remainingFraction * 100)}% left)` : `CLOSED (${trade.exitReason})`}</strong>
                </div>
                <div>
                  <span><LabelInfoTriggerButton labelKey="m2-net-r" label={trade.status === "open" ? "Open mark net R (incl. booked)" : "Net R (after cost)"} context={`Current Net R: ${tradeNetR(trade).toFixed(2)}R after $${money(trade.costPerOz)}/oz cost`} className="label-tip-plain" /></span>
                  <strong className={tradeNetR(trade) >= 0 ? "m2-ok" : "m2-bad"}>{tradeNetR(trade).toFixed(2)}R</strong>
                </div>
                <div>
                  <span><LabelInfoTriggerButton labelKey="m2-cost" label="Cost model" context={`Cost subtracted once per round trip: $${money(trade.costPerOz)}/oz`} className="label-tip-plain" /></span>
                  <strong>−${money(trade.costPerOz)}/oz once</strong>
                </div>
              </div>
              <small className="m2-dim">Column &ldquo;5m bar&rdquo; shows the bar-open to bar-close window in which SL/TP/lunch was touched on closed candles; SL is always tested before targets within each bar (conservative SL-first).</small>
            </div>
          ) : analysis.workingOrder ? (
            <div className="m2-working-box">
              <p>Resting limit <strong>{money(analysis.workingOrder.limitPrice)}</strong> ({analysis.workingOrder.direction}), planned SL <strong>{money(analysis.workingOrder.stopPrice)}</strong>, active since {formatClockNy(analysis.workingOrder.placedTime)} NY — unfilled order cancels at <strong>{formatClockNy(analysis.workingOrder.cancelTime)} NY</strong> ({fmtUtc(analysis.workingOrder.cancelTime)} / {formatClockBorama(analysis.workingOrder.cancelTime)} Borama).</p>
            </div>
          ) : null}
        </div>

        {/* Timeline */}
        <div className="m2-timeline" aria-label="Module 2 session timeline">
          {timelineSteps.map((s, idx) => (
            <div key={idx} className={`m2-tl-step ${s.state}`}>
              <span className="m2-tl-dot">{idx + 1}</span>
              <strong>{s.title}</strong>
              <small>{s.timeLabel}</small>
              <em>{s.note}</em>
            </div>
          ))}
        </div>

        <div className="m2-chart-wrap">
          {chartWindow.candles.length ? (
            <CandleChart
              title={`XAU/USD 5m spot — NY trading day ${effectiveDayKey} (closed bars + live forming 5m)`}
              liveCandleInterval="5m"
              data={chartWindow.candles}
              markers={chartWindow.markers}
              lines={chartWindow.lines}
              zones={chartWindow.zones}
              verticalLines={chartWindow.verticalLines}
              theme={M2_THEME}
              height={380}
              hidePriceLine={Boolean(trade)}
              lastValueVisible={!trade}
              preserveEdgeSpace
              labelGuide={M2_CHART_LABEL_GUIDE}
            />
          ) : (
            <div className="m2-empty-chart">No closed 5m bars in this trading day window yet.</div>
          )}
          <p className="m2-dim m2-chart-caption">
            Shaded blue = Asian 19:00–00:00 NY box; shaded zone + CE dashed = selected FVG; orange solid = <code>O</code> at 00:00 NY; vertical lines = Asian start, 00:00 NY midnight open, {p2(opts.judasEndHour)}:00 Judas cutoff, {p2(opts.exitHour)}:00 lunch exit (all IANA New York, DST-correct). Markers are placed on the 5m bar where each event occurred on closed bars.
          </p>
        </div>
      </div>

      {/* Backtest */}
      <details className="m2-card m2-bt-card m2-fold m2-bt-fold" open>
        <summary>5m Backtest on loaded history &amp; small-sample study notes</summary>
        <div className="m2-card-head-row">
          <div>
            <h3>Run this exact engine on loaded 5m history</h3>
            <p className="m2-dim">Runs client-side only when you click the button — never on mount, never on tab visibility changes.</p>
          </div>
          <div className="m2-bt-controls">
            <div className="m2-seg">
              <button type="button" className={btCost === 0 ? "active" : ""} onClick={() => setBtCost(0)}>$0 cost</button>
              <button type="button" className={btCost === 0.3 ? "active" : ""} onClick={() => setBtCost(0.3)}>$0.30/oz cost</button>
              <button type="button" className={btCost === 0.5 ? "active" : ""} onClick={() => setBtCost(0.5)}>$0.50/oz</button>
            </div>
            <button type="button" className="m2-btn m2-btn-primary" onClick={runBacktest} disabled={btRunning}>
              {btRunning ? "Running…" : bt ? "Re-run backtest" : "Run backtest"}
            </button>
          </div>
        </div>
        {bt ? (
          <div className="m2-bt-results">
            <div className="m2-bt-stats">
              <div><span><LabelInfoTriggerButton labelKey="m2-backtest" label="Days tested" context={`Window: ${bt.firstDay ?? "—"} to ${bt.lastDay ?? "—"} (${bt.daysTested} NY weekdays)`} className="label-tip-plain" /></span><strong>{bt.daysTested}</strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-day-trade" label="Trades taken" context={`${bt.tradesTaken} trades: FVG ${bt.fvgTrades} / Stophunt ${bt.stTrades}`} className="label-tip-plain" /></span><strong>{bt.tradesTaken} <small>(FVG {bt.fvgTrades} / ST {bt.stTrades})</small></strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-backtest" label="Days no trade" context={`${bt.daysNoTrade} days had no entry`} className="label-tip-plain" /></span><strong>{bt.daysNoTrade}</strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-backtest" label="Win rate (net > 0)" context={`${money(bt.winRate, 1)}% of trades ended with net > 0 after cost`} className="label-tip-plain" /></span><strong>{money(bt.winRate, 1)}%</strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-net-r" label="Mean net R / trade" context={`Average net R per trade: ${bt.avgNetR.toFixed(3)}R`} className="label-tip-plain" /></span><strong className={bt.avgNetR >= 0 ? "m2-ok" : "m2-bad"}>{bt.avgNetR.toFixed(3)}R</strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-net-r" label="Sum net R" context={`Total sum of net R: ${bt.sumNetR.toFixed(2)}R`} className="label-tip-plain" /></span><strong>{bt.sumNetR.toFixed(2)}R</strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-backtest" label="Max drawdown" context={`Max drawdown in R: ${money(bt.maxDrawdownR)}R`} className="label-tip-plain" /></span><strong>{money(bt.maxDrawdownR)}R</strong></div>
              <div><span><LabelInfoTriggerButton labelKey="m2-sl" label="Median SL ($/oz)" context={`Median stop distance: ${bt.medianStopUsd != null ? `$${money(bt.medianStopUsd)}` : "—"} per oz`} className="label-tip-plain" /></span><strong>{bt.medianStopUsd != null ? `$${money(bt.medianStopUsd)}` : "—"}</strong></div>
            </div>
            <p className="m2-note-line">
              Window: {bt.firstDay ?? "—"} → {bt.lastDay ?? "—"} (last complete trading days). TP mode: <code>{bt.tpModeLabel}</code>. {bt.universeNote}
            </p>
            {bt.noTradeReasons.length ? (
              <ul className="m2-reasons m2-bt-reasons">
                {bt.noTradeReasons.map((r, i) => <li key={i}>{r.count} day(s): {r.reason}</li>)}
              </ul>
            ) : null}
          </div>
        ) : (
          <p className="m2-note-line">Click &ldquo;Run backtest&rdquo; to evaluate the current settings over the closed 5m bars above (~up to 5,000 bars ≈ 3–4 trading weeks of XAU).</p>
        )}
        <div className="m2-alert m2-alert-info m2-bt-honesty">
          <strong>Small-sample caveat:</strong> live loaded 5m history from the cTrader database (stored M5 backfill plus synced M1 tail) covers the stored window, which may still be too few sessions for statistical confidence. For context, the earlier 16-month MT5 5m study (<code>N=346</code> Mon–Fri, 2025-01-09 → 2026-05-15) had <strong>0 out of 90</strong> PO3 combos with <code>N≥10</code> showing a 95% confidence interval above zero at <code>$0.30/oz</code> round-trip cost (at <code>$0</code> cost only <code>1/90</code> had CI lower bound &gt; 0). Dec 21 numbers quoted in notes (<code>ARH 3687.86</code>, pre-midnight <code>3670.13</code>) came from Twelve Data <strong>1H</strong> bars, while this panel runs on live <strong>5m spot</strong> bars whose 5m highs/lows can differ slightly.
        </div>
      </details>

      {/* Verbatim vs proxy & honesty notes */}
      <details className="m2-card m2-honesty" open>
        <summary><strong>Honesty notes, PDF source &amp; verbatim vs proxy map (click to collapse/expand)</strong></summary>
        <div className="m2-honesty-body">
          <div className="m2-alert m2-alert-danger">
            <strong>Source &amp; risk warning:</strong> &ldquo;INSIDE THE CIRCLE M2&rdquo; is a community PDF by <code>@silkyXBT</code> (3rd Edition, Scribd doc 600070729) — <strong>NOT official ICT</strong> (Michael J. Huddleston). It links to its author&apos;s &ldquo;1D PO3&rdquo; and &ldquo;MMXM M3 Model&rdquo; and promotes PrimeXBT with affiliate code <code>marketmaker</code> ($7,000 bonus). It advertises <code>1:1000</code> leverage — <strong>never treat 1:1000 as safe on gold</strong>: a 0.1% (~$3.6/oz) move against a full 1:1000 position wipes margin. Ch 8 Stophunt/Turtle Soup mechanics and Ch 10 examples <code>[11]</code>–<code>[14]</code> were JPG-only images we could not obtain, so entry triggers and SL buffers below are explicitly labeled proxies, not diagram transcriptions.
          </div>
          <div className="m2-table-wrap">
            <table className="m2-table m2-verbatim-table">
              <thead>
                <tr><th>Topic</th><th>PDF text (verbatim or near-verbatim)</th><th>What this engine does (proxy status explicit)</th></tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Core Judas window &amp; Daily Open</strong></td>
                  <td>&ldquo;Manipulation/Judas Swing from 00:00 NY to 05:00 NY COUNTER direction of our Daily Bias&rdquo;; &ldquo;Price will always go above/under Daily Open price at least once&rdquo;; marks Daily Open at &ldquo;00:00 NY (utc-4)&rdquo; (Ch 9).</td>
                  <td><code>00:00</code> and cutoff (<code>05:00</code> default, adjustable) use IANA <code>America/New_York</code> — <code>UTC−5</code> in December EST, <code>UTC−4</code> in July EDT (PDF&apos;s <code>utc-4</code> is summer EDT only). <code>midO</code> = open of the 00:00 NY 5m candle. Backtest on N=351 MT5 days: <code>H &gt; midO</code> 100%, <code>L &lt; midO</code> 99.15%, counter-bias cross of <code>midO</code> in 00–05 NY 99.7% (350/351) — <em>but</em> 00–05 held the day&apos;s bias-side high/low only 33% of days and price closed on bias side of open at 17:00 NY only 48.4% of days.</td>
                </tr>
                <tr>
                  <td><strong>Asian hours &amp; PD arrays</strong></td>
                  <td>Ch 1/5 talks Accumulation choppy around Session/Daily opens; Ch 9 says &ldquo;find PD arrays that support our Daily Bias&rdquo;. Does <strong>not</strong> state Asian clock hours.</td>
                  <td>Asian = standard ICT <code>19:00 prev civil day → 00:00 NY</code> (3rd-party ICT Asian range reference), producing <code>ARH/ARL</code>. PD arrays = <code>PDH/PDL</code>, prior session/NY H/L proxies, prior Mon–Sun week H/L.</td>
                </tr>
                <tr>
                  <td><strong>Daily Bias</strong></td>
                  <td>Assumes trader already knows Daily Bias; Ch 9 mentions checking <code>D</code> and <code>4H</code> bias. Gives no mechanical candle rule.</td>
                  <td>Selectable: <code>D</code> = prior Mon–Fri 00:00–24:00 NY daily <code>close vs open</code> (Monday uses Friday — never Sunday session); <code>4H</code> = last closed NY-aligned 4H candle <code>close</code> vs prior closed 4H <code>close</code> (20:00–24:00 NY before midnight); <code>Agree</code> = both must agree else no trade; <code>Manual</code> = user picks Bullish/Bearish. Rationale printed above.</td>
                </tr>
                <tr>
                  <td><strong>Stophunt</strong></td>
                  <td>&ldquo;If the asian range is consolidating so it didn’t take out a Liquidty Pool and after NY midnight we get a Judas Swing/Manipulation into a Liquidity Pool + Reversal&rdquo;.</td>
                  <td>Quiet = <code>ARH ≤ pool High</code> and <code>ARL ≥ pool Low</code> on checked pools (default PDH/PDL only). Judas proxy = Judas in 00:00–{p2(opts.judasEndHour)} NY wicks beyond Asian opposite extreme (<code>low &lt; ARL</code> for longs, <code>high &gt; ARH</code> for shorts) toward bias, plus optional counter-bias cross of <code>midO</code>, followed by 5m MSS or close back inside AR. <code>Previous Session H/L</code> proxied by 02:00–05:00 NY and <code>NY H/L</code> by 07:00–16:00 NY — session hour cutoffs are disclosed proxies.</td>
                </tr>
                <tr>
                  <td><strong>FVG &amp; SL</strong></td>
                  <td>&ldquo;If the Asian Session took out an important Liquiidity Pool and wasn’t consolidating (Not an ideal AR) (PDH/PDL, Previous Session H/L, NY/LO H/L) and had a nice displacement creating a 5m/15m/30m FVG. We anticipate a Judas Swing/Manipulation into that FVG and enter on it placing our sl below/above&rdquo; <em>[sentence cuts off here in extracted text]</em>.</td>
                  <td>Exact FVG inequalities implemented; displacement = middle candle direction + size of 3-candle gap; pool sweep side is configurable (<code>fvgAnyPoolSide</code>). Close-through before midnight cancels the FVG. Pre-midnight wick tap only flagged unless you turn on skip. Because the SL clause cuts off after &ldquo;below/above&rdquo;, SL anchor (Judas extreme vs FVG far edge) and buffer are disclosed choices.</td>
                </tr>
                <tr>
                  <td><strong>Targets, partials, 5 ADR &amp; lunch</strong></td>
                  <td>Partials at liquidity (<code>Asia H/L, PDH, PDL, Weekly H/L</code>); <code>20–30</code> pips close <code>25%</code>; <code>40–50</code> pips main target (&ldquo;most of my position&rdquo;); <code>&ldquo;Always take 60-80% off at 5 ADR&rdquo;</code> via TradingView <code>5 day ADR ICT Intraday Tracker</code> (orange/red → purple); before lunch <em>&ldquo;if your trade target is still not hit by 12 aim to close it&rdquo;</em>.</td>
                  <td>Pip size on XAU is never defined in PDF → explicit presets <code>pip = $0.10</code> (<code>$2.5/$4.5</code> per oz) and <code>pip = $1.00</code> (<code>$25/$45</code> per oz) or custom $/oz; <code>most of my position</code> modeled as remaining 75%. Liquidity target mode collapses partial splits into one exit at nearest pool ahead (labeled). <code>5 ADR</code> is an honest approximation (<code>midO ± mean(H−L of prior 5 Mon–Fri NY days)</code>), NOT the TradingView purple band formula. Lunch flat at <code>exitHour</code> (12:00 default) NY enforced on closed 5m bars. Exits evaluated SL-first per bar, original SL kept after partial (PDF doesn&apos;t specify moving SL to breakeven, so we keep original).</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="m2-dim m2-foot-truth">
            Backtest honesty summary (MT5 5m, N=346 Mon–Fri 2025-01-09 → 2026-05-15, costs $0 / $0.30 / $0.50 per oz round-trip, R = weighted net $/oz ÷ initial SL $/oz): <strong>0/90</strong> PO3 combinations with <code>N≥10</code> had 95% CI &gt; 0 at <code>$0.30</code>/oz cost. Best FVG-MSS variant (15m, D/4H agree) averaged <code>+0.100R</code> at 1.5R but CI <code>[−0.31, +0.51]</code> crosses zero. FVG Limit CE 5m on D bias had tiny median SL ~$2.11–$2.25 so costs dominated gross edge. Use this panel as a structured study/map tool, not as a proven positive-expectancy signal service.
          </p>
        </div>
      </details>
      </>
      ) : null}
    </section>
  )
}

function nowWallDay(nowSec: number): string {
  return nyWallParts(nowSec).date
}

function phaseLabel(phase: string): string {
  switch (phase) {
    case "pre-asian": return "Before Asian accumulation"
    case "asian": return "Accumulation (Asian 19–00 NY)"
    case "judas": return "Manipulation / Judas (00–05 NY)"
    case "distribution": return "Distribution / bias delivery"
    case "after-lunch": return "After lunch exit window"
    default: return phase
  }
}

function buildTimeline(
  ctx: ReturnType<typeof analyzeModule2Day>["context"],
  statusLabel: string,
  hasTrade: boolean,
  hasWorking: boolean,
): Array<{ title: string; timeLabel: string; note: string; state: "done" | "active" | "pending" | "skipped" }> {
  const t = ctx.asOf
  const exitLabel = formatClockNy(ctx.exitTime) + " NY"
  const jEndLabel = formatClockNy(ctx.judasEnd) + " NY"
  const step1State: "done" | "active" | "pending" = t >= ctx.midnight ? "done" : t >= ctx.asianStart ? "active" : "pending"
  const anySetup = ctx.stophunt.eligible || ctx.fvg.eligible
  const step2State: "done" | "active" | "pending" | "skipped" = t < ctx.midnight ? "pending" : anySetup ? "done" : t < ctx.judasEnd ? "active" : "skipped"
  const step3State: "done" | "active" | "pending" = hasTrade || t >= ctx.judasEnd ? "done" : t >= ctx.midnight ? "active" : "pending"
  const step4State: "done" | "active" | "pending" = hasTrade ? "done" : hasWorking || t >= ctx.midnight ? "active" : "pending"
  const step5State: "done" | "active" | "pending" = t >= ctx.exitTime ? "done" : hasTrade ? "active" : "pending"
  return [
    {
      title: "Accumulation",
      timeLabel: `19:00–00:00 NY (Borama ${formatClockBorama(ctx.asianStart)}–${formatClockBorama(ctx.midnight)})`,
      note: ctx.asian.high != null ? `AR ${money(ctx.asian.low)}–${money(ctx.asian.high)}` : "Waiting for 19:00 NY",
      state: step1State,
    },
    {
      title: "Setup check",
      timeLabel: "At 00:00 NY close",
      note: `ST ${ctx.stophunt.eligible ? "ok" : "no"} · FVG ${ctx.fvg.eligible ? "ok" : "no"}`,
      state: step2State,
    },
    {
      title: "Judas (M)",
      timeLabel: `00:00–${jEndLabel}`,
      note: hasTrade ? "Judas complete" : t >= ctx.judasEnd ? `Window ended · ${statusLabel}` : "Watching counter-bias sweep",
      state: step3State,
    },
    {
      title: "Distribution (D)",
      timeLabel: "Entry after trigger",
      note: hasTrade ? "Position taken" : hasWorking ? "Limit resting" : statusLabel,
      state: step4State,
    },
    {
      title: "Targets / Lunch flat",
      timeLabel: `Targets · flat by ${exitLabel} NY`,
      note: `${exitLabel} NY = ${fmtUtc(ctx.exitTime).replace(" UTC", "")} UTC = ${formatClockBorama(ctx.exitTime)} Borama`,
      state: step5State,
    },
  ]
}

function BranchOutcome({
  branch,
  dayTrade,
  accent,
  simAsOf,
}: {
  branch: M2BranchResult | undefined
  dayTrade: ReturnType<typeof analyzeModule2Day>["trade"]
  accent: "cyan" | "pink"
  simAsOf: number
}) {
  if (!branch || !branch.enabled) return null
  const bt = branch.trade
  const isDayTrade = bt != null && dayTrade != null && bt.entryTime === dayTrade.entryTime && bt.branch === dayTrade.branch
  return (
    <div className={`m2-branch-outcome ${accent}`}>
      <div className="m2-outcome-head">
        <strong>Simulation on closed 5m up to {formatClockNy(simAsOf)} NY</strong>
        <span className="m2-tag-neutral">{branch.statusLabel}</span>
      </div>
      <p>{branch.detail}</p>
      {bt ? (
        <div className="m2-branch-mini-trade">
          <span>
            {isDayTrade ? "→ Counts as the day's trade" : "→ Branch-only signal (not counted as extra trade when another branch took today's slot; max 1/day)"}
          </span>
          <strong>
            Entry {money(bt.entryPrice)} · SL {money(bt.stopPrice)} ({money(bt.riskUsd)} risk) · {bt.status === "open" ? `Open mark ${money(bt.markPrice)}` : `Closed (${bt.exitReason})`} · {tradeNetR(bt).toFixed(2)}R net
          </strong>
        </div>
      ) : null}
      {branch.workingOrder ? (
        <small className="m2-dim">Limit resting at {money(branch.workingOrder.limitPrice)}, SL {money(branch.workingOrder.stopPrice)}, cancels {formatClockNy(branch.workingOrder.cancelTime)} NY.</small>
      ) : null}
      <small className="m2-dim">Branch setup eligible: {branch.setupEligible ? "yes" : "no"} (reasons listed above when not eligible). Signal timestamps are 5m bar-open times; evaluated up to the selected closed-bar cutoff.</small>
    </div>
  )
}
