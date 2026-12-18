import type { Metadata } from "next"
import CandleChart, { type ChartCandle, type ChartMarker, type ChartPriceLine } from "@/app/components/CandleChart"
import { HudTable, StatusBar, SignalFeed, WaveStatus, LiqSummary } from "@/app/components/panels"
import { getDashboardData } from "@/lib/fetch"
import { summarize, rsiOfLast } from "@/lib/summary"
import RefreshButton from "@/app/components/RefreshButton"
import { isConfigured } from "@/lib/supabase"
import type { DashboardData } from "@/lib/types"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "XAU/USD SMC Scanner",
  description: "Cloud-native XAU/USD Smart Money Concepts scanner — 1H/4H scans via Vercel cron, rendered with TradingView Lightweight Charts.",
}

function toSeconds(iso: string): number {
  const s = iso.endsWith("Z") || iso.includes("+") || iso.includes("-") ? iso : iso + "Z"
  const t = new Date(s).getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0
}

function toChartCandle(c: DashboardData["candles"][number]): ChartCandle {
  return { time: toSeconds(c.time), open: c.open, high: c.high, low: c.low, close: c.close }
}

function candleMarkers(data: DashboardData): ChartMarker[] {
  const markers: ChartMarker[] = []
  const seen = new Set<number>()
  for (const s of data.swings) {
    const t = toSeconds(s.time)
    if (!t || seen.has(t)) continue
    seen.add(t)
    const up = s.direction === "low"
    markers.push({
      time: t,
      position: up ? "belowBar" : "aboveBar",
      shape: up ? "arrowUp" : "arrowDown",
      color: up ? "#3fb68f" : "#f5c542",
      text: up ? "low" : "high",
    })
  }
  for (const b of data.bos) {
    const t = toSeconds(b.time)
    if (!t || seen.has(t)) continue
    seen.add(t)
    const bull = b.direction === "bullish"
    markers.push({
      time: t,
      position: bull ? "belowBar" : "aboveBar",
      shape: bull ? "arrowUp" : "arrowDown",
      color: b.event === "CHOCH" ? "#c792ea" : bull ? "#3fb68f" : "#e85d5d",
      text: b.event === "CHOCH" ? "CHOCH" : "BOS",
    })
  }
  return markers.sort((a, b) => a.time - b.time)
}

function waveMarkers(data: DashboardData): ChartMarker[] {
  const markers: ChartMarker[] = []
  const seen = new Set<number>()
  for (const w of data.waves) {
    const t = toSeconds(w.time)
    if (!t || seen.has(t)) continue
    seen.add(t)
    const up = w.direction === "up"
    markers.push({
      time: t,
      position: up ? "belowBar" : "aboveBar",
      shape: up ? "arrowUp" : "arrowDown",
      color: w.exhaustion ? "#ff9f43" : up ? "#4fc3f7" : "#f7788f",
      text: w.exhaustion ? "⚠" : up ? "W" : "v",
    })
  }
  return markers.sort((a, b) => a.time - b.time)
}

function liquidityLines(data: DashboardData): ChartPriceLine[] {
  const lines: ChartPriceLine[] = []
  const seen = new Set<number>()
  const push = (price: number, color: string, title: string) => {
    if (!isFinite(price) || seen.has(price) || price <= 0) return
    seen.add(price)
    lines.push({ price, color, title })
  }
  for (const l of data.liquidity) push(l.level, l.swept ? "#e85d5d" : "#7c5cff", l.swept ? `swept ${l.direction}` : `liq ${l.direction}`)
  // swing-high / swing-low clustering (EQH/EQL-ish)
  for (const s of data.swings.slice(0, 6)) {
    push(
      s.level,
      s.direction === "high" ? "#ff8a5c" : "#5cd4a0",
      s.direction === "high" ? "EQH" : "EQL"
    )
  }
  return lines
}

function microstructureLines(data: DashboardData): ChartPriceLine[] {
  const lines: ChartPriceLine[] = []
  const seen = new Set<number>()
  const push = (price: number | null | undefined, color: string, title: string) => {
    if (price == null || !isFinite(price) || price <= 0 || seen.has(price)) return
    seen.add(price)
    lines.push({ price, color, title })
  }
  const lastCandle = data.candles[data.candles.length - 1]
  if (lastCandle) push(lastCandle.close, "#f5c542", "last close")
  for (const f of data.fvgs.slice(0, 6)) {
    if (f.top != null) push(f.top, "#5cd4a0", "FVG top")
    if (f.bottom != null && f.bottom !== f.top) push(f.bottom, "#5cd4a0", "FVG bot")
  }
  for (const ob of data.orderBlocks.slice(0, 6)) {
    if (ob.top != null) push(ob.top, ob.type === "bullish" ? "#3fb68f" : "#e85d5d", `OB ${ob.type} top`)
    if (ob.bottom != null && ob.bottom !== ob.top) push(ob.bottom, ob.type === "bullish" ? "#3fb68f" : "#e85d5d", `OB ${ob.type} bot`)
  }
  return lines
}

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ interval?: string }>
}) {
  const { interval: rawInterval } = await searchParams
  const interval = rawInterval === "4h" ? "4h" : "1h"

  const data = await getDashboardData(interval)

  const summary = summarize(data)
  const rsi = rsiOfLast(data)
  const chartData = data.candles.map(toChartCandle).filter((c) => c.time > 0)

  const hmsChart = (
    <CandleChart
      title="HMS — Holographic Microstructure"
      data={chartData}
      markers={candleMarkers(data)}
      lines={microstructureLines(data)}
      height={340}
    />
  )
  const liqChart = (
    <CandleChart
      title="Liq Contour Map"
      data={chartData}
      markers={waveMarkers(data)}
      lines={liquidityLines(data)}
      height={340}
    />
  )
  const waveChart = (
    <CandleChart
      title="Market Waves Pro"
      data={chartData}
      markers={waveMarkers(data)}
      lines={[]}
      height={300}
    />
  )

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <span className="brand-mark">●</span>
          <h1>XAU/USD SMC Scanner</h1>
        </div>
        <div className="header-actions">
          <nav className="interval-toggle" aria-label="Timeframe">
            <a href="/?interval=1h" className={interval === "1h" ? "active" : ""}>1H</a>
            <a href="/?interval=4h" className={interval === "4h" ? "active" : ""}>4H</a>
          </nav>
          <RefreshButton interval={interval} />
        </div>
      </header>

      {!isConfigured() ? (
        <div className="setup-banner" role="alert">
          <h2>Supabase is not configured</h2>
          <p>
            Dashboard needs <code>NEXT_PUBLIC_SUPABASE_URL</code> and <code>NEXT_PUBLIC_SUPABASE_ANON_KEY</code>{" "}
            (anon, read-only). See <strong>README → Environment</strong> for setup, then redeploy.
          </p>
        </div>
      ) : null}

      <StatusBar data={data} />

      {data.error ? (
        <div className="error-banner" role="alert">
          Dashboard data issue: <code>{data.error}</code> — showing partial data.
        </div>
      ) : null}

      <main className="dashboard-grid">
        <section className="panel panel-hms">
          <div className="panel-chrome">
            <span className="panel-tag">STRUCTURE</span>
            <span className="panel-title">Holographic Microstructure</span>
          </div>
          <div className="panel-chart-wrap">
            {hmsChart}
            <div className="hud-overlay">
              <HudTable summary={summary} />
            </div>
          </div>
          <div className="panel-foot">BOS / CHoCH · FVG · order blocks · swings</div>
        </section>

        <section className="panel panel-liq">
          <div className="panel-chrome">
            <span className="panel-tag">LIQUIDITY</span>
            <span className="panel-title">Liq Contour Map</span>
          </div>
          <div className="panel-chart-wrap">
            {liqChart}
            <div className="hud-overlay hud-overlay-alt">
              <LiqSummary data={data} />
            </div>
          </div>
          <div className="panel-foot">PDH / PDL · EQH-EQL · liquidity zones · sweeps</div>
        </section>

        <section className="panel panel-waves">
          <div className="panel-chrome">
            <span className="panel-tag">WAVES</span>
            <span className="panel-title">Market Waves Pro</span>
          </div>
          <div className="panel-chart-wrap">
            {waveChart}
            <div className="hud-overlay">
              <WaveStatus data={data} />
            </div>
          </div>
          <div className="panel-foot">wave swings · exhaustion · RSI/momentum</div>
        </section>

        <section className="panel panel-signals">
          <div className="panel-chrome">
            <span className="panel-tag">SIGNALS</span>
            <span className="panel-title">Signal Engine / Confluence Log</span>
          </div>
          <div className="signal-feed-wrap">
            <SignalFeed signals={data.signals} />
          </div>
          <div className="panel-foot">
            Alert rule: SCAN + SWEEP + SIGNAL must agree — shown with a <strong>3-way</strong> badge
          </div>
        </section>
      </main>

      <footer className="app-footer">
        <span>XAU/USD · GC=F futures (optional spot) · cached in Supabase · {data.candles.length} candles rendered</span>
        <span>RSI(14): {rsi.toFixed(1)}</span>
      </footer>
    </div>
  )
}
