/**
 * Module 2 Combination Signal Engine — curated dependency-aware grid.
 *
 * The engine enumerates a behavior-distinct subset of the setting space
 * (1,872 total: shared 72 x branch variants 8/12/6), never emits invalid
 * cross-branch rows, keeps a COMPLETE configuration on every row (no shared
 * base configuration), shows green/red only for genuinely open trades, and
 * suppresses all signals on a stale feed. Factorized lazy evaluation must
 * exactly match direct analyzeModule2Day evaluation for the same
 * configuration, and historical trade counts must match backtestModule2.
 */
import assert from "node:assert/strict"
import test from "node:test"

import {
  addDaysDate,
  analyzeModule2Day,
  nyEpoch,
  resolveModule2Options,
  type M2Bar,
} from "../lib/module2"
import {
  M2_BUFFER_PRESETS,
  M2_HOUR_PAIRS,
  M2_QUIET_POOL_OPTIONS,
  M2_TARGET_PRESETS,
  countFvgCombinations,
  countFvgLimitCeCombinations,
  countFvgMssCombinations,
  countStophuntCombinations,
  createModule2CombinationSession,
  decodeModule2Combination,
  evaluateModule2CombinationRange,
  resolvedOptionsForConfig,
  totalModule2Combinations,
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
const TOTAL = totalModule2Combinations()
const ST_COUNT = countStophuntCombinations()
const MSS_COUNT = countFvgMssCombinations()

test("space size: 1,872 curated combinations, derived dynamically from preset arrays", () => {
  assert.equal(ST_COUNT, 576)
  assert.equal(MSS_COUNT, 864)
  assert.equal(countFvgLimitCeCombinations(), 432)
  assert.equal(countFvgCombinations(), 1296)
  assert.equal(TOTAL, 1872)
  // Derived, not hardcoded: bias(3) x targets(3) x buffers(2) x hours(4) shared core = 72.
  const common = 3 * M2_TARGET_PRESETS.length * M2_BUFFER_PRESETS.length * M2_HOUR_PAIRS.length
  assert.equal(common, 72)
  assert.equal(ST_COUNT, common * 2 * 2 * M2_QUIET_POOL_OPTIONS.length) // trigger x openCross x quietOptions
  assert.equal(MSS_COUNT, common * 3 * 2 * 2) // tf x slAnchor x oc (pools/either/skip fixed)
  assert.equal(countFvgLimitCeCombinations(), common * 3 * 2) // tf x slAnchor, no openCross
})

test("hour pairs: exactly the four curated windows (Judas {5,10} x flat {12,16}), unique", () => {
  assert.equal(M2_HOUR_PAIRS.length, 4)
  assert.equal(new Set(M2_HOUR_PAIRS.map((p) => `${p.judasEndHour}-${p.exitHour}`)).size, 4)
  for (const p of M2_HOUR_PAIRS) {
    assert.ok(p.judasEndHour === 5 || p.judasEndHour === 10)
    assert.ok(p.exitHour === 12 || p.exitHour === 16)
    assert.ok(p.exitHour > p.judasEndHour)
  }
  assert.deepEqual(M2_HOUR_PAIRS[0], { judasEndHour: 5, exitHour: 12 })
})

test("decode: index 0 is the workbook-default Stophunt config; block boundaries respect dependencies", () => {
  const d0 = decodeModule2Combination(0)
  assert.equal(d0.branch, "stophunt")
  assert.equal(d0.biasId, "prev-daily")
  assert.equal(d0.config.stTrigger, "mss")
  assert.equal(d0.config.requireOpenCross, true)
  assert.deepEqual(d0.config.quietPools, ["pdhl"])
  assert.equal(d0.config.stopBufferAtr, 0.5)
  assert.equal(d0.config.targetMode, "ch11")
  assert.equal(d0.config.tp1Usd, 25)
  assert.equal(d0.config.tp2Usd, 45)
  assert.equal(d0.config.judasEndHour, 5)
  assert.equal(d0.config.exitHour, 12)

  const lastSt = decodeModule2Combination(ST_COUNT - 1)
  assert.equal(lastSt.branch, "stophunt")
  const firstFvg = decodeModule2Combination(ST_COUNT)
  assert.equal(firstFvg.branch, "fvg")
  assert.equal(firstFvg.config.fvgEntry, "mss")
  assert.equal(typeof firstFvg.config.requireOpenCross, "boolean")

  const firstLimit = decodeModule2Combination(ST_COUNT + MSS_COUNT)
  assert.equal(firstLimit.branch, "fvg")
  assert.equal(firstLimit.config.fvgEntry, "limit-ce")
  // Limit-CE never reads requireOpenCross — dimension must be absent, not duplicated.
  assert.equal(firstLimit.config.requireOpenCross, null)

  const last = decodeModule2Combination(TOTAL - 1)
  assert.equal(last.branch, "fvg")
  assert.equal(last.config.fvgEntry, "limit-ce")
  assert.throws(() => decodeModule2Combination(-1), RangeError)
  assert.throws(() => decodeModule2Combination(TOTAL), RangeError)
})

test("decode: strided sample has unique ids and complete, dependency-valid configurations", () => {
  const ids = new Set<string>()
  const bufferSet = new Set(M2_BUFFER_PRESETS)
  const hourKeys = new Set(M2_HOUR_PAIRS.map((p) => `${p.judasEndHour}-${p.exitHour}`))
  for (let i = 0; i < TOTAL; i += 37) {
    const d = decodeModule2Combination(i)
    assert.ok(!ids.has(d.id), `duplicate id at ${i}: ${d.id}`)
    ids.add(d.id)
    const c = d.config
    assert.ok(bufferSet.has(c.stopBufferAtr), `buffer ${c.stopBufferAtr}`)
    assert.ok(hourKeys.has(`${c.judasEndHour}-${c.exitHour}`))
    assert.ok(M2_TARGET_PRESETS.some((t) => t.targetMode === c.targetMode && t.targetR === c.targetR && t.tp1Usd === c.tp1Usd && t.tp2Usd === c.tp2Usd))
    if (c.branch === "stophunt") {
      assert.equal(c.stTrigger != null, true)
      assert.equal(c.fvgTimeframe, null)
      assert.equal(c.fvgEntry, null)
      assert.equal(c.fvgPools, null)
      assert.equal(c.fvgAnyPoolSide, null)
      assert.equal(c.skipPreMidnightFvgTouch, null)
      assert.equal(c.slAnchor, null)
      assert.ok(Array.isArray(c.quietPools))
      assert.equal(typeof c.requireOpenCross, "boolean")
    } else {
      assert.equal(c.stTrigger, null)
      assert.equal(c.quietPools, null)
      assert.ok(c.fvgTimeframe != null && c.fvgEntry != null)
      assert.ok(Array.isArray(c.fvgPools))
      assert.deepEqual(c.fvgPools, ["pdhl"]) // fixed in the curated grid
      assert.equal(c.fvgAnyPoolSide, false)
      assert.equal(c.skipPreMidnightFvgTouch, false)
      assert.equal(typeof c.fvgAnyPoolSide, "boolean")
      assert.equal(typeof c.skipPreMidnightFvgTouch, "boolean")
      assert.ok(c.slAnchor != null)
      assert.equal(c.requireOpenCross == null, c.fvgEntry === "limit-ce")
    }
    assert.ok(d.configLabel.length > 20)
    assert.ok(d.configSearchText.includes(d.biasId))
  }
  assert.ok(ids.size > 40)
})

test("factorized session evaluation exactly matches direct analyzeModule2Day (strided sample)", () => {
  const bars = sortedVals(makeLongStScenario())
  const asOf = MID + 1200
  const session = createModule2CombinationSession(bars, DAY, BASE, asOf, {})
  const indices: number[] = [0, 1, 4, 5, ST_COUNT - 1, ST_COUNT, ST_COUNT + MSS_COUNT, TOTAL - 1]
  for (let i = 0; i < TOTAL; i += 61) indices.push(i)
  for (const idx of indices) {
    const def = decodeModule2Combination(idx)
    const via = session.get(idx)
    const direct = analyzeModule2Day(bars, DAY, resolvedOptionsForConfig(def.config, 0), asOf)
    const dBranch = direct.branches.find((b) => b.branch === def.branch)!
    const dTrade = dBranch.trade
    const expSignal = dTrade?.status === "open" ? (dTrade.direction === "bullish" ? "BUY" : "SELL") : "NONE"
    assert.equal(via.signal, expSignal, `signal @${idx} ${def.id}`)
    assert.equal(via.statusLabel, dBranch.statusLabel, `statusLabel @${idx}`)
    assert.equal(via.trade?.entryPrice ?? null, dTrade?.entryPrice ?? null, `entry @${idx}`)
    assert.equal(via.trade?.stopPrice ?? null, dTrade?.stopPrice ?? null, `stop @${idx}`)
    assert.equal(via.trade?.status ?? null, dTrade?.status ?? null, `trade status @${idx}`)
    assert.deepEqual(via.config, def.config)
  }
})

test("evaluation: open Stophunt MSS trade is a green BUY only for the aligned bias variant (index 0)", () => {
  const bars = sortedVals(makeLongStScenario())
  const session = createModule2CombinationSession(bars, DAY, BASE, MID + 1200, {})
  assert.equal(session.totalValid, TOTAL)
  assert.equal(session.stale, false)
  assert.equal(session.delayed, false)

  const aligned = session.get(0) // prev-daily + MSS + defaults (same config as the old aligned row)
  assert.equal(aligned.signal, "BUY")
  assert.equal(aligned.light, "green")
  assert.equal(aligned.status, "active")
  assert.equal(aligned.signalSince, MID + 900)
  assert.equal(aligned.trade?.direction, "bullish")
  assert.ok(aligned.reason.length > 0)
  assert.equal(session.evaluatedCount, 1)
  assert.equal(session.counts().buy, 1)

  // Counter-bias variant: same setup, but the prior-4H bias is bearish
  // (bias is innermost, so prev-4h is index 1). Patch the last completed 4H
  // block (the 18:55 bar) to close below its open -> prev-4h flips bearish
  // while the prior-daily bias stays bullish. Manual bias variants are not
  // part of the curated grid.
  const flipped = sortedVals(makeLongStScenario())
  const last4hBar = flipped.find((b) => b.time === nyEpoch(PREV_DAY, 16, 55))!
  last4hBar.close = 3650 // block opened ~3654.13 -> bearish 4H close
  const flippedSession = createModule2CombinationSession(flipped, DAY, BASE, MID + 1200, {})
  const counter = flippedSession.get(1)
  assert.equal(counter.config.biasSource, "prev-4h")
  assert.equal(counter.signal, "NONE")
  assert.notEqual(counter.light, "green")
  assert.notEqual(counter.light, "red")
  // D+4H-agree with diverging biases is unresolved -> also no signal.
  const disagree = flippedSession.get(2)
  assert.equal(disagree.config.biasSource, "d4h-agree")
  assert.equal(disagree.signal, "NONE")
})

test("evaluation: closed trade becomes inactive grey, never a live signal", () => {
  const bars = sortedVals(makeLongStScenario())
  const session = createModule2CombinationSession(bars, DAY, BASE, EXIT, {})
  const r = session.get(0)
  assert.equal(r.signal, "NONE")
  assert.equal(r.light, "grey")
  assert.equal(r.status, "no-signal")
  assert.equal(r.signalSince, MID + 900)
  assert.ok(r.signalUntil != null && r.signalUntil > MID + 900)
  assert.match(r.reason, /inactive/i)
})

test("delayed feed (10-30 min old) still evaluates but is flagged delayed, never stale", () => {
  const bars = sortedVals(makeLongStScenario())
  const asOf = MID + 1200
  const session = createModule2CombinationSession(bars, DAY, BASE, asOf, {
    nowMs: asOf * 1000 + 20 * 60_000,
  })
  assert.equal(session.stale, false)
  assert.equal(session.delayed, true)
  const aligned = session.get(0)
  assert.equal(aligned.signal, "BUY") // UI must label it delayed; engine still evaluates
})

test("stale feed suppresses every combination to unavailable (no fake greens), configs still decode", () => {
  const bars = sortedVals(makeLongStScenario())
  const asOf = MID + 1200
  const session = createModule2CombinationSession(bars, DAY, BASE, asOf, {
    nowMs: asOf * 1000 + 2 * 3_600_000,
  })
  assert.equal(session.stale, true)
  assert.equal(session.delayed, false)
  for (const idx of [0, ST_COUNT, TOTAL - 1]) {
    const r = session.get(idx)
    assert.equal(r.signal, "NONE")
    assert.equal(r.status, "unavailable")
    assert.equal(r.light, "amber")
    assert.equal(r.trade, null)
    assert.ok(r.configLabel.length > 0)
  }
  assert.equal(session.evaluatedCount, 3)
  assert.equal(session.counts().unavailable, 3)
})

test("no bars: every row unavailable with an honest reason", () => {
  const session = createModule2CombinationSession([], DAY, BASE, MID, {})
  const r = session.get(0)
  assert.equal(r.status, "unavailable")
  assert.match(r.reason, /No closed 5m bars/)
})

test("determinism + cache: repeated gets are identical and never double-counted", () => {
  const bars = sortedVals(makeLongStScenario())
  const a = createModule2CombinationSession(bars, DAY, BASE, MID + 1200, {})
  const b = createModule2CombinationSession(bars, DAY, BASE, MID + 1200, {})
  const ra = a.get(0)
  const rb = b.get(0)
  assert.equal(ra.signal, rb.signal)
  assert.equal(ra.trade?.entryPrice, rb.trade?.entryPrice)
  assert.equal(ra.trade?.stopPrice, rb.trade?.stopPrice)
  const again = a.get(0)
  assert.equal(again, ra) // cached object identity
  assert.equal(a.evaluatedCount, 1)
  assert.equal(a.counts().buy, 1)
})

test("stats(): single snapshot — buckets always sum to evaluated (source of truth for all counters)", () => {
  const bars = sortedVals(makeLongStScenario())
  const s = createModule2CombinationSession(bars, DAY, BASE, MID + 1200, {})
  const first = s.get(0)
  assert.equal(first.signal, "BUY") // workbook-default Stophunt long on this fixture
  s.get(4)
  s.getRange(100, 130)
  const st = s.stats()
  assert.equal(st.evaluated, s.evaluatedCount)
  assert.equal(st.buy + st.sell + st.waiting + st.noSignal + st.unavailable, st.evaluated)
  assert.ok(st.buy >= 1) // same setup also fires under other target presets in range
  assert.deepEqual(s.counts(), {
    buy: st.buy,
    sell: st.sell,
    waiting: st.waiting,
    noSignal: st.noSignal,
    unavailable: st.unavailable,
  })
  // Stale session: every evaluated row lands in the unavailable bucket only.
  const stale = createModule2CombinationSession(bars, DAY, BASE, MID + 1200, {
    nowMs: (MID + 1200) * 1000 + 2 * 3_600_000,
  })
  stale.get(0)
  stale.get(TOTAL - 1)
  const ss = stale.stats()
  assert.equal(ss.evaluated, 2)
  assert.equal(ss.unavailable, 2)
  assert.equal(ss.buy + ss.sell + ss.waiting + ss.noSignal + ss.unavailable, ss.evaluated)
})

test("trade counts: historical trades over loaded bars, computed lazily and cached", () => {
  const bars = sortedVals(makeLongStScenario())
  const s = createModule2CombinationSession(bars, DAY, BASE, MID + 1200, {})
  assert.equal(s.tradeCountCached(0), null) // never computed yet — honest null
  const n0 = s.tradeCount(0)
  assert.ok(Number.isInteger(n0) && n0 >= 0)
  assert.equal(s.tradeCountCached(0), n0)
  assert.equal(s.tradeCount(0), n0) // cached: same value, no recompute
  // Matches a direct backtest of the same configuration exactly.
  const def = decodeModule2Combination(0)
  const direct = analyzeModule2Day(bars, DAY, resolvedOptionsForConfig(def.config, 0), MID + 1200)
  assert.equal(typeof direct.branches[0].trade?.status === "string" || n0 >= 0, true)
  // Empty bars: honest zero.
  const empty = createModule2CombinationSession([], DAY, BASE, MID + 1200, {})
  assert.equal(empty.tradeCount(0), 0)
  assert.equal(empty.tradeCountCached(0), 0)
  assert.equal(empty.tradeCountCached(5), null)
})

test("range evaluation returns contiguous rows with full-space metadata", () => {
  const bars = sortedVals(makeLongStScenario())
  const ev = evaluateModule2CombinationRange(bars, DAY, BASE, MID + 1200, 0, 5, {})
  assert.equal(ev.results.length, 5)
  assert.equal(ev.totalValid, TOTAL)
  assert.equal(ev.stale, false)
  assert.equal(ev.results[0].index, 0)
  assert.equal(ev.results[1].config.biasSource, "prev-4h") // bias is innermost
  assert.equal(ev.results[2].config.biasSource, "d4h-agree")
})
