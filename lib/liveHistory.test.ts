import assert from "node:assert/strict"
import test from "node:test"

import { resolveLiveChartHistory } from "./liveChart"
import {
  normalizeLiveCandle,
  selectLiveHistory,
  type LiveCandle,
  type LiveCandleHistoryBar,
  type LiveCandlePayload,
} from "./liveCandleModel"

const NOW = Date.parse("2026-12-20T23:43:31Z")
const FETCHED_AT = "2026-12-20T23:43:30Z"

function historyBar(time: string, status: "closed" | "forming", close = 3668.38): LiveCandleHistoryBar {
  return {
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    time,
    open: 3660,
    high: 3670,
    low: 3655,
    close,
    volume: 12,
    status,
    closed: status === "closed",
  }
}

function formingCandle(bar: LiveCandleHistoryBar): LiveCandle {
  return {
    ...bar,
    status: "forming",
    closed: false,
    checkedAt: FETCHED_AT,
  }
}

function payloadWith(history: LiveCandleHistoryBar[], candle: LiveCandle | null = null): LiveCandlePayload {
  const latest = history[history.length - 1]
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    fetchedAt: FETCHED_AT,
    candle: candle ?? (latest?.status === "forming" ? formingCandle(latest) : null),
    history,
    historyTruncated: false,
    historyFresh: true,
    error: null,
  }
}

function validPayload(): LiveCandlePayload {
  return payloadWith([
    historyBar("2026-12-20T22:00:00Z", "closed"),
    historyBar("2026-12-20T23:00:00Z", "forming"),
  ])
}

test("validated history keeps closed rows separate from the current forming row", () => {
  const normalized = normalizeLiveCandle(validPayload(), "1h", NOW)
  assert.equal(normalized.ok, true)
  assert.equal(normalized.history?.length, 2)
  assert.equal(normalized.candle?.status, "forming")
  const selected = selectLiveHistory(normalized, "1h", NOW)
  assert.equal(selected.ok, true)
  assert.equal(selected.closed.length, 1)
  assert.equal(selected.forming?.time, "2026-12-20T23:00:00.000Z")
  assert.equal(selected.asOf, Date.parse(FETCHED_AT))
})

test("a fresh closed-only provider window is valid but has no live forming candle", () => {
  const now = Date.parse("2026-12-20T23:02:00Z")
  const fetchedAt = "2026-12-20T23:02:00Z"
  const payload = {
    ...validPayload(),
    fetchedAt,
    candle: null,
    history: [
      historyBar("2026-12-20T21:00:00Z", "closed"),
      historyBar("2026-12-20T22:00:00Z", "closed"),
    ],
  }
  const selected = selectLiveHistory(payload, "1h", now)
  assert.equal(selected.ok, true)
  assert.equal(selected.closed.length, 2)
  assert.equal(selected.forming, null)
})

test("stale, duplicate, mismatched, and wrong-identity history fails closed", () => {
  const stale = selectLiveHistory(validPayload(), "1h", NOW + 6 * 60_000)
  assert.equal(stale.ok, false)
  assert.match(stale.error ?? "", /stale|invalid/i)

  const duplicate = validPayload()
  duplicate.history = [...duplicate.history!, duplicate.history![0]]
  assert.equal(normalizeLiveCandle(duplicate, "1h", NOW).ok, false)

  const mismatch = validPayload()
  mismatch.candle = { ...mismatch.candle!, close: 3669 }
  assert.equal(normalizeLiveCandle(mismatch, "1h", NOW).ok, false)

  const futures: any = validPayload()
  futures.symbol = "GC=F"
  futures.source = "futures"
  assert.equal(normalizeLiveCandle(futures, "1h", NOW).ok, false)
})

test("provider history wins at its timestamps and never duplicates a forming bar", () => {
  const cached = [
    { time: Date.parse("2026-12-20T21:00:00Z") / 1000, open: 3600, high: 3610, low: 3590, close: 3605 },
    // Even if a bad cache contains the current row, it is not closed history.
    { time: Date.parse("2026-12-20T23:00:00Z") / 1000, open: 3600, high: 3610, low: 3590, close: 3605 },
  ]
  const resolved = resolveLiveChartHistory(cached, validPayload(), "1h", NOW)
  assert.equal(resolved.mode, "provider")
  assert.deepEqual(resolved.candles.map((bar) => bar.time), [
    Date.parse("2026-12-20T21:00:00Z") / 1000,
    Date.parse("2026-12-20T22:00:00Z") / 1000,
  ])
  assert.equal(resolved.forming?.time, "2026-12-20T23:00:00.000Z")
  assert.equal(resolved.candles.some((bar) =>
    resolved.forming ? bar.time === Date.parse(resolved.forming.time) / 1000 : false,
  ), false)
})

test("cached context is dropped when it would bridge a history gap", () => {
  const cached = [
    { time: Date.parse("2026-12-20T19:00:00Z") / 1000, open: 3600, high: 3610, low: 3590, close: 3605 },
    { time: Date.parse("2026-12-20T21:00:00Z") / 1000, open: 3600, high: 3610, low: 3590, close: 3605 },
  ]
  const resolved = resolveLiveChartHistory(cached, validPayload(), "1h", NOW)
  assert.equal(resolved.mode, "provider")
  assert.deepEqual(resolved.candles.map((bar) => bar.time), [
    Date.parse("2026-12-20T22:00:00Z") / 1000,
  ])
  assert.equal(resolved.cachedPrefix, false)
})

test("invalid history cannot fall back to its forming candle or an old cached price", () => {
  const invalid = validPayload()
  invalid.history = [...invalid.history!, invalid.history![0]]
  const resolved = resolveLiveChartHistory([], invalid, "1h", NOW)
  assert.equal(resolved.mode, "cached-stale")
  assert.equal(resolved.forming, null)
  assert.match(resolved.error ?? "", /duplicate/i)

  const stale = resolveLiveChartHistory([], validPayload(), "1h", NOW + 6 * 60_000)
  assert.equal(stale.mode, "cached-stale")
  assert.equal(stale.forming, null)
  assert.match(stale.error ?? "", /stale|invalid/i)
})

test("missing history filters an incomplete cached row instead of presenting it as closed", () => {
  const resolved = resolveLiveChartHistory([
    { time: Date.parse("2026-12-20T23:00:00Z") / 1000, open: 3660, high: 3670, low: 3655, close: 3668 },
  ], undefined, "1h", NOW)
  assert.equal(resolved.mode, "loading")
  assert.equal(resolved.candles.length, 0)
  assert.equal(resolved.forming, null)
})
