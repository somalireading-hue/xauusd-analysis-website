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
} from "@/app/components/panels"
import SpotTicker from "@/app/components/SpotTicker"
import SignalLog from "@/app/components/SignalLog"
import RefreshButton from "@/app/components/RefreshButton"
import PowerOf3Panel from "@/app/components/PowerOf3Panel"
import { getDashboardData } from "@/lib/fetch"
import { summarize, rsiOfLast } from "@/lib/summary"
import { computeRiskPlan } from "@/lib/risk"
import { toSeconds, emaOf, tailBars } from "@/lib/indicators"
import { isConfigured } from "@/lib/supabase"
import { analyzePowerOf3, PO3_TIMEZONES, type PowerOf3Options } from "@/lib/powerOf3"
import { LineStyle } from "lightweight-charts"

export const dynamic = "force-dynamic"

const MAX_BARS = 110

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
  const ema20: ChartEMA = { color: "#22d3ee", data: ema20Data, width: 1.6 }
  const ema50: ChartEMA = { color: "#a78bfa", data: ema50Data, width: 1.6 }
  const ribbon: RibbonSpec | null =
    ema20Data.length && ema50Data.length
      ? {
          top: ema20Data,
          bottom: ema50Data,
          topColor: "rgba(34, 211, 238, 0.34)",
          bottomColor: "rgba(99, 102, 241, 0.30)",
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
    { color: "#2dd4bf", data: emaOf(candles, 20), width: 1.6 },
    { color: "#e8ecf5", data: emaOf(candles, 50), width: 1.4 },
  ]
}

function signalsMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
  const markers: ChartMarker[] = []
  const seen = new Set<number>()
  // BULL pills on swing lows, BEAR pills on swing highs
  for (const s of data.swings.slice(0, 8)) {
    const t = toSeconds(s.time)
    if (!t || t > lastTime || seen.has(t)) continue
    seen.add(t)
    if (s.direction === "low") {
      markers.push({ time: t, position: "belowBar", shape: "circle", color: "#2dd4bf", text: "BULL", size: 0.7 })
    } else {
      markers.push({ time: t, position: "aboveBar", shape: "circle", color: "#f43f5e", text: "BEAR", size: 0.7 })
    }
  }
  return markers.sort((a, b) => a.time - b.time)
}

/* ================================================================== */
/* Page                                                                */
/* ================================================================== */

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<PageSearchParams>
}) {
  const params = await searchParams
  const interval = params.interval === "4h" ? "4h" : "1h"
  const po3Settings = parsePo3Settings(params)

  // PO3 always uses 1H candles so its entry hour is exact. The original four
  // panels keep their selected 1H/4H timeframe.
  const [data, separatePo3Data] = await Promise.all([
    getDashboardData(interval),
    interval === "1h" ? Promise.resolve(null) : getDashboardData("1h"),
  ])
  const po3Data = interval === "1h" ? data : separatePo3Data!
  const po3Result = analyzePowerOf3(validChartCandles(po3Data), po3Settings.options)
  const po3Query = new URLSearchParams({
    po3tz: po3Result.settings.timeZone,
    po3open: String(po3Result.settings.sessionOpenHour),
    po3entry: String(po3Result.settings.entryHour),
    po3bias: String(po3Result.settings.biasBars),
    po3acc: String(po3Result.settings.accumulationBars),
  }).toString()

  const summary = summarize(data)
  const rsi = rsiOfLast(data)
  const riskPlan = computeRiskPlan(data)

  const valid = data.candles.filter(
    (c) => c && isFinite(c.open) && isFinite(c.high) && isFinite(c.low) && isFinite(c.close),
  )
  const chartData = tailBars(validChartCandles(data), MAX_BARS)
  const lastTime = latestChartTime(chartData)

  // spot ticker
  const lastCandle = valid[valid.length - 1]
  const prevCandle = valid[valid.length - 2]
  const spot = lastCandle ? lastCandle.close : null
  const prevSpot = prevCandle ? prevCandle.close : null
  const lastSync = data.scan?.finished_at ?? data.scan?.created_at ?? null
  const syncClock = (() => {
    if (!lastSync) return null
    try {
      const d = new Date(lastSync)
      const h = String(d.getUTCHours()).padStart(2, "0")
      const m = String(d.getUTCMinutes()).padStart(2, "0")
      return `SYNC ${h}:${m}Z`
    } catch {
      return null
    }
  })()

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
  const signalsMarkersData = signalsMarkers(data, lastTime)

  const sweptCount = data.liquidity.filter((l) => l.swept).length

  // ATR-referenced risk levels drawn as price lines over the Signal Engine chart —
  // a live "ui over the price": ENTRY (gold, dotted), SL (rose, dashed), TP1-3 (teal, dashed)
  const signalRiskLines: ChartPriceLine[] = []
  if (riskPlan) {
    if (riskPlan.stop) signalRiskLines.push({ price: riskPlan.stop.price, color: "#ff5f7e", lineStyle: LineStyle.Dashed, title: "SL" })
    if (riskPlan.tp1) signalRiskLines.push({ price: riskPlan.tp1.price, color: "#2dd4bf", lineStyle: LineStyle.Dashed, title: "TP1" })
    if (riskPlan.tp2) signalRiskLines.push({ price: riskPlan.tp2.price, color: "#47e8c1", lineStyle: LineStyle.Dashed, title: "TP2" })
    if (riskPlan.tp3) signalRiskLines.push({ price: riskPlan.tp3.price, color: "#7ee8d0", lineStyle: LineStyle.Dashed, title: "TP3" })
    if (riskPlan.entry != null) signalRiskLines.push({ price: riskPlan.entry, color: "#f5c542", lineStyle: LineStyle.Dotted, title: "ENTRY" })
  }

  return (
    <div className="ops-shell">
      <header className="ops-header">
        <div className="brand">
          <span className="brand-mark" />
          <div>
            <h1>XAU/USD SMC <span>Terminal</span></h1>
            <p>Smart Money Concepts · Institutional</p>
          </div>
        </div>
        <div className="header-cluster">
          <SpotTicker latest={spot} prev={prevSpot} time={syncClock} />
          <FeedBadge data={data} />
          <ScanMeta data={data} />
          <nav className="interval-toggle" aria-label="Timeframe">
            <a href={`/?interval=1h&${po3Query}`} className={interval === "1h" ? "active" : ""}>1H</a>
            <a href={`/?interval=4h&${po3Query}`} className={interval === "4h" ? "active" : ""}>4H</a>
          </nav>
          <RefreshButton interval={interval} />
        </div>
      </header>

      {!isConfigured() ? (
        <div className="setup-banner" role="alert">
          <h2>Supabase is not configured</h2>
          <p>
            Dashboard needs <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{" "}
            (anon, read-only). See <strong>README → Environment</strong>, then redeploy.
          </p>
        </div>
      ) : null}

      <StatusBar data={data} />

      <RiskMap plan={riskPlan} />

      <PowerOf3Panel
        candles={validChartCandles(po3Data)}
        result={po3Result}
        selectedInterval={interval}
        settingsError={po3Settings.error}
      />

      {data.error || po3Data.error ? (
        <div className="error-banner" role="alert">
          Dashboard data issue: <code>{data.error ?? po3Data.error}</code> — showing partial data.
        </div>
      ) : null}

      <main className="pane-grid">
        {/* ---------------- PANE 1 — HMS ---------------- */}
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
                data={chartData}
                markers={hmsMarkersData}
                lines={hmsLinesData}
                zones={hmsZonesData}
                trendLines={hmsTrendLinesData}
                theme={HMS_THEME}
                height={300}
              />
            </div>
            <aside className="pane-side">
              <MicrostructurePanel summary={summary} rsi={rsi} />
            </aside>
          </div>
          <div className="pane-foot">Order blocks · FVGs · structure lines · swing markers (×)</div>
        </section>

        {/* ---------------- PANE 2 — Liquidity ---------------- */}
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
                data={chartData}
                markers={liqMarkersData}
                lines={liqLinesData}
                contours={liqContoursData}
                theme={LIQ_THEME}
                height={300}
              />
            </div>
            <aside className="pane-side">
              <ContourStats data={data} />
              <ContourLegend sweptCount={sweptCount} />
            </aside>
          </div>
          <div className="pane-foot">Glowing density bands · swept markers · previous-day levels</div>
        </section>

        {/* ---------------- PANE 3 — Waves ---------------- */}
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
                data={chartData}
                markers={waveMarkersData}
                emas={waveEmasData}
                ribbon={waveRibbon}
                theme={WAVES_THEME}
                height={300}
              />
            </div>
            <aside className="pane-side">
              <MtfTrend data={data} />
            </aside>
          </div>
          <div className="pane-foot">Dual-EMA ribbon · reversal markers · MTF trend alignment</div>
        </section>

        {/* ---------------- PANE 4 — Signal Engine ---------------- */}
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
                data={chartData}
                markers={signalsMarkersData}
                emas={signalsEmasData}
                lines={signalRiskLines}
                theme={SIGNALS_THEME}
                height={220}
                hidePriceLine
              />
            </div>
            <aside className="pane-side">
              <ConfluenceTable data={data} />
            </aside>
          </div>
          <div className="signal-feed-wrap">
            <SignalLog signals={data.signals} />
          </div>
          <div className="pane-foot">Alert rule: SCAN + SWEEP + SIGNAL must agree — neon rows carry a 3/3 badge</div>
        </section>
      </main>

      <footer className="ops-footer">
        <div className="footer-cue" aria-hidden="true">
          <span className="footer-cue-arrow">▲</span>
          <span>CONTENT ABOVE</span>
        </div>
        <div className="footer-row">
          <span>XAU/USD · {data.symbol} futures · cached in Supabase · {chartData.length} candles rendered · {interval.toUpperCase()}</span>
          <span>RSI(14) {rsi.toFixed(1)} · ATR(14) {riskPlan ? riskPlan.atr.toFixed(2) : "—"} · {summary.struct} · {summary.flow} · PO3 {po3Result.tradeCount} marked</span>
        </div>
      </footer>
    </div>
  )
}
