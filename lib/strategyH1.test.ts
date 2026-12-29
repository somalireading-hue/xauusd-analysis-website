import assert from "node:assert/strict"
import test from "node:test"

import { buildH1Series, isMarketClosure, type StrategyH1Bar } from "./strategyH1"
import type { SpotBar } from "./ctraderSpot"

const HOUR = 3600

function minutes(startSec: number, count: number, price = 3600): SpotBar[] {
  return Array.from({ length: count }, (_, i) => ({
    time: startSec + i * 60,
    open: price + i,
    high: price + i + 1.5,
    low: price + i - 1.5,
    close: price + i + 0.5,
    volume: 1,
  }))
}

function hour(tsIso: string): SpotBar {
  const t = Math.floor(Date.parse(tsIso) / 1000)
  return { time: t, open: 100, high: 110, low: 90, close: 105, volume: 7 }
}

const T0 = Math.floor(Date.parse("2026-12-29T10:00:00Z") / 1000)

test("rolls complete M1 hours into closed H1 bars", () => {
  const now = (T0 + 3 * HOUR) * 1000
  const series = buildH1Series(
    { stored: [], m1: [...minutes(T0, 60), ...minutes(T0 + HOUR, 60)] },
    { nowMs: now },
  )
  assert.equal(series.closed.length, 2)
  assert.equal(series.closed[0].ts, "2026-12-29T10:00:00.000Z")
  assert.equal(series.closed[0].o, 3600)
  assert.equal(series.closed[0].c, 3600 + 59 + 0.5)
  assert.equal(series.closed[0].minutes, 60)
  assert.equal(series.closed[0].derived, true)
  assert.equal(series.forming, null)
})

test("keeps the forming hour out of the closed series", () => {
  const now = (T0 + HOUR + 25 * 60) * 1000 // 11:25 UTC, hour 11 forming
  const series = buildH1Series(
    { stored: [], m1: [...minutes(T0, 60), ...minutes(T0 + HOUR, 25)] },
    { nowMs: now },
  )
  assert.equal(series.closed.length, 1)
  assert.equal(series.forming?.ts, "2026-12-29T11:00:00.000Z")
  assert.equal(series.forming?.minutes, 25)
  assert.equal(series.forming?.forming, true)
  assert.equal(series.health.formingMinutes, 25)
})

test("never fabricates a bar from a sparse hour", () => {
  const now = (T0 + 3 * HOUR) * 1000
  const series = buildH1Series(
    { stored: [], m1: [...minutes(T0, 60), ...minutes(T0 + HOUR, 10)] },
    { nowMs: now },
  )
  assert.equal(series.closed.length, 1)
  assert.equal(series.health.derivedBars, 1)
})

test("stored broker H1 wins over a rolled-up duplicate", () => {
  const now = (T0 + 3 * HOUR) * 1000
  const series = buildH1Series(
    { stored: [hour("2026-12-29T10:00:00Z")], m1: minutes(T0, 60) },
    { nowMs: now },
  )
  assert.equal(series.closed.length, 1)
  const bar = series.closed[0] as StrategyH1Bar
  assert.equal(bar.derived, false)
  assert.equal(bar.c, 105)
  assert.equal(bar.minutes, 60)
  assert.equal(series.health.storedBars, 1)
  assert.equal(series.health.derivedBars, 0)
})

test("classifies weekend closures separately from real data gaps", () => {
  // 2026-12-25 Fri 20:00 UTC → weekend → market closure.
  assert.equal(isMarketClosure(Math.floor(Date.parse("2026-12-25T20:00:00Z") / 1000)), true)
  // 2026-12-26 is a Saturday.
  assert.equal(isMarketClosure(Math.floor(Date.parse("2026-12-26T12:00:00Z") / 1000)), true)
  // Tuesday 13:00 UTC on an open day is NOT a closure — missing hours are a data gap.
  assert.equal(isMarketClosure(Math.floor(Date.parse("2026-12-29T13:00:00Z") / 1000)), false)

  const now = (T0 + 5 * HOUR) * 1000
  const series = buildH1Series(
    {
      stored: [hour("2026-12-29T10:00:00Z"), hour("2026-12-29T13:00:00Z")],
      m1: [],
    },
    { nowMs: now },
  )
  assert.equal(series.health.gaps.length, 1)
  assert.equal(series.health.gaps[0].hours, 2)
  assert.equal(series.health.gaps[0].kind, "data")
})

test("reports the newest tick and last closed bar", () => {
  const now = (T0 + 2 * HOUR) * 1000
  const series = buildH1Series(
    { stored: [], m1: minutes(T0, 60) },
    { nowMs: now },
  )
  assert.equal(series.health.lastClosedAt, "2026-12-29T10:00:00.000Z")
  assert.equal(series.health.lastTickAt, "2026-12-29T11:00:00.000Z")
  assert.equal(series.health.sourceError, null)
})

test("honours the history window", () => {
  const now = (T0 + 10 * HOUR) * 1000
  const stored = Array.from({ length: 6 }, (_, i) =>
    hour(new Date((T0 + i * HOUR) * 1000).toISOString()),
  )
  const series = buildH1Series({ stored, m1: [] }, { nowMs: now, history: 3 })
  assert.equal(series.closed.length, 3)
  assert.equal(series.health.closedBars, 3)
})

test("real-world Christmas regression: stale stored H1 + live M1 rollup", () => {
  // Reproduces the 2026-12-28/29 production state: stored broker H1 stops at
  // 24 Dec 18:00 (then the market closes), the M1 feed resumes at 27 Dec 23:00
  // and keeps writing every minute. The chart must end on a live bar, not a
  // four-day-old candle with a lone dot beside it.
  const stored = Array.from({ length: 30 }, (_, i) =>
    hour(new Date(Date.parse("2026-12-23T13:00:00Z") + i * HOUR * 1000).toISOString()),
  )
  const resume = Math.floor(Date.parse("2026-12-27T23:00:00Z") / 1000)
  const now = (resume + 22 * HOUR + 25 * 60) * 1000 // 28 Dec 21:25 UTC
  const m1 = [
    ...minutes(resume, 59), // 23:00 hour, 59 of 60 minutes
    ...Array.from({ length: 21 }, (_, h) => minutes(resume + (h + 2) * HOUR, 60)).flat(),
  ]

  const series = buildH1Series({ stored, m1 }, { nowMs: now })

  assert.ok(series.forming, "a forming bar must exist")
  assert.equal(series.forming?.ts, "2026-12-28T21:00:00.000Z")
  assert.equal(series.health.derivedBars, 21)
  assert.equal(series.closed[series.closed.length - 1].ts, "2026-12-28T20:00:00.000Z")

  // 28 Dec 22:00 is missing from the M1 feed while the market is open → data gap.
  const afterGap = buildH1Series(
    {
      stored,
      m1: [...minutes(resume, 59), ...Array.from({ length: 21 }, (_, h) => minutes(resume + (h + 2) * HOUR, 60)).flat()],
    },
    { nowMs: (resume + 26 * HOUR) * 1000 },
  )
  assert.equal(afterGap.health.gaps.at(-1)?.kind, "data")

  // The Christmas closure itself is classified as market closure, not data loss.
  const christmas = buildH1Series({ stored, m1: minutes(resume, 59) }, { nowMs: (resume + 2 * HOUR) * 1000 })
  const gap = christmas.health.gaps.at(-1)
  assert.equal(gap?.kind, "market")
  assert.ok((gap?.hours ?? 0) >= 70)
})
