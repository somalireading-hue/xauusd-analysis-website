import test from "node:test"
import assert from "node:assert/strict"

import {
  analyzeFpt,
  computeFptMetrics,
  fptEquityCurve,
  type FptBar,
  type FptConfig,
  type FptTrade,
} from "./fpt"

const HOUR = 3600
// Sunday 2026-01-11 00:00 UTC. EST week: NY 18:00 = 23:00Z, NY 20:00 = 01:00Z next day.
const T0 = Math.floor(Date.parse("2026-01-11T00:00:00Z") / 1000)
const at = (idx: number) => T0 + idx * HOUR

type Row = [number, number, number, number]

/** Hourly bars from T0; default flat 100 (range 99.5-100.5), overrides by index. */
function barsWith(overrides: Record<number, Row> = {}, total = 72): FptBar[] {
  const bars: FptBar[] = []
  for (let i = 0; i < total; i++) {
    const [open, high, low, close] = overrides[i] ?? [100, 100.5, 99.5, 100]
    bars.push({ time: at(i), open, high, low, close })
  }
  return bars
}

const BASE: Partial<FptConfig> = { pivotLength: 1, openingBars: 1, atrPeriod: 20, minRewardRisk: 1.5 }
const META = { instrument: "XAU/USD", provider: "cTrader" }

// Session Tue 2026-01-13: R6 = idx47 (Mon 23:00Z), R8 = idx49 (Tue 01:00Z),
// final session bar idx69 (Tue 21:00Z), windowEnd idx70 (Tue 22:00Z = 17:00 EST).
const SESSION = "2026-01-13"

/** Setup A bullish continuation scaffold (same shape as fpt.test fixtureA). */
function continuationOverrides(afterEntry: Record<number, Row>): Record<number, Row> {
  return {
    30: [100, 130, 99.5, 100],
    47: [100, 100.8, 99.8, 100.6],
    48: [100.6, 100.7, 100.4, 100.65],
    49: [106, 107.5, 105.5, 107],
    50: [107, 107.5, 106.5, 107.2],
    ...afterEntry,
  }
}

function tradeOf(bars: FptBar[], cfg: Partial<FptConfig> = BASE) {
  const analysis = analyzeFpt(bars, cfg, META)
  const day = analysis.days.find((d) => d.sessionDate === SESSION)
  assert.ok(day, `missing session ${SESSION}; have ${analysis.days.map((d) => d.sessionDate).join(",")}`)
  const setup = day.setups.find((s) => s.setupId === "fpt-6pm-continuation")
  assert.ok(setup?.trade, `expected a Setup A trade; setup=${setup?.status}/${setup?.rejectReason}`)
  return { analysis, day, setup, trade: setup.trade }
}

test("lifecycle: take-profit hit is a verified CLOSED trade, counted exactly once", () => {
  const { analysis, trade } = tradeOf(barsWith(continuationOverrides({ 51: [107.5, 131, 107, 130.5] })))
  assert.equal(trade.closed, true)
  assert.equal(trade.exitReason, "take-profit")
  assert.equal(trade.targetPrice, 130)
  assert.ok(trade.resultR > 0)
  // MAE/MFE sanity on a runner: deep favorable excursion, tiny adverse.
  assert.ok(trade.mfeR > 2.5, `mfeR ${trade.mfeR}`)
  assert.ok(trade.maeR < 0.5, `maeR ${trade.maeR}`)
  assert.equal(analysis.trades.filter((t) => t.closed).length, 1)
  assert.equal(analysis.openTrades.length, 0)
  assert.equal(analysis.metrics.trades, 1)
  assert.equal(analysis.metrics.unresolved, 0)
})

test("lifecycle: stop-loss hit is a verified CLOSED trade at the stop", () => {
  const { trade } = tradeOf(barsWith(continuationOverrides({ 51: [107.2, 107.8, 98, 100] })))
  assert.equal(trade.closed, true)
  assert.equal(trade.exitReason, "stop-loss")
  assert.ok(Math.abs(trade.exitPrice - trade.stopPrice) < 1e-9, `exit ${trade.exitPrice} vs stop ${trade.stopPrice}`)
  assert.ok(trade.resultR < 0)
})

test("lifecycle: same bar hitting both stop and target resolves SL-first (conservative rule)", () => {
  const { trade } = tradeOf(barsWith(continuationOverrides({ 51: [107.2, 131, 98, 120] })))
  assert.equal(trade.closed, true)
  assert.equal(trade.exitReason, "stop-loss (same-bar SL-first)")
  assert.ok(trade.resultR < 0)
})

test("lifecycle: gap through the stop fills at the gapped open, worse than nominal -1R", () => {
  const { trade } = tradeOf(barsWith(continuationOverrides({ 51: [95, 96, 94, 95.5] })))
  assert.equal(trade.closed, true)
  assert.equal(trade.exitReason, "stop-loss")
  assert.equal(trade.exitPrice, 95) // opened below the stop: filled at the open, not the stop
  assert.ok(trade.exitPrice < trade.stopPrice)
  assert.ok(trade.resultR < -1, `gap-through resultR ${trade.resultR} should be worse than -1R`)
})

test("lifecycle: genuine completed session with no SL/TP hit closes at final-bar close (session-end)", () => {
  const hover: Record<number, Row> = { 51: [107.2, 108, 106, 107.5] }
  for (let i = 52; i <= 69; i++) hover[i] = [107, 107.8, 106.2, 107]
  const { analysis, trade } = tradeOf(barsWith(continuationOverrides(hover)))
  assert.equal(trade.closed, true)
  assert.equal(trade.exitReason, "session-end")
  assert.equal(trade.exitTime, at(69)) // final session bar (ends 22:00Z = 17:00 EST)
  assert.equal(trade.exitPrice, 107)
  assert.equal(analysis.openTrades.length, 0)
  assert.equal(analysis.metrics.trades, 1)
})

test("lifecycle: data ending mid-session leaves the trade OPEN/unresolved and out of closed stats", () => {
  const hover: Record<number, Row> = { 51: [107.2, 108, 106, 107.5] }
  for (let i = 52; i <= 60; i++) hover[i] = [107, 107.8, 106.2, 107]
  const { analysis, trade } = tradeOf(barsWith(continuationOverrides(hover), 61))
  assert.equal(trade.closed, false)
  assert.equal(trade.exitReason, "unresolved-data-end")
  assert.equal(trade.exitTime, at(60)) // last observable bar — a mark, not an exit
  assert.equal(analysis.openTrades.length, 1)
  assert.equal(analysis.openTrades[0].setupId, "fpt-6pm-continuation")
  assert.equal(analysis.metrics.trades, 0)
  assert.equal(analysis.metrics.unresolved, 1)
  assert.equal(analysis.metrics.winRate, 0)
  assert.equal(fptEquityCurve(analysis.trades).length, 0)
})

test("lifecycle: missing final session candles => unresolved even when later bars exist", () => {
  const hover: Record<number, Row> = { 51: [107.2, 108, 106, 107.5] }
  for (let i = 52; i <= 68; i++) hover[i] = [107, 107.8, 106.2, 107]
  hover[70] = [107, 107.5, 106.5, 107]
  hover[71] = [107, 107.5, 106.5, 107]
  const bars = barsWith(continuationOverrides(hover)).filter((b) => b.time !== at(69))
  const { trade } = tradeOf(bars)
  assert.equal(trade.closed, false)
  assert.equal(trade.exitReason, "unresolved-data-end")
})

test("lifecycle: unresolved trades are excluded from closed-trade statistics (metrics level)", () => {
  const mk = (resultR: number, over: Partial<FptTrade>): FptTrade =>
    ({
      strategyId: "fpt_fair_price_theory_v1",
      sessionDate: "2026-01-13",
      setupId: "fpt-6pm-continuation",
      family: "6PM",
      kind: "continuation",
      instrument: "XAU/USD",
      provider: "cTrader",
      isSundayReopen: false,
      r6: 100,
      r8: 100,
      direction: "bullish",
      signalTime: 0,
      entryPrice: 100,
      entryTime: 1000,
      filledEntryPrice: 100,
      stopPrice: 99,
      targetPrice: 102,
      risk: 1,
      reward: 2,
      rewardRisk: 2,
      spread: 0.3,
      slippage: 0.05,
      exitPrice: 100,
      filledExitPrice: 100,
      exitTime: 5000,
      exitReason: "take-profit",
      closed: true,
      resultR,
      maeR: 0.5,
      mfeR: 1,
      holdingBars: 4,
      ...over,
    }) as FptTrade

  const closedWin = mk(2, {})
  const closedLoss = mk(-1, { entryTime: 200_000, exitTime: 205_000, sessionDate: "2026-01-14" })
  const openMarkWin = mk(5, {
    entryTime: 300_000,
    exitTime: 305_000,
    sessionDate: "2026-01-15",
    closed: false,
    exitReason: "unresolved-data-end",
  })
  const m = computeFptMetrics([closedWin, closedLoss, openMarkWin])
  assert.equal(m.trades, 2) // only the two closed trades count
  assert.equal(m.wins, 1)
  assert.equal(m.losses, 1)
  assert.equal(m.netR, 1) // the +5R unrealised mark is NOT included
  assert.equal(m.avgR, 0.5)
  assert.equal(m.unresolved, 1)
  assert.equal(fptEquityCurve([closedWin, closedLoss, openMarkWin]).length, 2)
})

/* ------------------------------------------------------------------ */
/* Sunday reopen setting                                                */
/* ------------------------------------------------------------------ */

test("sunday: enabled includes the Monday (Sunday-reopen) session with Sunday 18:00/20:00 NY refs (EST)", () => {
  const analysis = analyzeFpt(barsWith({}, 72), BASE, META)
  const monday = analysis.days.find((d) => d.sessionDate === "2026-01-12")
  assert.ok(monday, "Monday session must exist when Sunday reopen is enabled")
  assert.equal(monday.isSundayReopen, true)
  assert.equal(monday.r6?.time, at(23)) // Sun 2026-01-11 23:00Z = 18:00 EST
  assert.equal(monday.r8?.time, at(25)) // Mon 01:00Z = Sun 20:00 EST
  assert.equal(monday.windowStart, monday.r6!.time)
})

test("sunday: disabled excludes the Sunday-reopen session entirely (no day, no trades), weekdays remain", () => {
  const bars = barsWith(
    {
      // A would-be Setup A trigger inside the Monday session window:
      // R6 idx23 open 100, bias up, R8 idx25 displaced — must produce nothing when disabled.
      22: [99.6, 100.4, 99.4, 100], // swing-low pivot candidate before R6
      23: [100, 100.8, 99.8, 100.6], // R6 bar
      24: [100.6, 100.7, 100.4, 100.65],
      25: [106, 107.5, 105.5, 107], // R8 bar (BOS up)
      26: [107, 108, 106.5, 107.5],
    },
    72,
  )
  const off = analyzeFpt(bars, { ...BASE, includeSundayReopen: false }, META)
  assert.ok(!off.days.some((d) => d.sessionDate === "2026-01-12"), "Monday session must be excluded when disabled")
  assert.ok(off.days.some((d) => d.sessionDate === "2026-01-13"), "Tuesday session must remain")
  assert.ok(!off.trades.some((t) => t.sessionDate === "2026-01-12"))
  assert.ok(!off.days.some((d) => d.isSundayReopen))

  const on = analyzeFpt(bars, { ...BASE, includeSundayReopen: true }, META)
  assert.ok(on.days.some((d) => d.sessionDate === "2026-01-12"))
})

test("sunday: EDT week — Monday session refs use EDT offsets (22:00Z/00:00Z), DST-boundary window ends shift", () => {
  // Friday 2026-03-06 start; Sunday 2026-03-08 is the US spring-forward day
  // (02:00 EST -> 03:00 EDT). Monday R6 = idx70 (Mar 8 22:00Z), R8 = idx72.
  const T0d = Math.floor(Date.parse("2026-03-06T00:00:00Z") / 1000)
  const bars: FptBar[] = []
  for (let i = 0; i < 120; i++) {
    bars.push({ time: T0d + i * HOUR, open: 100, high: 100.5, low: 99.5, close: 100 })
  }
  const analysis = analyzeFpt(bars, BASE, META)
  const monday = analysis.days.find((d) => d.sessionDate === "2026-03-09")
  assert.ok(monday, "EDT Monday session must exist")
  assert.equal(monday.isSundayReopen, true)
  assert.equal(monday.r6?.time, T0d + 70 * HOUR) // Sun 2026-03-08 18:00 EDT = 22:00Z
  assert.equal(monday.r8?.time, T0d + 72 * HOUR) // Sun 20:00 EDT = Mon 00:00Z

  // Session boundaries around the DST change: Fri Mar 6 ends 17:00 EST (22:00Z);
  // Mon Mar 9 ends 17:00 EDT (21:00Z).
  const fri = analysis.days.find((d) => d.sessionDate === "2026-03-06")
  assert.ok(fri)
  assert.equal(fri.windowEnd, Math.floor(Date.parse("2026-03-06T22:00:00Z") / 1000))
  assert.equal(monday.windowEnd, Math.floor(Date.parse("2026-03-09T21:00:00Z") / 1000))

  const off = analyzeFpt(bars, { ...BASE, includeSundayReopen: false }, META)
  assert.ok(!off.days.some((d) => d.sessionDate === "2026-03-09"), "EDT Sunday-reopen session excluded when disabled")
  assert.ok(off.days.some((d) => d.sessionDate === "2026-03-06"), "Friday session unaffected")
})

test("sunday: configuration applies identically under historical replay (prefix runs)", () => {
  const bars = barsWith({}, 72)
  const full = analyzeFpt(bars, { ...BASE, includeSundayReopen: false }, META)
  const prefix = analyzeFpt(bars.slice(0, 55), { ...BASE, includeSundayReopen: false }, META)
  assert.ok(!full.days.some((d) => d.sessionDate === "2026-01-12"))
  assert.ok(!prefix.days.some((d) => d.sessionDate === "2026-01-12"))
  assert.ok(prefix.days.some((d) => d.sessionDate === "2026-01-13"))
})

/* ------------------------------------------------------------------ */
/* ATR(20) Wilder + threshold boundary (Section 10 spot-checks)         */
/* ------------------------------------------------------------------ */

test("atr: constant true range 2.0 yields ATR20 = 2.0 at R8; displacement 0.5 => 0.25x (NEAR at default threshold)", () => {
  const overrides: Record<number, Row> = {
    47: [100, 101, 99, 100], // R6 open 100
    49: [100.5, 101, 99, 100.5], // R8 open 100.5 (diff +0.5)
  }
  const bars: FptBar[] = []
  for (let i = 0; i < 72; i++) {
    const [open, high, low, close] = overrides[i] ?? [100, 101, 99, 100]
    bars.push({ time: at(i), open, high, low, close })
  }
  const analysis = analyzeFpt(bars, BASE, META)
  const day = analysis.days.find((d) => d.sessionDate === SESSION)
  assert.ok(day)
  assert.ok(day.atrAtR8 != null && Math.abs(day.atrAtR8 - 2) < 1e-9, `atrAtR8 ${day.atrAtR8}`)
  assert.ok(day.normalizedDisplacement != null && Math.abs(day.normalizedDisplacement - 0.25) < 1e-9)
  assert.equal(day.classification, "NEAR FAIR PRICE") // boundary: <= threshold is NEAR

  const stricter = analyzeFpt(bars, { ...BASE, displacementThresholdAtr: 0.24 }, META)
  const day2 = stricter.days.find((d) => d.sessionDate === SESSION)
  assert.equal(day2?.classification, "DISPLACED ABOVE")
})
