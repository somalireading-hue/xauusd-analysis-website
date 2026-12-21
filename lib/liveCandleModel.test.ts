import assert from "node:assert/strict"
import test from "node:test"
import {
  normalizeLiveCandle,
  selectChartLiveCandle,
  unavailableLiveCandle,
  type LiveCandleInterval,
} from "./liveCandleModel"

const NOW = Date.parse("2026-12-20T23:43:31Z")
const FETCHED_AT = "2026-12-20T23:43:30Z"

function rawCandle(interval: LiveCandleInterval = "1h") {
  return {
    ok: true,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "twelvedata",
    fetchedAt: FETCHED_AT,
    candle: {
      symbol: "XAU/USD",
      interval,
      source: "spot",
      provider: "twelvedata",
      time: interval === "1h" ? "2026-12-20T23:00:00Z" : "2026-12-20T20:00:00Z",
      open: 3660,
      high: 3670,
      low: 3655,
      close: 3668.38,
      volume: 12,
      status: "forming",
      closed: false,
      checkedAt: FETCHED_AT,
    },
    error: null,
  }
}

test("accepts a provider-supplied forming spot candle with explicit identity", () => {
  const result = normalizeLiveCandle(rawCandle(), "1h", NOW)
  assert.equal(result.ok, true)
  assert.equal(result.candle?.status, "forming")
  assert.equal(result.candle?.closed, false)
  assert.equal(result.candle?.close, 3668.38)
})

test("accepts the 4h forming candle without changing its timeframe", () => {
  const result = normalizeLiveCandle(rawCandle("4h"), "4h", NOW)
  assert.equal(result.ok, true)
  assert.equal(result.candle?.interval, "4h")
  assert.equal(result.candle?.time, "2026-12-20T20:00:00.000Z")
})

test("rejects closed, future, mismatched, and malformed candles", () => {
  const closed = rawCandle()
  closed.candle.time = "2026-12-20T22:00:00Z"
  assert.equal(normalizeLiveCandle(closed, "1h", NOW).ok, false)

  const future = rawCandle()
  future.candle.time = "2026-12-21T23:00:00Z"
  assert.equal(normalizeLiveCandle(future, "1h", NOW).ok, false)

  const futures: any = rawCandle()
  futures.symbol = "GC=F"
  futures.source = "futures"
  futures.candle.symbol = "GC=F"
  futures.candle.source = "futures"
  assert.equal(normalizeLiveCandle(futures, "1h", NOW).ok, false)

  const wrongInterval = rawCandle("4h")
  assert.equal(normalizeLiveCandle(wrongInterval, "1h", NOW).ok, false)

  const malformed = rawCandle()
  malformed.candle.high = 3600
  assert.equal(normalizeLiveCandle(malformed, "1h", NOW).ok, false)

  const unaligned = rawCandle()
  unaligned.candle.time = "2026-12-20T23:30:00Z"
  assert.equal(normalizeLiveCandle(unaligned, "1h", NOW).ok, false)
})

test("does not overwrite a cached closed candle at the same timestamp", () => {
  const selection = selectChartLiveCandle(
    rawCandle(),
    "1h",
    [{ time: Date.parse("2026-12-20T23:00:00Z") / 1000 }],
    NOW,
  )
  assert.equal(selection.candle, null)
  assert.match(selection.error ?? "", /does not extend/)
})

test("an unavailable payload never becomes a fallback candle", () => {
  const payload = unavailableLiveCandle("1h", "provider unavailable", FETCHED_AT)
  const selection = selectChartLiveCandle(payload, "1h", [], NOW)
  assert.equal(selection.candle, null)
  assert.match(selection.error ?? "", /provider unavailable/)
})
