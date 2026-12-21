import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import FormingCandlePanel from "../app/components/FormingCandlePanel"
import { LiveCandleProvider } from "../app/components/LiveCandles"
import { normalizeLiveCandle, type LiveCandlePayload } from "./liveCandleModel"
import type { OhlcBar } from "./indicators"

function payload(): LiveCandlePayload {
  const now = Date.now()
  const open = Math.floor(now / 3_600_000) * 3_600_000
  const fetchedAt = new Date(now).toISOString()
  const candleTime = new Date(open).toISOString()
  return {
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
      time: candleTime,
      open: 3660,
      high: 3670,
      low: 3655,
      close: 3668.38,
      volume: 12,
      status: "forming",
      closed: false,
      checkedAt: fetchedAt,
    },
    provisional: {
      ok: true,
      status: "provisional",
      official: false,
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      fetchedAt,
      candleTime,
      lastClosedTime: new Date(open - 3_600_000).toISOString(),
      closedCandleCount: 30,
      dataRows: 31,
      historyGaps: 0,
      historyTruncated: false,
      indicators: { close: 3668.38, ema20: 3650, ema50: 3640, rsi: 55.5, atr: 12.3 },
      provisionalSignals: [{
        symbol: "XAU/USD",
        interval: "1h",
        time: candleTime,
        type: "SCAN",
        direction: "bullish",
        message: "Provisional BOS condition",
        confluence: { scan: true, sweep: false, signal: false },
        event_id: "SCAN:1:bullish",
        event_time: new Date(open - 1_800_000).toISOString(),
        agreement: false,
        status: "provisional",
        official: false,
        candleStatus: "forming",
      }],
      error: null,
    },
    error: null,
  }
}

function renderPanel(raw: LiveCandlePayload, closedCandles: OhlcBar[] = []) {
  const normalized = normalizeLiveCandle(raw, "1h")
  return renderToStaticMarkup(
    <LiveCandleProvider initialData={{ "1h": normalized }}>
      <FormingCandlePanel interval="1h" closedCandles={closedCandles} po3ClosedCandles={[]} />
    </LiveCandleProvider>,
  )
}

test("panel renders service indicators and provisional rows despite a stale cache", () => {
  const html = renderPanel(payload())
  assert.match(html, /Provisional live preview/)
  assert.match(html, /PROVISIONAL · NOT AN OFFICIAL SIGNAL/)
  assert.match(html, /\$3668\.38/)
  assert.match(html, /3650\.00/)
  assert.match(html, /55\.5/)
  assert.match(html, /P\? SCAN/)
  assert.match(html, /Provisional BOS condition/)
  assert.match(html, /Cached closed history is stale, misaligned, invalid, or duplicated/)
})

test("panel shows an honest unavailable state instead of fabricated indicators", () => {
  const raw = payload()
  raw.provisional = {
    ...raw.provisional!,
    ok: false,
    indicators: null,
    provisionalSignals: [],
    error: "Provisional engine unavailable",
  }
  const html = renderPanel(raw)
  assert.match(html, /Provisional engine unavailable/)
  assert.doesNotMatch(html, /3650\.00/)
  assert.doesNotMatch(html, /P\? SCAN/)
})

test("panel gives an objective structure read and explains disconnected cached history", () => {
  const now = Date.now()
  const formingOpen = Math.floor(now / 3_600_000) * 3_600_000
  const staleTime = formingOpen / 1000 - 48 * 3_600
  const closed: OhlcBar[] = [{
    time: staleTime,
    open: 3600,
    high: 3610,
    low: 3590,
    close: 3605,
  }]
  const html = renderPanel(payload(), closed)

  assert.match(html, /PROVISIONAL MARKET READ/)
  assert.match(html, /Provisional bullish structure/)
  assert.match(html, /not an entry signal/)
  assert.match(html, /CACHE THROUGH/)
  assert.match(html, /Supplemental cached-history previews are disabled/)
  assert.match(html, /48 intervals later/)
})
