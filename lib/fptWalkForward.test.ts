import test from "node:test"
import assert from "node:assert/strict"

import {
  analyzeFpt,
  walkForwardFptOptimized,
  type FptBar,
  type FptDay,
  type FptTrade,
} from "./fpt"

/* ------------------------------------------------------------------ */
/* Deterministic injected-analyze tests: prove selection uses TRAIN    */
/* only, folds are chronological/disjoint, aggregate is consistent.    */
/* ------------------------------------------------------------------ */

const DATES = ["2026-01-05", "2026-01-06", "2026-01-07", "2026-01-08", "2026-01-09", "2026-01-12", "2026-01-13", "2026-01-14"]
const T0 = Math.floor(Date.parse("2026-01-05T00:00:00Z") / 1000)
const SESSIONS = DATES.map((date, i) => ({
  date,
  windowStart: T0 + i * 86400 + 3600,
  windowEnd: T0 + i * 86400 + 3600 + 23 * 3600,
}))
const BARS: FptBar[] = Array.from({ length: 8 * 24 + 1 }, (_, i) => ({
  time: T0 + i * 3600,
  open: 100,
  high: 100.5,
  low: 99.5,
  close: 100,
}))

function cannedTrade(sessionDate: string, resultR: number, i: number): FptTrade {
  const s = SESSIONS.find((x) => x.date === sessionDate)!
  return {
    strategyId: "fpt_fair_price_theory_v1",
    sessionDate,
    setupId: "fpt-asian-continuation",
    family: "Asian",
    kind: "continuation",
    instrument: "XAU/USD",
    provider: "cTrader",
    isSundayReopen: false,
    r6: 100,
    r8: 112,
    direction: "bearish",
    signalTime: s.windowStart + 7200,
    entryPrice: 110,
    entryTime: s.windowStart + 10800 + i,
    filledEntryPrice: 110,
    stopPrice: 113,
    targetPrice: 100,
    risk: 3,
    reward: 10,
    rewardRisk: 3.33,
    spread: 0.3,
    slippage: 0.05,
    exitPrice: 100,
    filledExitPrice: 100,
    exitReason: "take-profit",
    closed: true,
    resultR,
    maeR: 0.5,
    mfeR: 2,
    holdingBars: 10,
  } as FptTrade
}

// Canned closed trades per threshold. folds=1 => train = first 4 dates, test = last 4.
// th=0.1 has juicy TEST profits (+25 x2) but a losing train window — bait that a
// leaky selector (using full data) would pick. th=0.5 has the best single train
// trade (+9) but too few trades. Honest train-only selection must pick th=0.25.
const CANNED: Record<number, Array<[string, number]>> = {
  0.1: [
    ["2026-01-05", -2.5],
    ["2026-01-06", -2.5],
    ["2026-01-09", 25],
    ["2026-01-12", 25],
  ],
  0.25: [
    ["2026-01-05", 1],
    ["2026-01-07", 1],
    ["2026-01-12", 2],
    ["2026-01-13", 3],
  ],
  0.5: [
    ["2026-01-08", 9],
    ["2026-01-12", 100],
  ],
}

function fakeAnalyze(bars: FptBar[], cfg: { displacementThresholdAtr?: number }) {
  const minT = bars[0]?.time ?? 0
  const maxT = bars[bars.length - 1]?.time ?? 0
  const days = SESSIONS.filter((s) => s.windowEnd > minT && s.windowStart <= maxT).map(
    (s) =>
      ({
        sessionDate: s.date,
        weekday: 1,
        isSundayReopen: false,
        windowStart: s.windowStart,
        windowEnd: s.windowEnd,
        r6: null,
        r8: null,
        midpoint: null,
        referenceDiff: null,
        absReferenceDiff: null,
        atrAtR8: null,
        normalizedDisplacement: null,
        classification: "NEAR FAIR PRICE",
        gap6: null,
        gap8: null,
        prior24High: null,
        prior24Low: null,
        openingBias: null,
        openingBiasTime: null,
        bosEvents: [],
        setups: [],
      }) as FptDay,
  )
  const th = cfg.displacementThresholdAtr ?? 0.25
  const covered = new Set(SESSIONS.filter((s) => s.windowEnd <= maxT + 3600).map((s) => s.date))
  const trades = (CANNED[th] ?? [])
    .filter(([d]) => covered.has(d))
    .map(([d, r], i) => cannedTrade(d, r, i))
  return { days, trades }
}

test("wf-optimized: selection uses TRAIN ONLY (test-segment bait cannot influence it)", () => {
  const res = walkForwardFptOptimized(BARS, {}, { folds: 1, thresholds: [0.1, 0.25, 0.5], minTrainTrades: 2, analyzeFn: fakeAnalyze })
  assert.equal(res.folds.length, 1)
  const f = res.folds[0]
  assert.equal(f.trainEndDate, "2026-01-08")
  assert.equal(f.testStartDate, "2026-01-09")
  assert.equal(f.testEndDate, "2026-01-14")
  assert.ok(f.trainEndDate < f.testStartDate)
  // Train netR: th0.1=-5 (2 trades), th0.25=+2 (2 trades), th0.5=+9 but only 1 trade (<2, ineligible).
  assert.equal(f.selectedThresholdAtr, 0.25)
  assert.equal(f.selection, "train-grid")
  assert.equal(f.trainTrades, 2)
  // Locked th=0.25 test segment trades: 01-12 (+2) and 01-13 (+3).
  assert.equal(f.testTrades, 2)
  assert.equal(f.metrics.netR, 5)
  assert.equal(res.aggregate.trades, 2)
  assert.equal(res.aggregate.netR, 5)
  assert.deepEqual(res.thresholdsTried, [0.1, 0.25, 0.5])
})

test("wf-optimized: no qualifying grid value falls back to the base threshold (still out-of-sample)", () => {
  const res = walkForwardFptOptimized(BARS, {}, { folds: 1, thresholds: [0.1, 0.25, 0.5], minTrainTrades: 99, analyzeFn: fakeAnalyze })
  assert.equal(res.folds.length, 1)
  assert.equal(res.folds[0].selection, "fallback-default")
  assert.equal(res.folds[0].selectedThresholdAtr, 0.25) // DEFAULT_FPT_CONFIG threshold
  assert.equal(res.folds[0].testTrades, 2)
})

test("wf-optimized: multiple folds are chronological, test segments disjoint, aggregate = concatenation", () => {
  const res = walkForwardFptOptimized(BARS, {}, { folds: 2, thresholds: [0.1, 0.25, 0.5], minTrainTrades: 1, analyzeFn: fakeAnalyze })
  assert.equal(res.folds.length, 2)
  const [f1, f2] = res.folds
  assert.ok(f1.trainEndDate < f1.testStartDate)
  assert.ok(f2.trainEndDate < f2.testStartDate)
  assert.ok(f1.testEndDate < f2.testStartDate, "test segments must be disjoint and ordered")
  assert.ok(f1.testStartDate <= f1.testEndDate && f2.testStartDate <= f2.testEndDate)
  assert.equal(res.aggregate.trades, f1.testTrades + f2.testTrades)
  assert.equal(res.aggregate.netR, f1.metrics.netR + f2.metrics.netR)
  assert.equal(res.aggregate.wins, f1.metrics.wins + f2.metrics.wins)
})

/* ------------------------------------------------------------------ */
/* Real-engine integration: two genuine Setup C sessions.              */
/* ------------------------------------------------------------------ */

const HOUR = 3600
const T0R = Math.floor(Date.parse("2026-01-11T00:00:00Z") / 1000)
const atR = (idx: number) => T0R + idx * HOUR
type Row = [number, number, number, number]

function setupCPattern(s: number): Record<number, Row> {
  return {
    [s]: [100, 100.8, 99.8, 100.5],
    [s + 1]: [100.5, 101.5, 100.2, 101],
    [s + 2]: [112, 114, 111, 113],
    [s + 3]: [113, 113.8, 111.5, 112],
    [s + 4]: [112, 112.5, 110.5, 111],
    [s + 5]: [111, 112, 111, 111.8],
    [s + 6]: [111.8, 112.2, 110.9, 111.2],
    [s + 7]: [111.2, 111.5, 109.9, 110.2],
    [s + 8]: [110, 110.5, 104, 105],
    [s + 9]: [105, 105.5, 99, 100.5],
  }
}

test("wf-optimized (real engine): chronological folds over genuine Setup C sessions, locked params only", () => {
  const overrides: Record<number, Row> = { ...setupCPattern(47), ...setupCPattern(71) }
  const bars: FptBar[] = []
  for (let i = 0; i < 120; i++) {
    const [open, high, low, close] = overrides[i] ?? [100, 100.5, 99.5, 100]
    bars.push({ time: atR(i), open, high, low, close })
  }
  const base = { pivotLength: 1, openingBars: 1, atrPeriod: 20, minRewardRisk: 1.5 }
  // Sanity: both sessions really produce a closed Setup C trade under defaults.
  const full = analyzeFpt(bars, base, { instrument: "XAU/USD", provider: "cTrader" })
  const cTrades = full.trades.filter((t) => t.setupId === "fpt-asian-continuation")
  assert.ok(cTrades.length >= 2, `expected >=2 genuine Setup C trades, got ${cTrades.length}`)

  const res = walkForwardFptOptimized(bars, base, { folds: 1, thresholds: [0.1, 0.25, 0.5], minTrainTrades: 1 })
  assert.equal(res.folds.length, 1)
  const f = res.folds[0]
  assert.ok(f.trainEndDate < f.testStartDate, `${f.trainEndDate} !< ${f.testStartDate}`)
  assert.equal(f.selection, "train-grid")
  // Identical train trades under every threshold (diff 12 >> all grid cutoffs) => smallest threshold wins the tie.
  assert.equal(f.selectedThresholdAtr, 0.1)
  assert.ok(f.trainTrades >= 1)
  assert.ok(f.testTrades >= 1, "Wednesday Setup C trade must land in the test fold")
  assert.equal(res.aggregate.trades, f.testTrades)
  assert.equal(res.aggregate.netR, f.metrics.netR)
})
