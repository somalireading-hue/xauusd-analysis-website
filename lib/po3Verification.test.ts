/**
 * PO3 verification suite (Part 3 of the FPT/ICT/PO3 assignment).
 * Deterministic synthetic scenarios with hand-computed expectations.
 * Complements lib/powerOf3.test.ts (happy-path lifecycle + mirror).
 */
import test from "node:test"
import assert from "node:assert/strict"

import { analyzePowerOf3, type PowerOf3Session } from "./powerOf3"
import { HOUR, day, po3Bar, powerOf3Fixture } from "./powerOf3.fixtures"
import type { OhlcBar } from "./indicators"

type Opts = Parameters<typeof analyzePowerOf3>[1]

function getSession(bars: OhlcBar[], asOf: number, key = "2026-12-14", options: Opts = {}): { result: ReturnType<typeof analyzePowerOf3>; session: PowerOf3Session } {
  const result = analyzePowerOf3(bars, { asOf, ...options })
  const found = result.sessions.find((s) => s.key === key)
  assert.ok(found, `missing session ${key}; have ${result.sessions.map((s) => s.key).join(",")}`)
  return { result, session: found }
}

function mutatedFixture(): { bars: OhlcBar[]; start: number; asOf: number } {
  const f = powerOf3Fixture()
  return { bars: f.bars.map((b) => ({ ...b })), start: f.start, asOf: f.asOf }
}
// current-day bar i (0-based from session open) lives at global index 24+i, time start+i*HOUR
const cur = (i: number) => 24 + i

test("PO3 manipulation without reclaim: M awaiting-reclaim, no entry, no distribution", () => {
  const { bars, start } = mutatedFixture()
  // Bar7 sweeps below the range (low 99.6) but closes at 100.1, below the range low ~100.3: no reclaim.
  bars[cur(7)] = po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100.1)
  bars[cur(8)] = po3Bar(start + 8 * HOUR, 100.1, 100.6, 99.9, 100)
  bars[cur(9)] = po3Bar(start + 9 * HOUR, 100, 100.4, 99.8, 100.1)
  const truncated = bars.slice(0, cur(9) + 1)
  const { session } = getSession(truncated, (start + 10 * HOUR) * 1000)
  assert.equal(session.manipulation?.status, "awaiting-reclaim")
  assert.equal(session.manipulation?.sweepPrice, 99.6)
  assert.equal(session.manipulation?.reclaimTime, null)
  assert.equal(session.trade, null)
  assert.equal(session.distribution, null)
  assert.equal(session.status, "watching")
})

test("PO3 reclaim before entry hour: D can confirm early but entry stays gated to the 10:00 open", () => {
  const { bars, start, asOf } = mutatedFixture()
  bars[cur(7)] = po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100.1) // sweep, no same-bar reclaim
  bars[cur(8)] = po3Bar(start + 8 * HOUR, 100.1, 101.6, 100, 101.5) // reclaim close >100.3 and > range high 101.4 (D)
  bars[cur(9)] = po3Bar(start + 9 * HOUR, 101.5, 101.8, 101.2, 101.6)
  bars[cur(10)] = po3Bar(start + 10 * HOUR, 101.6, 102, 101.3, 101.8)
  const { session } = getSession(bars, asOf)
  assert.equal(session.manipulation?.reclaimTime, start + 8 * HOUR)
  assert.equal(session.distribution?.time, start + 8 * HOUR, "D confirms on the reclaim close, before entry hour")
  assert.equal(session.trade?.time, start + 10 * HOUR, "entry gated to the 10:00 open, never the 09:00 open")
  assert.equal(session.trade?.price, 101.6)
})

test("PO3 missing candle inside accumulation window: A fails with missing-candle reason, no manufactured trade", () => {
  const { bars, start, asOf } = mutatedFixture()
  const withGap = bars.filter((_, i) => i !== cur(4))
  const { session } = getSession(withGap, asOf, "2026-12-14", { debug: true })
  assert.equal(session.trade, null)
  const windows = session.debug?.accumulationWindows ?? []
  assert.ok(
    windows.some((w) => w.failReasons.some((r) => /missing candle/.test(r))),
    `expected a missing-candle failure; got ${JSON.stringify(windows.map((w) => w.failReasons))}`,
  )
  assert.ok(start > 0)
})

test("PO3 missing session-open bar: the whole session is skipped (never fabricated)", () => {
  const { bars, asOf } = mutatedFixture()
  const withGap = bars.filter((_, i) => i !== cur(0))
  const result = analyzePowerOf3(withGap, { asOf })
  assert.ok(!result.sessions.some((s) => s.key === "2026-12-14"), "session without its open bar must not appear")
})

test("PO3 forming entry candle cannot confirm an entry (status ready, trade null)", () => {
  const { bars, start } = mutatedFixture()
  const { session } = getSession(bars, (start + 10 * HOUR + 1800) * 1000) // bar10 still forming
  assert.equal(session.trade, null)
  assert.equal(session.status, "ready")
  assert.match(session.reason, /still forming/)
})

test("PO3 first sweep stands: a deeper later wick before entry does not rewrite M", () => {
  const { bars, start, asOf } = mutatedFixture()
  bars[cur(8)] = po3Bar(start + 8 * HOUR, 101, 101.4, 99.4, 101.2) // deeper than 99.6, after same-bar reclaim at bar7
  const { session } = getSession(bars, asOf)
  assert.equal(session.manipulation?.time, start + 7 * HOUR)
  assert.equal(session.manipulation?.sweepPrice, 99.6)
  assert.equal(session.manipulation?.price, 99.6)
})

test("PO3 stop traded through between reclaim and entry invalidates the entry", () => {
  const { bars, start, asOf } = mutatedFixture()
  bars[cur(8)] = po3Bar(start + 8 * HOUR, 101, 101.4, 99.2, 101.1) // low 99.2 < stop ~99.4948
  const { session } = getSession(bars, asOf)
  assert.equal(session.trade, null)
  assert.match(session.reason, /traded through the sweep stop/)
})

test("PO3 prefix invariance: appending a second day does not rewrite day-1 confirmed session", () => {
  const { bars, start, asOf } = mutatedFixture()
  const prefix = getSession(bars, asOf).session
  const day2: OhlcBar[] = []
  const d2 = day("2026-12-15T00:00:00Z")
  for (let i = 0; i < 16; i++) day2.push(po3Bar(d2 + i * HOUR, 103.2, 103.7, 102.7, 103.2))
  const full = getSession([...bars, ...day2], day("2026-12-16T00:00:00Z") * 1000)
  assert.equal(full.result.sessions.length, 2)
  assert.deepEqual(JSON.parse(JSON.stringify(full.session)), JSON.parse(JSON.stringify(prefix)))
  assert.ok(start > 0)
})

test("PO3 NY DST: session opens follow EST->EDT shift; Sunday session excluded by default", () => {
  const startIso = day("2026-03-07T00:00:00Z") // Saturday
  const bars: OhlcBar[] = []
  for (let i = 0; i < 24 * 5; i++) bars.push(po3Bar(startIso + i * HOUR, 100, 100.5, 99.5, 100))
  const result = analyzePowerOf3(bars, { asOf: day("2026-03-12T00:00:00Z") * 1000, timeZone: "America/New_York", sessionOpenHour: 0, entryHour: 10 })
  const keys = result.sessions.map((s) => s.key)
  assert.ok(keys.includes("2026-03-06") || keys.includes("2026-03-09"), `expected weekday sessions, have ${keys.join(",")}`)
  assert.ok(!keys.includes("2026-03-07") && !keys.includes("2026-03-08"), "weekend sessions excluded")
  const fri = result.sessions.find((s) => s.key === "2026-03-06")
  const mon = result.sessions.find((s) => s.key === "2026-03-09")
  if (fri) assert.equal(fri.openTime, day("2026-03-06T05:00:00Z"), "EST midnight = 05:00Z")
  if (mon) assert.equal(mon.openTime, day("2026-03-09T04:00:00Z"), "EDT midnight = 04:00Z")
  assert.ok(fri || mon)
})

test("PO3 entry hour must be after session open (config guard throws)", () => {
  const { bars, asOf } = mutatedFixture()
  assert.throws(() => analyzePowerOf3(bars, { asOf, sessionOpenHour: 10, entryHour: 10 }), /entry hour must be after/)
})
