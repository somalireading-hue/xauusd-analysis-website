/**
 * Module 2 Combination Signal Engine — enumeration, dependency validity,
 * independent per-combination evaluation, stale-feed suppression.
 *
 * The engine must enumerate every valid combination of the evaluative
 * settings (bias variant x branch trigger/timeframe-entry), never emit
 * invalid cross-branch rows, show green/red only for genuinely open trades,
 * and suppress all signals on a stale feed.
 */
import assert from "node:assert/strict"
import test from "node:test"

import {
  addDaysDate,
  nyEpoch,
  resolveModule2Options,
  type M2Bar,
} from "../lib/module2"
import {
  enumerateModule2Combinations,
  evaluateModule2Combinations,
} from "../lib/module2Combinations"

/* ------------------------------------------------------------------ */
/* Fixture builders (same geometry pattern as lib/module2.test.ts):    */
/* prior day bullish (3630 -> 3660), quiet Asian, Judas sweep low,     */
/* 5m MSS long entry at MID+900.                                       */
/* ------------------------------------------------------------------ */

const DAY = "2026-12-21"
const PREV_DAY = "2026-12-18"
const ASIAN_START = nyEpoch(addDaysDate(DAY, -1), 19, 0)
const MID = nyEpoch(DAY, 0, 0)
const EXIT = nyEpoch(DAY, 12, 0)

function put(map: Map<number, M2Bar>, t: number, o: number, h: number, l: number, c: number) {
  map.set(t, { time: t, open: o, high: h, low: l, close: c })
}

function putDaily174(
  map: Map<number, M2Bar>,
  dateStr: string,
  spec: { open: number; close: number; high: number; low: number },
) {
  const start = nyEpoch(dateStr, 0, 0)
  const mid = (spec.high + spec.low) / 2
  for (let k = 0; k < 204; k++) put(map, start + k * 300, mid, mid, mid, mid)
  put(map, start, spec.open, spec.open, spec.open, spec.open)
  put(map, start + 144 * 300, mid, spec.high, mid, mid)
  put(map, start + 145 * 300, mid, mid, spec.low, mid)
  put(map, start + 203 * 300, spec.close, spec.close, spec.close, spec.close)
}

function sortedVals(map: Map<number, M2Bar>): M2Bar[] {
  return [...map.values()].sort((a, b) => a.time - b.time)
}

function makeLongStScenario(): Map<number, M2Bar> {
  const map = new Map<number, M2Bar>()
  const pdh = 3679.72
  const pdl = 3628.54
  for (const d of [
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11",
    "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17",
  ]) {
    putDaily174(map, d, { open: 3650, close: 3654, high: pdh, low: pdl })
  }
  putDaily174(map, PREV_DAY, { open: 3630, close: 3660, high: pdh, low: pdl })
  for (let k = 0; k < 60; k++) put(map, ASIAN_START + k * 300, 3650, 3650.5, 3649.5, 3650)
  put(map, ASIAN_START + 4 * 300, 3650, 3665, 3649.5, 3650) // ARH 3665 <= PDH
  put(map, ASIAN_START + 9 * 300, 3650, 3650.5, 3645, 3650) // ARL 3645 >= PDL
  put(map, MID, 3650, 3650.5, 3642, 3642.5) // O=3650, Judas low below ARL and O
  put(map, MID + 300, 3642.5, 3643, 3640, 3640.5)
  put(map, MID + 600, 3640.5, 3652.5, 3640.2, 3652) // MSS close above prior-3 highs + ARL
  put(map, MID + 900, 3653, 3685, 3652.8, 3682) // entry bar (next 5m open 3653)
  for (let k = 6; k < 144; k++) put(map, MID + k * 300, 3680, 3680.5, 3679.5, 3680)
  return map
}

const BASE = resolveModule2Options({ costPerOz: 0 })

test("enumeration: 40 valid combinations (10 Stophunt + 30 FVG), unique ids, dependencies respected", () => {
  const defs = enumerateModule2Combinations(BASE)
  assert.equal(defs.length, 40)
  assert.equal(new Set(defs.map((d) => d.id)).size, 40)
  const st = defs.filter((d) => d.branch === "stophunt")
  const fvg = defs.filter((d) => d.branch === "fvg")
  assert.equal(st.length, 10) // 5 bias x 2 triggers
  assert.equal(fvg.length, 30) // 5 bias x 3 timeframes x 2 entries
  for (const d of st) {
    assert.equal(d.fvgTimeframe, null)
    assert.equal(d.fvgEntry, null)
    assert.ok(d.stTrigger === "mss" || d.stTrigger === "turtle-soup")
    assert.equal(d.options.models, "stophunt")
  }
  for (const d of fvg) {
    assert.equal(d.stTrigger, null)
    assert.ok(d.fvgTimeframe != null && d.fvgEntry != null)
    assert.equal(d.options.models, "fvg")
  }
  // Manual bias expands to two concrete variants; base options carry through.
  assert.ok(defs.some((d) => d.id === "ST|manual-bullish|mss"))
  assert.ok(defs.some((d) => d.id === "FVG|manual-bearish|30m|limit-ce"))
  const sample = defs.find((d) => d.id === "FVG|prev-4h|5m|limit-ce")!
  assert.equal(sample.options.biasSource, "prev-4h")
  assert.equal(sample.options.targetMode, "ch11")
})

test("evaluation: open Stophunt MSS trade is a green BUY only for the aligned bias variant", () => {
  const bars = sortedVals(makeLongStScenario())
  // Evaluate just after the entry bar closes (entry at MID+900) -> trade open.
  const ev = evaluateModule2Combinations(bars, DAY, BASE, MID + 1200)
  assert.equal(ev.results.length, 40)
  assert.equal(ev.stale, false)

  const aligned = ev.results.find((r) => r.id === "ST|prev-daily|mss")!
  assert.equal(aligned.signal, "BUY")
  assert.equal(aligned.light, "green")
  assert.equal(aligned.status, "active")
  assert.equal(aligned.signalSince, MID + 900)
  assert.equal(aligned.trade?.direction, "bullish")
  assert.ok(aligned.reason.length > 0)

  // Counter-bias manual variant must not produce the long signal.
  const counter = ev.results.find((r) => r.id === "ST|manual-bearish|mss")!
  assert.equal(counter.signal, "NONE")
  assert.notEqual(counter.light, "green")
  assert.notEqual(counter.light, "red")
})

test("evaluation: closed trade becomes inactive grey, never a live signal", () => {
  const bars = sortedVals(makeLongStScenario())
  const ev = evaluateModule2Combinations(bars, DAY, BASE, EXIT)
  const combo = ev.results.find((r) => r.id === "ST|prev-daily|mss")!
  assert.equal(combo.signal, "NONE")
  assert.equal(combo.light, "grey")
  assert.equal(combo.status, "no-signal")
  assert.equal(combo.signalSince, MID + 900)
  assert.ok(combo.signalUntil != null && combo.signalUntil > MID + 900)
  assert.match(combo.reason, /inactive/i)
})

test("delayed feed (10–30 min old) still evaluates but is flagged delayed, never stale", () => {
  const bars = sortedVals(makeLongStScenario())
  const asOf = MID + 1200
  const ev = evaluateModule2Combinations(bars, DAY, BASE, asOf, {
    nowMs: asOf * 1000 + 20 * 60_000, // last bar at as-of is 20 min old
  })
  assert.equal(ev.stale, false)
  assert.equal(ev.delayed, true)
  // Signals remain visible in the delayed band (UI must label them delayed)…
  const aligned = ev.results.find((r) => r.id === "ST|prev-daily|mss")!
  assert.equal(aligned.signal, "BUY")
  // …and fresh data is neither delayed nor stale.
  const fresh = evaluateModule2Combinations(bars, DAY, BASE, asOf, { nowMs: asOf * 1000 + 60_000 })
  assert.equal(fresh.delayed, false)
  assert.equal(fresh.stale, false)
})

test("stale feed suppresses every combination to unavailable (no fake greens)", () => {
  const bars = sortedVals(makeLongStScenario())
  const asOf = MID + 1200
  const ev = evaluateModule2Combinations(bars, DAY, BASE, asOf, {
    nowMs: asOf * 1000 + 2 * 3_600_000,
  })
  assert.equal(ev.stale, true)
  assert.equal(ev.delayed, false)
  assert.equal(ev.results.length, 40)
  for (const r of ev.results) {
    assert.equal(r.signal, "NONE")
    assert.equal(r.status, "unavailable")
    assert.equal(r.light, "amber")
    assert.equal(r.trade, null)
  }
})

test("no bars -> every combination unavailable with an honest reason", () => {
  const ev = evaluateModule2Combinations([], DAY, BASE, EXIT)
  assert.equal(ev.results.length, 40)
  assert.equal(ev.lastBarEnd, null)
  for (const r of ev.results) {
    assert.equal(r.status, "unavailable")
    assert.match(r.reason, /No closed 5m bars/)
  }
})
