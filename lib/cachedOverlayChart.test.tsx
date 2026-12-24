import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import CandleChart, { layoutMarkers, type ChartCandle, type ZoneSpec } from "../app/components/CandleChart"
import { LiveCandleProvider } from "../app/components/LiveCandles"
import { resolveLiveChartHistory } from "./liveChart"
import { resolveDisplayedOverlays } from "./chartOverlaySync"
import type { LiveCandleHistoryBar, LiveCandlePayload } from "./liveCandleModel"
import type { ChartMarker } from "./chartMarkers"
import { LineStyle } from "lightweight-charts"

const HOUR_SEC = 3600

function providerModeFixture() {
  const nowMs = Date.now()
  const openMs = Math.floor(nowMs / 3_600_000) * 3_600_000
  const closedCount = 180
  const firstOpenMs = openMs - closedCount * 3_600_000
  const history: LiveCandleHistoryBar[] = []
  for (let i = 0; i < closedCount; i++) {
    const tMs = firstOpenMs + i * 3_600_000
    const base = 3580 + Math.sin(i / 6) * 45
    history.push({
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      time: new Date(tMs).toISOString(),
      open: Number(base.toFixed(2)),
      high: Number((base + 6).toFixed(2)),
      low: Number((base - 6).toFixed(2)),
      close: Number((base + 2).toFixed(2)),
      volume: 20,
      status: "closed",
      closed: true,
    })
  }
  const last = history[history.length - 1]
  const formingRow: LiveCandleHistoryBar = {
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    time: new Date(openMs).toISOString(),
    open: last.close,
    high: last.close + 3,
    low: last.close - 2,
    close: last.close + 1.5,
    volume: 5,
    status: "forming",
    closed: false,
  }
  history.push(formingRow)
  const fetchedAt = new Date(nowMs).toISOString()
  const payload: LiveCandlePayload = {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    fetchedAt,
    candle: {
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      time: formingRow.time,
      open: formingRow.open,
      high: formingRow.high,
      low: formingRow.low,
      close: formingRow.close,
      volume: formingRow.volume,
      status: "forming",
      closed: false,
      checkedAt: fetchedAt,
    },
    history,
    historyFresh: true,
    error: null,
  }

  // Cached closed candles lag provider by ~4 hours.
  const lastCachedSec = Math.floor(openMs / 1000) - 5 * HOUR_SEC
  const cached: ChartCandle[] = []
  for (let i = 0; i < 110; i++) {
    const t = lastCachedSec - (109 - i) * HOUR_SEC
    cached.push({ time: t, open: 3600, high: 3612, low: 3590, close: 3606 })
  }
  const resolved = resolveLiveChartHistory(cached, payload, "1h", nowMs)
  assert.equal(resolved.mode, "provider", "fixture must trigger live provider history mode")
  assert.equal(resolved.candles.length, closedCount)
  assert.ok(resolved.forming != null)

  return { cached, payload, closed: resolved.candles, formingSec: openMs / 1000, nowSec: nowMs / 1000 }
}

function baseMarkers(closed: ChartCandle[]): ChartMarker[] {
  return [
    {
      time: closed[Math.max(0, closed.length - 6)].time,
      position: "belowBar",
      shape: "circle",
      color: "#c4b5fd",
      text: "×",
      size: 0.7,
    },
  ]
}

function renderPane(
  props: Partial<Parameters<typeof CandleChart>[0]>,
  fixture: ReturnType<typeof providerModeFixture>,
) {
  return renderToStaticMarkup(
    <LiveCandleProvider initialData={{ "1h": fixture.payload }}>
      <CandleChart
        data={fixture.cached}
        liveCandleInterval="1h"
        height={300}
        {...props}
      />
    </LiveCandleProvider>,
  )
}

test("HMS overlays render in live provider mode and never show CACHED SCAN OVERLAYS HIDDEN", () => {
  const fixture = providerModeFixture()
  const lastClosed = fixture.closed[fixture.closed.length - 1].time
  const zones: ZoneSpec[] = [
    { from: fixture.closed[fixture.closed.length - 15].time, top: 3635, bottom: 3630, color: "rgba(167,139,250,0.38)", layers: 3 },
  ]
  const html = renderPane(
    {
      cachedOverlays: true,
      overlaySourceLabel: "SCAN OVERLAYS · LAST SCAN 2026-12-24 08:05 UTC",
      markers: baseMarkers(fixture.closed),
      lines: [{ price: 3632, color: "#d9d0ff", title: "BOS", lineStyle: LineStyle.Dashed }],
      zones,
      trendLines: [{ fromTime: lastClosed - 10 * 3600, fromPrice: 3620, toTime: lastClosed, toPrice: 3650 }],
    },
    fixture,
  )

  assert.match(html, /LIVE PROVIDER HISTORY · 1H/)
  assert.doesNotMatch(html, /CACHED SCAN OVERLAYS HIDDEN/)
  assert.match(html, /SCAN OVERLAYS · LAST SCAN 2026-12-24 08:05 UTC/)
  assert.match(html, /TWELVE DATA SPOT/)
})

test("Market Waves style EMA + ribbon pane labels provenance including EMA on live closed bars", () => {
  const fixture = providerModeFixture()
  const emas = [
    { color: "#22d3ee", data: [], width: 1.6, period: 20 },
    { color: "#a78bfa", data: [], width: 1.6, period: 50 },
  ]
  const ribbon = { top: [], bottom: [], topPeriod: 20, bottomPeriod: 50 }
  const html = renderPane(
    {
      cachedOverlays: true,
      overlaySourceLabel: "SCAN OVERLAYS · LAST SCAN 2026-12-24 08:05 UTC",
      markers: baseMarkers(fixture.closed),
      emas,
      ribbon,
    },
    fixture,
  )
  assert.match(html, /LIVE PROVIDER HISTORY · 1H/)
  assert.doesNotMatch(html, /CACHED SCAN OVERLAYS HIDDEN/)
  assert.match(html, /EMA ON LIVE CLOSED BARS/)
})

test("non-cached charts (PO3 / Module 2) do not render cached scan provenance tag", () => {
  const fixture = providerModeFixture()
  const html = renderPane({ markers: baseMarkers(fixture.closed) }, fixture)
  assert.doesNotMatch(html, /CACHED SCAN OVERLAYS HIDDEN/)
  assert.doesNotMatch(html, /SCAN OVERLAYS/)
})

test("mobile-width marker layout keeps resolved scan markers on drawn bars", () => {
  const fixture = providerModeFixture()
  const lastClosed = fixture.closed[fixture.closed.length - 1].time
  // Mix exact provider bar times with slightly off-grid cached scan times in window.
  const inputMarkers: ChartMarker[] = [
    { time: fixture.closed[120].time, position: "belowBar", shape: "circle", color: "#c4b5fd", text: "×", size: 0.7 },
    { time: fixture.closed[125].time + 45, position: "aboveBar", shape: "circle", color: "#ffffff", text: "×", size: 0.7 },
    { time: fixture.closed[150].time, position: "aboveBar", shape: "circle", color: "#ff2a6d", text: "SWEPT", size: 0.8 },
    { time: lastClosed - 3600, position: "belowBar", shape: "arrowUp", color: "#22d3ee", text: "Bull", size: 1 },
    { time: lastClosed - 7200, position: "aboveBar", shape: "circle", color: "#ef4444", text: "R", size: 0.9 },
  ]
  // Exact pipeline from CandleChart: resolve display markers for closed bars,
  // then run layoutMarkers on the bars rendered across series + liveSeries.
  const display = resolveDisplayedOverlays({ markers: inputMarkers }, fixture.closed, fixture.formingSec, true)
  const resolved = layoutMarkers(display.markers, [...fixture.closed, {
    time: fixture.formingSec,
    open: 3642.92,
    high: 3643.92,
    low: 3640.98,
    close: 3641.21,
  }], 380)

  assert.ok(resolved.length >= 4, "markers must remain after label layout on narrow mobile widths")
  const allowed = new Set(fixture.closed.map((b) => b.time))
  for (const m of resolved) {
    assert.ok(allowed.has(Number(m.time)), `placed marker time ${m.time} is a closed bar on the series`)
  }
})
