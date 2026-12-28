/**
 * Live 5m forming candle — M1→5m aggregation used by the shared live-candle
 * poller (cTrader database path). Proves: complete buckets close, the
 * current partial bucket forms with real minute data, incomplete past
 * buckets never masquerade as closed, and the 5m interval is registered.
 */
import assert from "node:assert/strict"
import test from "node:test"

import { aggregateM1Buckets, type SpotBar } from "../lib/ctraderSpot"
import {
  LIVE_CANDLE_INTERVALS,
  LIVE_CANDLE_INTERVAL_SECONDS,
  isLiveCandleInterval,
  normalizeLiveCandle,
} from "../lib/liveCandleModel"

test("5m is a registered live-candle interval worth 300 seconds", () => {
  assert.deepEqual([...LIVE_CANDLE_INTERVALS], ["5m", "1h", "4h"])
  assert.equal(LIVE_CANDLE_INTERVAL_SECONDS["5m"], 300)
  assert.equal(isLiveCandleInterval("5m"), true)
  assert.equal(isLiveCandleInterval("15m"), false)
})

function m1(time: number, close: number): SpotBar {
  return {
    time,
    open: close,
    high: close + 0.5,
    low: close - 0.5,
    close,
    volume: 1,
    fetched_at: new Date(time * 1000).toISOString(),
  }
}

test("aggregateM1Buckets(300): complete 5m buckets close, current bucket forms", () => {
  const base = 1_700_000_100 // aligned to 300s? force alignment below
  const start = Math.floor(base / 300) * 300
  const bars: SpotBar[] = []
  // Two complete buckets before `start`, then a partial current bucket.
  for (let b = -2; b < 0; b++) {
    for (let m = 0; m < 5; m++) bars.push(m1(start + b * 300 + m * 60, 100 + b + m * 0.1))
  }
  // Current bucket: 3 of 5 minutes present.
  for (let m = 0; m < 3; m++) bars.push(m1(start + m * 60, 200 + m))
  const nowMs = (start + 180) * 1000 // 3 minutes into the current bucket

  const agg = aggregateM1Buckets(bars, 300, nowMs)
  assert.equal(agg.closed.length, 2)
  assert.equal(agg.closed[0].time, start - 600)
  assert.equal(agg.closed[1].time, start - 300)
  assert.equal(agg.forming?.time, start)
  assert.equal(agg.forming?.close, 202) // last minute's close — real data, never fabricated
  assert.equal(agg.formingMinutes, 3)
})

test("aggregateM1Buckets(300): an incomplete PAST bucket is not reported closed", () => {
  const start = Math.floor(1_700_000_100 / 300) * 300
  const bars: SpotBar[] = []
  // Past bucket missing one minute (gap) — must not close.
  for (let m = 0; m < 4; m++) bars.push(m1(start - 300 + m * 60, 100 + m))
  for (let m = 0; m < 5; m++) bars.push(m1(start - 600 + m * 60, 90 + m))
  const agg = aggregateM1Buckets(bars, 300, (start + 60) * 1000)
  assert.equal(agg.closed.length, 1)
  assert.equal(agg.closed[0].time, start - 600)
  assert.equal(agg.forming, null) // no minutes in current bucket yet
})

test("normalizeLiveCandle passes through a validated sourceM1Time, rejects garbage", () => {
  const start = Math.floor(1_700_000_100 / 300) * 300
  const nowMs = (start + 360) * 1000 // 1 min after the closed bar ends
  const fetchedAt = new Date(nowMs).toISOString()
  const sourceM1Iso = new Date((start + 240) * 1000).toISOString()
  const mkPayload = (_extra: Record<string, unknown>) => ({
    ok: true,
    symbol: "XAU/USD",
    interval: "5m",
    source: "spot",
    provider: "ctrader",
    fetchedAt,
    candle: null,
    history: [
      {
        symbol: "XAU/USD",
        interval: "5m",
        source: "spot",
        provider: "ctrader",
        time: new Date(start * 1000).toISOString(),
        open: 100,
        high: 101,
        low: 99,
        close: 100.5,
        volume: 5,
        status: "closed",
        closed: true,
      },
    ],
    historyFresh: true,
    error: null,
    ..._extra,
  })

  const ok = normalizeLiveCandle(mkPayload({ sourceM1Time: sourceM1Iso }), "5m", nowMs)
  assert.equal(ok.ok, true)
  assert.equal(ok.sourceM1Time, sourceM1Iso)

  const bad = normalizeLiveCandle(mkPayload({ sourceM1Time: "not-a-date" }), "5m", nowMs)
  assert.equal(bad.ok, true)
  assert.equal(bad.sourceM1Time, null)

  const absent = normalizeLiveCandle(mkPayload({}), "5m", nowMs)
  assert.equal(absent.sourceM1Time, null)
})
