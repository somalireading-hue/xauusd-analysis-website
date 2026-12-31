import type { DashboardData } from "@/lib/types"
import CandleChart, {
  type ChartCandle,
  type ChartMarker,
  type ChartPriceLine,
  type ZoneSpec,
  type ChartEMA,
  type RibbonSpec,
  type ChartTheme,
  type ContourSpec,
  type TrendLineSpec,
} from "@/app/components/CandleChart"
import {
  StatusBar,
  ConfluenceLights,
  FeedBadge,
  ScanMeta,
  ContourStats,
  ContourLegend,
  MtfTrend,
  ConfluenceTable,
  MicrostructurePanel,
  RiskMap,
  FuturesFeedBadge,
} from "@/app/components/panels"
import LivePrices from "@/app/components/LivePrices"
import BuildGuard from "@/app/components/BuildGuard"
import GoldFuturesExplainer from "@/app/components/GoldFuturesExplainer"
import GoldExtraQuotes from "@/app/components/GoldExtraQuotes"
import { LabelInfoTriggerButton } from "@/app/components/LabelInfoPopup"
import LivePowerOf3Panel from "@/app/components/LivePowerOf3Panel"
import { CurrentQuoteProvider } from "@/app/components/CurrentQuotes"
import { LiveCandleProvider } from "@/app/components/LiveCandles"
import SignalLog from "@/app/components/SignalLog"
import StrategyLab from "@/app/components/StrategyLab"
import RefreshButton from "@/app/components/RefreshButton"
import StatusBanner from "@/app/components/StatusBanner"
import { dashboardSnapshotMs, getDashboardData, getSpotLabData } from "@/lib/fetch"
import { getLiveCandleHistory } from "@/lib/liveCandles"
import { getCurrentQuotes } from "@/lib/quotes"
import { getMarketExtras } from "@/lib/marketExtras"
import { feedLabel } from "@/lib/feed"
import { buildSignalMarkers } from "@/lib/signalMarkers"
import { summarize, rsiOfLast } from "@/lib/summary"
import { computeRiskPlan } from "@/lib/risk"
import { toSeconds, emaOf, tailBars, utcDateTime } from "@/lib/indicators"
import { isConfigured, getAnonClient } from "@/lib/supabase"
import { analyzePowerOf3, PO3_TIMEZONES, type PowerOf3Options } from "@/lib/powerOf3"
import Module2Panel from "@/app/components/Module2Panel"
import GoldIntensityPanel from "@/app/components/GoldIntensityPanel"
import { fetchLatestGoldVenueBars } from "@/lib/gold-intensity/store"
import { LabelGlossaryProvider } from "@/app/components/LabelInfoPopup"
import { fixtureSpotLabData } from "@/lib/previewFixtures"
import DeskShell, { type DeskChartSubId, type DeskTabId } from "@/app/components/DeskShell"
import { SPOT_PANE_LABEL_GUIDES } from "@/lib/chartLabelGlossary"
import { getModule2SpotHistory } from "@/lib/module2Server"
import { defaultModule2DayKey, listModule2Days, parseModule2Params } from "@/lib/module2"
import { LineStyle } from "lightweight-charts"

export const dynamic = "force-dynamic"

/** Bars passed to chart panes (full fetched window); panes open on the latest 110 and pan back through the rest. */
const MAX_BARS = 500

function toChartCandle(c: DashboardData["candles"][number]): ChartCandle {
  return { time: toSeconds(c.time), open: c.open, high: c.high, low: c.low, close: c.close }
}

function latestChartTime(candles: ChartCandle[]): number {
  return candles.length ? candles[candles.length - 1].time : 0
}

function validChartCandles(data: DashboardData): ChartCandle[] {
  return data.candles
    .filter((c) => c && isFinite(c.open) && isFinite(c.high) && isFinite(c.low) && isFinite(c.close))
    .map(toChartCandle)
    .filter((c) => c.time > 0)
    .sort((a, b) => a.time - b.time)
}

interface PageSearchParams {
  interval?: string
  po3tz?: string
  po3open?: string
  po3entry?: string
  po3bias?: string
  po3acc?: string
  [key: string]: string | undefined
}

function boundedInteger(value: string | undefined, fallback: number, min: number, max: number) {
  if (value == null || value === "") return { value: fallback, valid: true }
  const parsed = Number(value)
  const valid = Number.isInteger(parsed) && parsed >= min && parsed <= max
  return { value: valid ? parsed : fallback, valid }
}

function parsePo3Settings(params: PageSearchParams): { options: PowerOf3Options; error: string | null } {
  const errors: string[] = []
  const requestedZone = params.po3tz ?? "UTC"
  const zoneValid = (PO3_TIMEZONES as readonly string[]).includes(requestedZone)
  if (!zoneValid) errors.push("unknown timezone")
  const open = boundedInteger(params.po3open, 0, 0, 23)
  const entry = boundedInteger(params.po3entry, 10, 0, 23)
  const bias = boundedInteger(params.po3bias, 3, 1, 8)
  const accumulation = boundedInteger(params.po3acc, 4, 3, 10)
  if (!open.valid) errors.push("session open must be a whole hour from 0–23")
  if (!entry.valid) errors.push("entry must be a whole hour from 0–23")
  if (!bias.valid) errors.push("bias candles must be 1–8")
  if (!accumulation.valid) errors.push("accumulation candles must be 3–10")

  let sessionOpenHour = open.value
  let entryHour = entry.value
  if (entryHour <= sessionOpenHour) {
    errors.push("entry hour must be after session open")
    sessionOpenHour = 0
    entryHour = 10
  }

  return {
    options: {
      timeZone: zoneValid ? requestedZone : "UTC",
      sessionOpenHour,
      entryHour,
      biasBars: bias.value,
      accumulationBars: accumulation.value,
    },
    error: errors.length ? errors.join("; ") : null,
  }
}

/* ================================================================== */
/* Pane 1 — Holographic Microstructure                                  */
/* ================================================================== */

const HMS_THEME: ChartTheme = {
  background: { type: "gradient", topColor: "#150b31", bottomColor: "#0a0718" },
  textColor: "#cfc9ee",
  gridColor: "rgba(167, 139, 250, 0.07)",
  borderColor: "#2a1f47",
  crosshairColor: "rgba(196, 181, 253, 0.35)",
  upColor: "#f1edff",
  downColor: "#ff2a6d",
  upBorder: "#d8cff7",
  downBorder: "#dc2652",
  upWick: "#f1edff",
  downWick: "#ff2a6d",
  priceLineColor: "#f1edff",
}

function hmsZones(data: DashboardData, lastTime: number): ZoneSpec[] {
  const zones: ZoneSpec[] = []
  const from = (t: string | null | undefined): number | undefined => {
    if (!t) return undefined
    const s = toSeconds(t)
    return s > 0 && s <= lastTime ? s : undefined
  }
  for (const f of data.fvgs.slice(0, 6)) {
    if (f.top == null || f.bottom == null || f.top === f.bottom) continue
    const bull = f.direction === "bullish"
    zones.push({
      from: from(f.time),
      top: Math.max(f.top, f.bottom),
      bottom: Math.min(f.top, f.bottom),
      color: bull ? "rgba(167, 139, 250, 0.38)" : "rgba(255, 42, 109, 0.36)",
      layers: 3,
      guideKey: "fvg",
    })
  }
  for (const ob of data.orderBlocks.slice(0, 6)) {
    if (ob.top == null || ob.bottom == null || ob.top === ob.bottom) continue
    if (ob.active === false) continue
    const bull = ob.type === "bullish"
    zones.push({
      from: from(ob.time),
      top: Math.max(ob.top, ob.bottom),
      bottom: Math.min(ob.top, ob.bottom),
      color: bull ? "rgba(139, 92, 246, 0.44)" : "rgba(255, 42, 109, 0.42)",
      layers: 3,
      guideKey: "ob",
    })
  }
  return zones
}

function hmsMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
  const seen = new Set<number>()
  const markers: ChartMarker[] = []
  for (const s of data.swings.slice(0, 20)) {
    const t = toSeconds(s.time)
    if (!t || t > lastTime || seen.has(t)) continue
    seen.add(t)
    const up = s.direction === "low"
    markers.push({
      time: t,
      position: up ? "belowBar" : "aboveBar",
      shape: "circle",
      color: up ? "#c4b5fd" : "#ffffff",
      text: up ? "×" : "×",
      size: 0.7,
    })
  }
  return markers.sort((a, b) => a.time - b.time)
}

function hmsTrendLines(data: DashboardData, lastTime: number): TrendLineSpec[] {
  const lines: TrendLineSpec[] = []
  const swings = data.swings.slice(0, 2)
  if (swings.length >= 2 && swings[0].level != null && swings[1].level != null) {
    const a = swings[1] // older
    const b = swings[0] // newer
    const ta = toSeconds(a.time)
    const tb = toSeconds(b.time)
    if (ta > 0 && tb > 0 && tb < lastTime) {
      lines.push({
        fromTime: ta,
        fromPrice: a.level,
        toTime: lastTime,
        toPrice: b.level + (b.level - a.level) * 1.6,
        color: "rgba(96, 165, 250, 0.55)",
        dashed: true,
        width: 1,
      })
    }
  }
  return lines
}

function hmsLines(data: DashboardData, lastTime: number): ChartPriceLine[] {
  const lines: ChartPriceLine[] = []
  const seen = new Set<number>()
  for (const b of data.bos.slice(0, 6)) {
    if (b.level == null || !isFinite(b.level)) continue
    if (toSeconds(b.time) > lastTime) continue
    const key = Math.round(b.level * 100)
    if (seen.has(key)) continue
    seen.add(key)
    const bull = b.direction === "bullish"
    lines.push({
      price: b.level,
      color: b.event === "CHOCH" ? "#c792ea" : bull ? "#d9d0ff" : "#ff5f8a",
      lineStyle: LineStyle.Dashed,
      title: b.event === "CHOCH" ? "CHoCH" : "BOS",
    })
  }
  return lines
}

/* ================================================================== */
/* Pane 2 — Liquidity Contour Map                                       */
/* ================================================================== */

const LIQ_THEME: ChartTheme = {
  background: { type: "solid", color: "#070a11" },
  textColor: "#8fa0b8",
  gridColor: "rgba(120, 144, 170, 0.07)",
  borderColor: "#1b2432",
  crosshairColor: "rgba(148, 163, 184, 0.28)",
  upColor: "#e8ecf5",
  downColor: "#5a6478",
  upBorder: "#cdd6e4",
  downBorder: "#4a5262",
  upWick: "#e8ecf5",
  downWick: "#5a6478",
  priceLineColor: "#f5c542",
}

function liqContours(data: DashboardData): ContourSpec[] {
  const contours: ContourSpec[] = []
  for (const l of data.liquidity.slice(0, 8)) {
    if (!isFinite(l.level) || l.level <= 0) continue
    const tol = Math.max(l.level * 0.0011, 5)
    const high = l.direction === "high"
    contours.push({
      top: l.level + tol,
      bottom: l.level - tol,
      color: high ? "#eab308" : "#14b8a6",
      strength: l.swept ? 1 : 2,
      guideKey: "liq-band",
    })
  }
  return contours
}

function liqLines(data: DashboardData): ChartPriceLine[] {
  const lines: ChartPriceLine[] = []
  const seen = new Set<number>()
  const push = (price: number | null | undefined, color: string, title: string) => {
    if (price == null || !isFinite(price) || price <= 0) return
    const key = Math.round(price * 100)
    if (seen.has(key)) return
    seen.add(key)
    lines.push({ price, color, lineStyle: LineStyle.Dashed, title })
  }
  const prev = data.previousHighLow[0]
  if (prev) {
    push(prev.previous_high, prev.broken_high ? "#ff5f7e" : "#eab308", "PDH")
    push(prev.previous_low, prev.broken_low ? "#ff5f7e" : "#38bdf8", "PDL")
  }
  const lastHigh = data.swings.find((s) => s.direction === "high")
  const lastLow = data.swings.find((s) => s.direction === "low")
  if (lastHigh) push(lastHigh.level, "#94a3b8", "EQH")
  if (lastLow) push(lastLow.level, "#94a3b8", "EQL")
  return lines
}

function liqMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
  const markers: ChartMarker[] = []
  for (const l of data.liquidity.slice(0, 10)) {
    if (!l.swept) continue
    const t = toSeconds(l.time)
    if (!t || t > lastTime) continue
    markers.push({
      time: t,
      position: l.direction === "high" ? "aboveBar" : "belowBar",
      shape: "circle",
      color: "#ff2a6d",
      text: "SWEPT",
      size: 0.8,
    })
  }
  return markers.sort((a, b) => a.time - b.time)
}

/* ================================================================== */
/* Pane 3 — Market Waves Pro                                           */
/* ================================================================== */

const WAVES_THEME: ChartTheme = {
  background: { type: "gradient", topColor: "#081226", bottomColor: "#050b18" },
  textColor: "#8fa0b8",
  gridColor: "rgba(99, 102, 241, 0.06)",
  borderColor: "#1c2440",
  crosshairColor: "rgba(56, 189, 248, 0.35)",
  upColor: "#2dd4bf",
  downColor: "#f43f5e",
  upBorder: "#0f9488",
  downBorder: "#be1239",
  upWick: "#2dd4bf",
  downWick: "#f43f5e",
  priceLineColor: "#3b82f6",
}

function waveEmas(candles: ChartCandle[]): { ema20: ChartEMA; ema50: ChartEMA; ribbon: RibbonSpec | null } {
  const ema20Data = emaOf(candles, 20)
  const ema50Data = emaOf(candles, 50)
  const ema20: ChartEMA = { color: "#22d3ee", data: ema20Data, width: 1.6, period: 20 }
  const ema50: ChartEMA = { color: "#a78bfa", data: ema50Data, width: 1.6, period: 50 }
  const ribbon: RibbonSpec | null =
    ema20Data.length && ema50Data.length
      ? {
          top: ema20Data,
          bottom: ema50Data,
          topColor: "rgba(34, 211, 238, 0.34)",
          bottomColor: "rgba(99, 102, 241, 0.30)",
          topPeriod: 20,
          bottomPeriod: 50,
        }
      : null
  return { ema20, ema50, ribbon }
}

function waveMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
  const seen = new Set<number>()
  const markers: ChartMarker[] = []
  for (const w of data.waves.slice(0, 12)) {
    const t = toSeconds(w.time)
    if (!t || t > lastTime || seen.has(t)) continue
    seen.add(t)
    const up = w.direction === "up"
    if (w.exhaustion) {
      markers.push({
        time: t,
        position: up ? "belowBar" : "aboveBar",
        shape: "circle",
        color: "#ef4444",
        text: "R",
        size: 1,
      })
    } else {
      markers.push({
        time: t,
        position: up ? "belowBar" : "aboveBar",
        shape: up ? "arrowUp" : "arrowDown",
        color: up ? "#22d3ee" : "#f472b6",
        text: up ? "Bull" : "Bear",
        size: 0.8,
      })
    }
  }
  return markers.sort((a, b) => a.time - b.time)
}

/* ================================================================== */
/* Pane 4 — Signal Engine                                              */
/* ================================================================== */

const SIGNALS_THEME: ChartTheme = {
  background: { type: "solid", color: "#05070c" },
  textColor: "#8fa0b8",
  gridColor: "rgba(148, 163, 184, 0.05)",
  borderColor: "#161c28",
  crosshairColor: "rgba(148, 163, 184, 0.25)",
  upColor: "#e8ecf5",
  downColor: "#4b5566",
  upBorder: "#cdd6e4",
  downBorder: "#3d4451",
  upWick: "#e8ecf5",
  downWick: "#4b5566",
  priceLineColor: "#f472b6",
}

function signalsEmas(candles: ChartCandle[]): ChartEMA[] {
  return [
    { color: "#2dd4bf", data: emaOf(candles, 20), width: 1.6, period: 20 },
    { color: "#e8ecf5", data: emaOf(candles, 50), width: 1.4, period: 50 },
  ]
}

/* ================================================================== */
/* Page                                                                */
/* ================================================================== */

/**
 * Empty shape used only if the Lab fetch throws (see Promise.all catch above).
 * getSpotLabData itself never throws for ordinary empty data; this guards the
 * page render. Imported lazily-typed to avoid a duplicate static import cycle.
 */
function getSpotLabDataFallback() {
  return {
    price: null,
    priceProvider: null,
    priceAt: null,
    lastCandleAt: null,
    lastCandleClose: null,
    lastM1At: null,
    scans: [],
    positions: [],
    accounts: [],
    warnings: [],
    backtestRuns: { "1h": [], "4h": [] },
    candleRanges: { "1h": { count: 0, first: null, last: null }, "4h": { count: 0, first: null, last: null } },
    error: null,
  } as unknown as Awaited<ReturnType<typeof getSpotLabData>>
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>
}) {
  const params = await searchParams
  const interval = params.interval === "4h" ? "4h" : "1h"
  const po3Settings = parsePo3Settings(params)
  const m2Settings = parseModule2Params(params)

  // PO3 always uses 1H candles so its entry hour is exact. The original four
  // panels keep their selected 1H/4H timeframe. Module 2 has its own 5m spot feed
  // (read-only, non-fatal) and never touches the 1h/4h endpoints.
  const [data, separatePo3Data, strategyData, currentQuotes, live1h, live4h, m2Feed, marketExtras, giData, spotLab] = await Promise.all([
    getDashboardData(interval, "spot"),
    interval === "1h" ? Promise.resolve(null) : getDashboardData("1h", "spot"),
    getDashboardData(interval, "futures"),
    getCurrentQuotes(),
    getLiveCandleHistory("1h"),
    getLiveCandleHistory("4h"),
    getModule2SpotHistory().catch(() => ({
      ok: false,
      bars: [],
      fetchedAt: null,
      asOf: null,
      dataQuality: null,
      error: "Module 2 5m spot feed is temporarily unavailable",
      provider: null,
    })),
    getMarketExtras(),
    fetchLatestGoldVenueBars(getAnonClient(), 120),
    process.env.PREVIEW_FIXTURES === "1"
      ? fixtureSpotLabData(Date.now())
      : getSpotLabData().catch((error: unknown) => {
          // Lab data is non-fatal: the rest of the desk still renders.
          const empty = getSpotLabDataFallback()
          empty.error = error instanceof Error ? error.message : String(error)
          return empty
        }),
  ])
  const spotQuote = currentQuotes.quotes.find((q) => q.symbol === "XAU/USD")
  spotLab.price ??= spotQuote?.price ?? null
  spotLab.priceProvider ??= spotQuote?.provider ?? null
  spotLab.priceAt ??= spotQuote?.quotedAt ?? spotQuote?.checkedAt ?? null
  const m2AsOfClock = m2Feed.asOf ?? (m2Feed.bars.length ? m2Feed.bars[m2Feed.bars.length - 1].time + 300 : null)
  const m2Days = listModule2Days(m2Feed.bars, m2Settings.options.exitHour, m2AsOfClock ?? undefined)
  const m2InitialDay = m2Settings.initialDay
    ?? (m2AsOfClock != null ? defaultModule2DayKey(m2Days, m2AsOfClock, m2Settings.options.exitHour) : null)
    ?? m2Days[0]?.dayKey
    ?? null
  const po3Data = interval === "1h" ? data : separatePo3Data!
  const po3Result = analyzePowerOf3(validChartCandles(po3Data), {
    ...po3Settings.options,
    asOf: dashboardSnapshotMs(po3Data),
  })
  const po3Query = new URLSearchParams({
    po3tz: po3Result.settings.timeZone,
    po3open: String(po3Result.settings.sessionOpenHour),
    po3entry: String(po3Result.settings.entryHour),
    po3bias: String(po3Result.settings.biasBars),
    po3acc: String(po3Result.settings.accumulationBars),
  }).toString()

  const summary = summarize(data)
  const rsi = rsiOfLast(data)
  // The desk and its ongoing journal are spot XAU/USD. Keep the separately
  // labelled GC=F backtest data, but never use its ATR/setup as the spot plan.
  const riskPlan = computeRiskPlan(data)
  const strategyAdminConfigured = Boolean(process.env.STRATEGY_ADMIN_KEY)

  const chartData = tailBars(validChartCandles(data), MAX_BARS)
  const lastTime = latestChartTime(chartData)

  // waves EMAs + ribbon
  const { ema20: wEma20, ema50: wEma50, ribbon: waveRibbon } = waveEmas(chartData)
  const waveEmasData = [wEma20, wEma50]
  // signals EMAs
  const signalsEmasData = signalsEmas(chartData)

  // second-level data
  const hmsZonesData = hmsZones(data, lastTime)
  const hmsMarkersData = hmsMarkers(data, lastTime)
  const hmsTrendLinesData = hmsTrendLines(data, lastTime)
  const hmsLinesData = hmsLines(data, lastTime)
  const liqContoursData = liqContours(data)
  const liqLinesData = liqLines(data)
  const liqMarkersData = liqMarkers(data, lastTime)
  const waveMarkersData = waveMarkers(data, lastTime)
  const signalsMarkersData = buildSignalMarkers(data, chartData)

  const scanIso = data.scan?.finished_at ?? data.scan?.created_at ?? null
  const scanOverlayLabel = `SCAN OVERLAYS · LAST SCAN ${scanIso ? utcDateTime(scanIso) : "TIME UNAVAILABLE"}`

  const sweptCount = data.liquidity.filter((l) => l.swept).length

  const initialTab: DeskTabId =
    params.tab === "po3" || params.tab === "power-of-3"
      ? "po3"
      : params.tab === "m2" || params.tab === "module-2"
        ? "m2"
        : params.tab === "lab" || params.tab === "strategy-lab"
          ? "lab"
          : "charts"

  const initialSub: DeskChartSubId =
    params.pane === "liquidity" || params.pane === "waves" || params.pane === "signals"
      ? params.pane
      : "hms"

  // Keep every current search param (po3*, m2*, tab, pane) when switching 1H/4H.
  const intervalHref = (nextInterval: string) => {
    const sp = new URLSearchParams()
    for (const [key, value] of Object.entries(params)) {
      if (typeof value === "string" && value !== "") sp.set(key, value)
    }
    sp.set("interval", nextInterval)
    return `/?${sp.toString()}`
  }

  return (
    <CurrentQuoteProvider initialData={currentQuotes}>
      <BuildGuard build={process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "local"} />
      <LiveCandleProvider initialData={{ "1h": live1h, "4h": live4h }}>
        <LabelGlossaryProvider>
          <div className="ops-shell">
            <DeskShell
              interval={interval}
              initialTab={initialTab}
              initialSub={initialSub}
              intervalHrefs={{ "1h": intervalHref("1h"), "4h": intervalHref("4h") }}
              refreshSlot={<RefreshButton interval={interval} adminConfigured={strategyAdminConfigured} />}
              feedBadgesSlot={
                <>
                  <FeedBadge data={data} />
                  <FuturesFeedBadge data={strategyData} />
                  <LabelInfoTriggerButton
                    labelKey="fut-price-gap"
                    label="Why prices differ?"
                    className="gf-quick-chip"
                  />
                  <ScanMeta data={data} />
                </>
              }
              livePricesSlot={
                <>
                  <LivePrices initialData={currentQuotes} />
                  <GoldExtraQuotes initialData={marketExtras} />
                  <GoldFuturesExplainer variant="sources" />
                </>
              }
              statusDetailsSlot={
                <>
                  <StatusBar data={data} />
                  <div className="official-cache-note" role="status">
                    <strong>OFFICIAL SCAN / SIGNAL ROWS · CACHED SUPABASE CLOSED-CANDLE SNAPSHOT</strong>
                    <span>Charts and PO3 may use fresher validated cTrader database spot history. Cached BOS/CHoCH, microstructure, and signal rows are historical records, not live provider signals.</span>
                  </div>
                </>
              }
              setupBannerSlot={
                !isConfigured() ? (
                  <StatusBanner
                    tone="warn"
                    title="Market data source not connected"
                    message="Connect the read-only Supabase data source to enable live gold charts and scans. No sample prices are shown in the meantime."
                    detail="Set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY (anon, read-only). See README → Environment, then redeploy."
                  />
                ) : null
              }
              errorBannerSlot={
                data.error || po3Data.error ? (
                  <StatusBanner
                    title="Some market data is temporarily unavailable"
                    message="Charts and signals are showing the last verified snapshot. Nothing is invented or filled from a different feed."
                    detail={data.error ?? po3Data.error}
                    retryHref="/"
                    retryLabel="Reload data"
                  />
                ) : null
              }
              riskSlot={<RiskMap plan={riskPlan} />}
              hmsPane={
                <section className="pane pane-hms" id="hms">
                  <div className="pane-head">
                    <span className="pane-tag">01</span>
                    <h2 className="pane-title">Holographic Microstructure</h2>
                    <span className="pane-hint">OB · FVG · STRUCTURE</span>
                  </div>
                  <div className="pane-body">
                    <div className="pane-chart">
                      <CandleChart
                        title="HMS — Holographic Microstructure"
                        data={chartData} initialVisibleBars={110}
                        liveCandleInterval={interval}
                        cachedOverlays
                        overlaySourceLabel={scanOverlayLabel}
                        markers={hmsMarkersData}
                        lines={hmsLinesData}
                        zones={hmsZonesData}
                        trendLines={hmsTrendLinesData}
                        theme={HMS_THEME}
                        height={300}
                        labelGuide={SPOT_PANE_LABEL_GUIDES.hms}
                      />
                    </div>
                    <aside className="pane-side">
                      <MicrostructurePanel summary={summary} rsi={rsi} />
                    </aside>
                  </div>
                  <div className="pane-foot">Order blocks · FVGs · structure lines · swing markers (×)</div>
                </section>
              }
              liqPane={
                <section className="pane pane-liq" id="liquidity">
                  <div className="pane-head">
                    <span className="pane-tag">02</span>
                    <h2 className="pane-title">Liquidity Contour Map</h2>
                    <span className="pane-hint">PDH/PDL · EQH/EQL</span>
                  </div>
                  <div className="pane-body">
                    <div className="pane-chart">
                      <CandleChart
                        title="Liq Contour Map"
                        data={chartData} initialVisibleBars={110}
                        liveCandleInterval={interval}
                        cachedOverlays
                        overlaySourceLabel={scanOverlayLabel}
                        markers={liqMarkersData}
                        lines={liqLinesData}
                        contours={liqContoursData}
                        theme={LIQ_THEME}
                        height={300}
                        labelGuide={SPOT_PANE_LABEL_GUIDES.liquidity}
                      />
                    </div>
                    <aside className="pane-side">
                      <ContourStats data={data} />
                      <ContourLegend sweptCount={sweptCount} />
                    </aside>
                  </div>
                  <div className="pane-foot">Glowing density bands · swept markers · previous-day levels</div>
                </section>
              }
              wavesPane={
                <section className="pane pane-waves" id="waves">
                  <div className="pane-head">
                    <span className="pane-tag">03</span>
                    <h2 className="pane-title">Market Waves Pro</h2>
                    <span className="pane-hint">EMA20 / EMA50 ribbon</span>
                  </div>
                  <div className="pane-body">
                    <div className="pane-chart">
                      <CandleChart
                        title="Market Waves Pro"
                        data={chartData} initialVisibleBars={110}
                        liveCandleInterval={interval}
                        cachedOverlays
                        overlaySourceLabel={scanOverlayLabel}
                        markers={waveMarkersData}
                        emas={waveEmasData}
                        ribbon={waveRibbon}
                        theme={WAVES_THEME}
                        height={300}
                        labelGuide={SPOT_PANE_LABEL_GUIDES.waves}
                      />
                    </div>
                    <aside className="pane-side">
                      <MtfTrend data={data} />
                    </aside>
                  </div>
                  <div className="pane-foot">Dual-EMA ribbon · reversal markers · MTF trend alignment</div>
                </section>
              }
              signalsPane={
                <section className="pane pane-signals" id="signals">
                  <div className="pane-head">
                    <span className="pane-tag">04</span>
                    <h2 className="pane-title">Signal Engine // 3-Way Confluence</h2>
                    <ConfluenceLights data={data} />
                  </div>
                  <div className="pane-body">
                    <div className="pane-chart">
                      <CandleChart
                        title="Signal Engine — Confluence"
                        data={chartData} initialVisibleBars={110}
                        liveCandleInterval={interval}
                        cachedOverlays
                        overlaySourceLabel={scanOverlayLabel}
                        markers={signalsMarkersData}
                        emas={signalsEmasData}
                        theme={SIGNALS_THEME}
                        height={220}
                        hidePriceLine
                        rightOffsetPixels={48}
                        labelGuide={SPOT_PANE_LABEL_GUIDES.signals}
                      />
                    </div>
                    <aside className="pane-side">
                      <ConfluenceTable data={data} />
                    </aside>
                  </div>
                  <div className="signal-feed-wrap">
                    <SignalLog
                      signals={data.signals}
                      scannedAt={data.scan?.finished_at ?? data.scan?.created_at}
                      interval={interval}
                    />
                  </div>
                  <div className="pane-foot">Alert rule: SCAN + SWEEP + SIGNAL must agree — neon rows carry a 3/3 badge</div>
                </section>
              }
              po3Slot={
                <LivePowerOf3Panel
                  fallbackResult={po3Result}
                  options={po3Settings.options}
                  selectedInterval={interval}
                  settingsError={po3Settings.error}
                  defaultExpanded
                />
              }
              m2Slot={
                <Module2Panel
                  initialBars={m2Feed.bars}
                  initialAsOf={m2Feed.asOf}
                  initialFetchedAt={m2Feed.fetchedAt}
                  initialDataQuality={m2Feed.dataQuality}
                  initialError={m2Feed.error}
                  initialOptions={m2Settings.options}
                  initialDayKey={m2InitialDay}
                  initialProvider={m2Feed.provider ?? null}
                  defaultExpanded
                />
              }
              strategyLabSlot={
                <StrategyLab
                  lab={spotLab}
                  configured={isConfigured()}
                  preview={process.env.PREVIEW_FIXTURES === "1"}
                />
              }
            />
            <GoldIntensityPanel
              initialData={giData}
              adminConfigured={strategyAdminConfigured}
            />
            <footer className="ops-footer">
              <div className="footer-row">
                <span>Spot {data.symbol} · official last scan {feedLabel(data.scan?.source)} · cached closed-candle records + validated cTrader database display history · forming bars pending only · {interval.toUpperCase()} main charts · research signals, not validated futures executions</span>
                <span>RSI(14) {rsi.toFixed(1)} · ATR(14) {riskPlan ? riskPlan.atr.toFixed(2) : "—"} · {summary.struct} · {summary.flow} · PO3 uses fresh provider history when available</span>
              </div>
            </footer>
          </div>
        </LabelGlossaryProvider>
      </LiveCandleProvider>
    </CurrentQuoteProvider>
  )
}
