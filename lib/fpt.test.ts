import test from "node:test"
import assert from "node:assert/strict"

import {
  analyzeFpt,
  computeFptMetrics,
  fptSensitivity,
  splitFptInOut,
  walkForwardFpt,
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

function dayOf(bars: FptBar[], date: string, cfg: Partial<FptConfig> = BASE) {
  const analysis = analyzeFpt(bars, cfg, META)
  const day = analysis.days.find((d) => d.sessionDate === date)
  assert.ok(day, `missing session ${date}; have ${analysis.days.map((d) => d.sessionDate).join(",")}`)
  return { analysis, day }
}

function setupOf(day: ReturnType<typeof dayOf>["day"], id: string) {
  const s = day.setups.find((x) => x.setupId === id)
  assert.ok(s, `missing setup ${id}`)
  return s
}

// Session Tue 2026-01-13: R6 = idx47 (Mon 23:00Z), R8 = idx49 (Tue 01:00Z), end idx70 (Tue 22:00Z).
const SESSION = "2026-01-13"

/** Bullish 6PM continuation: spike idx30 sets prior-24h high 130; R8 displaced +6; BOS up at R8 bar. */
function fixtureA(spikeHigh = 130): FptBar[] {
  return barsWith({
    30: [100, spikeHigh, 99.5, 100],
    47: [100, 100.8, 99.8, 100.6],
    48: [100.6, 100.7, 100.4, 100.65],
    49: [106, 107.5, 105.5, 107],
    50: [107, 108, 106.5, 107.5],
    51: [107.5, 131, 107, 130.5],
  })
}

test("FPT references: R6/R8 exact NY times (EST), midpoint, diff, displaced classification", () => {
  const { day } = dayOf(fixtureA(), SESSION)
  assert.equal(day.r6?.time, Date.parse("2026-01-12T23:00:00Z") / 1000)
  assert.equal(day.r6?.price, 100)
  assert.equal(day.r8?.time, Date.parse("2026-01-13T01:00:00Z") / 1000)
  assert.equal(day.r8?.price, 106)
  assert.equal(day.midpoint, 103)
  assert.equal(day.referenceDiff, 6)
  assert.equal(day.absReferenceDiff, 6)
  assert.equal(day.classification, "DISPLACED ABOVE")
  assert.ok(day.atrAtR8 != null && day.atrAtR8 > 0)
  assert.ok(Math.abs(day.normalizedDisplacement! - 6 / day.atrAtR8!) < 1e-9)
  assert.equal(day.isSundayReopen, false)
})

test("FPT Setup A: bullish continuation enters next open after BOS, targets prior-24h high, hits TP", () => {
  const { analysis, day } = dayOf(fixtureA(), SESSION)
  const a = setupOf(day, "fpt-6pm-continuation")
  assert.equal(a.status, "candidate")
  assert.equal(a.direction, "bullish")
  const trade = a.trade!
  assert.ok(trade)
  assert.equal(trade.entryTime, at(50))
  assert.equal(trade.entryPrice, 107)
  assert.equal(trade.targetPrice, 130)
  assert.equal(a.targetLabel, "Prior-24h High")
  assert.ok(trade.stopPrice < 99.8, `stop ${trade.stopPrice} below swing low`)
  assert.equal(trade.exitReason, "take-profit")
  assert.ok(trade.resultR > 0)
  assert.equal(analysis.trades.filter((t) => t.setupId === "fpt-6pm-continuation").length, 1)
})

test("FPT Setup A rejected when planned RR after costs is insufficient", () => {
  const { day } = dayOf(fixtureA(112), SESSION)
  const a = setupOf(day, "fpt-6pm-continuation")
  assert.equal(a.status, "rejected")
  assert.match(a.rejectReason ?? "", /insufficient-rr/)
  assert.equal(a.trade, null)
})

test("FPT missing R8 bar: classification INVALID and Asian setups suppressed, never invented", () => {
  const bars = fixtureA().filter((b) => b.time !== at(49))
  const { day } = dayOf(bars, SESSION)
  assert.equal(day.r8, null)
  assert.equal(day.classification, "INVALID / INSUFFICIENT DATA")
  for (const id of ["fpt-asian-continuation", "fpt-asian-reversion"]) {
    const s = setupOf(day, id)
    assert.equal(s.status, "no-setup")
    assert.equal(s.trade, null)
  }
})

test("FPT DST: EDT session references shift correctly (22:00Z/00:00Z), EST at 23:00Z/01:00Z", () => {
  const edtBars = barsWith({}, 24 * 6)
  // Rebase EDT fixture: bars start Sun 2026-03-08 00:00Z; session Wed 2026-03-11, prev Tue Mar 10 EDT.
  const start = Math.floor(Date.parse("2026-03-08T00:00:00Z") / 1000)
  const rebased = edtBars.map((b, i) => ({ ...b, time: start + i * HOUR }))
  const { day } = dayOf(rebased, "2026-03-11")
  assert.equal(day.r6?.time, Date.parse("2026-03-10T22:00:00Z") / 1000)
  assert.equal(day.r8?.time, Date.parse("2026-03-11T00:00:00Z") / 1000)
})

test("FPT Sunday reopen: Monday session flagged, refs are Sunday 18:00/20:00 NY", () => {
  const { day } = dayOf(barsWith({}, 96), "2026-01-12")
  assert.equal(day.isSundayReopen, true)
  assert.equal(day.r6?.time, Date.parse("2026-01-11T23:00:00Z") / 1000)
  assert.equal(day.r8?.time, Date.parse("2026-01-12T01:00:00Z") / 1000)
})

test("FPT Setup B: displacement from R6 then BOS back toward R6 (short, target R6)", () => {
  const bars = barsWith({
    47: [100, 100.8, 99.8, 100.6],
    48: [100.6, 103, 100.2, 102.5],
    49: [100, 108, 99.6, 107],
    50: [107, 107.5, 105, 106.5],
    51: [106.5, 107, 104.8, 106],
    52: [106, 106.5, 105.2, 105.8],
    53: [105.8, 106.2, 103.9, 104.2],
    54: [104.5, 105, 103, 103.5],
    55: [101, 101.5, 99.5, 100.2],
  })
  const { day } = dayOf(bars, SESSION, { ...BASE, minRewardRisk: 0.5 })
  const b = setupOf(day, "fpt-6pm-reversion")
  assert.equal(b.status, "candidate")
  assert.equal(b.direction, "bearish")
  assert.equal(b.trade?.entryTime, at(54))
  assert.equal(b.trade?.targetPrice, 100)
  assert.ok(b.trade!.stopPrice > 108, `stop ${b.trade!.stopPrice} beyond displacement extreme`)
})

test("FPT Setup C: R8 displaced above R6 -> bearish toward R6 only after BOS confirmation", () => {
  const bars = barsWith({
    47: [100, 100.8, 99.8, 100.5],
    48: [100.5, 101.5, 100.2, 101],
    49: [112, 114, 111, 113],
    50: [113, 113.8, 111.5, 112],
    51: [112, 112.5, 110.5, 111],
    52: [111, 112, 111, 111.8],
    53: [111.8, 112.2, 110.9, 111.2],
    54: [111.2, 111.5, 109.9, 110.2],
    55: [110, 110.5, 104, 105],
    56: [105, 105.5, 99, 100.5],
  })
  const { day } = dayOf(bars, SESSION)
  assert.equal(day.classification, "DISPLACED ABOVE")
  const c = setupOf(day, "fpt-asian-continuation")
  assert.equal(c.status, "candidate")
  assert.equal(c.direction, "bearish")
  assert.equal(c.trade?.entryTime, at(55))
  assert.equal(c.trade?.entryPrice, 110)
  assert.equal(c.trade?.targetPrice, 100)
  assert.ok(c.trade!.stopPrice > 112 && c.trade!.stopPrice < 115)
})

test("FPT Setup D: near references, displacement then BOS back to zone edge", () => {
  const bars = barsWith({
    47: [100, 100.8, 99.8, 100.5],
    48: [100.5, 101, 100.2, 100.8],
    49: [100, 101, 99.6, 100.4],
    50: [106, 112, 105.5, 111],
    51: [111, 120, 110.5, 119],
    52: [119, 119.5, 111, 112.5],
    53: [112.5, 113, 108, 109],
    54: [109, 109.5, 108.5, 109.2],
    55: [109.2, 109.8, 107.5, 107.8],
    56: [107.5, 108, 104, 105],
    57: [105, 105.5, 99, 100],
  })
  const { day } = dayOf(bars, SESSION, { ...BASE, minRewardRisk: 0.5 })
  assert.equal(day.classification, "NEAR FAIR PRICE")
  assert.equal(day.referenceDiff, 0)
  const d = setupOf(day, "fpt-asian-reversion")
  assert.equal(d.status, "candidate")
  assert.equal(d.direction, "bearish")
  assert.equal(d.trade?.entryTime, at(56))
  assert.equal(d.trade?.targetPrice, 100)
  assert.ok(d.trade!.stopPrice > 120, `stop ${d.trade!.stopPrice} beyond extreme`)
})

test("FPT gap analysis: genuine opening gap measured; filled only when price returns to prev close", () => {
  const hi: Record<number, Row> = { 47: [103, 103.5, 100.5, 103] }
  for (let i = 48; i < 70; i++) hi[i] = [103, 103.5, 102, 103]
  const unfilled = barsWith(hi)
  const { day: d1 } = dayOf(unfilled, SESSION)
  assert.equal(d1.gap6?.size, 3)
  assert.equal(d1.gap6?.direction, "up")
  assert.equal(d1.gap6?.status, "unfilled")

  const filled = barsWith({
    47: [103, 103.5, 100.5, 103],
    52: [101, 101.5, 99, 100],
  })
  const { day: d2 } = dayOf(filled, SESSION)
  assert.equal(d2.gap6?.status, "filled")
  assert.equal(d2.gap6?.fillLevel, 100)
})

test("FPT break mode: wick through pivot with close back inside is NOT a BOS in close mode (is in wick mode)", () => {
  const bars = barsWith({
    47: [100, 100.8, 99.8, 100.6],
    48: [100.6, 100.7, 100.4, 100.65],
    49: [106, 107.5, 100.2, 100.5],
  })
  const closeMode = dayOf(bars, SESSION).day
  assert.ok(!closeMode.bosEvents.some((e) => e.direction === "bullish" && e.time === at(49)))
  const wickMode = dayOf(bars, SESSION, { ...BASE, breakMode: "wick" }).day
  assert.ok(wickMode.bosEvents.some((e) => e.direction === "bullish" && e.time === at(49)))
})

test("FPT prefix invariance: truncating future bars does not change confirmed refs/entry/stop/target", () => {
  const full = dayOf(fixtureA(), SESSION)
  const fullTrade = setupOf(full.day, "fpt-6pm-continuation").trade!
  const truncated = fixtureA().filter((b) => b.time <= at(50))
  const prefix = dayOf(truncated, SESSION)
  assert.equal(prefix.day.r6?.price, full.day.r6?.price)
  assert.equal(prefix.day.r8?.price, full.day.r8?.price)
  assert.equal(prefix.day.classification, full.day.classification)
  const pTrade = setupOf(prefix.day, "fpt-6pm-continuation").trade!
  assert.ok(pTrade)
  assert.equal(pTrade.entryTime, fullTrade.entryTime)
  assert.equal(pTrade.entryPrice, fullTrade.entryPrice)
  assert.equal(pTrade.stopPrice, fullTrade.stopPrice)
  assert.equal(pTrade.targetPrice, fullTrade.targetPrice)
  assert.equal(pTrade.direction, fullTrade.direction)
})

test("FPT no BOS -> every setup is no-setup with reasons, zero trades", () => {
  const { analysis, day } = dayOf(barsWith({}), SESSION)
  assert.equal(analysis.trades.filter((t) => t.sessionDate === SESSION).length, 0)
  for (const s of day.setups) assert.equal(s.status, "no-setup", s.setupId)
})

test("FPT costs reduce realized R (same fixture, zero costs beat high costs)", () => {
  const free = dayOf(fixtureA(), SESSION, { ...BASE, spread: 0, slippage: 0 }).day
  const costly = dayOf(fixtureA(), SESSION, { ...BASE, spread: 6, slippage: 1 }).day
  const freeTrade = setupOf(free, "fpt-6pm-continuation").trade
  const costlySetup = setupOf(costly, "fpt-6pm-continuation")
  assert.ok(freeTrade)
  if (costlySetup.trade) assert.ok(costlySetup.trade.resultR < freeTrade.resultR)
  else assert.equal(costlySetup.status, "rejected")
})

test("FPT sensitivity: huge threshold disables Setup C (displaced -> near), default keeps it", () => {
  const bars = barsWith({
    47: [100, 100.8, 99.8, 100.5],
    48: [100.5, 101.5, 100.2, 101],
    49: [112, 114, 111, 113],
    50: [113, 113.8, 111.5, 112],
    51: [112, 112.5, 110.5, 111],
    52: [111, 112, 111, 111.8],
    53: [111.8, 112.2, 110.9, 111.2],
    54: [111.2, 111.5, 109.9, 110.2],
    55: [110, 110.5, 104, 105],
    56: [105, 105.5, 99, 100.5],
  })
  const rows = fptSensitivity(bars, BASE, [0.25, 100], META)
  assert.ok(rows[0].metrics.bySetup["fpt-asian-continuation"].trades >= 1)
  assert.equal(rows[1].metrics.bySetup["fpt-asian-continuation"].trades, 0)
})

test("FPT metrics match hand-computed values from trade records", () => {
  const mk = (resultR: number, i: number, over: Partial<FptTrade> = {}): FptTrade =>
    ({
      strategyId: "fpt_fair_price_theory_v1",
      sessionDate: `2026-01-${String(10 + i).padStart(2, "0")}`,
      setupId: "fpt-6pm-continuation",
      family: "6PM",
      kind: "continuation",
      instrument: "XAU/USD",
      provider: "cTrader",
      isSundayReopen: false,
      r6: 100,
      r8: 100,
      direction: "bullish",
      signalTime: i * 100000,
      entryPrice: 100,
      entryTime: i * 100000 + 1000,
      filledEntryPrice: 100,
      stopPrice: 99,
      targetPrice: 102,
      risk: 1,
      reward: 2,
      rewardRisk: 2,
      spread: 0,
      slippage: 0,
      exitPrice: 100,
      filledExitPrice: 100,
      exitTime: i * 100000 + 5000,
      exitReason: "take-profit",
      closed: true,
      resultR,
      maeR: 0.5,
      mfeR: 1,
      holdingBars: 4,
      ...over,
    }) as FptTrade
  const trades = [
    mk(2, 0),
    mk(-1, 1, { direction: "bearish", setupId: "fpt-asian-reversion", family: "Asian", kind: "reversion", isSundayReopen: true }),
    mk(-1, 2, { direction: "bearish" }),
    mk(3, 3),
    mk(-2, 4),
  ]
  const m = computeFptMetrics(trades)
  assert.equal(m.trades, 5)
  assert.equal(m.wins, 2)
  assert.equal(m.losses, 3)
  assert.equal(m.winRate, 0.4)
  assert.equal(m.netR, 1)
  assert.equal(m.avgR, 0.2)
  assert.equal(m.avgR, 0.2)
  assert.equal(m.profitFactor, 1.25)
  assert.equal(m.maxDrawdownR, 2)
  assert.equal(m.maxConsecLosses, 2)
  assert.equal(m.avgHoldingBars, 4)
  assert.equal(m.long.trades, 3)
  assert.equal(m.short.trades, 2)
  assert.equal(m.short.netR, -2)
  assert.equal(m.bySetup["fpt-6pm-continuation"].trades, 4)
  assert.equal(m.bySetup["fpt-asian-reversion"].trades, 1)
  assert.equal(m.sunday.trades, 1)
  assert.equal(m.weekday.trades, 4)
  assert.equal(m.continuation.trades, 4)
  assert.equal(m.reversion.trades, 1)

  const empty = computeFptMetrics([])
  assert.equal(empty.trades, 0)
  assert.equal(empty.profitFactor, 0)
  assert.equal(empty.maxDrawdownR, 0)
})

test("FPT IS/OOS split and walk-forward are chronological and reproducible", () => {
  const trades: FptTrade[] = []
  for (let i = 0; i < 10; i++) {
    trades.push({
      sessionDate: `2026-01-${String(10 + i).padStart(2, "0")}`,
      entryTime: i * 100000,
      exitTime: i * 100000 + 1000,
      resultR: i % 2 ? -1 : 2,
      direction: "bullish",
      setupId: "fpt-6pm-continuation",
      family: "6PM",
      kind: "continuation",
      isSundayReopen: false,
      holdingBars: 1,
      maeR: 0,
      mfeR: 0,
      closed: true,
      exitReason: "take-profit",
    } as unknown as FptTrade)
  }
  const split = splitFptInOut(trades, 0.3)
  assert.equal(split.inSample.length + split.outOfSample.length, 10)
  assert.ok(split.oosStartDate)
  assert.ok(split.outOfSample.every((t) => t.sessionDate >= split.oosStartDate!))
  assert.ok(split.inSample.every((t) => t.sessionDate < split.oosStartDate!))
  const wf = walkForwardFpt(trades, 3)
  assert.equal(wf.length, 3)
  assert.ok(wf.every((f) => f.testStartDate > f.trainEndDate))
  assert.ok(wf.every((f, i, arr) => i === 0 || f.testStartDate > arr[i - 1].testEndDate))
})
