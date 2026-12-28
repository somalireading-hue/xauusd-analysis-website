/**
 * Strategy Swarm Engine — parameter sweep over the Module 2 NY-midnight engine.
 *
 * Data-source agnostic: takes a `M2Bar[]` (already prepared) and runs a staged
 * parameter sweep, applies the repo's significance gate (≥30 trades, positive
 * expectancy, PF>1, bootstrap CI lower bound > 0), and runs a 2-fold
 * walk-forward split to flag overfit.
 *
 * Bootstrap is LAZY: the expensive 5000-rep bootstrap only runs on combos that
 * already pass the trade-count gate, keeping the full sweep within serverless
 * time limits.
 *
 * Honesty: this is IN-SAMPLE optimization. The walk-forward split is a
 * robustness screen, not a fresh out-of-sample holdout. Results are ranked but
 * NOT promoted — consistent with docs/QUANT_AUDIT.md's no-promotion stance.
 */

import {
  backtestModule2,
  prepareModule2Bars,
  type M2Bar,
  type Module2Options,
} from "./module2"
import { bootstrapNetRci } from "./strategySynthesis"

/* ------------------------------------------------------------------ */
/* Sweep result types                                                 */
/* ------------------------------------------------------------------ */

export interface SweepResult {
  config: Record<string, unknown>
  label: string
  trades: number
  winRate: number
  profitFactor: number | null
  avgNetR: number
  sumNetR: number
  maxDrawdownR: number
  tp1Rate: number
  fvgTrades: number
  stTrades: number
  daysTested: number
  bootCiLow: number | null
  bootCiHigh: number | null
  bootMean: number | null
  passesTradeGate: boolean
  passesExpectancy: boolean
  passesCiGate: boolean
  passesAll: boolean
}

export interface WFResult {
  label: string
  h1Trades: number
  h1AvgNetR: number
  h1PF: number | null
  h2Trades: number
  h2AvgNetR: number
  h2PF: number | null
  bothProfitable: boolean
  robust: boolean
}

export interface SwarmOutput {
  meta: {
    bars: number
    firstDate: string
    lastDate: string
    s1Combos: number
    s2Combos: number
    passingAll: number
    robust: number
    generatedAt: string
    honesty: string
  }
  top10: SweepResult[]
  robust: WFResult[]
  allPassing: SweepResult[]
}

/* ------------------------------------------------------------------ */
/* Label + evaluation                                                 */
/* ------------------------------------------------------------------ */

function cfgLabel(cfg: Partial<Module2Options>): string {
  const parts: string[] = []
  if (cfg.biasSource) parts.push(`bias=${cfg.biasSource}`)
  if (cfg.models) parts.push(`models=${cfg.models}`)
  if (cfg.fvgTimeframe) parts.push(`tf=${cfg.fvgTimeframe}`)
  if (cfg.fvgEntry) parts.push(`fvgEntry=${cfg.fvgEntry}`)
  if (cfg.fvgSweepMode) parts.push(`fvgSweep=${cfg.fvgSweepMode}`)
  if (cfg.stTrigger) parts.push(`st=${cfg.stTrigger}`)
  if (cfg.judasEndHour != null) parts.push(`cut=${cfg.judasEndHour}`)
  if (cfg.exitHour != null) parts.push(`exit=${cfg.exitHour}`)
  if (cfg.requireOpenCross != null) parts.push(`openx=${cfg.requireOpenCross ? 1 : 0}`)
  if (cfg.slAnchor) parts.push(`sl=${cfg.slAnchor}`)
  if (cfg.stopBufferAtr != null) parts.push(`buf=${cfg.stopBufferAtr}`)
  if (cfg.targetMode) parts.push(`exitM=${cfg.targetMode}`)
  if (cfg.targetR != null) parts.push(`R=${cfg.targetR}`)
  if (cfg.tp1Usd != null) parts.push(`tp1=${cfg.tp1Usd}`)
  if (cfg.tp2Usd != null) parts.push(`tp2=${cfg.tp2Usd}`)
  if (cfg.costPerOz != null) parts.push(`cost=${cfg.costPerOz}`)
  if (cfg.fvgAnyPoolSide) parts.push(`anyside=1`)
  if (cfg.skipPreMidnightFvgTouch) parts.push(`skiptouch=1`)
  return parts.join(" ")
}

function evaluate(bars: M2Bar[], cfg: Partial<Module2Options>): SweepResult {
  const bt = backtestModule2(bars, cfg)
  const passesTradeGate = bt.tradesTaken >= 30
  // LAZY bootstrap: only run on combos with enough trades to be meaningful.
  let bootCiLow: number | null = null
  let bootCiHigh: number | null = null
  let bootMean: number | null = null
  let passesExpectancy = false
  let passesCiGate = false
  if (passesTradeGate) {
    const boot = bootstrapNetRci(bt.trades, 2000)
    bootCiLow = boot.ciLow
    bootCiHigh = boot.ciHigh
    bootMean = boot.mean
    passesExpectancy = boot.n > 0 && boot.mean > 0 && (bt.profitFactor ?? 0) > 1
    passesCiGate = boot.lowerBoundAboveZero
  }
  return {
    config: cfg as Record<string, unknown>,
    label: cfgLabel(cfg),
    trades: bt.tradesTaken,
    winRate: bt.winRate,
    profitFactor: bt.profitFactor,
    avgNetR: bt.avgNetR,
    sumNetR: bt.sumNetR,
    maxDrawdownR: bt.maxDrawdownR,
    tp1Rate: bt.tp1Rate,
    fvgTrades: bt.fvgTrades,
    stTrades: bt.stTrades,
    daysTested: bt.daysTested,
    bootCiLow,
    bootCiHigh,
    bootMean,
    passesTradeGate,
    passesExpectancy,
    passesCiGate,
    passesAll: passesTradeGate && passesExpectancy && passesCiGate,
  }
}

/* ------------------------------------------------------------------ */
/* Stage 1 — structural sweep                                         */
/* ------------------------------------------------------------------ */

export function stage1(bars: M2Bar[]): SweepResult[] {
  const results: SweepResult[] = []
  const biasSources = ["prev-daily", "prev-4h", "d4h-agree"] as const
  const models = ["both", "fvg", "stophunt"] as const
  const timeframes = ["5m", "15m", "30m"] as const
  const sweepModes = ["asian-pool", "london-range"] as const
  const triggers = ["mss", "turtle-soup"] as const
  const openCross = [true, false] as const

  for (const biasSource of biasSources) {
    for (const model of models) {
      for (const tf of timeframes) {
        for (const sweepMode of sweepModes) {
          for (const trigger of triggers) {
            for (const oc of openCross) {
              const cfg: Partial<Module2Options> = {
                biasSource, models: model, fvgTimeframe: tf,
                fvgSweepMode: sweepMode, stTrigger: trigger,
                requireOpenCross: oc, costPerOz: 0.45,
              }
              results.push(evaluate(bars, cfg))
            }
          }
        }
      }
    }
  }
  return results
}

/* ------------------------------------------------------------------ */
/* Stage 2 — exit/risk sweep on top structural combos                 */
/* ------------------------------------------------------------------ */

export interface Stage2Grid {
  buffers?: readonly number[]
  costs?: readonly number[]
  tp1s?: readonly number[]
  tp2s?: readonly number[]
  targetRs?: readonly number[]
}

export function stage2(
  bars: M2Bar[],
  topStructural: SweepResult[],
  topN = 3,
  grid?: Stage2Grid,
): SweepResult[] {
  const base = topStructural.slice(0, topN)
  const results: SweepResult[] = []
  const targetModes = ["ch11", "fixed-r", "liquidity", "adr5"] as const
  const slAnchors = ["judas-extreme", "fvg-edge"] as const
  const buffers = grid?.buffers ?? [0, 0.5]
  const costs = grid?.costs ?? [0.30, 0.45, 0.60]
  const tp1s = grid?.tp1s ?? [15, 25, 35]
  const tp2s = grid?.tp2s ?? [35, 45]
  const targetRs = grid?.targetRs ?? [1.5, 2, 3]

  for (const baseCombo of base) {
    const baseCfg = baseCombo.config as Partial<Module2Options>
    for (const targetMode of targetModes) {
      for (const slAnchor of slAnchors) {
        for (const buf of buffers) {
          for (const cost of costs) {
            if (targetMode === "ch11") {
              for (const tp1 of tp1s) {
                for (const tp2 of tp2s) {
                  const cfg: Partial<Module2Options> = {
                    ...baseCfg, targetMode, slAnchor, stopBufferAtr: buf,
                    costPerOz: cost, tp1Usd: tp1, tp2Usd: tp2,
                  }
                  results.push(evaluate(bars, cfg))
                }
              }
            } else if (targetMode === "fixed-r") {
              for (const r of targetRs) {
                const cfg: Partial<Module2Options> = {
                  ...baseCfg, targetMode, slAnchor, stopBufferAtr: buf,
                  costPerOz: cost, targetR: r,
                }
                results.push(evaluate(bars, cfg))
              }
            } else {
              const cfg: Partial<Module2Options> = {
                ...baseCfg, targetMode, slAnchor, stopBufferAtr: buf,
                costPerOz: cost,
              }
              results.push(evaluate(bars, cfg))
            }
          }
        }
      }
    }
  }
  return results
}

/* ------------------------------------------------------------------ */
/* Stage 3 — walk-forward 2-fold split on top candidates              */
/* ------------------------------------------------------------------ */

function splitHalf(bars: M2Bar[]): { half1: M2Bar[]; half2: M2Bar[] } {
  if (bars.length < 2) return { half1: bars, half2: bars }
  const mid = bars[Math.floor(bars.length / 2)].time
  const half1 = bars.filter((b) => b.time < mid)
  const half2 = bars.filter((b) => b.time >= mid)
  return { half1, half2 }
}

export function walkForward(
  bars: M2Bar[],
  candidates: SweepResult[],
  topN = 20,
): WFResult[] {
  const { half1, half2 } = splitHalf(bars)
  const out: WFResult[] = []
  for (const cand of candidates.slice(0, topN)) {
    const cfg = cand.config as Partial<Module2Options>
    const bt1 = backtestModule2(half1, cfg)
    const bt2 = backtestModule2(half2, cfg)
    const h1Profitable = bt1.tradesTaken >= 10 && bt1.avgNetR > 0 && (bt1.profitFactor ?? 0) > 1
    const h2Profitable = bt2.tradesTaken >= 10 && bt2.avgNetR > 0 && (bt2.profitFactor ?? 0) > 1
    out.push({
      label: cand.label,
      h1Trades: bt1.tradesTaken,
      h1AvgNetR: bt1.avgNetR,
      h1PF: bt1.profitFactor,
      h2Trades: bt2.tradesTaken,
      h2AvgNetR: bt2.avgNetR,
      h2PF: bt2.profitFactor,
      bothProfitable: h1Profitable && h2Profitable,
      robust: h1Profitable && h2Profitable,
    })
  }
  return out
}

/* ------------------------------------------------------------------ */
/* Main orchestrator                                                  */
/* ------------------------------------------------------------------ */

export interface SwarmConfig {
  stage2TopN?: number
  stage2Grid?: Stage2Grid
  wfTopN?: number
}

export function runSwarm(rawBars: M2Bar[], config: SwarmConfig = {}): SwarmOutput {
  const bars = prepareModule2Bars(rawBars)

  const firstDate = new Date(bars[0].time * 1000).toISOString()
  const lastDate = new Date(bars[bars.length - 1].time * 1000).toISOString()

  const s1 = stage1(bars)
  const s1Passing = s1.filter((r) => r.passesAll)
  const s1Ranked = [...s1].sort((a, b) => {
    if (a.passesAll !== b.passesAll) return a.passesAll ? -1 : 1
    return b.trades - a.trades
  })
  const topStructuralN = config.stage2TopN ?? 5
  const topStructural = s1Ranked.slice(0, topStructuralN)
  const s2 = stage2(bars, topStructural, topStructuralN, config.stage2Grid)
  const s2Passing = s2.filter((r) => r.passesAll)

  const allPassing = [...s1Passing, ...s2Passing].sort((a, b) => b.avgNetR - a.avgNetR)
  const wfTopN = config.wfTopN ?? 20
  const wf = walkForward(bars, allPassing, wfTopN)
  const robust = wf.filter((w) => w.robust)

  const finalRanked = [...allPassing].sort((a, b) => {
    const ra = robust.find((r) => r.label === a.label)
    const rb = robust.find((r) => r.label === b.label)
    if (ra && !rb) return -1
    if (!ra && rb) return 1
    return b.avgNetR - a.avgNetR
  })

  return {
    meta: {
      bars: bars.length,
      firstDate: firstDate.slice(0, 10),
      lastDate: lastDate.slice(0, 10),
      s1Combos: s1.length,
      s2Combos: s2.length,
      passingAll: allPassing.length,
      robust: robust.length,
      generatedAt: new Date().toISOString(),
      honesty:
        "In-sample optimization. Walk-forward is a robustness screen, not a fresh OOS holdout. No promotion.",
    },
    top10: finalRanked.slice(0, 10),
    robust,
    allPassing: allPassing.slice(0, 100),
  }
}
