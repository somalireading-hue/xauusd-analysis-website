import assert from "node:assert/strict"
import test from "node:test"
import { normalizeLiveCandle } from "./liveCandleModel"
import { normalizeProvisionalAnalysis } from "./provisionalModel"

const NOW = Date.parse("2026-12-20T23:43:31Z")
const FETCHED_AT = "2026-12-20T23:43:30Z"
const CANDLE_TIME = "2026-12-20T23:00:00Z"

function rawPayload() {
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    fetchedAt: FETCHED_AT,
    candle: {
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      time: CANDLE_TIME,
      open: 3660,
      high: 3670,
      low: 3655,
      close: 3668.38,
      volume: 12,
      status: "forming",
      closed: false,
      checkedAt: FETCHED_AT,
    },
    provisional: {
      ok: true,
      status: "provisional",
      official: false,
      symbol: "XAU/USD",
      interval: "1h",
      source: "spot",
      provider: "twelvedata",
      fetchedAt: FETCHED_AT,
      candleTime: CANDLE_TIME,
      lastClosedTime: "2026-12-20T22:00:00Z",
      closedCandleCount: 30,
      dataRows: 31,
      historyGaps: 0,
      historyTruncated: false,
      indicators: { close: 3668.38, ema20: 3650, ema50: 3640, rsi: 55.5, atr: 12.3 },
      provisionalSignals: [{
        symbol: "XAU/USD",
        interval: "1h",
        time: CANDLE_TIME,
        type: "SCAN",
        direction: "bullish",
        message: "Provisional BOS condition",
        confluence: { scan: true, sweep: false, signal: false },
        event_id: "SCAN:1:bullish",
        event_time: "2026-12-20T22:30:00Z",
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

test("accepts real provisional engine output without making it official", () => {
  const result = normalizeLiveCandle(rawPayload(), "1h", NOW)
  assert.equal(result.ok, true)
  assert.equal(result.provisional?.ok, true)
  assert.equal(result.provisional?.official, false)
  assert.equal(result.provisional?.indicators?.rsi, 55.5)
  assert.equal(result.provisional?.provisionalSignals[0]?.status, "provisional")
  assert.equal(result.provisional?.provisionalSignals[0]?.official, false)
})

test("successive forming closes update the provisional close and indicators", () => {
  const first = rawPayload()
  const second = rawPayload()
  second.candle.close = 3670.12
  second.candle.high = 3672
  second.provisional.indicators.close = 3670.12
  second.provisional.indicators.rsi = 61.2
  const firstResult = normalizeLiveCandle(first, "1h", NOW)
  const secondResult = normalizeLiveCandle(second, "1h", NOW)
  assert.notEqual(firstResult.provisional?.indicators?.close, secondResult.provisional?.indicators?.close)
  assert.equal(secondResult.provisional?.indicators?.close, 3670.12)
  assert.equal(secondResult.provisional?.indicators?.rsi, 61.2)
})

test("mismatched, stale, or officially labelled analysis fails closed without hiding the candle", () => {
  const wrongTime = rawPayload()
  wrongTime.provisional.candleTime = "2026-12-20T22:00:00Z"
  const wrongTimeResult = normalizeLiveCandle(wrongTime, "1h", NOW)
  assert.equal(wrongTimeResult.ok, true)
  assert.equal(wrongTimeResult.provisional?.ok, false)
  assert.equal(wrongTimeResult.provisional?.provisionalSignals.length, 0)

  const stale = rawPayload()
  stale.provisional.lastClosedTime = "2026-12-20T21:00:00Z"
  assert.equal(normalizeLiveCandle(stale, "1h", NOW).provisional?.ok, false)

  const official = rawPayload()
  official.provisional.official = true
  const officialResult = normalizeLiveCandle(official, "1h", NOW)
  assert.equal(officialResult.ok, true)
  assert.equal(officialResult.provisional?.ok, false)

  const officialRow = rawPayload()
  officialRow.provisional.provisionalSignals[0].official = true
  assert.equal(normalizeLiveCandle(officialRow, "1h", NOW).provisional?.ok, false)
})

test("invalid OHLC and invalid indicator values never pass the browser boundary", () => {
  const invalidCandle = rawPayload()
  invalidCandle.candle.high = 3600
  const candleResult = normalizeLiveCandle(invalidCandle, "1h", NOW)
  assert.equal(candleResult.ok, false)
  assert.equal(candleResult.candle, null)

  const invalidIndicator = rawPayload()
  invalidIndicator.provisional.indicators.rsi = 101
  const indicatorResult = normalizeLiveCandle(invalidIndicator, "1h", NOW)
  assert.equal(indicatorResult.ok, true)
  assert.equal(indicatorResult.provisional?.ok, false)
  assert.equal(indicatorResult.provisional?.indicators, null)
})

test("4h provisional output preserves timeframe and four-hour adjacency", () => {
  const raw = rawPayload()
  const candleTime = "2026-12-20T20:00:00Z"
  raw.interval = "4h"
  raw.candle.interval = "4h"
  raw.candle.time = candleTime
  raw.provisional.interval = "4h"
  raw.provisional.candleTime = candleTime
  raw.provisional.lastClosedTime = "2026-12-20T16:00:00Z"
  raw.provisional.provisionalSignals[0].interval = "4h"
  raw.provisional.provisionalSignals[0].time = candleTime
  raw.provisional.provisionalSignals[0].event_time = "2026-12-20T19:00:00Z"
  const result = normalizeLiveCandle(raw, "4h", NOW)
  assert.equal(result.ok, true)
  assert.equal(result.provisional?.ok, true)
  assert.equal(result.provisional?.interval, "4h")
  assert.equal(result.provisional?.lastClosedTime, "2026-12-20T16:00:00.000Z")
})

test("the provisional normalizer rejects a candle at its exact close boundary", () => {
  const payload = rawPayload().provisional
  const result = normalizeProvisionalAnalysis(payload, "1h", {
    timeMs: Date.parse(CANDLE_TIME),
    close: 3668.38,
    fetchedAt: FETCHED_AT,
  }, Date.parse(CANDLE_TIME) + 3_600_000)
  assert.equal(result.ok, false)
  assert.equal(result.official, false)
  assert.deepEqual(result.provisionalSignals, [])
})
