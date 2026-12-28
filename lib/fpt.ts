/**
 * FPT — Fair Price Theory (strategy id: fpt_fair_price_theory_v1)
 * ================================================================
 * Independent research strategy. It deliberately shares NO code path with
 * the ICT/SMC engine (service/lib/causal_smc.py) or Power of 3
 * (lib/powerOf3.ts) beyond generic helpers (Wilder ATR, NY wall-clock).
 *
 * Instrument identity: XAU/USD SPOT bars only (cTrader spot feed). R6/R8
 * are the spot market's 18:00/20:00 New York reference opens — they are
 * NOT COMEX GC futures opening prices, and GC=F must never be substituted
 * into this engine. Spot and futures series are never mixed.
 *
 * Core references (America/New_York, DST-aware via nyEpoch — never a fixed
 * UTC offset):
 *   R6 = open of the bar starting 18:00 NY on the evening before session
 *        date D (the spot-market reopening reference).
 *   R8 = open of the bar starting 20:00 NY on that same evening
 *        (the spot Asian-session opening reference).
 *   Midpoint = (R6 + R8) / 2.  Normalized displacement =
 *   |R8 - R6| / ATR(atrPeriod) with ATR taken at the R8 bar (causal).
 *
 * Causality contract (tested): every reference, pivot, BOS and entry uses
 * only bars closed at or before its decision time. Appending future bars
 * never changes a previously confirmed setup (prefix invariance).
 *
 * Explicit modelling assumptions (configurable, not claimed as established
 * ICT/FPT rules — see DEFAULT_FPT_CONFIG):
 * - Breaks are close-based by default (breakMode "close"); "wick" optional.
 * - Openings bias = close of bar (R6bar + openingBars) vs R6.
 * - Targets are the nearest *known-ahead* reference/liquidity level;
 *   Setup A uses the prior-24h high/low liquidity pool (bars before R6).
 * - Same-bar stop+target contact exits at the stop first (conservative).
 * - One simulated trade per setup per session day.
 * - Costs: entry/exit fills adjusted by spread/2 + slippage per side.
 *
 * This module is pure analysis. It never writes to a database and never
 * places orders.
 */

import { wilderAtrSeries } from "./indicators"
import { addDaysDate, isWeekdayDate, nyEpoch, nyWallParts } from "./module2"

export const FPT_STRATEGY_ID = "fpt_fair_price_theory_v1" as const

export interface FptBar {
  /** Bar open time, unix seconds. Uniform series; closed bars only. */
  time: number
  open: number
  high: number
  low: number
  close: number
}

export type FptDirection = "bullish" | "bearish"
export type FptSetupId = "fpt-6pm-continuation" | "fpt-6pm-reversion" | "fpt-asian-continuation" | "fpt-asian-reversion"
export type FptClassification = "NEAR FAIR PRICE" | "DISPLACED ABOVE" | "DISPLACED BELOW" | "INVALID / INSUFFICIENT DATA"

export interface FptConfig {
  strategyId: typeof FPT_STRATEGY_ID
  /** Wilder ATR period on the input bars. Research default 20. */
  atrPeriod: number
  /** Near/far classification + Setup C materiality threshold, x ATR at R8. Research default 0.25 — NOT an established optimum. */
  displacementThresholdAtr: number
  /** Displacement from the active reference that arms reversion setups B/D, x ATR at the arming bar. */
  reversionDisplacementAtr: number
  /** Bars after the R6 bar until the opening-direction bias is evaluated. */
  openingBars: number
  /** Fractal pivot length (bars each side) for confirmed structure. */
  pivotLength: number
  /** "close" = break needs a close beyond the pivot level; "wick" = any penetration. */
  breakMode: "close" | "wick"
  /** Stop buffer beyond the anchor extreme, x ATR at the signal bar. */
  stopBufferAtr: number
  /** Minimum planned reward/risk after estimated costs. */
  minRewardRisk: number
  /** Full spread assumption, price units per oz (XAUUSD: USD). */
  spread: number
  /** Slippage per side, price units. */
  slippage: number
  /** NY hour at which open trades are force-exited (session end). */
  sessionEndHour: number
  /** Tolerance for gap direction classification, price units. */
  gapTolerance: number
  includeSundayReopen: boolean
  enabledSetups: Record<FptSetupId, boolean>
}

export const DEFAULT_FPT_CONFIG: FptConfig = {
  strategyId: FPT_STRATEGY_ID,
  atrPeriod: 20,
  displacementThresholdAtr: 0.25,
  reversionDisplacementAtr: 1.0,
  openingBars: 6,
  pivotLength: 5,
  breakMode: "close",
  stopBufferAtr: 0.1,
  minRewardRisk: 1.5,
  spread: 0.3,
  slippage: 0.05,
  sessionEndHour: 17,
  gapTolerance: 0.01,
  includeSundayReopen: true,
  enabledSetups: {
    "fpt-6pm-continuation": true,
    "fpt-6pm-reversion": true,
    "fpt-asian-continuation": true,
    "fpt-asian-reversion": true,
  },
}

export const FPT_SETUP_DEFS: Array<{ id: FptSetupId; label: string; family: "6PM" | "Asian"; kind: "continuation" | "reversion" }> = [
  { id: "fpt-6pm-continuation", label: "6PM Continuation", family: "6PM", kind: "continuation" },
  { id: "fpt-6pm-reversion", label: "6PM Reversion", family: "6PM", kind: "reversion" },
  { id: "fpt-asian-continuation", label: "Asian Continuation (toward R6)", family: "Asian", kind: "continuation" },
  { id: "fpt-asian-reversion", label: "Asian Reversion", family: "Asian", kind: "reversion" },
]

export interface FptReference {
  price: number
  time: number
  barIndex: number
}

export interface FptGap {
  /** Previous available bar close before the reference bar. */
  previousClose: number
  /** Reference bar open minus previous close. */
  size: number
  direction: "up" | "down" | "none"
  status: "filled" | "partially-filled" | "unfilled"
  /** Price level that fully fills the gap (the previous close). */
  fillLevel: number
}

export interface FptBosEvent {
  /** Bar index of the break bar (signal available at its close). */
  index: number
  time: number
  direction: FptDirection
  level: number
  pivotIndex: number
  pivotTime: number
}

export interface FptCheck {
  name: string
  passed: boolean
  detail: string
}

export interface FptTrade {
  strategyId: typeof FPT_STRATEGY_ID
  sessionDate: string
  setupId: FptSetupId
  family: "6PM" | "Asian"
  kind: "continuation" | "reversion"
  instrument: string
  provider: string
  isSundayReopen: boolean
  r6: number | null
  r8: number | null
  direction: FptDirection
  /** Signal (BOS) bar time — decision point. */
  signalTime: number
  /** Raw next-bar open (theoretical entry before costs). */
  entryPrice: number
  entryTime: number
  /** Cost-adjusted filled entry. */
  filledEntryPrice: number
  stopPrice: number
  targetPrice: number
  risk: number
  reward: number
  rewardRisk: number
  spread: number
  slippage: number
  exitPrice: number
  filledExitPrice: number
  exitTime: number
  exitReason:
    | "stop-loss"
    | "take-profit"
    | "session-end"
    | "stop-loss (same-bar SL-first)"
    | "take-profit (gap-through open)"
    | "unresolved-data-end"
  /**
   * True ONLY when an exit was verified against actual bars: stop/target hit,
   * or a session-end liquidation where the final session bar is present in the
   * data. False = position still open when the data ended (unresolved); then
   * exitPrice/exitTime/resultR are an observable mark-to-market, NOT a realised
   * exit, and the trade must be excluded from all closed-trade statistics.
   */
  closed: boolean
  resultR: number
  maeR: number
  mfeR: number
  holdingBars: number
}

export interface FptSetupOutcome {
  setupId: FptSetupId
  label: string
  status: "candidate" | "rejected" | "no-setup" | "disabled"
  direction: FptDirection | null
  /** Human-readable target reference name when a candidate/rejection exists. */
  targetLabel: string | null
  checks: FptCheck[]
  rejectReason: string | null
  trade: FptTrade | null
}

export interface FptDay {
  sessionDate: string
  weekday: number
  /** True when the 18:00 reference fell on Sunday (Monday sessions). */
  isSundayReopen: boolean
  windowStart: number
  windowEnd: number
  r6: FptReference | null
  r8: FptReference | null
  midpoint: number | null
  referenceDiff: number | null
  absReferenceDiff: number | null
  atrAtR8: number | null
  normalizedDisplacement: number | null
  classification: FptClassification
  gap6: FptGap | null
  gap8: FptGap | null
  prior24High: number | null
  prior24Low: number | null
  openingBias: FptDirection | null
  openingBiasTime: number | null
  bosEvents: FptBosEvent[]
  setups: FptSetupOutcome[]
}

export interface FptSubsetMetrics {
  trades: number
  wins: number
  losses: number
  winRate: number
  profitFactor: number
  netR: number
  avgR: number
}

export interface FptMetrics extends FptSubsetMetrics {
  /** Open/unresolved trades excluded from every closed-trade statistic in this object. */
  unresolved: number
  maxDrawdownR: number
  maxConsecLosses: number
  avgHoldingBars: number
  avgMaeR: number
  avgMfeR: number
  long: FptSubsetMetrics
  short: FptSubsetMetrics
  bySetup: Record<FptSetupId, FptSubsetMetrics>
  continuation: FptSubsetMetrics
  reversion: FptSubsetMetrics
  session6pm: FptSubsetMetrics
  asian: FptSubsetMetrics
  sunday: FptSubsetMetrics
  weekday: FptSubsetMetrics
}

export interface FptAnalysis {
  strategyId: typeof FPT_STRATEGY_ID
  config: FptConfig
  days: FptDay[]
  /** All trades (closed + unresolved), sorted by entry time. */
  trades: FptTrade[]
  /** Subset of `trades` still open at data end (closed === false). Excluded from metrics. */
  openTrades: FptTrade[]
  /** Closed-trade statistics only (unresolved trades excluded). */
  metrics: FptMetrics
  intervalSeconds: number
  barCount: number
  firstBarTime: number | null
  lastBarTime: number | null
}

/* ------------------------------------------------------------------ */
/* Config / input normalization                                        */
/* ------------------------------------------------------------------ */

function finite(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "number" ? value : Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  return Math.round(finite(value, fallback, min, max))
}

export function resolveFptConfig(partial: Partial<FptConfig> = {}): FptConfig {
  const d = DEFAULT_FPT_CONFIG
  return {
    strategyId: FPT_STRATEGY_ID,
    atrPeriod: integer(partial.atrPeriod, d.atrPeriod, 2, 100),
    displacementThresholdAtr: finite(partial.displacementThresholdAtr, d.displacementThresholdAtr, 0, 20),
    reversionDisplacementAtr: finite(partial.reversionDisplacementAtr, d.reversionDisplacementAtr, 0, 20),
    openingBars: integer(partial.openingBars, d.openingBars, 1, 48),
    pivotLength: integer(partial.pivotLength, d.pivotLength, 1, 20),
    breakMode: partial.breakMode === "wick" ? "wick" : "close",
    stopBufferAtr: finite(partial.stopBufferAtr, d.stopBufferAtr, 0, 5),
    minRewardRisk: finite(partial.minRewardRisk, d.minRewardRisk, 0, 20),
    spread: finite(partial.spread, d.spread, 0, 50),
    slippage: finite(partial.slippage, d.slippage, 0, 50),
    sessionEndHour: integer(partial.sessionEndHour, d.sessionEndHour, 12, 23),
    gapTolerance: finite(partial.gapTolerance, d.gapTolerance, 0, 10),
    includeSundayReopen: partial.includeSundayReopen ?? d.includeSundayReopen,
    enabledSetups: {
      "fpt-6pm-continuation": partial.enabledSetups?.["fpt-6pm-continuation"] ?? d.enabledSetups["fpt-6pm-continuation"],
      "fpt-6pm-reversion": partial.enabledSetups?.["fpt-6pm-reversion"] ?? d.enabledSetups["fpt-6pm-reversion"],
      "fpt-asian-continuation": partial.enabledSetups?.["fpt-asian-continuation"] ?? d.enabledSetups["fpt-asian-continuation"],
      "fpt-asian-reversion": partial.enabledSetups?.["fpt-asian-reversion"] ?? d.enabledSetups["fpt-asian-reversion"],
    },
  }
}

function normalizeBars(bars: FptBar[]): FptBar[] {
  const byTime = new Map<number, FptBar>()
  for (const bar of bars ?? []) {
    if (!bar || !Number.isFinite(bar.time)) continue
    const { open, high, low, close } = bar
    if (![open, high, low, close].every((v) => Number.isFinite(v) && v > 0)) continue
    if (high < low || high < Math.max(open, close) || low > Math.min(open, close)) continue
    byTime.set(Math.floor(bar.time), { time: Math.floor(bar.time), open, high, low, close })
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time)
}

function inferIntervalSeconds(bars: FptBar[]): number {
  const diffs: number[] = []
  for (let i = 1; i < bars.length && diffs.length < 200; i++) {
    const d = bars[i].time - bars[i - 1].time
    if (d > 0) diffs.push(d)
  }
  if (!diffs.length) return 0
  diffs.sort((a, b) => a - b)
  return diffs[Math.floor(diffs.length / 2)]
}

/* ------------------------------------------------------------------ */
/* Causal structure: confirmed fractal pivots + close/wick BOS         */
/* ------------------------------------------------------------------ */

interface Pivot {
  index: number
  level: number
  kind: "high" | "low"
  knownIndex: number
}

function detectPivots(bars: FptBar[], length: number): Pivot[] {
  const pivots: Pivot[] = []
  const n = bars.length
  for (let i = length; i < n - length; i++) {
    let isHigh = true
    let isLow = true
    for (let j = i - length; j < i; j++) {
      if (bars[j].high > bars[i].high) isHigh = false
      if (bars[j].low < bars[i].low) isLow = false
    }
    for (let j = i + 1; j <= i + length; j++) {
      if (bars[j].high > bars[i].high) isHigh = false
      if (bars[j].low < bars[i].low) isLow = false
    }
    if (isHigh === isLow) continue // outside/ambiguous bar: no invented direction
    pivots.push({
      index: i,
      level: isHigh ? bars[i].high : bars[i].low,
      kind: isHigh ? "high" : "low",
      knownIndex: i + length,
    })
  }
  return pivots
}

/** All BOS events over the series. A pivot only participates from its knownIndex. */
function detectBosEvents(bars: FptBar[], pivots: Pivot[], breakMode: "close" | "wick"): FptBosEvent[] {
  const byKnown = new Map<number, Pivot[]>()
  for (const p of pivots) {
    const list = byKnown.get(p.knownIndex) ?? []
    list.push(p)
    byKnown.set(p.knownIndex, list)
  }
  const events: FptBosEvent[] = []
  let activeHigh: Pivot | null = null
  let activeLow: Pivot | null = null
  for (let t = 0; t < bars.length; t++) {
    for (const p of byKnown.get(t) ?? []) {
      if (p.kind === "high") activeHigh = p
      else activeLow = p
    }
    const bar = bars[t]
    const upLevel = activeHigh
      ? breakMode === "close"
        ? bar.close > activeHigh.level
        : bar.high > activeHigh.level
      : false
    const downLevel = activeLow
      ? breakMode === "close"
        ? bar.close < activeLow.level
        : bar.low < activeLow.level
      : false
    if (upLevel) {
      events.push({ index: t, time: bar.time, direction: "bullish", level: activeHigh!.level, pivotIndex: activeHigh!.index, pivotTime: bars[activeHigh!.index].time })
      activeHigh = null
    } else if (downLevel) {
      events.push({ index: t, time: bar.time, direction: "bearish", level: activeLow!.level, pivotIndex: activeLow!.index, pivotTime: bars[activeLow!.index].time })
      activeLow = null
    }
  }
  return events
}

/** Latest confirmed pivot of a kind known at or before `index` (for stops). */
function lastConfirmedPivot(pivots: Pivot[], kind: "high" | "low", index: number): Pivot | null {
  let found: Pivot | null = null
  for (const p of pivots) {
    if (p.knownIndex > index) break
    if (p.kind === kind) found = p
  }
  return found
}

/* ------------------------------------------------------------------ */
/* Trade construction + exit simulation                                */
/* ------------------------------------------------------------------ */

interface TradeRequest {
  direction: FptDirection
  signalIndex: number
  stopPrice: number
  targetPrice: number
  targetLabel: string
}

type BuildResult =
  | { ok: true; trade: FptTrade }
  | { ok: false; reason: string }

function buildTrade(
  bars: FptBar[],
  cfg: FptConfig,
  windowEndIndex: number,
  day: { sessionDate: string; isSundayReopen: boolean; r6: FptReference | null; r8: FptReference | null },
  setupId: FptSetupId,
  def: (typeof FPT_SETUP_DEFS)[number],
  req: TradeRequest,
  meta: { instrument: string; provider: string },
  sessionEndVerified: boolean,
): BuildResult {
  const sign = req.direction === "bullish" ? 1 : -1
  const costPerSide = cfg.spread / 2 + cfg.slippage
  const entryIdx = req.signalIndex + 1
  if (entryIdx >= bars.length) return { ok: false, reason: "no-bar-after-signal" }
  if (entryIdx > windowEndIndex) return { ok: false, reason: "entry-after-session-end" }
  const entryBar = bars[entryIdx]
  const entryRaw = entryBar.open
  const stop = req.stopPrice
  const target = req.targetPrice
  if (sign > 0 && (stop >= entryRaw || target <= entryRaw)) return { ok: false, reason: "stop-or-target-behind-entry" }
  if (sign < 0 && (stop <= entryRaw || target >= entryRaw)) return { ok: false, reason: "stop-or-target-behind-entry" }

  const plannedRisk = Math.abs(entryRaw - stop) + 2 * costPerSide
  const plannedReward = Math.abs(target - entryRaw) - 2 * costPerSide
  if (plannedReward <= 0) return { ok: false, reason: "target-behind-entry-after-costs" }
  const plannedRR = plannedReward / plannedRisk
  if (plannedRR < cfg.minRewardRisk) return { ok: false, reason: `insufficient-rr ${plannedRR.toFixed(3)} < ${cfg.minRewardRisk}` }

  const filledEntry = entryRaw + sign * costPerSide
  const riskDenom = Math.abs(filledEntry - stop) + costPerSide
  if (!(riskDenom > 0)) return { ok: false, reason: "invalid-risk" }

  let exitRaw: number | null = null
  let exitIdx = -1
  let exitReason: FptTrade["exitReason"] = "session-end"
  let closed = true
  let maeR = 0
  let mfeR = 0
  const lastIdx = Math.min(windowEndIndex, bars.length - 1)
  for (let j = entryIdx; j <= lastIdx; j++) {
    const bar = bars[j]
    const adverse = sign > 0 ? filledEntry - bar.low : bar.high - filledEntry
    const favorable = sign > 0 ? bar.high - filledEntry : filledEntry - bar.low
    maeR = Math.max(maeR, adverse / riskDenom)
    mfeR = Math.max(mfeR, favorable / riskDenom)
    const stopHit = sign > 0 ? bar.low <= stop : bar.high >= stop
    const targetHit = sign > 0 ? bar.high >= target : bar.low <= target
    if (stopHit) {
      exitIdx = j
      exitRaw = sign > 0 ? Math.min(bar.open, stop) : Math.max(bar.open, stop)
      exitReason = targetHit ? "stop-loss (same-bar SL-first)" : "stop-loss"
      break
    }
    if (targetHit) {
      exitIdx = j
      const gapThrough = sign > 0 ? bar.open > target : bar.open < target
      exitRaw = sign > 0 ? Math.max(bar.open, target) : Math.min(bar.open, target)
      exitReason = gapThrough ? "take-profit (gap-through open)" : "take-profit"
      break
    }
  }
  if (exitRaw == null || exitIdx < 0) {
    exitIdx = lastIdx
    exitRaw = bars[lastIdx].close
    if (sessionEndVerified) {
      exitReason = "session-end"
    } else {
      // CRITICAL: the data ended before this session completed, so there is
      // NO verified exit. The position is still open — exitPrice/exitTime and
      // resultR below are a mark-to-market at the last observable bar, never a
      // realised result. closed=false keeps it out of closed-trade statistics.
      exitReason = "unresolved-data-end"
      closed = false
    }
  }
  const filledExit = exitRaw - sign * costPerSide
  const resultR = (sign * (filledExit - filledEntry)) / riskDenom
  return {
    ok: true,
    trade: {
      strategyId: FPT_STRATEGY_ID,
      sessionDate: day.sessionDate,
      setupId,
      family: def.family,
      kind: def.kind,
      instrument: meta.instrument,
      provider: meta.provider,
      isSundayReopen: day.isSundayReopen,
      r6: day.r6 ? day.r6.price : null,
      r8: day.r8 ? day.r8.price : null,
      direction: req.direction,
      signalTime: bars[req.signalIndex].time,
      entryPrice: entryRaw,
      entryTime: entryBar.time,
      filledEntryPrice: filledEntry,
      stopPrice: stop,
      targetPrice: target,
      risk: plannedRisk,
      reward: plannedReward,
      rewardRisk: plannedRR,
      spread: cfg.spread,
      slippage: cfg.slippage,
      exitPrice: exitRaw,
      filledExitPrice: filledExit,
      exitTime: bars[exitIdx].time,
      exitReason,
      closed,
      resultR,
      maeR,
      mfeR,
      holdingBars: exitIdx - entryIdx,
    },
  }
}

/* ------------------------------------------------------------------ */
/* Metrics — computed solely from trade records                        */
/* ------------------------------------------------------------------ */

function subsetMetrics(trades: FptTrade[]): FptSubsetMetrics {
  let wins = 0
  let grossWin = 0
  let grossLoss = 0
  let netR = 0
  for (const t of trades) {
    netR += t.resultR
    if (t.resultR > 0) {
      wins++
      grossWin += t.resultR
    } else if (t.resultR < 0) {
      grossLoss += -t.resultR
    }
  }
  const n = trades.length
  return {
    trades: n,
    wins,
    losses: n - wins,
    winRate: n ? wins / n : 0,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Number.POSITIVE_INFINITY : 0,
    netR,
    avgR: n ? netR / n : 0,
  }
}

export function computeFptMetrics(trades: FptTrade[]): FptMetrics {
  const allSorted = [...trades].sort((a, b) => a.entryTime - b.entryTime || a.sessionDate.localeCompare(b.sessionDate))
  // Only verified exits count as realised results. Unresolved (still-open)
  // trades are excluded from win rate, profit factor, expectancy, drawdown
  // and every other closed-trade statistic; they are counted separately.
  const sorted = allSorted.filter((t) => t.closed)
  const unresolved = allSorted.length - sorted.length
  const base = subsetMetrics(sorted)
  let cum = 0
  let peak = 0
  let maxDrawdownR = 0
  let consec = 0
  let maxConsecLosses = 0
  let holding = 0
  let mae = 0
  let mfe = 0
  for (const t of sorted) {
    cum += t.resultR
    peak = Math.max(peak, cum)
    maxDrawdownR = Math.max(maxDrawdownR, peak - cum)
    if (t.resultR < 0) {
      consec++
      maxConsecLosses = Math.max(maxConsecLosses, consec)
    } else if (t.resultR > 0) {
      consec = 0
    }
    holding += t.holdingBars
    mae += t.maeR
    mfe += t.mfeR
  }
  const bySetup = {} as Record<FptSetupId, FptSubsetMetrics>
  for (const def of FPT_SETUP_DEFS) bySetup[def.id] = subsetMetrics(sorted.filter((t) => t.setupId === def.id))
  const n = sorted.length
  return {
    ...base,
    unresolved,
    maxDrawdownR,
    maxConsecLosses,
    avgHoldingBars: n ? holding / n : 0,
    avgMaeR: n ? mae / n : 0,
    avgMfeR: n ? mfe / n : 0,
    long: subsetMetrics(sorted.filter((t) => t.direction === "bullish")),
    short: subsetMetrics(sorted.filter((t) => t.direction === "bearish")),
    bySetup,
    continuation: subsetMetrics(sorted.filter((t) => t.kind === "continuation")),
    reversion: subsetMetrics(sorted.filter((t) => t.kind === "reversion")),
    session6pm: subsetMetrics(sorted.filter((t) => t.family === "6PM")),
    asian: subsetMetrics(sorted.filter((t) => t.family === "Asian")),
    sunday: subsetMetrics(sorted.filter((t) => t.isSundayReopen)),
    weekday: subsetMetrics(sorted.filter((t) => !t.isSundayReopen)),
  }
}

export function fptEquityCurve(trades: FptTrade[]): Array<{ time: number; cumR: number }> {
  // Realised equity only: unresolved trades have no realised P&L yet.
  const sorted = trades.filter((t) => t.closed).sort((a, b) => a.entryTime - b.entryTime)
  let cum = 0
  return sorted.map((t) => {
    cum += t.resultR
    return { time: t.exitTime, cumR: cum }
  })
}

/** Chronological in-sample / out-of-sample split by session date. */
export function splitFptInOut(
  trades: FptTrade[],
  oosFraction = 0.3,
): { oosStartDate: string | null; inSample: FptTrade[]; outOfSample: FptTrade[] } {
  // Closed trades only: unresolved positions are not realised results and
  // must not pollute either segment.
  const closedTrades = trades.filter((t) => t.closed)
  const dates = [...new Set(closedTrades.map((t) => t.sessionDate))].sort()
  if (dates.length < 2) return { oosStartDate: null, inSample: [...closedTrades], outOfSample: [] }
  const frac = Math.min(0.9, Math.max(0.05, oosFraction))
  const cutIdx = Math.min(dates.length - 1, Math.max(1, Math.floor(dates.length * (1 - frac))))
  const oosStartDate = dates[cutIdx]
  return {
    oosStartDate,
    inSample: closedTrades.filter((t) => t.sessionDate < oosStartDate),
    outOfSample: closedTrades.filter((t) => t.sessionDate >= oosStartDate),
  }
}

/**
 * Rolling out-of-sample evaluation at FIXED parameters: `folds` chronological
 * test segments evaluated with the same configuration throughout. This performs
 * NO training or parameter selection, so it is not walk-forward optimisation —
 * use walkForwardFptOptimized for genuine train-select-lock-test validation.
 * Closed trades only.
 */
export function walkForwardFpt(
  trades: FptTrade[],
  folds = 3,
): Array<{ fold: number; trainEndDate: string; testStartDate: string; testEndDate: string; testTrades: number; metrics: FptSubsetMetrics }> {
  const closedTrades = trades.filter((t) => t.closed)
  const dates = [...new Set(closedTrades.map((t) => t.sessionDate))].sort()
  if (dates.length < 2 || folds < 1) return []
  const segments = folds + 1
  const bounds: number[] = []
  for (let i = 0; i <= segments; i++) bounds.push(Math.floor((dates.length * i) / segments))
  const out: Array<{ fold: number; trainEndDate: string; testStartDate: string; testEndDate: string; testTrades: number; metrics: FptSubsetMetrics }> = []
  for (let f = 1; f <= folds; f++) {
    const testDates = dates.slice(bounds[f], bounds[f + 1])
    if (!testDates.length) continue
    const test = closedTrades.filter((t) => t.sessionDate >= testDates[0] && t.sessionDate <= testDates[testDates.length - 1])
    out.push({
      fold: f,
      trainEndDate: dates[bounds[f] - 1] ?? testDates[0],
      testStartDate: testDates[0],
      testEndDate: testDates[testDates.length - 1],
      testTrades: test.length,
      metrics: subsetMetrics(test),
    })
  }
  return out
}

/** Parameter sensitivity over the displacement threshold (no selecting the best value as "optimal"). */
export function fptSensitivity(
  bars: FptBar[],
  base: Partial<FptConfig>,
  thresholds: number[],
  meta: { instrument: string; provider: string } = { instrument: "XAU/USD", provider: "cTrader" },
): Array<{ thresholdAtr: number; metrics: FptMetrics }> {
  return thresholds.map((thresholdAtr) => {
    const analysis = analyzeFpt(bars, { ...base, displacementThresholdAtr: thresholdAtr }, meta)
    return { thresholdAtr, metrics: analysis.metrics }
  })
}

/* ------------------------------------------------------------------ */
/* Portfolio simulation — documented single-position policy             */
/* ------------------------------------------------------------------ */

/**
 * Portfolio model: SINGLE POSITION AT A TIME.
 *
 * The four setups are evaluated independently (their per-setup statistics in
 * FptMetrics remain separate attribution views where overlaps are allowed),
 * but a combined portfolio equity curve must never double-count account risk.
 * So the portfolio simulator walks candidate trades in a deterministic order
 * (entry time, then setup-definition order A->D, then session date) and accepts
 * a trade only when no previously accepted trade is still open: a later signal
 * whose entry bar is at or before the accepted trade's exit bar is skipped
 * (same-bar entry/exit overlap counts as overlapping — conservative) and
 * reported. Each accepted trade is risked at 1R of account equity — the R unit
 * is already normalised by that trade's own risk distance — so accepted closed
 * trades' R values sum directly into portfolio equity without ever allocating
 * full account risk twice. Unresolved trades occupy the slot until their last
 * observable bar and are excluded from realised metrics.
 */
export interface FptPortfolioSkip {
  trade: FptTrade
  reason: "overlap-single-position"
}

export interface FptPortfolioResult {
  policy: "single-position"
  accepted: FptTrade[]
  skipped: FptPortfolioSkip[]
  /** Closed-trade metrics over accepted trades only (unresolved excluded). */
  metrics: FptMetrics
  /** Realised equity curve over accepted closed trades. */
  equity: Array<{ time: number; cumR: number }>
}

export function simulateFptPortfolio(trades: FptTrade[]): FptPortfolioResult {
  const order = new Map(FPT_SETUP_DEFS.map((d, i) => [d.id, i] as const))
  const candidates = [...trades].sort(
    (a, b) =>
      a.entryTime - b.entryTime ||
      (order.get(a.setupId) ?? 99) - (order.get(b.setupId) ?? 99) ||
      a.sessionDate.localeCompare(b.sessionDate) ||
      a.exitTime - b.exitTime,
  )
  const accepted: FptTrade[] = []
  const skipped: FptPortfolioSkip[] = []
  let busyUntil = Number.NEGATIVE_INFINITY
  for (const t of candidates) {
    if (t.entryTime > busyUntil) {
      accepted.push(t)
      busyUntil = t.exitTime
    } else {
      skipped.push({ trade: t, reason: "overlap-single-position" })
    }
  }
  return {
    policy: "single-position",
    accepted,
    skipped,
    metrics: computeFptMetrics(accepted),
    equity: fptEquityCurve(accepted),
  }
}

/* ------------------------------------------------------------------ */
/* Genuine walk-forward validation: train -> select -> lock -> test    */
/* ------------------------------------------------------------------ */

export interface FptWalkForwardFold {
  fold: number
  trainEndDate: string
  testStartDate: string
  testEndDate: string
  selectedThresholdAtr: number
  selection: "train-grid" | "fallback-default"
  trainTrades: number
  testTrades: number
  metrics: FptSubsetMetrics
}

export interface FptWalkForwardResult {
  folds: FptWalkForwardFold[]
  /** Concatenated out-of-sample result over all fold test segments (closed trades). */
  aggregate: FptSubsetMetrics
  thresholdsTried: number[]
}

type FptAnalyzeSubset = (bars: FptBar[], cfg: Partial<FptConfig>) => { days: FptDay[]; trades: FptTrade[] }

/**
 * Genuine walk-forward optimisation over the displacement threshold.
 *
 * For each chronological fold the dataset is split by session date into an
 * expanding training window and the following unseen test segment. Parameters
 * are selected using ONLY training bars (strictly before the test segment's
 * first session window), locked, and only then evaluated on the test segment
 * (prefix bars up to the segment end, so the causal engine sees the same
 * history a live forward run would — with the already-locked parameters).
 * Test outcomes never influence that fold's selection. Selection criterion
 * (deterministic): among grid values whose TRAIN window yields at least
 * `minTrainTrades` closed trades, maximise train net R, then profit factor,
 * then prefer the smallest threshold. If no grid value qualifies, the base
 * configuration's threshold is locked unchanged ("fallback-default" — still
 * honest out-of-sample evaluation, just without tuning). Fold test segments
 * are disjoint session-date ranges, so no trade can appear in two folds.
 *
 * The injectable analyzeFn exists for deterministic unit tests; production
 * callers use the real causal engine.
 */
export function walkForwardFptOptimized(
  bars: FptBar[],
  base: Partial<FptConfig> = {},
  opts: {
    folds?: number
    thresholds?: number[]
    minTrainTrades?: number
    meta?: { instrument: string; provider: string }
    analyzeFn?: FptAnalyzeSubset
  } = {},
): FptWalkForwardResult {
  const folds = Math.max(1, Math.floor(opts.folds ?? 3))
  const grid = (opts.thresholds ?? [0.1, 0.25, 0.5]).filter((v) => Number.isFinite(v) && v > 0)
  const thresholds = grid.length ? grid : [resolveFptConfig(base).displacementThresholdAtr]
  const minTrainTrades = Math.max(0, Math.floor(opts.minTrainTrades ?? 5))
  const analyze: FptAnalyzeSubset =
    opts.analyzeFn ?? ((b, c) => analyzeFpt(b, c, opts.meta ?? { instrument: "XAU/USD", provider: "cTrader" }))
  const emptyAggregate: FptSubsetMetrics = { trades: 0, wins: 0, losses: 0, winRate: 0, profitFactor: 0, netR: 0, avgR: 0 }

  const full = analyze(bars, base)
  const dayByDate = new Map(full.days.map((d) => [d.sessionDate, d] as const))
  const sessionDates = [...dayByDate.keys()].sort()
  const segments = folds + 1
  if (sessionDates.length < segments) return { folds: [], aggregate: { ...emptyAggregate }, thresholdsTried: thresholds }

  const bounds: number[] = []
  for (let i = 0; i <= segments; i++) bounds.push(Math.floor((sessionDates.length * i) / segments))

  const baseThreshold = resolveFptConfig(base).displacementThresholdAtr
  const outFolds: FptWalkForwardFold[] = []
  const allTestTrades: FptTrade[] = []

  for (let f = 1; f <= folds; f++) {
    const testDates = sessionDates.slice(bounds[f], bounds[f + 1])
    if (!testDates.length) continue
    const trainEndDate = sessionDates[bounds[f] - 1] ?? testDates[0]
    const testStartDay = dayByDate.get(testDates[0])!
    const testEndDay = dayByDate.get(testDates[testDates.length - 1])!
    const trainBars = bars.filter((b) => b.time < testStartDay.windowStart)
    const testBars = bars.filter((b) => b.time < testEndDay.windowEnd)

    // 1) Select on TRAIN ONLY — the test segment's bars/outcomes are not read here.
    let best: { threshold: number; metrics: FptMetrics } | null = null
    for (const th of thresholds) {
      const train = analyze(trainBars, { ...base, displacementThresholdAtr: th })
      const m = computeFptMetrics(train.trades)
      if (m.trades < minTrainTrades) continue
      if (
        !best ||
        m.netR > best.metrics.netR ||
        (m.netR === best.metrics.netR && m.profitFactor > best.metrics.profitFactor) ||
        (m.netR === best.metrics.netR && m.profitFactor === best.metrics.profitFactor && th < best.threshold)
      ) {
        best = { threshold: th, metrics: m }
      }
    }
    const locked = best ? best.threshold : baseThreshold
    const selection: FptWalkForwardFold["selection"] = best ? "train-grid" : "fallback-default"
    const trainTrades = best ? best.metrics.trades : computeFptMetrics(analyze(trainBars, base).trades).trades

    // 2) Locked parameters evaluate the unseen segment.
    const testAnalysis = analyze(testBars, { ...base, displacementThresholdAtr: locked })
    const testSet = new Set(testDates)
    const testTrades = testAnalysis.trades.filter((t) => t.closed && testSet.has(t.sessionDate))
    allTestTrades.push(...testTrades)
    outFolds.push({
      fold: f,
      trainEndDate,
      testStartDate: testDates[0],
      testEndDate: testDates[testDates.length - 1],
      selectedThresholdAtr: locked,
      selection,
      trainTrades,
      testTrades: testTrades.length,
      metrics: subsetMetrics(testTrades),
    })
  }

  return { folds: outFolds, aggregate: subsetMetrics(allTestTrades), thresholdsTried: thresholds }
}

/* ------------------------------------------------------------------ */
/* Main analysis                                                       */
/* ------------------------------------------------------------------ */

export function analyzeFpt(
  inputBars: FptBar[],
  partial: Partial<FptConfig> = {},
  meta: { instrument: string; provider: string } = { instrument: "XAU/USD", provider: "cTrader" },
): FptAnalysis {
  const cfg = resolveFptConfig(partial)
  const bars = normalizeBars(inputBars)
  const intervalSeconds = inferIntervalSeconds(bars)
  const emptyMetrics = computeFptMetrics([])
  if (bars.length < 2) {
    return {
      strategyId: FPT_STRATEGY_ID,
      config: cfg,
      days: [],
      trades: [],
      openTrades: [],
      metrics: emptyMetrics,
      intervalSeconds,
      barCount: bars.length,
      firstBarTime: bars[0]?.time ?? null,
      lastBarTime: bars[bars.length - 1]?.time ?? null,
    }
  }
  const atrSeries = wilderAtrSeries(bars, cfg.atrPeriod)
  const atrAt = (idx: number): number | null => {
    const v = atrSeries[idx]
    return Number.isFinite(v) && v > 0 ? v : null
  }
  const indexByTime = new Map<number, number>()
  bars.forEach((b, i) => indexByTime.set(b.time, i))
  const pivots = detectPivots(bars, cfg.pivotLength)
  const allBos = detectBosEvents(bars, pivots, cfg.breakMode)

  const firstDate = nyWallParts(bars[0].time).date
  const lastDate = nyWallParts(bars[bars.length - 1].time).date
  const isSundayDateStr = (dateStr: string): boolean =>
    new Date(Date.UTC(...dateStr.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))) as [number, number, number])).getUTCDay() === 0

  const sessionDates: string[] = []
  for (let d = addDaysDate(firstDate, -2); d <= addDaysDate(lastDate, 2); d = addDaysDate(d, 1)) {
    if (!isWeekdayDate(d)) continue
    // Sunday-reopen sessions (Monday sessionDate whose window opens Sunday
    // 18:00 America/New_York) are excluded entirely when disabled: no day
    // entry, no setups, no trades for that session.
    if (!cfg.includeSundayReopen && isSundayDateStr(addDaysDate(d, -1))) continue
    const start = nyEpoch(addDaysDate(d, -1), 18, 0)
    const end = nyEpoch(d, cfg.sessionEndHour, 0)
    if (end <= bars[0].time || start > bars[bars.length - 1].time) continue
    sessionDates.push(d)
  }

  const days: FptDay[] = []
  const allTrades: FptTrade[] = []

  for (const sessionDate of sessionDates) {
    const prevDate = addDaysDate(sessionDate, -1)
    const windowStart = nyEpoch(prevDate, 18, 0)
    const windowEnd = nyEpoch(sessionDate, cfg.sessionEndHour, 0)
    const isSundayReopen = isSundayDateStr(prevDate)

    const refAt = (dateStr: string, hour: number): FptReference | null => {
      const t = nyEpoch(dateStr, hour, 0)
      const idx = indexByTime.get(t)
      if (idx == null) return null
      return { price: bars[idx].open, time: t, barIndex: idx }
    }
    const r6 = refAt(prevDate, 18)
    const r8 = refAt(prevDate, 20)
    const midpoint = r6 && r8 ? (r6.price + r8.price) / 2 : null
    const referenceDiff = r6 && r8 ? r8.price - r6.price : null
    const absReferenceDiff = referenceDiff == null ? null : Math.abs(referenceDiff)
    const atrR8 = r8 ? atrAt(r8.barIndex) : null
    const normalizedDisplacement = absReferenceDiff != null && atrR8 ? absReferenceDiff / atrR8 : null

    let classification: FptClassification = "INVALID / INSUFFICIENT DATA"
    if (r6 && r8 && atrR8 && absReferenceDiff != null) {
      if (absReferenceDiff <= cfg.displacementThresholdAtr * atrR8) classification = "NEAR FAIR PRICE"
      else classification = referenceDiff! > 0 ? "DISPLACED ABOVE" : "DISPLACED BELOW"
    }

    const gapFor = (ref: FptReference | null): FptGap | null => {
      if (!ref || ref.barIndex === 0) return null
      const prevClose = bars[ref.barIndex - 1].close
      const size = ref.price - prevClose
      const direction = size > cfg.gapTolerance ? "up" : size < -cfg.gapTolerance ? "down" : "none"
      let status: FptGap["status"] = "unfilled"
      if (direction !== "none") {
        const halfLevel = prevClose + size * 0.5
        let filled = false
        let touchedHalf = false
        for (let j = ref.barIndex + 1; j < bars.length && bars[j].time < windowEnd; j++) {
          if (direction === "up") {
            if (bars[j].low <= prevClose) filled = true
            if (bars[j].low <= halfLevel) touchedHalf = true
          } else {
            if (bars[j].high >= prevClose) filled = true
            if (bars[j].high >= halfLevel) touchedHalf = true
          }
          if (filled) break
        }
        status = filled ? "filled" : touchedHalf ? "partially-filled" : "unfilled"
      } else {
        status = "filled"
      }
      return { previousClose: prevClose, size, direction, status, fillLevel: prevClose }
    }

    const windowEndIdx = bars.reduce((acc, b, i) => (b.time < windowEnd ? i : acc), -1)
    // A session-end liquidation is verified ONLY when the final bar of the
    // session (the bar ending exactly at windowEnd) is present in the data.
    // If the dataset ends mid-session or the final candles are missing, trades
    // that never hit SL/TP remain OPEN/unresolved instead of being force-closed.
    const sessionEndVerified = intervalSeconds > 0 && indexByTime.has(windowEnd - intervalSeconds)
    let prior24High: number | null = null
    let prior24Low: number | null = null
    for (const b of bars) {
      if (b.time >= windowStart - 86400 && b.time < windowStart) {
        prior24High = prior24High == null ? b.high : Math.max(prior24High, b.high)
        prior24Low = prior24Low == null ? b.low : Math.min(prior24Low, b.low)
      }
    }

    let openingBias: FptDirection | null = null
    let openingBiasTime: number | null = null
    let biasBarIndex = -1
    if (r6) {
      biasBarIndex = r6.barIndex + cfg.openingBars
      const bb = bars[biasBarIndex]
      if (bb) {
        openingBiasTime = bb.time
        openingBias = bb.close > r6.price ? "bullish" : bb.close < r6.price ? "bearish" : null
      }
    }

    const bosEvents = allBos.filter((e) => e.time >= windowStart && e.time < windowEnd)
    const dayMeta = { sessionDate, isSundayReopen, r6, r8 }

    const check = (name: string, passed: boolean, detail: string): FptCheck => ({ name, passed, detail })
    const firstBos = (dir: FptDirection, fromIndex: number, toIndex?: number): FptBosEvent | null =>
      bosEvents.find((e) => e.direction === dir && e.index >= fromIndex && (toIndex == null || e.index < toIndex)) ?? null
    const stopFromPivot = (dir: FptDirection, signalIndex: number): number | null => {
      const atr = atrAt(signalIndex)
      if (!atr) return null
      if (dir === "bullish") {
        const p = lastConfirmedPivot(pivots, "low", signalIndex)
        return p ? p.level - cfg.stopBufferAtr * atr : null
      }
      const p = lastConfirmedPivot(pivots, "high", signalIndex)
      return p ? p.level + cfg.stopBufferAtr * atr : null
    }
    const extremeSince = (dir: FptDirection, fromIdx: number, toIdx: number): number | null => {
      if (fromIdx < 0 || toIdx < fromIdx || toIdx >= bars.length) return null
      let best = dir === "bullish" ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY
      for (let j = fromIdx; j <= toIdx; j++) {
        best = dir === "bullish" ? Math.min(best, bars[j].low) : Math.max(best, bars[j].high)
      }
      return Number.isFinite(best) ? best : null
    }
    const stopFromExtreme = (dir: FptDirection, fromIdx: number, toIdx: number): number | null => {
      const atr = atrAt(toIdx)
      const ex = extremeSince(dir, fromIdx, toIdx)
      if (atr == null || ex == null) return null
      return dir === "bullish" ? ex - cfg.stopBufferAtr * atr : ex + cfg.stopBufferAtr * atr
    }

    const finishSetup = (
      def: (typeof FPT_SETUP_DEFS)[number],
      checks: FptCheck[],
      direction: FptDirection | null,
      targetLabel: string | null,
      req: TradeRequest | null,
      rejectReason: string | null,
    ): FptSetupOutcome => {
      if (!cfg.enabledSetups[def.id]) {
        return { setupId: def.id, label: def.label, status: "disabled", direction, targetLabel, checks, rejectReason: "setup-disabled-in-config", trade: null }
      }
      if (!req) {
        return { setupId: def.id, label: def.label, status: "no-setup", direction, targetLabel, checks, rejectReason, trade: null }
      }
      const built = buildTrade(bars, cfg, windowEndIdx, dayMeta, def.id, def, req, meta, sessionEndVerified)
      if (!built.ok) {
        checks.push(check("Trade construction", false, built.reason))
        return { setupId: def.id, label: def.label, status: "rejected", direction: req.direction, targetLabel: req.targetLabel, checks, rejectReason: built.reason, trade: null }
      }
      checks.push(check("Risk/reward after costs", true, `planned RR ${built.trade.rewardRisk.toFixed(3)} >= ${cfg.minRewardRisk}`))
      allTrades.push(built.trade)
      return { setupId: def.id, label: def.label, status: "candidate", direction: req.direction, targetLabel: req.targetLabel, checks, rejectReason: null, trade: built.trade }
    }

    const setups: FptSetupOutcome[] = []

    /* ---------- Setup A: 6PM continuation ---------- */
    {
      const def = FPT_SETUP_DEFS[0]
      const checks: FptCheck[] = []
      checks.push(check("R6 reference available", r6 != null, r6 ? `R6 ${r6.price}` : "18:00 NY bar missing — signals suppressed"))
      checks.push(check("Opening bias resolved", openingBias != null, openingBias ? `${openingBias} at ${openingBiasTime}` : "bias bars unavailable or close == R6"))
      let req: TradeRequest | null = null
      let reject: string | null = null
      if (r6 && openingBias) {
        const r8Idx = r8 ? r8.barIndex : Number.POSITIVE_INFINITY
        // Window: after the bias bar through the 20:00 (R8) bar inclusive —
        // on coarse timeframes the R8 bar's close completes the opening move.
        const bos = firstBos(openingBias, biasBarIndex + 1, r8 ? r8.barIndex + 1 : undefined)
        checks.push(check("BOS in bias direction (after bias, through 20:00 bar)", bos != null, bos ? `BOS ${bos.direction} at ${bos.time} through ${bos.level}` : "no qualifying BOS in the opening window"))
        if (bos) {
          const stop = stopFromPivot(openingBias, bos.index)
          checks.push(check("Confirmed pivot stop available", stop != null, stop != null ? `stop ${stop}` : "no confirmed opposite pivot known at signal"))
          const entryIdx = bos.index + 1
          const entryPrice = bars[entryIdx]?.open
          const pool: Array<{ label: string; price: number }> = []
          if (r8 && entryIdx >= r8.barIndex) pool.push({ label: "R8", price: r8.price })
          if (midpoint != null && r8 && entryIdx >= r8.barIndex) pool.push({ label: "Midpoint", price: midpoint })
          if (openingBias === "bullish" && prior24High != null) pool.push({ label: "Prior-24h High", price: prior24High })
          if (openingBias === "bearish" && prior24Low != null) pool.push({ label: "Prior-24h Low", price: prior24Low })
          const ahead = entryPrice == null ? [] : pool.filter((c) => (openingBias === "bullish" ? c.price > entryPrice : c.price < entryPrice))
          ahead.sort((a, b) => Math.abs(a.price - entryPrice) - Math.abs(b.price - entryPrice))
          const target = ahead[0]
          checks.push(check("Known target ahead of entry", target != null, target ? `${target.label} ${target.price}` : "no known reference/liquidity level ahead in bias direction"))
          if (stop != null && target && entryPrice != null) {
            req = { direction: openingBias, signalIndex: bos.index, stopPrice: stop, targetPrice: target.price, targetLabel: target.label }
          } else {
            reject = stop == null ? "no-confirmed-pivot-for-stop" : "no-target-ahead"
          }
        } else {
          reject = "no-bos-in-window"
        }
      } else {
        reject = !r6 ? "missing-r6" : "unresolved-opening-bias"
      }
      setups.push(finishSetup(def, checks, openingBias, req?.targetLabel ?? null, req, reject))
    }

    /* ---------- Setup B: 6PM reversion toward R6 ---------- */
    {
      const def = FPT_SETUP_DEFS[1]
      const checks: FptCheck[] = []
      checks.push(check("R6 reference available", r6 != null, r6 ? `R6 ${r6.price}` : "18:00 NY bar missing — signals suppressed"))
      let req: TradeRequest | null = null
      let reject: string | null = null
      let direction: FptDirection | null = null
      if (r6) {
        let armIdx = -1
        let away: FptDirection | null = null
        for (let j = r6.barIndex; j < bars.length && bars[j].time < windowEnd; j++) {
          const atr = atrAt(j)
          if (!atr) continue
          const disp = bars[j].close - r6.price
          if (Math.abs(disp) > cfg.reversionDisplacementAtr * atr) {
            armIdx = j
            away = disp > 0 ? "bullish" : "bearish"
            break
          }
        }
        checks.push(check(`Displacement from R6 exceeds ${cfg.reversionDisplacementAtr}×ATR`, armIdx >= 0, armIdx >= 0 ? `armed ${away} at ${bars[armIdx].time}` : "price never displaced far enough from R6"))
        if (armIdx >= 0 && away) {
          direction = away === "bullish" ? "bearish" : "bullish"
          const bos = firstBos(direction, armIdx + 1)
          checks.push(check("BOS back toward R6", bos != null, bos ? `BOS ${bos.direction} at ${bos.time}` : "no toward-R6 BOS after arming"))
          if (bos) {
            const stop = stopFromExtreme(direction, r6.barIndex, bos.index)
            checks.push(check("Displacement-extreme stop available", stop != null, stop != null ? `stop ${stop}` : "ATR/extreme unavailable"))
            if (stop != null) {
              req = { direction, signalIndex: bos.index, stopPrice: stop, targetPrice: r6.price, targetLabel: "R6" }
            } else {
              reject = "no-stop-anchor"
            }
          } else {
            reject = "no-bos-after-arm"
          }
        } else {
          reject = "never-armed"
        }
      } else {
        reject = "missing-r6"
      }
      setups.push(finishSetup(def, checks, direction, "R6", req, reject))
    }

    /* ---------- Setup C: Asian continuation toward R6 ---------- */
    {
      const def = FPT_SETUP_DEFS[2]
      const checks: FptCheck[] = []
      checks.push(check("R6 and R8 available", r6 != null && r8 != null, `${r6 ? `R6 ${r6.price}` : "R6 missing"}${r8 ? `, R8 ${r8.price}` : ", R8 missing"}`))
      const displaced = classification === "DISPLACED ABOVE" || classification === "DISPLACED BELOW"
      checks.push(check("References materially displaced", displaced, `classification ${classification}${atrR8 ? ` (threshold ${(cfg.displacementThresholdAtr * atrR8).toFixed(2)})` : ""}`))
      let req: TradeRequest | null = null
      let reject: string | null = null
      let direction: FptDirection | null = null
      if (r6 && r8 && displaced && referenceDiff != null) {
        // Spec example: R8 above R6 -> setup targeting R6 is bearish (and mirrored).
        direction = referenceDiff > 0 ? "bearish" : "bullish"
        const bos = firstBos(direction, r8.barIndex)
        checks.push(check("BOS toward R6 after 20:00", bos != null, bos ? `BOS ${bos.direction} at ${bos.time}` : "no toward-R6 BOS after the Asian open"))
        if (bos) {
          const stop = stopFromPivot(direction, bos.index)
          checks.push(check("Confirmed pivot stop available", stop != null, stop != null ? `stop ${stop}` : "no confirmed opposite pivot known at signal"))
          if (stop != null) {
            req = { direction, signalIndex: bos.index, stopPrice: stop, targetPrice: r6.price, targetLabel: "R6" }
          } else {
            reject = "no-confirmed-pivot-for-stop"
          }
        } else {
          reject = "no-bos-after-r8"
        }
      } else {
        reject = !r6 || !r8 ? "missing-reference" : "not-displaced"
      }
      setups.push(finishSetup(def, checks, direction, "R6", req, reject))
    }

    /* ---------- Setup D: Asian reversion (near references) ---------- */
    {
      const def = FPT_SETUP_DEFS[3]
      const checks: FptCheck[] = []
      const near = classification === "NEAR FAIR PRICE"
      checks.push(check("R6 and R8 available", r6 != null && r8 != null, `${r6 ? `R6 ${r6.price}` : "R6 missing"}${r8 ? `, R8 ${r8.price}` : ", R8 missing"}`))
      checks.push(check("References near fair price", near, `classification ${classification}`))
      let req: TradeRequest | null = null
      let reject: string | null = null
      let direction: FptDirection | null = null
      let targetLabel: string | null = null
      if (r6 && r8 && near) {
        const zoneHigh = Math.max(r6.price, r8.price)
        const zoneLow = Math.min(r6.price, r8.price)
        let armIdx = -1
        for (let j = r8.barIndex; j < bars.length && bars[j].time < windowEnd; j++) {
          const atr = atrAt(j)
          if (!atr) continue
          const c = bars[j].close
          if (c > zoneHigh + cfg.reversionDisplacementAtr * atr || c < zoneLow - cfg.reversionDisplacementAtr * atr) {
            armIdx = j
            break
          }
        }
        checks.push(check(`Displacement from fair-price zone exceeds ${cfg.reversionDisplacementAtr}×ATR`, armIdx >= 0, armIdx >= 0 ? `armed at ${bars[armIdx].time}` : "price stayed near the zone"))
        if (armIdx >= 0) {
          const above = bars[armIdx].close > zoneHigh
          direction = above ? "bearish" : "bullish"
          const target = above ? zoneLow : zoneHigh
          targetLabel = above ? (zoneLow === r6.price ? "R6" : "R8") : (zoneHigh === r6.price ? "R6" : "R8")
          const bos = firstBos(direction, armIdx + 1)
          checks.push(check("BOS back toward the zone", bos != null, bos ? `BOS ${bos.direction} at ${bos.time}` : "no toward-zone BOS after arming"))
          if (bos) {
            const stop = stopFromExtreme(direction, r8.barIndex, bos.index)
            checks.push(check("Displacement-extreme stop available", stop != null, stop != null ? `stop ${stop}` : "ATR/extreme unavailable"))
            if (stop != null) {
              req = { direction, signalIndex: bos.index, stopPrice: stop, targetPrice: target, targetLabel }
            } else {
              reject = "no-stop-anchor"
            }
          } else {
            reject = "no-bos-after-arm"
          }
        } else {
          reject = "never-armed"
        }
      } else {
        reject = !r6 || !r8 ? "missing-reference" : "not-near"
      }
      setups.push(finishSetup(def, checks, direction, targetLabel, req, reject))
    }

    days.push({
      sessionDate,
      weekday: new Date(Date.UTC(...sessionDate.split("-").map((v, i) => (i === 1 ? Number(v) - 1 : Number(v))) as [number, number, number])).getUTCDay(),
      isSundayReopen,
      windowStart,
      windowEnd,
      r6,
      r8,
      midpoint,
      referenceDiff,
      absReferenceDiff,
      atrAtR8: atrR8,
      normalizedDisplacement,
      classification,
      gap6: gapFor(r6),
      gap8: gapFor(r8),
      prior24High,
      prior24Low,
      openingBias,
      openingBiasTime,
      bosEvents,
      setups,
    })
  }

  allTrades.sort((a, b) => a.entryTime - b.entryTime)
  return {
    strategyId: FPT_STRATEGY_ID,
    config: cfg,
    days,
    trades: allTrades,
    openTrades: allTrades.filter((t) => !t.closed),
    metrics: computeFptMetrics(allTrades),
    intervalSeconds,
    barCount: bars.length,
    firstBarTime: bars[0]?.time ?? null,
    lastBarTime: bars[bars.length - 1]?.time ?? null,
  }
}
