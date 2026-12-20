import assert from "node:assert/strict"
import test from "node:test"

import { dedupeMarkers, type ChartMarker } from "../lib/chartMarkers.ts"
import { buildSignalMarkers } from "../lib/signalMarkers.ts"
import type { DashboardData, SignalRow, SwingRow } from "../lib/types.ts"

const T0 = Date.UTC(2026, 0, 1, 0, 0, 0) / 1000
const T1 = T0 + 3600
const T2 = T1 + 3600
const T3 = T2 + 3600
const iso = (time: number) => new Date(time * 1000).toISOString()
const chart = [{ time: T1 }, { time: T2 }, { time: T3 }]

function signal(
  type: SignalRow["type"],
  time: number | string,
  direction: SignalRow["direction"] = "bullish",
  confluence: SignalRow["confluence"] = { scan: true, sweep: true, signal: true },
): SignalRow {
  return {
    symbol: "GC=F",
    interval: "1h",
    time: typeof time === "number" ? iso(time) : time,
    type,
    direction,
    message: `${type} test event`,
    confluence,
  }
}

function swing(time: number, direction: SwingRow["direction"] = "low"): SwingRow {
  return {
    symbol: "GC=F",
    interval: "1h",
    time: iso(time),
    direction,
    level: 4000,
  }
}

function dashboard(signals: SignalRow[], swings: SwingRow[] = []): DashboardData {
  return {
    configured: true,
    symbol: "GC=F",
    interval: "1h",
    candles: [],
    swings,
    bos: [],
    orderBlocks: [],
    fvgs: [],
    liquidity: [],
    waves: [],
    signals,
    previousHighLow: [],
    scan: null,
    backtests: [],
    paperPositions: [],
    paperAccounts: [],
    error: null,
  }
}

test("real SCAN, SWEEP and SIGNAL rows produce same-bar markers without swings", () => {
  const markers = buildSignalMarkers(
    dashboard([
      signal("SCAN", T2),
      signal("SWEEP", T2, "bearish"),
      signal("SIGNAL", T2, "bullish"),
    ]),
    chart,
  )

  assert.equal(markers.length, 3)
  assert.deepEqual(markers.map((marker) => marker.text), ["3/3", "SCAN", "SWEEP"])
  assert.ok(markers.every((marker) => marker.time === T2))
  assert.equal(markers[0].shape, "arrowUp")
  assert.equal(markers[0].position, "belowBar")
})

test("specific signals replace a generic swing only on the same bar", () => {
  const markers = buildSignalMarkers(
    dashboard(
      [signal("SIGNAL", T2)],
      [swing(T1, "low"), swing(T2, "high"), swing(T3, "low")],
    ),
    chart,
  )

  assert.deepEqual(markers.map((marker) => marker.text), ["BULL", "3/3", "BULL"])
  assert.deepEqual(markers.map((marker) => marker.time), [T1, T2, T3])
})

test("invalid and off-chart signal timestamps are not snapped onto visible candles", () => {
  const markers = buildSignalMarkers(
    dashboard([
      signal("SCAN", T0),
      signal("SWEEP", T2 + 7200),
      signal("SIGNAL", "not-a-date"),
      signal("SIGNAL", T2, null),
    ]),
    chart,
  )

  assert.equal(markers.length, 1)
  assert.equal(markers[0].time, T2)
  assert.equal(markers[0].text, "3/3")
  assert.equal(markers[0].shape, "circle")
  assert.equal(markers[0].position, "inBar")
  assert.deepEqual(buildSignalMarkers(dashboard([signal("SCAN", T2)]), []), [])
})

test("chart normalization retains distinct same-time markers and removes exact duplicates", () => {
  const markers: ChartMarker[] = [
    { time: T2, position: "aboveBar", shape: "square", color: "#60a5fa", text: "SCAN" },
    { time: T2, position: "inBar", shape: "circle", color: "#f5c542", text: "SWEEP" },
    { time: T2, position: "belowBar", shape: "arrowUp", color: "#2dd4bf", text: "3/3" },
  ]

  const normalized = dedupeMarkers([...markers, { ...markers[0] }])
  assert.equal(normalized.length, 3)
  assert.deepEqual(normalized.map((marker) => marker.text), ["SCAN", "SWEEP", "3/3"])
})

test("live Supabase-shaped SCAN and SWEEP rows both survive normalization", () => {
  const time = Date.UTC(2026, 11, 19, 4, 0, 0) / 1000
  const confluence = { scan: true, sweep: true, signal: false }
  const markers = buildSignalMarkers(
    dashboard([
      signal("SCAN", "2026-12-19 04:00:00+00", "bearish", confluence),
      signal("SWEEP", "2026-12-19 04:00:00+00", "bearish", confluence),
    ]),
    [{ time }],
  )

  const normalized = dedupeMarkers(markers)
  assert.equal(normalized.length, 2)
  assert.deepEqual(normalized.map((marker) => marker.text), ["SCAN", "SWEEP"])
})

test("chart normalization sorts markers and rejects invalid timestamps", () => {
  const marker: ChartMarker = {
    time: T2,
    position: "aboveBar",
    shape: "circle",
    color: "#ffffff",
    text: "TEST",
  }
  const normalized = dedupeMarkers([
    marker,
    { ...marker, time: Number.NaN },
    { ...marker, time: -1 },
    { ...marker, time: T1 },
  ])

  assert.deepEqual(normalized.map((item) => Number(item.time)), [T1, T2])
})
