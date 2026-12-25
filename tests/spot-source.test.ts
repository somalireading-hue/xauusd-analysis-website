import assert from "node:assert/strict"
import test from "node:test"

import {
  decideSpotSource,
  readSpotBars,
  signalGate,
  spotTableFor,
  SPOT_PAGE_SIZE,
  type SpotBar,
} from "../lib/spotSource.ts"

// Wednesday 2026-12-23 10:00 UTC — market open.
const OPEN = Date.UTC(2026, 11, 23, 10, 0, 0)
// Saturday 2026-12-26 10:00 UTC — market closed.
const CLOSED = Date.UTC(2026, 11, 26, 10, 0, 0)
const MIN = 60_000

test("cTrader fresh and market open -> primary cTrader Demo", () => {
  const d = decideSpotSource({
    ctraderLastBarMs: OPEN - MIN,
    ctraderCandleCount: 500,
    nowMs: OPEN,
    backupAvailable: ["twelvedata"],
  })
  assert.equal(d.mode, "ctrader-live")
  assert.equal(d.label, "cTrader Demo")
  assert.equal(d.backupProvider, null)
})

test("market closed -> stored cTrader candles with their age, never empty", () => {
  const d = decideSpotSource({
    ctraderLastBarMs: CLOSED - 60 * 60_000,
    ctraderCandleCount: 500,
    nowMs: CLOSED,
    backupAvailable: ["twelvedata", "yahoo"],
  })
  assert.equal(d.mode, "ctrader-closed")
  assert.equal(d.label, "Market closed")
  assert.equal(d.displayedAgeMs, 60 * 60_000)
})

test("cTrader stale while open -> backup TwelveData first, then Yahoo", () => {
  const stale = decideSpotSource({
    ctraderLastBarMs: OPEN - 30 * MIN,
    ctraderCandleCount: 500,
    nowMs: OPEN,
    backupAvailable: ["twelvedata", "yahoo"],
  })
  assert.equal(stale.mode, "backup")
  assert.equal(stale.label, "Backup: TwelveData")

  const yahoo = decideSpotSource({
    ctraderLastBarMs: OPEN - 30 * MIN,
    ctraderCandleCount: 500,
    nowMs: OPEN,
    backupAvailable: ["yahoo"],
  })
  assert.equal(yahoo.label, "Backup: Yahoo")
})

test("recovery: once cTrader is fresh again the primary source returns", () => {
  const during = decideSpotSource({
    ctraderLastBarMs: OPEN - 30 * MIN,
    ctraderCandleCount: 500,
    nowMs: OPEN,
    backupAvailable: ["twelvedata"],
  })
  assert.equal(during.mode, "backup")
  const after = decideSpotSource({
    ctraderLastBarMs: OPEN - MIN,
    ctraderCandleCount: 500,
    nowMs: OPEN,
    backupAvailable: ["twelvedata"],
  })
  assert.equal(after.mode, "ctrader-live")
})

test("stale with every source failing -> Stale, last cTrader candles kept", () => {
  const d = decideSpotSource({
    ctraderLastBarMs: OPEN - 30 * MIN,
    ctraderCandleCount: 500,
    nowMs: OPEN,
    backupAvailable: [],
  })
  assert.equal(d.mode, "ctrader-stale")
  assert.equal(d.label, "Stale")
  assert.ok(d.ctraderAgeMs && d.ctraderAgeMs > 0)
})

test("no cTrader history and market open with backup -> backup, not empty", () => {
  const d = decideSpotSource({
    ctraderLastBarMs: null,
    ctraderCandleCount: 0,
    nowMs: OPEN,
    backupAvailable: ["yahoo"],
  })
  assert.equal(d.mode, "backup")
})

test("no history and nothing answering -> unavailable", () => {
  const d = decideSpotSource({
    ctraderLastBarMs: null,
    ctraderCandleCount: 0,
    nowMs: OPEN,
    backupAvailable: [],
  })
  assert.equal(d.mode, "unavailable")
})

test("signal gate: backup never confirms, forming bar never confirms", () => {
  assert.equal(
    signalGate({ mode: "backup", triggerBarClosed: true, barSource: "backup" }).allowed,
    false,
  )
  assert.equal(
    signalGate({ mode: "ctrader-live", triggerBarClosed: false, barSource: "ctrader" }).allowed,
    false,
  )
  assert.equal(
    signalGate({ mode: "ctrader-stale", triggerBarClosed: true, barSource: "ctrader" }).allowed,
    false,
  )
  assert.equal(
    signalGate({ mode: "ctrader-live", triggerBarClosed: true, barSource: "ctrader" }).allowed,
    true,
  )
})

test("table routing: M1 uses xauusd_candles; higher TFs use scoped analysis table", () => {
  assert.deepEqual(spotTableFor("M1"), { table: "xauusd_candles", scoped: false })
  assert.deepEqual(spotTableFor("H4"), { table: "xauusd_analysis_candles", scoped: true })
})

/** Fake PostgREST-style builder that records filters and honours range(). */
function fakeSupabase(rows: SpotBar[], failAt: number | null = null) {
  const calls: Array<{ method: string; args: unknown[] }> = []
  let rangeCalls = 0
  const builder: any = {
    select(...a: unknown[]) { calls.push({ method: "select", args: a }); return builder },
    eq(...a: unknown[]) { calls.push({ method: "eq", args: a }); return builder },
    gte(...a: unknown[]) { calls.push({ method: "gte", args: a }); return builder },
    order(...a: unknown[]) { calls.push({ method: "order", args: a }); return builder },
    range(from: number, to: number) {
      rangeCalls += 1
      if (failAt === rangeCalls) return Promise.resolve({ data: null, error: { message: "boom" } })
      return Promise.resolve({ data: rows.slice(from, to + 1), error: null })
    },
  }
  return { client: { from: (table: string) => { calls.push({ method: "from", args: [table] }); return builder } }, calls, rangeCalls: () => rangeCalls }
}

function makeRows(n: number): SpotBar[] {
  return Array.from({ length: n }, (_, i) => ({
    ts: new Date(Date.UTC(2026, 0, 1) + i * MIN).toISOString(),
    o: 1, h: 2, l: 0.5, c: 1.5, volume: 1,
  }))
}

test("paged reader returns every row beyond the 1,000-row cutoff", async () => {
  const rows = makeRows(SPOT_PAGE_SIZE * 2 + 137)
  const s = fakeSupabase(rows)
  const result = await readSpotBars(s.client, "M1")
  assert.equal(result.error, null)
  assert.equal(result.bars.length, rows.length)
  assert.equal(result.bars[0].ts, rows[0].ts)
  assert.equal(result.bars.at(-1)?.ts, rows.at(-1)?.ts)
})

test("higher-timeframe reads are scoped to cTrader demo rows", async () => {
  const s = fakeSupabase(makeRows(3))
  await readSpotBars(s.client, "M15")
  const eqs = s.calls.filter((c) => c.method === "eq").map((c) => c.args)
  assert.deepEqual(eqs, [
    ["source", "ctrader"],
    ["environment", "demo"],
    ["period", "M15"],
  ])
})

test("reader reports errors instead of returning a silent partial read", async () => {
  const s = fakeSupabase(makeRows(SPOT_PAGE_SIZE * 2), 2)
  const result = await readSpotBars(s.client, "M1")
  assert.equal(result.error, "boom")
})
