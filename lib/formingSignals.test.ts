import assert from "node:assert/strict"
import test from "node:test"
import type { LiveCandle } from "./liveCandleModel"
import type { OhlcBar } from "./indicators"
import {
  formingPo3Preview,
  formingPriceAlerts,
  formingPreviewContext,
  formingStructureRead,
} from "./formingSignals"
import { HOUR, powerOf3Fixture } from "./powerOf3.fixtures"

const NOW = Date.parse("2026-12-20T23:43:31Z")
const FORMING_SECONDS = Math.floor(NOW / 3_600_000) * 3_600

function closedBars(): OhlcBar[] {
  return Array.from({ length: 40 }, (_, index) => {
    const close = 3600 + index
    return {
      time: FORMING_SECONDS - (40 - index) * HOUR,
      open: close - 1,
      high: close + 2,
      low: close - 2,
      close,
    }
  })
}

function liveBar(bar: OhlcBar, now = NOW): LiveCandle {
  return {
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    time: new Date(bar.time * 1000).toISOString(),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: 10,
    status: "forming",
    closed: false,
    checkedAt: new Date(now).toISOString(),
  }
}

function formingFromPrevious(previous: OhlcBar, high: number, low: number): LiveCandle {
  return liveBar({
    time: FORMING_SECONDS,
    open: previous.close,
    high,
    low,
    close: previous.close + 0.5,
  })
}

test("price-only high, low, and range conditions stay provisional and are not signals", () => {
  const closed = closedBars()
  const previous = closed[closed.length - 1]
  const high = formingPriceAlerts(closed, formingFromPrevious(previous, previous.high + 1, previous.low + 1), NOW)
  assert.equal(high.length, 1)
  assert.equal(high[0].kind, "high")
  assert.equal(high[0].official, false)

  const low = formingPriceAlerts(closed, formingFromPrevious(previous, previous.high - 1, previous.low - 1), NOW)
  assert.equal(low[0]?.kind, "low")
  const range = formingPriceAlerts(closed, formingFromPrevious(previous, previous.high + 1, previous.low - 1), NOW)
  assert.equal(range[0]?.kind, "range")
  assert.equal(formingPriceAlerts(closed, formingFromPrevious(previous, previous.high - 1, previous.low + 1), NOW).length, 0)
})

test("stale, gapped-next-to-forming, invalid, and duplicate cached histories fail closed", () => {
  const closed = closedBars()
  const previous = closed[closed.length - 1]
  const live = formingFromPrevious(previous, previous.high + 1, previous.low + 1)
  const stale = closed.slice(0, -1)
  assert.equal(formingPreviewContext(stale, live, NOW).available, false)
  assert.deepEqual(formingPriceAlerts(stale, live, NOW), [])

  const invalid = closed.map((bar) => ({ ...bar }))
  invalid[3].high = invalid[3].low - 1
  assert.equal(formingPreviewContext(invalid, live, NOW).available, false)
  const invalidTime = closed.map((bar) => ({ ...bar }))
  invalidTime[3].time = Number.NaN
  assert.equal(formingPreviewContext(invalidTime, live, NOW).available, false)
  assert.equal(formingPreviewContext([...closed, { ...closed[10] }], live, NOW).available, false)
})

test("an older cached gap is explicitly truncated instead of bridged", () => {
  const closed = closedBars().filter((_, index) => index !== 5)
  const previous = closed[closed.length - 1]
  const live = formingFromPrevious(previous, previous.high + 1, previous.low + 1)
  const context = formingPreviewContext(closed, live, NOW)
  assert.equal(context.available, true)
  assert.equal(context.historyTruncated, true)
  assert.match(context.reason, /gaps were excluded/)
  assert.equal(formingPriceAlerts(closed, live, NOW)[0]?.kind, "high")
})

test("PO3 forming sweep remains pending and cannot become an official trade", () => {
  const { bars, start } = powerOf3Fixture()
  const forming = bars.find((bar) => bar.time === start + 7 * HOUR)
  assert.ok(forming)
  const closed = bars.filter((bar) => bar.time < forming.time)
  const now = start * 1000 + 7.5 * HOUR * 1000
  const preview = formingPo3Preview(closed, liveBar(forming, now), {}, now)

  assert.ok(preview)
  assert.equal(preview.status, "provisional")
  assert.equal(preview.official, false)
  assert.ok(preview.manipulation)
  assert.equal(preview.manipulation.sweepPrice, 99.6)
  assert.match(preview.reason, /forming|pending/i)
  assert.equal("trade" in preview, false)
})

test("provisional structure read is descriptive and never an official signal", () => {
  const bullish = formingStructureRead(110, 105, 100)
  assert.equal(bullish.tone, "bullish")
  assert.equal(bullish.official, false)
  assert.match(bullish.detail, /not an entry signal/)

  const bearish = formingStructureRead(90, 105, 100)
  assert.equal(bearish.tone, "bearish")
  assert.equal(bearish.official, false)

  const mixed = formingStructureRead(102, 105, 100)
  assert.equal(mixed.tone, "mixed")
  assert.equal(mixed.official, false)

  const unavailable = formingStructureRead(102, null, 100)
  assert.equal(unavailable.tone, "unavailable")
  assert.equal(unavailable.official, false)
  assert.match(unavailable.detail, /forming price alone/)
})
