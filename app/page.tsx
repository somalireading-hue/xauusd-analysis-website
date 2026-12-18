import type { DashboardData } from "@/lib/types"
import CandleChart, {
  type ChartCandle,
  type ChartMarker,
  type ChartPriceLine,
  type ZoneSpec,
  type ChartEMA,
  type RibbonSpec,
} from "@/app/components/CandleChart"
import { HudTable, StatusBar, WaveStatus, LiqSummary, ConfluenceLights, FeedBadge, ScanMeta } from "@/app/components/panels"
import SpotTicker from "@/app/components/SpotTicker"
import SignalLog from "@/app/components/SignalLog"
import RefreshButton from "@/app/components/RefreshButton"
import { getDashboardData } from "@/lib/fetch"
import { summarize, rsiOfLast } from "@/lib/summary"
import { toSeconds, emaOf, tailBars } from "@/lib/indicators"
import { isConfigured } from "@/lib/supabase"
import { LineStyle } from "lightweight-charts"

export const dynamic = "force-dynamic"

const MAX_BARS = 110

function toChartCandle(c: DashboardData["candles"][number]): ChartCandle {
  return { time: toSeconds(c.time), open: c.open, high: c.high, low: c.low, close: c.close }
}

function latestChartTime(candles: ChartCandle[]): number {
  return candles.length ? candles[candles.length - 1].time : 0
}

/* ---------------- HMS zones (order blocks + FVGs) ------------------ */

function hmsZones(data: DashboardData, lastTime: number): ZoneSpec[] {
  const zones: ZoneSpec[] = []
  const fmt = (t: string | null | undefined): number | undefined => {
    if (!t) return undefined
    const s = toSeconds(t)
    return s > 0 && s <= lastTime ? s : undefined
  }
  // FVG (lighter fill)
  for (const f of data.fvgs.slice(0, 6)) {
    if (f.top == null || f.bottom == null || f.top === f.bottom) continue
    const from = fmt(f.time)
    const bull = f.direction === "bullish"
    zones.push({
      from,
      top: Math.max(f.top, f.bottom),
      bottom: Math.min(f.top, f.bottom),
      color: bull ? "rgba(0, 240, 255, 0.10)" : "rgba(255, 42, 109, 0.10)",
    })
  }
  // Order blocks (stronger fill)
  for (const ob of data.orderBlocks.slice(0, 6)) {
    if (ob.top == null || ob.bottom == null || ob.top === ob.bottom) continue
    if (ob.active === false) continue
    const from = fmt(ob.time)
    const bull = ob.type === "bullish"
    zones.push({
      from,
      top: Math.max(ob.top, ob.bottom),
      bottom: Math.min(ob.top, ob.bottom),
      color: bull ? "rgba(0, 240, 255, 0.16)" : "rgba(255, 42, 109, 0.16)",
    })
  }
  return zones
}

function hmsMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
  const seen = new Set<number>()
  const markers: ChartMarker[] = []
  for (const s of data.swings.slice(0, 16)) {
    const t = toSeconds(s.time)
    if (!t || t > lastTime || seen.has(t)) continue
    seen.add(t)
    const up = s.direction === "low"
    markers.push({
      time: t,
      position: up ? "belowBar" : "aboveBar",
      shape: up ? "arrowUp" : "arrowDown",
      color: up ? "#2dd4bf" : "#f5c542",
    })
  }
  for (const b of data.bos.slice(0, 10)) {
    const t = toSeconds(b.time)
    if (!t || t > lastTime || seen.has(t)) continue
    seen.add(t)
    const bull = b.direction === "bullish"
    markers.push({
      time: t,
      position: bull ? "belowBar" : "aboveBar",
      shape: bull ? "arrowUp" : "arrowDown",
      color: b.event === "CHOCH" ? "#c792ea" : bull ? "#2dd4bf" : "#fb7185",
      text: b.event === "CHOCH" ? "CHoCH" : "BOS",
    })
  }
  return markers.sort((a, b) => a.time - b.time)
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
      color: b.event === "CHOCH" ? "#c792ea" : bull ? "#2dd4bf" : "#fb7185",
      lineStyle: LineStyle.Dashed,
      title: b.event === "CHOCH" ? "CHoCH" : "BOS",
    })
  }
  return lines
}

/* ---------------- Liquidity bands ---------------- */

function liquidityZones(data: DashboardData): ZoneSpec[] {
  const zones: ZoneSpec[] = []
  for (const l of data.liquidity.slice(0, 10)) {
    if (!isFinite(l.level) || l.level <= 0) continue
    // tolerance scales with the level — fixed $-wide band around the pool
    const tol = Math.max(l.level * 0.0011, 5)
    const high = l.direction === "high"
    const swept = l.swept
    zones.push({
      band: true,
      top: l.level + tol,
      bottom: l.level - tol,
      color: high
        ? swept
          ? "rgba(245, 158, 11, 0.08)"
          : "rgba(245, 158, 11, 0.18)"
        : swept
          ? "rgba(59, 130, 246, 0.08)"
          : "rgba(59, 130, 246, 0.18)",
    })
  }
  return zones
}

function liquidityLines(data: DashboardData): ChartPriceLine[] {
  const lines: ChartPriceLine[] = []
  const seen = new Set<number>()
  const push = (price: number | null | undefined, color: string, title: string, dashed = true) => {
    if (price == null || !isFinite(price) || price <= 0) return
    const key = Math.round(price * 100)
    if (seen.has(key)) return
    seen.add(key)
    lines.push({ price, color, lineStyle: dashed ? LineStyle.Dashed : LineStyle.Solid, title })
  }
  const prev = data.previousHighLow[0]
  if (prev) {
    push(prev.previous_high, prev.broken_high ? "#fb7185" : "#f59e0b", "PDH")
    push(prev.previous_low, prev.broken_low ? "#fb7185" : "#3b82f6", "PDL")
  }
  // EQH / EQL — latest clustered swing high / low in the rendered range
  const lastHigh = data.swings.find((s) => s.direction === "high")
  const lastLow = data.swings.find((s) => s.direction === "low")
  if (lastHigh) push(lastHigh.level, "#ff8a5c", "EQH")
  if (lastLow) push(lastLow.level, "#5cd4a0", "EQL")
  return lines
}

function liquidityMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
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
    })
  }
  return markers.sort((a, b) => a.time - b.time)
}

/* ---------------- Waves ---------------- */

function emaSeries(candles: ChartCandle[], period: number): Array<{ time: number; value: number }> {
  return emaOf(candles, period)
}

function waveMarkers(data: DashboardData, lastTime: number): ChartMarker[] {
  const seen = new Set<number>()
  const markers: ChartMarker[] = []
  for (const w of data.waves.slice(0, 12)) {
    const t = toSeconds(w.time)
    if (!t || t > lastTime || seen.has(t)) continue
    seen.add(t)
    const up = w.direction === "up"
    markers.push({
      time: t,
      position: up ? "belowBar" : "aboveBar",
      shape: up ? "arrowUp" : "arrowDown",
      color: w.exhaustion ? "#ff9f43" : up ? "#22d3ee" : "#f472b6",
      text: w.exhaustion ? "EXH" : up ? "W" : "v",
    })
  }
  return markers.sort((a, b) => a.time - b.time)
}

/* ---------------- Page ---------------- */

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

  const valid = data.candles
    .filter((c) => c && isFinite(c.open) && isFinite(c.high) && isFinite(c.low) && isFinite(c.close))
  const chartData = tailBars(valid.map(toChartCandle).filter((c) => c.time > 0), MAX_BARS)
  const lastTime = latestChartTime(chartData)

  // spot ticker inputs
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

  // EMAs + ribbon — computed on the rendered (tail) candles
  const ema20 = emaSeries(chartData, 20)
  const ema50 = emaSeries(chartData, 50)
  const ribbon: RibbonSpec | null =
    ema20.length && ema50.length
      ? {
          top: ema20,
          bottom: ema50,
          topColor: "rgba(34, 211, 238, 0.32)",
          bottomColor: "rgba(167, 139, 250, 0.30)",
        }
      : null
  const waveEmas: ChartEMA[] = [
    { color: "#22d3ee", data: ema20, width: 1.5, title: "EMA 20" },
    { color: "#a78bfa", data: ema50, width: 1.5, title: "EMA 50" },
  ]

  const hmsZonesData = hmsZones(data, lastTime)
  const hmsMarkersData = hmsMarkers(data, lastTime)
  const hmsLinesData = hmsLines(data, lastTime)
  const liquidityZonesData = liquidityZones(data)
  const liquidityLinesData = liquidityLines(data)
  const liquidityMarkersData = liquidityMarkers(data, lastTime)
  const waveMarkersData = waveMarkers(data, lastTime)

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
            (anon, read-only). See <strong>README → Environment</strong>, then redeploy.
          </p>
        </div>
      ) : null}

      <StatusBar data={data} />

      {data.error ? (
        <div className="error-banner" role="alert">
          Dashboard data issue: <code>{data.error}</code> — showing partial data.
        </div>
      ) : null}

      <main className="pane-grid">
        {/* ---------------- PANE 1 — HMS ---------------- */}
        <section className="pane pane-hms" id="hms">
          <div className="pane-head">
            <span className="pane-tag">01</span>
            <h2 className="pane-title">Holographic Microstructure</h2>
            <span className="pane-hint">OB · FVG · BOS/CHoCH</span>
          </div>
          <div className="pane-body">
            <CandleChart
              title="HMS — Holographic Microstructure"
              data={chartData}
              markers={hmsMarkersData}
              lines={hmsLinesData}
              zones={hmsZonesData}
              height={360}
            />
            <HudTable summary={summary} rsi={rsi} />
          </div>
          <div className="pane-foot">Order blocks · FVGs · swing points · BOS / CHoCH structure lines</div>
        </section>

        {/* ---------------- PANE 2 — Liquidity ---------------- */}
        <section className="pane pane-liq" id="liquidity">
          <div className="pane-head">
            <span className="pane-tag">02</span>
            <h2 className="pane-title">Liquidity Contour Map</h2>
            <span className="pane-hint">PDH/PDL · EQH/EQL</span>
          </div>
          <div className="pane-body">
            <CandleChart
              title="Liq Contour Map"
              data={chartData}
              markers={liquidityMarkersData}
              lines={liquidityLinesData}
              zones={liquidityZonesData}
              height={360}
            />
            <LiqSummary data={data} />
          </div>
          <div className="pane-foot">Concentration bands · swept-level markers · previous-day levels</div>
        </section>

        {/* ---------------- PANE 3 — Waves ---------------- */}
        <section className="pane pane-waves" id="waves">
          <div className="pane-head">
            <span className="pane-tag">03</span>
            <h2 className="pane-title">Market Waves Pro</h2>
            <span className="pane-hint">EMA20 / EMA50 ribbon</span>
          </div>
          <div className="pane-body">
            <CandleChart
              title="Market Waves Pro"
              data={chartData}
              markers={waveMarkersData}
              emas={waveEmas}
              ribbon={ribbon}
              height={330}
            />
            <WaveStatus data={data} />
          </div>
          <div className="pane-foot">Dual-EMA ribbon · momentum swings · exhaustion flags</div>
        </section>

        {/* ---------------- PANE 4 — Signal Engine ---------------- */}
        <section className="pane pane-signals" id="signals">
          <div className="pane-head">
            <span className="pane-tag">04</span>
            <h2 className="pane-title">Signal Engine // 3-Way Confluence</h2>
            <ConfluenceLights data={data} />
          </div>
          <div className="signal-feed-wrap">
            <SignalLog signals={data.signals} />
          </div>
          <div className="pane-foot">Alert rule: SCAN + SWEEP + SIGNAL must agree — neon rows carry a 3/3 badge</div>
        </section>
      </main>

      <footer className="ops-footer">
        <span>XAU/USD · {data.symbol} futures · cached in Supabase · {chartData.length} candles rendered · {interval.toUpperCase()}</span>
        <span>RSI(14) {rsi.toFixed(1)} · {summary.struct} · {summary.flow}</span>
      </footer>
    </div>
  )
}
