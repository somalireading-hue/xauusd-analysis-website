import { analyzeXauusd } from "./analysis"
import type { IntelligenceInput } from "./types"

/** Chronological replay; signals are calculated only from M1 bars closed at each step.
 * Spread cost is included in realized R, and same-bar stop/target ambiguity is
 * resolved conservatively as a stop. No parameter tuning is performed here. */
export interface ReplayTrade {
  id: string
  decidedAt: number
  direction: "bullish" | "bearish"
  entry: number
  stop: number
  targets: (number | null)[]
  outcome: "stop" | "target" | "expired"
  hit: boolean[]
  realizedR: number
  mfe: number
  mae: number
  secondsToTarget: number | null
}
export interface ReplayReport {
  calculationVersion: string
  start: string | null
  end: string | null
  evaluated: number
  excluded: number
  coverage: number
  directionalAccuracy: number | null
  falsePositiveRate: number | null
  targetHitRates: (number | null)[]
  stoppedBeforeTarget: number
  averageR: number | null
  trades: ReplayTrade[]
  baseline: "no-trade" // no-trade coverage = 0; do not imply profitability
  limitations: string[]
}

export function walkForward(input: IntelligenceInput, spreadCost = 0.3): ReplayReport {
  if (!Number.isFinite(spreadCost) || spreadCost < 0) throw new Error("spreadCost must be nonnegative")
  const bars = [...input.m1].sort((a, b) => a.ts.localeCompare(b.ts))
  const trades: ReplayTrade[] = []
  const seen = new Set<string>()
  let excluded = 0
  let evaluated = 0
  // Enough history for M15 ATR and swing structure. Each decision uses the
  // prefix of completed M1 bars ONLY, never the full dataset.
  for (let i = 450; i < bars.length; i += 5) {
    const decisionMs = Date.parse(bars[i].ts)
    if (!Number.isFinite(decisionMs)) { excluded++; continue }
    const prefix = bars.slice(0, i).filter((b) => Date.parse(b.ts) + 60_000 <= decisionMs)
    const result = analyzeXauusd({ ...input, m1: prefix, nowMs: decisionMs, lastSyncAt: bars[i].ts,
      // A single present-day quote cannot be reused as a historical spread.
      bid: null, ask: null })
    evaluated++
    const plan = result.targets
    const id = result.confirmation5m.signalId
    if (!id || seen.has(id) || !plan.entryZone || plan.stopLoss == null) continue
    seen.add(id)
    const direction = result.confirmation5m.direction
    if (!direction) continue
    const entry = plan.entryZone.reference
    const stop = plan.stopLoss
    const risk = Math.abs(entry - stop) + spreadCost
    if (risk <= 0) { excluded++; continue }
    const targets = [plan.tp1?.price ?? null, plan.tp2?.price ?? null, plan.tp3?.price ?? null]
    const future = bars.slice(i, Math.min(bars.length, i + 30)) // 30-minute fixed expiry
    const hit = [false, false, false]
    let outcome: ReplayTrade["outcome"] = "expired"
    let secondsToTarget: number | null = null
    let mfe = 0, mae = 0, exit = future.at(-1)?.c ?? entry
    for (const bar of future) {
      const favorable = direction === "bullish" ? bar.h - entry : entry - bar.l
      const adverse = direction === "bullish" ? entry - bar.l : bar.h - entry
      mfe = Math.max(mfe, favorable)
      mae = Math.max(mae, adverse)
      // Conservative intrabar ordering: stop before any target on same bar.
      const stopped = direction === "bullish" ? bar.l <= stop : bar.h >= stop
      if (stopped) { outcome = "stop"; exit = stop; break }
      targets.forEach((tp, j) => {
        if (tp != null && (direction === "bullish" ? bar.h >= tp : bar.l <= tp)) hit[j] = true
      })
      if (hit[0] && targets[0] != null) {
        outcome = "target"; exit = targets[0]
        secondsToTarget = (Date.parse(bar.ts) - decisionMs) / 1000
        break
      }
    }
    const signed = direction === "bullish" ? exit - entry : entry - exit
    trades.push({ id, decidedAt: decisionMs / 1000, direction, entry, stop, targets,
      outcome, hit, realizedR: (signed - spreadCost) / risk, mfe, mae, secondsToTarget })
  }
  const n = trades.length
  return {
    calculationVersion: "xauusd-intelligence/1.0.0",
    start: bars[0]?.ts ?? null, end: bars.at(-1)?.ts ?? null,
    evaluated, excluded, coverage: evaluated ? n / evaluated : 0,
    directionalAccuracy: n ? trades.filter((t) => t.realizedR > 0).length / n : null,
    falsePositiveRate: n ? trades.filter((t) => t.realizedR <= 0).length / n : null,
    targetHitRates: [0, 1, 2].map((j) => n ? trades.filter((t) => t.hit[j]).length / n : null),
    stoppedBeforeTarget: trades.filter((t) => t.outcome === "stop" && !t.hit[0]).length,
    averageR: n ? trades.reduce((sum, t) => sum + t.realizedR, 0) / n : null,
    trades, baseline: "no-trade",
    limitations: ["Exploratory replay, not verified predictive performance.",
      "One-minute OHLC cannot establish within-bar order: stop is assumed first.",
      "No live quote/spread history: fixed spread-cost assumption used; quote-gated signals may be excluded.",
      "Requires sufficiently long continuous M1 history; small samples are not statistically reliable."],
  }
}
