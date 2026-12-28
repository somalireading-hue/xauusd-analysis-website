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
  diagnoseModule2History,
  DEFAULT_MODULE2_OPTIONS,
  defaultModule2DayKey,
  formatClockBorama,
  formatClockNy,
  formatDateTimeNy,
  listModule2Days,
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
  type M2HistoryDiagnostic,
  type Module2Options,
  type ResolvedModule2Options,
} from "@/lib/module2"
import {
  countFvgCombinations,
  countFvgLimitCeCombinations,
  countFvgMssCombinations,
  countStophuntCombinations,
  createModule2CombinationSession,
  decodeModule2Combination,
  resolvedOptionsForConfig,
  M2_COMBO_DELAYED_AFTER_MS,
  M2_COMBO_STALE_AFTER_MS,
  totalModule2Combinations,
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

function fmtN(n: number): string {
  return n.toLocaleString("en-US")
}

/** Compact tile figure: full number below the label when abbreviated (e.g. millions). */
function fmtTileN(n: number): string {
  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : fmtN(n)
}

function money(n: number | null | undefined, digits = 2): string {
  if (n == null || !Number.isFinite(n)) return "—"
  return n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

const WD_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

const COMBO_PAGE_SIZE = 25

const M2_DIAG_FAMILY_LABEL: Record<string, string> = {
  stophunt: "Stophunt",
  "fvg-mss": "FVG-MSS",
  "fvg-limitce": "FVG-Limit CE",
}

const M2_DIAG_CAT_LABEL: Record<string, string> = {
  data: "Data problem",
  setup: "No setup",
  entry: "Entry blocked",
  config: "Config",
  signal: "Signal",
}

/** "Why no signal?" — first blocking rule per testable day × family for one configuration. */
function ComboDiag({ hist }: { hist: M2HistoryDiagnostic }) {
  const t = hist.totals
  const fmtPrice = (v: number | null) => (v != null && Number.isFinite(v) ? money(v) : "—")
  const fmtTime = (v: number | null) => (v != null ? `${formatDateTimeNy(v)} NY` : "—")
  type Row = { dayKey: string; fam: string; cat: string; result: string; rule: React.ReactNode; price: string; time: string }
  const rows: Row[] = []
  for (const day of hist.days) {
    if (!day.testable) {
      const g = day.dayGate!
      rows.push({ dayKey: day.dayKey, fam: "All", cat: "data", result: "Day not testable", rule: <><strong>{g.label}</strong> — {g.detail}</>, price: fmtPrice(g.price), time: fmtTime(g.time) })
      continue
    }
    for (const f of day.families) {
      const fam = M2_DIAG_FAMILY_LABEL[f.family] ?? f.family
      if (f.outcome === "signal" && f.trade) {
        const tr = f.trade
        rows.push({
          dayKey: day.dayKey, fam, cat: "signal", result: "Signal",
          rule: <>{tr.direction} entered @ {money(tr.entryPrice)} ({formatDateTimeNy(tr.entryTime)} NY){tr.status === "closed" ? ` → ${tr.exitReason ?? "closed"} @ ${tr.exitPrice != null ? money(tr.exitPrice) : "—"}` : " — still open at cutoff"}</>,
          price: fmtPrice(tr.entryPrice), time: fmtTime(tr.entryTime),
        })
      } else {
        const g = f.gate!
        rows.push({ dayKey: day.dayKey, fam, cat: g.category, result: "Blocked", rule: <><strong>{g.label}</strong> — {g.detail}</>, price: fmtPrice(g.price), time: fmtTime(g.time) })
      }
    }
  }
  return (
    <div className="m2-diag-body">
      <p className="m2-note-line">
        {t.testableDays} testable NY day(s) · {t.dataBlockedDays} data-blocked day(s) · {t.weekdaysInRange} weekdays in the loaded bars.
        Shared settings (bias, buffers, targets, hours) come from this configuration; each family keeps this
        configuration&apos;s branch settings where it has them, otherwise workbook defaults. In-sample over the loaded history only.
      </p>
      <div className="m2-table-wrap">
        <table className="m2-table m2-table-compact">
          <thead><tr><th>Family</th><th>Signal days</th><th>Blocked days</th><th>First blocking rules (count)</th></tr></thead>
          <tbody>
            {(Object.keys(t.perFamily) as Array<keyof typeof t.perFamily>).map((fam) => {
              const pf = t.perFamily[fam]
              return (
                <tr key={fam}>
                  <td>{M2_DIAG_FAMILY_LABEL[fam] ?? fam}</td>
                  <td>{pf.signalDays}</td>
                  <td>{pf.blockedDays}</td>
                  <td>{pf.reasons.length ? pf.reasons.map((r) => `${r.label} ×${r.count} (${M2_DIAG_CAT_LABEL[r.category] ?? r.category})`).join(" · ") : "—"}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="m2-note-line">
        <span className="m2-diag-cat m2-diag-cat-data">Data problem</span> loaded bars are missing/insufficient ·{" "}
        <span className="m2-diag-cat m2-diag-cat-setup">No setup</span> market never formed it ·{" "}
        <span className="m2-diag-cat m2-diag-cat-entry">Entry blocked</span> setup formed but entry failed/unfilled ·{" "}
        <span className="m2-diag-cat m2-diag-cat-signal">Signal</span> trade entered.
      </p>
      <div className="m2-table-wrap m2-diag-scroll">
        <table className="m2-table m2-table-compact">
          <thead><tr><th>Date (NY)</th><th>Family</th><th>Result</th><th>First blocking rule / signal</th><th>Price</th><th>NY time</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>
                <td>{r.dayKey}</td>
                <td>{r.fam}</td>
                <td><span className={`m2-diag-cat m2-diag-cat-${r.cat}`}>{M2_DIAG_CAT_LABEL[r.cat] ?? r.cat}</span> {r.result}</td>
                <td>{r.rule}</td>
                <td>{r.price}</td>
                <td>{r.time}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export default function Module2Panel({
  initialBars,
  initialAsOf,
  initialFetchedAt,
  initialDataQuality,
  initialError,
  initialDayKey,
  initialProvider = null,
  defaultExpanded = false,
}: Module2PanelProps) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  // Reference configuration for chart/context readouts ONLY (workbook defaults).
  // The Combination Engine enumerates every evaluative setting itself — nothing
  // here is applied to engine rows, and there are no manual setting controls.
  const opts = DEFAULT_MODULE2_OPTIONS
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
  const [comboSort, setComboSort] = useState<"index" | "status" | "branch">("status")
  const [comboPage, setComboPage] = useState(0)
  const [comboRows, setComboRows] = useState<M2CombinationResult[]>([])
  const [comboScanned, setComboScanned] = useState(0)
  const [comboMatchedCount, setComboMatchedCount] = useState(0)
  const [comboScanning, setComboScanning] = useState(false)
  const [engineCost, setEngineCost] = useState<number>(DEFAULT_MODULE2_OPTIONS.costPerOz)
  const [engineCostDraft, setEngineCostDraft] = useState<string | null>(null)
  const scanTokenRef = useRef(0)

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

  const trade = analysis.trade
  const fvg = ctx.selectedFvg

  const [btCost, setBtCost] = useState<number>(0.3)
  const [bt, setBt] = useState<ReturnType<typeof backtestModule2> | null>(null)
  const [btRunning, setBtRunning] = useState(false)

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
      { time: ctx.midnight, color: "#f59e0b", title: "00:00 NY Midnight (midO)", dashed: true, labelPriority: 20 },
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
      lines.push({ price: ctx.midO, color: "#f59e0b", title: "midO (00:00 NY)", lineStyle: LineStyle.Solid, axisLabelVisible: false })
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

  /* ---- Full Combination Engine: every valid configuration, lazily evaluated ---- */
  const comboAsOf = Math.floor(simAsOf / 300) * 300
  const isTodayNy = effectiveDayKey === nyWallParts(nowSec).date
  const comboSession = useMemo(
    () =>
      createModule2CombinationSession(bars, effectiveDayKey, { costPerOz: engineCost }, comboAsOf, {
        nowMs: isTodayNy ? nowSec * 1000 : undefined,
      }),
    // nowSec intentionally excluded: freshness re-checks when bars/day/cost or the 5m evaluation clock changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bars, effectiveDayKey, engineCost, comboAsOf, isTodayNy],
  )
  // Debounced search text (config-text scan; 250ms avoids scan storms while typing).
  const [comboQueryApplied, setComboQueryApplied] = useState("")
  useEffect(() => {
    const id = setTimeout(() => setComboQueryApplied(comboQuery.trim().toLowerCase()), 250)
    return () => clearTimeout(id)
  }, [comboQuery])
  const comboBrowseMode = comboFilter === "all" && comboQueryApplied === ""
  // Browse mode: current page evaluated synchronously (25 rows ≈ tens of ms).
  const comboBrowseRows = useMemo<M2CombinationResult[]>(
    () =>
      comboBrowseMode
        ? comboSession.getRange(comboPage * COMBO_PAGE_SIZE, comboPage * COMBO_PAGE_SIZE + COMBO_PAGE_SIZE)
        : [],
    [comboBrowseMode, comboSession, comboPage],
  )
  // Scan mode (status filter and/or search): chunked sequential scan collecting
  // matches until the current page is filled or the whole space is exhausted.
  // Evaluated rows are cached in the session, so re-scans after paging/config
  // changes are decode-only for already-evaluated rows. Cancellable.
  useEffect(() => {
    if (comboBrowseMode) return
    const token = ++scanTokenRef.current
    setComboScanning(true)
    const q = comboQueryApplied
    const need = (comboPage + 1) * COMBO_PAGE_SIZE
    const collected: number[] = []
    let i = 0
    const step = () => {
      if (scanTokenRef.current !== token) return
      const t0 = performance.now()
      while (i < comboSession.totalValid && collected.length < need && performance.now() - t0 < 20) {
        const idx = i
        i++
        if (q) {
          const def = decodeModule2Combination(idx)
          if (!def.configSearchText.includes(q)) continue
        }
        const r = comboSession.get(idx)
        const ok =
          comboFilter === "all"
            ? true
            : comboFilter === "BUY"
              ? r.signal === "BUY"
              : comboFilter === "SELL"
                ? r.signal === "SELL"
                : comboFilter === "waiting"
                  ? r.status === "waiting"
                  : comboFilter === "unavailable"
                    ? r.status === "unavailable"
                    : r.status === "no-signal"
        if (ok) collected.push(idx)
      }
      setComboScanned(i)
      setComboMatchedCount(collected.length)
      setComboRows(
        collected
          .slice(comboPage * COMBO_PAGE_SIZE, comboPage * COMBO_PAGE_SIZE + COMBO_PAGE_SIZE)
          .map((idx) => comboSession.get(idx)),
      )
      if (i < comboSession.totalValid && collected.length < need) {
        setTimeout(step, 0)
      } else {
        setComboScanning(false)
      }
    }
    step()
    return () => {
      scanTokenRef.current++
    }
  }, [comboBrowseMode, comboSession, comboFilter, comboQueryApplied, comboPage])
  const comboVisibleRows = useMemo(() => {
    const rows = [...(comboBrowseMode ? comboBrowseRows : comboRows)]
    const statusRank = (r: M2CombinationResult) =>
      r.status === "active" ? 0 : r.status === "waiting" ? 1 : r.status === "unavailable" ? 2 : 3
    if (comboSort === "status") rows.sort((a, b) => statusRank(a) - statusRank(b) || a.index - b.index)
    else if (comboSort === "branch") rows.sort((a, b) => (a.branch === "stophunt" ? 0 : 1) - (b.branch === "stophunt" ? 0 : 1) || a.index - b.index)
    else rows.sort((a, b) => a.index - b.index)
    return rows
  }, [comboBrowseMode, comboBrowseRows, comboRows, comboSort])
  // ONE counter snapshot for every surface (tiles, chips, helper text, scan
  // progress, footer) — read after browse rows so same-render evaluations are
  // included. Covers EVALUATED rows only, never extrapolated:
  // buy+sell+waiting+noSignal+unavailable === evaluated, always.
  const comboStats = comboSession.stats()
  const comboMatchedTotal = comboBrowseMode ? comboSession.totalValid : comboMatchedCount
  // Historical trade counts: computed on the session (cached per config) by an
  // explicit button + chunked async effect, never during render. Only rows
  // the user actually looks at (the visible page) get computed; counts are
  // honest ("withheld while computing" — never shown before computed).
  const [comboTcOn, setComboTcOn] = useState(false)
  // "Why no signal?" diagnostic: per-configuration, computed on demand and
  // cached against the currently loaded bars (key = bar count + last bar).
  const [diagCache, setDiagCache] = useState<Record<number, { key: string; hist: M2HistoryDiagnostic }>>({})
  const [diagOpenIdx, setDiagOpenIdx] = useState<number | null>(null)
  const [diagRunningIdx, setDiagRunningIdx] = useState<number | null>(null)
  const diagBarsKey = `${bars.length}:${bars.length ? bars[bars.length - 1].time : 0}`
  const diagHistFor = (index: number): M2HistoryDiagnostic | null => {
    const c = diagCache[index]
    return c && c.key === diagBarsKey ? c.hist : null
  }
  const runComboDiag = (r: M2CombinationResult) => {
    if (diagOpenIdx === r.index) { setDiagOpenIdx(null); return }
    setDiagOpenIdx(r.index)
    if (diagHistFor(r.index)) return
    setDiagRunningIdx(r.index)
    const key = diagBarsKey
    setTimeout(() => {
      try {
        const hist = diagnoseModule2History(bars, resolvedOptionsForConfig(r.config, r.costPerOz))
        setDiagCache((prev) => ({ ...prev, [r.index]: { key, hist } }))
      } finally {
        setDiagRunningIdx(null)
      }
    }, 20)
  }
  const [comboTcTick, setComboTcTick] = useState(0)
  const comboTcNonceRef = useRef(0)
  const comboTcMissing = comboVisibleRows.map((r) => r.index).filter((i) => comboSession.tradeCountCached(i) === null)
  const comboTcPending = comboTcOn && comboTcMissing.length > 0
  useEffect(() => {
    if (!comboTcOn) return
    const token = ++comboTcNonceRef.current
    const step = () => {
      if (comboTcNonceRef.current !== token) return
      const t0 = performance.now()
      let computed = 0
      for (const idx of comboTcMissing) {
        if (performance.now() - t0 >= 20) break
        comboSession.tradeCount(idx)
        computed++
      }
      setComboTcTick((t) => t + 1)
      if (computed < comboTcMissing.length) setTimeout(step, 0)
    }
    step()
    return () => {
      comboTcNonceRef.current++
    }
    // comboTcMissing is derived from the visible page; re-run when it changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [comboTcOn, comboSession, comboVisibleRows, comboTcTick])
  void comboTcTick
  const comboPageCount = Math.max(
    1,
    Math.ceil((comboBrowseMode ? comboSession.totalValid : Math.max(comboMatchedCount, comboVisibleRows.length)) / COMBO_PAGE_SIZE),
  )
  const cancelComboScan = () => {
    scanTokenRef.current++
    setComboScanning(false)
  }
  // Trade-count toggle resets whenever the session changes (new bars/day/cost).
  useEffect(() => {
    setComboTcOn(false)
  }, [comboSession])
  const commitEngineCost = () => {
    if (engineCostDraft !== null) {
      const v = Number(engineCostDraft)
      if (Number.isFinite(v)) setEngineCost(Math.max(0, Math.min(10, v)))
    }
    setEngineCostDraft(null)
  }
  const comboPoolTxt = (ps: M2PoolGroup[] | null) =>
    ps == null
      ? "— (n/a)"
      : ps.length
        ? ps.map((k) => (k === "pdhl" ? "PDH/PDL" : k === "lo" ? "Prev London H/L" : "Prev NY H/L")).join(", ")
        : "none (rule off)"
  const comboConfigRows = (r: M2CombinationResult): Array<[string, string]> => {
    const c = r.config
    const targetTxt =
      c.targetMode === "ch11"
        ? `Ch11 partials $${c.tp1Usd}/oz then $${c.tp2Usd}/oz`
        : c.targetMode === "fixed-r"
          ? `Fixed ${c.targetR}R`
          : c.targetMode === "liquidity"
            ? "Nearest liquidity pool ahead"
            : "5 ADR band"
    const yn = (v: boolean | null, yes: string, no: string) => (v == null ? "— (n/a)" : v ? yes : no)
    return [
      ["Daily bias", `${r.biasLabel} (${c.biasSource}${c.manualBias ? ` ${c.manualBias}` : ""})`],
      ["Branch", `${r.branchLabel} (${c.branch === "stophunt" ? "Branch 1 · Quiet Asian" : "Branch 2 · Asian swept liquidity"})`],
      ["Trigger / entry", c.branch === "stophunt" ? (c.stTrigger === "turtle-soup" ? "Turtle Soup (close back inside Asian range)" : "5m MSS") : `${c.fvgTimeframe} FVG · ${c.fvgEntry === "limit-ce" ? "Limit CE" : "MSS"}`],
      ["Require O-cross (counter-bias cross of Daily Open)", c.fvgEntry === "limit-ce" ? "— (n/a: Limit CE arms on the first counter-bias cross)" : yn(c.requireOpenCross, "Required", "Off")],
      ["Quiet pools — Asian must NOT take out (Stophunt)", comboPoolTxt(c.quietPools)],
      ["Sweep pools — Asian must sweep (FVG)", comboPoolTxt(c.fvgPools)],
      ["Either-side sweep allowed (FVG)", yn(c.fvgAnyPoolSide, "Yes — either side", "No — counter-bias side only")],
      ["Skip FVGs wick-tapped pre-midnight (FVG)", yn(c.skipPreMidnightFvgTouch, "On (skip)", "Off (keep)")],
      ["SL anchor", c.branch === "stophunt" ? "Judas extreme (always for Stophunt)" : c.slAnchor === "fvg-edge" ? "FVG far edge" : "Judas extreme"],
      ["SL buffer", `${c.stopBufferAtr} × ATR(5m)`],
      ["Targets", targetTxt],
      ["Judas window", `00:00–${p2(c.judasEndHour)}:00 NY`],
      ["Flat time", `${p2(c.exitHour)}:00 NY`],
    ]
  }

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
          5m feed note: {feedError} {bars.length > 0 ? "Showing the last loaded candles below (may be stale)." : "No 5m bars available — the Combination Engine below shows unavailable rows with reasons."}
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
        ) : comboSession.stale ? (
          <span className="m2-conn-note">Combination engine: STALE FEED — all signals suppressed until fresh bars arrive.</span>
        ) : comboSession.delayed ? (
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

      {/* Full Combination Engine — every valid configuration of every evaluative
          setting, lazily evaluated. No shared base configuration, no manual
          branch controls: each card shows its complete configuration. */}
      <div className="m2-card m2-combo-card" id="m2-combinations">
        <div className="m2-card-head-row">
          <div>
            <h3>Combination Signal Engine · {effectiveDayKey} · {comboSession.totalValid.toLocaleString("en-US")} valid combinations</h3>
            <p className="m2-dim">
              <strong>{totalModule2Combinations().toLocaleString("en-US")} curated combinations</strong> — behavior-distinct
              settings only (chosen by trading logic, never backtest ranking): 3 bias variants × SL buffers{" "}
              {"{0, 0.5}×ATR"} × targets (Ch11 $25/$45, liquidity, fixed 2R) × hour windows (05→12, 05→16, 10→12,
              10→16) × Stophunt (MSS/Turtle Soup × open-cross × quiet pools) + FVG-MSS (5m/15m/30m × SL anchor ×
              open-cross) + FVG-Limit CE (5m/15m/30m × SL anchor). Dependency-aware: FVG Limit CE never reads the
              open-cross rule so that dimension is not duplicated there, Stophunt always anchors SL at the Judas
              extreme, and FVG sweeps use PDH/PDL counter-bias side only. <strong>There is no shared base
              configuration</strong> — every card lists its complete settings. Cost ($/oz) changes only net-R
              labelling, so it remains one global assumption (below), never a dimension. Rows evaluate lazily from the
              verified closed-bar feed as you page, filter or scan; tile counts cover evaluated rows only and are
              never extrapolated. Green/red only for a genuinely open trade; amber = waiting or unavailable; grey =
              no signal. Each card also shows its <strong>historical trade count</strong> over the loaded 5m history
              (withheld while computing; flagged when under 30 trades). <strong>No out-of-sample test exists
              for these configurations</strong> — historical trade counts are in-sample over the loaded history
              only, never evidence of future performance.
            </p>
          </div>
          <div className="m2-control">
            <label htmlFor="m2-day-select">Trading day (Mon–Fri NY date)</label>
            <select
              id="m2-day-select"
              value={effectiveDayKey}
              onChange={(e) => {
                setDayKey(e.target.value)
                setComboPage(0)
              }}
            >
              {dayChoices.map((d) => (
                <option key={d.dayKey} value={d.dayKey}>{d.label}</option>
              ))}
              {!dayChoices.some((d) => d.dayKey === effectiveDayKey) ? <option value={effectiveDayKey}>{effectiveDayKey}</option> : null}
            </select>
          </div>
        </div>

        <div className="m2-combo-tiles" aria-label="Combination signal summary">
          <div className="m2-tile m2-tile-total">
            <strong>{fmtTileN(comboSession.totalValid)}</strong>
            <span>VALID COMBINATIONS</span>
            <small className="m2-tile-full">{fmtN(comboSession.totalValid)}</small>
            <small className="m2-tile-full">Stophunt {countStophuntCombinations().toLocaleString("en-US")} · FVG-MSS{" "}
              {countFvgMssCombinations().toLocaleString("en-US")} · Limit CE{" "}
              {countFvgLimitCeCombinations().toLocaleString("en-US")}</small>
          </div>
          <div className="m2-tile m2-tile-evaluated">
            <strong>{fmtTileN(comboStats.evaluated)}</strong>
            <span>EVALUATED (THIS SESSION)</span>
            {comboStats.evaluated >= 1_000_000 ? <small className="m2-tile-full">{fmtN(comboStats.evaluated)}</small> : null}
          </div>
          <div className="m2-tile m2-tile-buy">
            <strong>{fmtN(comboStats.buy)}</strong>
            <span>BUY{comboSession.delayed && !comboSession.stale ? " · delayed data" : ""}</span>
          </div>
          <div className="m2-tile m2-tile-sell">
            <strong>{fmtN(comboStats.sell)}</strong>
            <span>SELL{comboSession.delayed && !comboSession.stale ? " · delayed data" : ""}</span>
          </div>
          <div className="m2-tile m2-tile-wait">
            <strong>{fmtN(comboStats.waiting)}</strong>
            <span>WAITING</span>
          </div>
          <div className="m2-tile m2-tile-none">
            <strong>{fmtN(comboStats.noSignal)}</strong>
            <span>NO SIGNAL</span>
          </div>
          <div className="m2-tile m2-tile-unavail">
            <strong>{fmtN(comboStats.unavailable)}</strong>
            <span>UNAVAILABLE</span>
          </div>
        </div>
        <p className="m2-dim m2-combo-counts-note">
          BUY / SELL / WAITING / NO SIGNAL / UNAVAILABLE counts cover the {fmtN(comboStats.evaluated)} evaluated
          rows only — use a filter below to scan the full space (chunked, with progress and cancel) for matches.
        </p>

        <div className="m2-combo-controls">
          <div className="m2-seg" role="group" aria-label="Filter combinations">
            <button type="button" className={comboFilter === "all" ? "active" : ""} onClick={() => { setComboFilter("all"); setComboPage(0) }}>All</button>
            <button type="button" className={comboFilter === "BUY" ? "active" : ""} onClick={() => { setComboFilter("BUY"); setComboPage(0) }}>BUY ({fmtN(comboStats.buy)})</button>
            <button type="button" className={comboFilter === "SELL" ? "active" : ""} onClick={() => { setComboFilter("SELL"); setComboPage(0) }}>SELL ({fmtN(comboStats.sell)})</button>
            <button type="button" className={comboFilter === "waiting" ? "active" : ""} onClick={() => { setComboFilter("waiting"); setComboPage(0) }}>Waiting ({fmtN(comboStats.waiting)})</button>
            <button type="button" className={comboFilter === "no-signal" ? "active" : ""} onClick={() => { setComboFilter("no-signal"); setComboPage(0) }}>No-signal ({fmtN(comboStats.noSignal)})</button>
            <button type="button" className={comboFilter === "unavailable" ? "active" : ""} onClick={() => { setComboFilter("unavailable"); setComboPage(0) }}>Unavailable ({fmtN(comboStats.unavailable)})</button>
          </div>
          <input
            type="search"
            className="m2-combo-search"
            placeholder="Search complete configuration (e.g. turtle soup, 30m limit, fixed 2r, judas-10)…"
            value={comboQuery}
            onChange={(e) => { setComboQuery(e.target.value); setComboPage(0) }}
            aria-label="Search combinations by complete configuration"
          />
          <select
            className="m2-combo-sort"
            value={comboSort}
            onChange={(e) => setComboSort(e.target.value as "index" | "status" | "branch")}
            aria-label="Sort this page of combinations"
          >
            <option value="status">Sort page: status first</option>
            <option value="index">Sort page: engine order</option>
            <option value="branch">Sort page: branch</option>
          </select>
          <label className="m2-control-inline m2-combo-cost">
            <span>Cost $/oz (all rows, labelling only)</span>
            <input
              type="number"
              min={0}
              max={10}
              step={0.05}
              value={engineCostDraft ?? String(engineCost)}
              onChange={(e) => setEngineCostDraft(e.target.value)}
              onBlur={commitEngineCost}
              onKeyDown={(e) => { if (e.key === "Enter") commitEngineCost() }}
              aria-label="Global cost assumption in dollars per ounce"
            />
          </label>
        </div>

        {comboScanning ? (
          <p className="m2-scan-line" role="status">
            Scanning combinations… scanned {comboScanned.toLocaleString("en-US")} of {comboSession.totalValid.toLocaleString("en-US")} ·
            matches so far {fmtN(comboMatchedCount)} · evaluated {fmtN(comboStats.evaluated)}{" "}
            <button type="button" className="m2-btn" onClick={cancelComboScan}>Cancel scan</button>
          </p>
        ) : null}

        <div className="m2-combo-tc-controls">
          <button
            type="button"
            className={comboTcOn ? "m2-btn active" : "m2-btn"}
            onClick={() => setComboTcOn((v) => !v)}
            aria-pressed={comboTcOn}
          >
            {comboTcOn ? "Hide historical trade counts" : "Show historical trade counts"}
          </button>
          {comboTcPending ? (
            <span>
              Computing historical trade counts… {comboTcMissing.length} remaining · withheld until computed
            </span>
          ) : null}
          {comboTcOn && !comboTcPending && comboVisibleRows.length > 0 ? (
            <span>Counts cover the loaded history; rows under 30 trades are flagged (thin sample). In-sample only — no out-of-sample test.</span>
          ) : null}
        </div>

        {comboSession.stale ? (
          <div className="m2-alert m2-alert-warn" role="alert">
            Offline / stale feed — the last completed 5m candle ended {dataAgeLabel} ago (&gt;30 min), so every
            combination is shown as unavailable instead of pretending to be live. Fresh bars will
            auto-recover this automatically.
          </div>
        ) : comboSession.delayed ? (
          <div className="m2-alert m2-alert-warn" role="alert">
            Delayed market data — the latest completed 5m candle ended {dataAgeLabel} ago. Any green/red
            signals below are computed from <strong>delayed</strong> bars and are labelled as delayed; they
            refresh automatically as new bars arrive.
          </div>
        ) : null}

        <div className="m2-combo-list" aria-label="Combination results">
          {comboVisibleRows.map((r) => {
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
                  <span className="m2-combo-settings">{r.configLabel}</span>
                  <span className="m2-combo-status">{r.statusLabel}</span>
                  <span className="m2-combo-eval">#{r.index.toLocaleString("en-US")} · {formatDateTimeNy(r.evaluatedAt)} NY</span>
                  {comboTcOn ? (() => {
                    const tc = comboSession.tradeCountCached(r.index)
                    return (
                      <span className={tc !== null && tc < 30 ? "m2-combo-tc m2-combo-tc-thin" : "m2-combo-tc"}>
                        {tc === null ? "Trades — computing…" : `Trades ${tc}${tc < 30 ? " · <30 thin sample" : ""}`}
                      </span>
                    )
                  })() : null}
                </summary>
                <div className="m2-combo-detail">
                  <div className="m2-combo-config-grid">
                    {comboConfigRows(r).map(([k, v]) => (
                      <span key={k}><small>{k}</small><strong>{v}</strong></span>
                    ))}
                  </div>
                  <p>{r.reason}</p>
                  <div className="m2-combo-meta">
                    <span>Signal active since: {r.signalSince != null ? `${formatDateTimeNy(r.signalSince)} NY` : "—"}</span>
                    <span>Signal inactive at: {r.signalUntil != null ? `${formatDateTimeNy(r.signalUntil)} NY` : "—"}</span>
                    {r.trade ? (
                      <>
                        <span>Trade: {r.trade.direction} · entry {money(r.trade.entryPrice)} · SL {money(r.trade.stopPrice)} · risk ${money(r.trade.riskUsd)}/oz · target plan: {r.trade.targetLabel} · {r.trade.status}</span>
                        {r.trade.status === "closed" ? (
                          <span>Exit {r.trade.exitPrice != null ? money(r.trade.exitPrice) : "—"} ({r.trade.exitReason ?? "—"}) · net {tradeNetR(r.trade).toFixed(2)}R</span>
                        ) : (
                          <span>Mark {r.trade.markPrice != null ? money(r.trade.markPrice) : "—"} · {Math.round(r.trade.remainingFraction * 100)}% remaining · net {tradeNetR(r.trade).toFixed(2)}R</span>
                        )}
                      </>
                    ) : null}
                    {r.workingOrder ? (
                      <span>Resting limit {money(r.workingOrder.limitPrice)} · planned SL {money(r.workingOrder.stopPrice)} · {r.workingOrder.direction} · cancels {formatDateTimeNy(r.workingOrder.cancelTime)} NY</span>
                    ) : null}
                    <span>Cost assumption (global, labelling only): ${money(r.costPerOz)}/oz · Last evaluation: {formatDateTimeNy(r.evaluatedAt)} NY{comboSession.delayed && !comboSession.stale ? " (delayed data)" : ""}</span>
                    {comboTcOn ? (() => {
                      const tc = comboSession.tradeCountCached(r.index)
                      return (
                        <span>Historical trades (loaded 5m history): {tc === null ? "computing…" : `${tc}${tc < 30 ? " — under 30 trades; treat ranking with caution" : ""}`}</span>
                      )
                    })() : null}
                  </div>
                  <div className="m2-diag">
                    <button type="button" className="m2-btn" onClick={() => runComboDiag(r)} disabled={diagRunningIdx === r.index}>
                      {diagRunningIdx === r.index ? "Diagnosing…" : diagOpenIdx === r.index ? "Hide why-no-signal diagnostic" : "Why no signal? (day-by-day)"}
                    </button>
                    {diagOpenIdx === r.index ? (
                      diagRunningIdx === r.index && !diagHistFor(r.index) ? (
                        <p className="m2-note-line">Running the first-blocking-rule diagnostic over the loaded history…</p>
                      ) : diagHistFor(r.index) ? (
                        <ComboDiag hist={diagHistFor(r.index)!} />
                      ) : null
                    ) : null}
                  </div>
                </div>
              </details>
            )
          })}
          {comboVisibleRows.length === 0 && !comboScanning ? (
            <p className="m2-note-line">
              No combinations match the current filter/search yet. The full space of {comboSession.totalValid.toLocaleString("en-US")} valid
              combinations still exists — clear the filter or search to browse it.
            </p>
          ) : null}
        </div>

        <div className="m2-combo-pager">
          <button type="button" className="m2-btn" disabled={comboPage <= 0 || comboScanning} onClick={() => setComboPage((p) => Math.max(0, p - 1))}>← Prev page</button>
          <span>
            Page {Math.min(comboPage + 1, comboPageCount).toLocaleString("en-US")} of {comboPageCount.toLocaleString("en-US")} · showing {fmtN(comboVisibleRows.length)} rows ·{" "}
            {comboBrowseMode
              ? `${comboSession.totalValid.toLocaleString("en-US")} valid combinations`
              : `${comboMatchedTotal.toLocaleString("en-US")} matches found${comboScanned >= comboSession.totalValid ? " (entire space scanned)" : " so far — scan in progress"}`}
          </span>
          <button type="button" className="m2-btn" disabled={comboScanning || comboPage + 1 >= comboPageCount} onClick={() => setComboPage((p) => p + 1)}>Next page →</button>
        </div>
        <p className="m2-dim m2-combo-foot">
          Evaluated {fmtN(comboStats.evaluated)} of {fmtN(comboSession.totalValid)} valid combinations in this
          session — rows evaluate lazily as you page, filter or scan; no combination is ever omitted. Evaluation re-runs automatically when
          fresh closed bars arrive; identical inputs always produce identical results, so signals cannot duplicate.
        </p>
      </div>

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
            <div><span><LabelInfoTriggerButton labelKey="m2-mido" label="midO (00:00)" context={`00:00 NY midnight open (midO) — strategy day start, not the 08:00/09:30 ET market open: ${money(ctx.midO)}`} className="label-tip-plain" /></span><strong>{money(ctx.midO)}</strong></div>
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
            <div><strong>Prior trading day used (bias &amp; pools):</strong> {ctx.prevDay}</div>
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

      {/* Session timeline + chart context. The chart overlay (FVG zone, entry/SL
          markers) renders the REFERENCE configuration (workbook defaults: Judas
          00-05 NY, flat 12:00 NY, Ch11 $25/$45) — the Combination Engine above
          is the source of truth and evaluates every variant. */}
      <div className="m2-card">
        <div className="m2-eyebrow">Session context · chart overlay = reference defaults (Judas 00–05 NY · flat 12:00 NY · Ch11 $25/$45) — engine rows above evaluate every variant</div>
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
            Shaded blue = Asian 19:00–00:00 NY box; orange solid = <code>O</code> at 00:00 NY; vertical lines = Asian start,
            00:00 NY midnight open, Judas cutoff and lunch exit of the <strong>reference configuration</strong> overlay
            (workbook defaults below — shaded FVG zone and entry/SL markers also follow that reference). The Combination
            Engine above evaluates <em>every</em> variant of every setting; this chart is session context only. Markers
            are placed on the 5m bar where each event occurred on closed bars.
          </p>
        </div>
      </div>

      {/* Backtest */}
      <details className="m2-card m2-bt-card m2-fold m2-bt-fold" open>
        <summary>5m Backtest on loaded history &amp; small-sample study notes</summary>
        <div className="m2-card-head-row">
          <div>
            <h3>Run this exact engine on loaded 5m history</h3>
            <p className="m2-dim">Runs client-side only when you click the button — never on mount, never on tab visibility changes. Uses the workbook-default reference configuration (the live Combination Engine above evaluates every variant).</p>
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

