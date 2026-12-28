/**
 * Strategy Swarm — parameter sweep over the Module 2 NY-midnight engine.
 *
 * Pulls 5m bars from a local CSV, runs a staged parameter sweep, applies the
 * repo's significance gate (≥30 trades, positive expectancy, PF>1, bootstrap
 * CI lower bound > 0), and runs a 2-fold walk-forward split to flag overfit.
 *
 * Honesty: this is IN-SAMPLE optimization. The walk-forward split is a
 * robustness screen, not a fresh out-of-sample holdout. Results are ranked but
 * NOT promoted — consistent with docs/QUANT_AUDIT.md's no-promotion stance.
 *
 * Run: npx tsx scripts/swarm.ts
 */

import { readFileSync, writeFileSync } from "node:fs"
import {
  backtestModule2,
  prepareModule2Bars,
  type M2Bar,
  type Module2Options,
} from "../lib/module2"
import { bootstrapNetRci } from "../lib/strategySynthesis"

const CSV_PATH = ".swarm-data/bars.csv"
const OUT_PATH = ".swarm-data/swarm-results.json"

/* ------------------------------------------------------------------ */
/* CSV loading                                                        */
/* ------------------------------------------------------------------ */

function loadBars(path: string): M2Bar[] {
  const raw = readFileSync(path, "utf8")
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0)
  const bars: M2Bar[] = []
  for (const line of lines) {
    const parts = line.split(",")
    if (parts.length < 5) continue
    const time = Number(parts[0])
    const o = Number(parts[1])
    const h = Number(parts[2])
    const l = Number(parts[3])
    const c = Number(parts[4])
    if (!Number.isFinite(time) || !Number.isFinite(o) || !Number.isFinite(h) ||
        !Number.isFinite(l) || !Number.isFinite(c)) continue
    if (time <= 0 || o <= 0 || h <= 0 || l <= 0 || c <= 0) continue
    bars.push({ time, open: o, high: h, low: l, close: c })
  }
  return bars
}

/* ------------------------------------------------------------------ */
/* Sweep result types                                                 */
/* ------------------------------------------------------------------ */

interface SweepResult {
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
  bootCiLow: number
  bootCiHigh: number
  bootMean: number
  passesTradeGate: boolean
  passesExpectancy: boolean
  passesCiGate: boolean
  passesAll: boolean
}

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
  const boot = bootstrapNetRci(bt.trades, 5000)
  const passesTradeGate = bt.tradesTaken >= 30
  const passesExpectancy = boot.n > 0 && boot.mean > 0 && (bt.profitFactor ?? 0) > 1
  const passesCiGate = boot.lowerBoundAboveZero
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
    bootCiLow: boot.ciLow,
    bootCiHigh: boot.ciHigh,
    bootMean: boot.mean,
    passesTradeGate,
    passesExpectancy,
    passesCiGate,
    passesAll: passesTradeGate && passesExpectancy && passesCiGate,
  }
}

/* ------------------------------------------------------------------ */
/* Stage 1 — structural sweep                                         */
/* ------------------------------------------------------------------ */

function stage1(bars: M2Bar[]): SweepResult[] {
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

function stage2(bars: M2Bar[], topStructural: SweepResult[], topN = 15): SweepResult[] {
  const base = topStructural.slice(0, topN)
  const results: SweepResult[] = []
  const targetModes = ["ch11", "fixed-r", "liquidity", "adr5"] as const
  const slAnchors = ["judas-extreme", "fvg-edge"] as const
  const buffers = [0, 0.5, 1.0] as const
  const costs = [0.30, 0.45, 0.60] as const
  const tp1s = [15, 25, 35] as const
  const tp2s = [35, 45, 55] as const
  const targetRs = [1.5, 2, 2.5, 3] as const

  for (const baseCombo of base) {
    const baseCfg = baseCombo.config as Partial<Module2Options>
    for (const targetMode of targetModes) {
      for (const slAnchor of slAnchors) {
        for (const buf of buffers) {
          for (const cost of costs) {
            // ch11: sweep tp1/tp2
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

interface WFResult {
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

function walkForward(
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
/* Main                                                               */
/* ------------------------------------------------------------------ */

function main() {
  console.log(`[swarm] Loading bars from ${CSV_PATH} ...`)
  const bars = loadBars(CSV_PATH)
  const prepared = prepareModule2Bars(bars)
  console.log(`[swarm] Loaded ${bars.length} raw bars → ${prepared.length} prepared 5m bars`)
  if (prepared.length < 500) {
    console.error(`[swarm] ERROR: only ${prepared.length} bars loaded. Need a full 6-month 5m series.`)
    process.exit(1)
  }
  const firstDate = new Date(prepared[0].time * 1000).toISOString()
  const lastDate = new Date(prepared[prepared.length - 1].time * 1000).toISOString()
  console.log(`[swarm] Date range: ${firstDate} → ${lastDate}`)

  console.log("[swarm] Stage 1: structural sweep (bias × models × timeframe × sweep × trigger × opencross) ...")
  const t0 = Date.now()
  const s1 = stage1(prepared)
  console.log(`[swarm] Stage 1 done: ${s1.length} combos in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  const s1Passing = s1.filter((r) => r.passesAll)
  const s1ByTrades = [...s1].sort((a, b) => b.trades - a.trades)
  console.log(`[swarm] Stage 1: ${s1Passing.length} combos pass ALL gates (trades+expectancy+CI)`)
  console.log(`[swarm] Stage 1 top 5 by trades:`)
  for (const r of s1ByTrades.slice(0, 5)) {
    console.log(`  [${r.trades} trades] ${r.label} | PF ${r.profitFactor?.toFixed(2) ?? "—"} | avgR ${r.avgNetR.toFixed(3)} | CI[${r.bootCiLow.toFixed(2)},${r.bootCiHigh.toFixed(2)}] | allGates=${r.passesAll}`)
  }

  // Stage 2 uses top structural combos by a composite: passing gates first, then trades
  const s1Ranked = [...s1].sort((a, b) => {
    if (a.passesAll !== b.passesAll) return a.passesAll ? -1 : 1
    return b.trades - a.trades
  })
  const topStructural = s1Ranked.slice(0, 15)
  console.log(`[swarm] Stage 2: exit/risk sweep on top ${topStructural.length} structural combos ...`)
  const t1 = Date.now()
  const s2 = stage2(prepared, topStructural, 15)
  console.log(`[swarm] Stage 2 done: ${s2.length} combos in ${((Date.now() - t1) / 1000).toFixed(1)}s`)
  const s2Passing = s2.filter((r) => r.passesAll)
  console.log(`[swarm] Stage 2: ${s2Passing.length} combos pass ALL gates`)

  // Combine all passing candidates, rank by expectancy
  const allPassing = [...s1Passing, ...s2Passing].sort((a, b) => b.avgNetR - a.avgNetR)
  console.log(`[swarm] Combined: ${allPassing.length} passing candidates total`)

  console.log(`[swarm] Stage 3: walk-forward 2-fold split on top ${Math.min(20, allPassing.length)} candidates ...`)
  const wf = walkForward(prepared, allPassing, 20)
  const robust = wf.filter((w) => w.robust)
  console.log(`[swarm] Stage 3: ${robust.length} candidates profitable in BOTH halves (robust)`)

  // Final ranking: robust first, then by avgNetR
  const finalRanked = [...allPassing].sort((a, b) => {
    const ra = robust.find((r) => r.label === a.label)
    const rb = robust.find((r) => r.label === b.label)
    if (ra && !rb) return -1
    if (!ra && rb) return 1
    return b.avgNetR - a.avgNetR
  })

  // Summary
  console.log("\n" + "=".repeat(72))
  console.log("SWARM SUMMARY — Module 2 NY-midnight engine, 6-month 5m backtest")
  console.log("=".repeat(72))
  console.log(`Bars: ${prepared.length} | Range: ${firstDate.slice(0,10)} → ${lastDate.slice(0,10)}`)
  console.log(`Stage 1 combos: ${s1.length} | Stage 2 combos: ${s2.length}`)
  console.log(`Pass ALL gates (≥30 trades, positive expectancy, PF>1, bootstrap CI>0): ${allPassing.length}`)
  console.log(`Robust (profitable in both 3-month halves): ${robust.length}`)
  console.log("\nTOP 10 CANDIDATES (ranked: robust first, then expectancy):")
  console.log("-".repeat(72))
  for (let i = 0; i < Math.min(10, finalRanked.length); i++) {
    const r = finalRanked[i]
    const wfRow = wf.find((w) => w.label === r.label)
    const robustMark = wfRow?.robust ? " [ROBUST]" : ""
    console.log(`${i + 1}. ${r.trades} trades | PF ${r.profitFactor?.toFixed(2) ?? "—"} | avgR ${r.avgNetR.toFixed(3)} | CI[${r.bootCiLow.toFixed(2)},${r.bootCiHigh.toFixed(2)}] | win ${r.winRate.toFixed(0)}%${robustMark}`)
    console.log(`   ${r.label}`)
  }

  console.log("\nROBUST CONFIGS (profitable in both halves):")
  console.log("-".repeat(72))
  if (robust.length === 0) {
    console.log("  NONE. No config was profitable in both 3-month halves.")
    console.log("  This is consistent with the audit's finding that no strategy was promotable.")
  } else {
    for (const w of robust) {
      console.log(`  ${w.label}`)
      console.log(`    H1: ${w.h1Trades} trades, avgR ${w.h1AvgNetR.toFixed(3)}, PF ${w.h1PF?.toFixed(2) ?? "—"}`)
      console.log(`    H2: ${w.h2Trades} trades, avgR ${w.h2AvgNetR.toFixed(3)}, PF ${w.h2PF?.toFixed(2) ?? "—"}`)
    }
  }

  console.log("\n" + "=".repeat(72))
  console.log("HONESTY: This swarm is IN-SAMPLE optimization on a 6-month window.")
  console.log("The 2-fold walk-forward split is a robustness screen, not a fresh OOS holdout.")
  console.log("Passing gates here does NOT prove an edge. See docs/QUANT_AUDIT.md: NO STRATEGY PROMOTION.")
  console.log("=".repeat(72))

  // Save results
  const output = {
    meta: {
      bars: prepared.length,
      firstDate: firstDate.slice(0, 10),
      lastDate: lastDate.slice(0, 10),
      s1Combos: s1.length,
      s2Combos: s2.length,
      passingAll: allPassing.length,
      robust: robust.length,
      generatedAt: new Date().toISOString(),
      honesty: "In-sample optimization. Walk-forward is a robustness screen, not a fresh OOS holdout. No promotion.",
    },
    top10: finalRanked.slice(0, 10),
    robust: wf.filter((w) => w.robust),
    allPassing: allPassing.slice(0, 100),
  }
  writeFileSync(OUT_PATH, JSON.stringify(output, null, 2))
  console.log(`\n[swarm] Results saved to ${OUT_PATH}`)
}

main()
