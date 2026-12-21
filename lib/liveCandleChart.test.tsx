import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import CandleChart from "../app/components/CandleChart"
import { LiveCandleProvider } from "../app/components/LiveCandles"
import {
  unavailableLiveCandle,
  type LiveCandlePayload,
} from "./liveCandleModel"

function formingPayload(): LiveCandlePayload {
  const now = Date.now()
  const open = Math.floor(now / 3_600_000) * 3_600_000
  const fetchedAt = new Date(now).toISOString()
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
      time: new Date(open).toISOString(),
      open: 3660,
      high: 3670,
      low: 3655,
      close: 3668.38,
      volume: 12,
      status: "forming",
      closed: false,
      checkedAt: fetchedAt,
    },
    error: null,
  }
}

function renderChart(payload: LiveCandlePayload) {
  const closedTime = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000
  return renderToStaticMarkup(
    <LiveCandleProvider initialData={{ "1h": payload }}>
      <CandleChart
        data={[{ time: closedTime / 1000, open: 3650, high: 3660, low: 3648, close: 3657.47 }]}
        liveCandleInterval="1h"
      />
    </LiveCandleProvider>,
  )
}

test("forming mode labels provider OHLC, market, timeframe, and freshness", () => {
  const html = renderChart(formingPayload())
  assert.match(html, /FORMING XAU\/USD 1H · TWELVE DATA SPOT/)
  assert.match(html, /O 3660\.00 · H 3670\.00 · L 3655\.00 · C 3668\.38/)
  assert.match(html, /FORMING · FETCHED .* UTC · BAR OPEN .* UTC/)
  assert.doesNotMatch(html, /LIVE XAU\/USD/)
})

test("forming mode shows an honest empty state instead of a cached quote", () => {
  const html = renderChart(unavailableLiveCandle("1h", "No forming candle is currently available"))
  assert.match(html, /No forming candle is currently available/)
  assert.match(html, /— —/)
  assert.doesNotMatch(html, /\$3,657\.47/)
  assert.doesNotMatch(html, /\$3,668\.38/)
})
