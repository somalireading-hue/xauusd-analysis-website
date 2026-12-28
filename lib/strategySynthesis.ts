/**
 * Strategy synthesis — my own changes & ideas for XAU/USD, grounded in the
 * research already gathered in this repository.
 *
 * This module is PURE (no network, no Supabase, no side effects). It reuses the
 * existing, already-audited engines:
 *
 *   - `backtestModule2` / `diagnoseModule2History` from `./module2`
 *     (the NY-midnight Power-of-3-adjacent Module 2 engine, closed-5m bars,
 *     next-open fills, SL-first, max 1 trade/NY day, round-trip cost subtracted).
 *   - `wilderAtrSeries` from `./indicators` (pure).
 *
 * It does NOT reimplement any strategy. Each "idea" below is a documented
 * hypothesis: a concrete, tunable change to the Module 2 baseline, stated as
 * an explicit config override, with a thesis, the evidence it rests on, and an
 * honest pre-registered verdict rule. `evaluateStrategyIdeas` runs every idea
 * against the loaded bars and applies the SAME significance gate the repo's
 * own `docs/QUANT_AUDIT.md` uses (≥30 trades, positive expectancy, bootstrap
 * expectancy CI lower bound > 0). No idea is promoted by this file.
 *
 * The repo's own audit conclusion is NO STRATEGY PROMOTION. This module exists
 * to make that conclusion auditable and to surface which hypotheses are worth
 * an untouched out-of-sample run — not to claim a proven profitable strategy.
 */

import {
  backtestModule2,
  type M2Bar,
  type M2BacktestSummary,
  type M2Trade,
  type Module2Options,
  resolveModule2Options,
  tradeNetR,
} from "./module2"

/* ------------------------------------------------------------------ */
/* Verbatim audit facts — quoted from docs/QUANT_AUDIT.md              */
/* ------------------------------------------------------------------ */

export interface AuditFact {
  label: string
  value: string
  note: string
}

/**
 * These are quoted from `docs/QUANT_AUDIT.md` (audit date 2026-12-18 UTC).
 * They are the repo's own published results and MUST not be restated as
 * new findings. The TS backtest below re-derives Module 2 metrics on the live
 * feed; the audit facts below are the authoritative SMC 1H/4H results.
 */
export const AUDIT_FACTS: AuditFact[] = [
  {
    label: "Audit decision",
    value: "NO STRATEGY PROMOTION",
    note: "No candidate met the sample, outer-OOS, bootstrap, and external gates. No config was promoted to production.",
  },
  {
    label: "Best 1H candidate",
    value: "PF 1.479 (external OOS)",
    note: "Only 9 trades. 95% bootstrap expectancy CI [-1.009, +0.906] crosses zero → not statistically significant.",
  },
  {
    label: "External 4H",
    value: "0 trades",
    note: "Frozen 4H config produced zero external trades. Not promotable in any case.",
  },
  {
    label: "External baseline",
    value: "3 trades",
    note: "Baseline config had only 3 external trades — far too few to compare against.",
  },
  {
    label: "Module 2 MT5 study",
    value: "N=346, 0/90 combos significant",
    note: "At $0.30/oz cost, zero of 90 PO3-combos with N≥10 had a 95% CI strictly > 0.",
  },
  {
    label: "Causality",
    value: "15/15 prefix checks passed",
    note: "Full-history vs truncated-history signals and trades matched at three cuts per timeframe (research path only).",
  },
]

/** The audit's pre-registered promotion gates, restated as a checklist. */
export const AUDIT_GATES = {
  minTrades: 30, // external screen: at least 30 trades
  minAggregateOosTrades: 60, // development promotion screen
  requirePositiveExpectancy: true,
  requireProfitFactorAboveOne: true,
  requireBootstrapLowerBoundAboveZero: true, // expectancy CI lower bound > 0
} as const

/* ------------------------------------------------------------------ */
/* Bootstrap significance gate (mirrors the audit's method)            */
/* ------------------------------------------------------------------ */

export interface BootstrapResult {
  n: number
  mean: number
  ciLow: number
  ciHigh: number
  lowerBoundAboveZero: boolean
  reps: number
  note: string
}

/**
 * Percentile bootstrap of the per-trade NET-R series (round-trip cost already
 * subtracted inside `tradeNetR`). This mirrors the audit's "bootstrap
 * expectancy CI lower bound > 0" gate. A positive lower bound is NOT proof of
 * edge — it is a screen that fails closed when the sample is too small or the
 * distribution is too dispersed.
 *
 * Deterministic: seeded RNG so results are reproducible across reloads.
 */
export function bootstrapNetRci(trades: M2Trade[], reps = 5000, seed = 20261228): BootstrapResult {
  const netR = trades.map(tradeNetR).filter((r) => Number.isFinite(r))
  const n = netR.length
  if (n === 0) {
    return {
      n: 0, mean: 0, ciLow: 0, ciHigh: 0, lowerBoundAboveZero: false, reps,
      note: "No trades to bootstrap — cannot compute an expectancy CI.",
    }
  }
  if (n < 8) {
    // Too few points for a stable percentile bootstrap; fail closed, do not
    // manufacture a wide interval that could look positive by chance.
    const mean = netR.reduce((a, b) => a + b, 0) / n
    return {
      n, mean, ciLow: 0, ciHigh: 0, lowerBoundAboveZero: false, reps,
      note: `Only ${n} trades — below the bootstrap stability threshold (need ≥8). Fails the significance gate by sample size.`,
    }
  }
  let s = seed >>> 0
  const rand = () => {
    // mulberry32 — small, fast, deterministic PRNG.
    s |= 0
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const means = new Array<number>(reps)
  for (let r = 0; r < reps; r++) {
    let sum = 0
    for (let i = 0; i < n; i++) sum += netR[Math.floor(rand() * n)]
    means[r] = sum / n
  }
  means.sort((a, b) => a - b)
  const lo = Math.floor(reps * 0.025)
  const hi = Math.min(reps - 1, Math.ceil(reps * 0.975))
  const ciLow = means[lo]
  const ciHigh = means[hi]
  const mean = netR.reduce((a, b) => a + b, 0) / n
  return {
    n, mean, ciLow, ciHigh,
    lowerBoundAboveZero: ciLow > 0,
    reps,
    note: `${reps}-rep percentile bootstrap of per-trade net-R. CI [${ciLow.toFixed(3)}, ${ciHigh.toFixed(3)}] — ${ciLow > 0 ? "lower bound > 0 (passes the audit's CI screen)" : "lower bound ≤ 0 (fails the audit's CI screen)"}.`,
  }
}

/* ------------------------------------------------------------------ */
/* Strategy idea registry                                             */
/* ------------------------------------------------------------------ */

/**
 * A single strategy hypothesis: a concrete, documented change to the Module 2
 * baseline, stated as an explicit option override. The `thesis` is what I am
 * proposing; `evidence` is the repo research it rests on; `caveats` is the
 * honest limitation. None of these is a recommendation — they are hypotheses
 * run through the audit's own significance gate.
 */
export interface StrategyIdea {
  id: string
  name: string
  shortName: string
  category: "baseline" | "filter" | "entry" | "exit" | "risk" | "cost"
  thesis: string
  changes: string
  evidence: string
  caveats: string
  /** Option overrides applied on top of DEFAULT_MODULE2_OPTIONS. */
  options: Partial<Module2Options>
}

/**
 * The baseline Module 2 config exactly as the repo ships it. This is the
 * reference point every other idea is measured against — not a recommendation.
 */
export const STRATEGY_IDEAS: StrategyIdea[] = [
  {
    id: "m2-baseline",
    name: "Module 2 baseline — re-validate on the live cTrader feed",
    shortName: "Baseline",
    category: "baseline",
    thesis:
      "Re-run the repo's default Module 2 engine (prev-daily bias, FVG+Stophunt, 15m FVG MSS entry, Ch11 exits, $0.45/oz cost) against the live cTrader database 5m bars to confirm the engine reproduces the study's shape on fresh data.",
    changes: "No overrides — the shipped DEFAULT_MODULE2_OPTIONS, unchanged.",
    evidence:
      "lib/module2.ts ships this as the default; the MT5 study (N=346) already found 0/90 combos significant at $0.30/oz. This idea checks whether the live feed changes that.",
    caveats:
      "Same-instrument, same-period re-validation is NOT out-of-sample. It confirms the engine runs and reproduces structure, not that the edge is real.",
    options: {},
  },
  {
    id: "m2-bias-agree",
    name: "HTF bias-agreement filter (daily + 4H must agree)",
    shortName: "Bias-agree",
    category: "filter",
    thesis:
      "Replace the single prev-daily bias with the d4h-agree source: require the prior daily close direction AND the last closed 4H direction to agree before any trade. Fewer, higher-conviction setups — trade count is expected to drop sharply.",
    changes: "biasSource: 'd4h-agree' — drops trades on days where HTF timeframes disagree.",
    evidence:
      "docs/QUANT_AUDIT.md notes the audit's own selector used fold-local HTF agreement; module2.ts already exposes d4h-agree as a bias source. The audit's gate (≥30 trades) is the natural stress test for a filter that shrinks N.",
    caveats:
      "If the filter cuts trades below the ≥30 gate, the result is inconclusive by sample size, not confirmation of edge. A filtered strategy can also overfit to the specific HTF disagreement pattern.",
    options: { biasSource: "d4h-agree" },
  },
  {
    id: "m2-london-fvg",
    name: "London-range FVG sweep (post-sweep confirmation)",
    shortName: "London FVG",
    category: "entry",
    thesis:
      "Switch the FVG branch from the Asian-pool sweep to the london-range sweep: require London (02:00–05:00 NY) to take out the Asian range's counter-bias side, then take the first bias-aligned FVG that confirms after the sweep bar closes. Cleaner structural entry, no look-ahead.",
    changes: "fvgSweepMode: 'london-range'.",
    evidence:
      "module2.ts implements selectLondonFvgCandidate with an explicit no-look-ahead constraint (FVG must confirm after the sweep bar closes). The audit's causality work (15/15 prefix checks) is the methodology this obeys.",
    caveats:
      "London-sweep FVGs are rarer; trade count may fall well below the gate. The change is structural, not proven profitable — it must clear the same bootstrap CI screen.",
    options: { fvgSweepMode: "london-range" },
  },
  {
    id: "m2-turtle-soup",
    name: "Turtle Soup stophunt trigger (close back inside AR)",
    shortName: "Turtle Soup",
    category: "entry",
    thesis:
      "Replace the 5m MSS stophunt trigger with the Turtle Soup trigger: after Judas sweeps the Asian range and crosses O counter-bias, enter on the first 5m close back inside the Asian range. Different entry timing than MSS.",
    changes: "stTrigger: 'turtle-soup'.",
    evidence:
      "module2.ts exposes both mss and turtle-soup as stophunt triggers; the PDF (community copy) describes Turtle Soup as a distinct re-entry structure. This tests whether the trigger choice moves the R distribution.",
    caveats:
      "Turtle Soup is a later, more selective entry — expect fewer trades. Later entries also shorten the remaining holding window before the lunch exit.",
    options: { stTrigger: "turtle-soup" },
  },
  {
    id: "m2-fixed-r",
    name: "Fixed-R exit (2R target) instead of Ch11 partials",
    shortName: "Fixed 2R",
    category: "exit",
    thesis:
      "Replace the Ch11 two-step partial exit (25% @ +$25, 75% @ +$45) with a single fixed 2R target. Removes the partial-fill complexity and tests whether a clean R target changes the win-rate / expectancy trade-off.",
    changes: "targetMode: 'fixed-r', targetR: 2.",
    evidence:
      "module2.ts ships targetMode 'fixed-r' alongside 'ch11'; the audit's baseline used a fixed 2R target on the SMC path, so this is a comparable exit philosophy on the Module 2 path.",
    caveats:
      "A single target changes the distribution shape: fewer partial wins, potentially lower win rate, different max drawdown. Not a free improvement — must clear the gate.",
    options: { targetMode: "fixed-r", targetR: 2 },
  },
  {
    id: "m2-liquidity-exit",
    name: "Liquidity-target exit (nearest pool ahead)",
    shortName: "Liquidity exit",
    category: "exit",
    thesis:
      "Replace the Ch11 fixed-dollar exits with a liquidity target: take the nearest structural pool ahead of entry (Asian H/L, PDH/PDL, prior week H/L) as the full exit. Aligns exits with the SMC liquidity concept the repo studies.",
    changes: "targetMode: 'liquidity'.",
    evidence:
      "module2.ts builds the liquidity target from the same pools the engine already sweeps (ARH/ARL, PDH/PDL, prior week H/L). This is the repo's SMC liquidity work applied to the Module 2 exit.",
    caveats:
      "If no pool sits ahead of entry in the direction of bias, the config falls back to SL or lunch-flat — many trades may exit at the stop. Must clear the gate.",
    options: { targetMode: "liquidity" },
  },
  {
    id: "m2-adr5-exit",
    name: "ADR(5)-scaled partial (70% at O ± ADR5)",
    shortName: "ADR5 exit",
    category: "exit",
    thesis:
      "Replace the Ch11 dollar targets with an ADR(5)-scaled partial: take 70% off at the Daily Open ± ADR(5) reference, rest at SL or lunch-flat. Adapts the exit distance to the market's recent range rather than a fixed dollar amount.",
    changes: "targetMode: 'adr5'.",
    evidence:
      "module2.ts computes ADR(5) from the prior 5 Mon–Fri NY days and exposes 'adr5' target mode. The audit studied ATR/ADR scaling on the SMC path; this applies range-scaled exits to Module 2.",
    caveats:
      "ADR(5) is backward-looking and can be stale; if the reference has already passed at entry, the config falls back to SL/lunch. Must clear the gate.",
    options: { targetMode: "adr5" },
  },
  {
    id: "m2-fvg-edge-stop",
    name: "FVG-edge stop anchor (instead of Judas extreme)",
    shortName: "FVG-edge SL",
    category: "risk",
    thesis:
      "Anchor the FVG branch stop to the FVG's own edge (the far side of the zone) instead of the Judas sweep extreme, with the same ATR buffer. Tighter, structurally-grounded stop for FVG entries.",
    changes: "slAnchor: 'fvg-edge'.",
    evidence:
      "module2.ts exposes slAnchor 'fvg-edge' vs the default 'judas-extreme'. A tighter stop raises risk-per-trade R but lowers the chance of a far stop-out — a direct risk/return trade-off to measure.",
    caveats:
      "A tighter stop changes R per trade and can flip winners into losers via noise. Risk anchors are the most overfit-prone knob; must clear the gate.",
    options: { slAnchor: "fvg-edge" },
  },
  {
    id: "m2-cost-stress",
    name: "Cost-stress composite ($0.60/oz round-trip)",
    shortName: "Cost stress",
    category: "cost",
    thesis:
      "Re-run the baseline under a stressed round-trip cost of $0.60/oz (vs the $0.45 default) to test whether any edge survives realistic spread+slippage stress. This is the audit's own cost-sensitivity lens applied to Module 2.",
    changes: "costPerOz: 0.60.",
    evidence:
      "docs/QUANT_AUDIT.md runs low/base/stress cost scenarios ($0.30/$0.40/$0.50 on the SMC path). $0.60 is a deliberate stress point above the base to find the break-even cost.",
    caveats:
      "This is a stress test, not a strategy. It answers 'how much cost kills the edge', not 'is there an edge'. A strategy that only pays at $0.30 and dies at $0.60 is not tradeable.",
    options: { costPerOz: 0.6 },
  },
  {
    id: "m2-only-fvg",
    name: "FVG-only model (drop stophunt entirely)",
    shortName: "FVG only",
    category: "filter",
    thesis:
      "Enable only the FVG branch (models: 'fvg') and disable stophunt. Isolates the FVG entry path to measure it cleanly without the stophunt branch mixing results.",
    changes: "models: 'fvg'.",
    evidence:
      "module2.ts supports models: 'both' | 'fvg' | 'stophunt'. The MT5 study evaluated PO3 combos; isolating the FVG branch gives a cleaner single-path read.",
    caveats:
      "Dropping stophunt halves the candidate trade universe; if FVG trades alone fall below the gate, the result is inconclusive, not confirming.",
    options: { models: "fvg" },
  },
  {
    id: "m2-only-stophunt",
    name: "Stophunt-only model (drop FVG entirely)",
    shortName: "Stophunt only",
    category: "filter",
    thesis:
      "Enable only the stophunt branch (models: 'stophunt'). Isolates the Judas-sweep + MSS/Turtle-Soup path to measure it without FVG mixing.",
    changes: "models: 'stophunt'.",
    evidence:
      "module2.ts supports the models filter; the stophunt path (Judas sweep → cross O → MSS/Turtle-Soup) is a distinct structural entry worth isolating.",
    caveats:
      "Same caveat as FVG-only: a single branch may fall below the trade-count gate. Isolation is for measurement, not for promotion.",
    options: { models: "stophunt" },
  },
  {
    id: "m2-no-cross",
    name: "No open-cross requirement (relaxed entry gate)",
    shortName: "No O-cross",
    category: "entry",
    thesis:
      "Drop the requireOpenCross gate so entries fire on the sweep+trigger alone, without requiring Judas to cross the Daily Open counter-bias first. More trades, looser structural filter.",
    changes: "requireOpenCross: false.",
    evidence:
      "module2.ts exposes requireOpenCross as a boolean. The PDF's stophunt structure references crossing O; this tests whether that gate is load-bearing or costing trades.",
    caveats:
      "Relaxing a structural gate increases trade count but dilutes the setup's meaning — more trades can still be no edge. Must clear the same gate; a higher N with no expectancy gain is a null result.",
    options: { requireOpenCross: false },
  },
]

/* ------------------------------------------------------------------ */
/* Evaluation — run every idea through the audit's significance gate   */
/* ------------------------------------------------------------------ */

export type VerdictTier =
  | "insufficient-sample"
  | "not-significant"
  | "candidate"
  | "no-trades"

export interface StrategyEvaluation {
  idea: StrategyIdea
  backtest: M2BacktestSummary
  bootstrap: BootstrapResult
  verdict: VerdictTier
  verdictLabel: string
  verdictNote: string
  passesTradeGate: boolean
  passesExpectancyGate: boolean
  passesCiGate: boolean
}

function classifyVerdict(bt: M2BacktestSummary, boot: BootstrapResult): {
  verdict: VerdictTier
  label: string
  note: string
  passesTradeGate: boolean
  passesExpectancyGate: boolean
  passesCiGate: boolean
} {
  const passesTradeGate = bt.tradesTaken >= AUDIT_GATES.minTrades
  const meanPositive = boot.n > 0 && boot.mean > 0
  const pfOk = bt.profitFactor != null && bt.profitFactor > 1
  const passesExpectancyGate = meanPositive && pfOk
  const passesCiGate = boot.lowerBoundAboveZero

  if (bt.tradesTaken === 0) {
    return {
      verdict: "no-trades",
      label: "No trades",
      note: `${bt.daysTested} day(s) tested, 0 trades taken. Cannot evaluate — the setup did not fire on this feed.`,
      passesTradeGate: false,
      passesExpectancyGate: false,
      passesCiGate: false,
    }
  }
  if (!passesTradeGate) {
    return {
      verdict: "insufficient-sample",
      label: "Insufficient sample",
      note: `${bt.tradesTaken} trades — below the audit's ≥${AUDIT_GATES.minTrades}-trade gate. Result is inconclusive by sample size, not evidence of edge or no-edge.`,
      passesTradeGate: false,
      passesExpectancyGate: false,
      passesCiGate: false,
    }
  }
  if (!passesCiGate) {
    return {
      verdict: "not-significant",
      label: "Not significant",
      note: `${bt.tradesTaken} trades, PF ${bt.profitFactor?.toFixed(3) ?? "—"}, but bootstrap expectancy CI lower bound ${boot.ciLow.toFixed(3)} ≤ 0. Fails the audit's CI screen — the edge is not distinguishable from chance.`,
      passesTradeGate: true,
      passesExpectancyGate: passesExpectancyGate,
      passesCiGate: false,
    }
  }
  // All gates passed on THIS feed/period. This is a candidate, NOT a promotion:
  // it still needs an untouched out-of-sample run before any deployment claim.
  return {
    verdict: "candidate",
    label: "Candidate (in-sample)",
    note: `${bt.tradesTaken} trades, PF ${bt.profitFactor?.toFixed(3) ?? "—"}, bootstrap CI lower bound ${boot.ciLow.toFixed(3)} > 0. Passes the audit's screens on THIS period — but this is in-sample on the live feed. It is a hypothesis for an untouched OOS run, not a recommendation.`,
    passesTradeGate: true,
    passesExpectancyGate: passesExpectancyGate,
    passesCiGate: true,
  }
}

/**
 * Run every registered idea through `backtestModule2` + the bootstrap
 * significance gate, on the provided bars. Returns results sorted by the
 * audit's gate priority: candidates first, then not-significant, then
 * insufficient-sample, then no-trades — and within tier by trade count.
 *
 * Pure: no network, no side effects. Safe at build/request time.
 */
export function evaluateStrategyIdeas(bars: M2Bar[]): StrategyEvaluation[] {
  return STRATEGY_IDEAS.map((idea) => {
    const resolved = resolveModule2Options(idea.options)
    const backtest = backtestModule2(bars, idea.options)
    const bootstrap = bootstrapNetRci(backtest.trades, 5000)
    const v = classifyVerdict(backtest, bootstrap)
    return {
      idea,
      backtest,
      bootstrap,
      verdict: v.verdict,
      verdictLabel: v.label,
      verdictNote: v.note,
      passesTradeGate: v.passesTradeGate,
      passesExpectancyGate: v.passesExpectancyGate,
      passesCiGate: v.passesCiGate,
    }
  }).sort((a, b) => {
    const rank = (t: VerdictTier) =>
      t === "candidate" ? 0 : t === "not-significant" ? 1 : t === "insufficient-sample" ? 2 : 3
    const r = rank(a.verdict) - rank(b.verdict)
    if (r !== 0) return r
    return b.backtest.tradesTaken - a.backtest.tradesTaken
  })
}

/** Stable label for an idea's option overrides, for the config readout. */
export function describeIdeaOptions(idea: StrategyIdea): string {
  const o = resolveModule2Options(idea.options)
  const parts: string[] = []
  if (o.biasSource !== "prev-daily") parts.push(`bias=${o.biasSource}`)
  if (o.models !== "both") parts.push(`models=${o.models}`)
  if (o.fvgSweepMode !== "asian-pool") parts.push(`fvgSweep=${o.fvgSweepMode}`)
  if (o.stTrigger !== "mss") parts.push(`st=${o.stTrigger}`)
  if (o.fvgEntry !== "mss") parts.push(`fvgEntry=${o.fvgEntry}`)
  if (o.slAnchor !== "judas-extreme") parts.push(`sl=${o.slAnchor}`)
  if (o.targetMode !== "ch11") parts.push(`exit=${o.targetMode}`)
  if (o.targetR !== 2) parts.push(`R=${o.targetR}`)
  if (o.requireOpenCross !== true) parts.push(`noOCross`)
  if (o.costPerOz !== 0.45) parts.push(`cost=$${o.costPerOz.toFixed(2)}`)
  return parts.length ? parts.join(" · ") : "default (baseline)"
}

export type { M2Bar, M2BacktestSummary, M2Trade, Module2Options }
