/**
 * Module 2 — Combination Signal Engine (pure, no I/O).
 *
 * Enumerates EVERY valid combination of Module 2's evaluative settings and
 * evaluates each one independently through the existing `analyzeModule2Day`
 * math — no new trading rules are invented here.
 *
 * Dimensions (the settings a trader otherwise has to flip one at a time):
 *  - Daily Bias variant (5): prev-daily, prev-4h, d4h-agree, manual-bullish,
 *    manual-bearish. The manual source needs a direction, so it expands to
 *    two concrete variants.
 *  - Branch (2): Stophunt/Turtle Soup, FVG Displacement.
 *  - Branch trigger (dependencies respected):
 *      Stophunt: entry trigger mss | turtle-soup            -> 5 x 2  = 10
 *      FVG:      timeframe 5m | 15m | 30m  x  entry mss | limit-ce -> 5 x 3 x 2 = 30
 *  Total: 40 valid combinations. FVG timeframe/entry never apply to the
 *  Stophunt branch (and vice versa), so no invalid Cartesian rows exist.
 *
 * All non-enumerated settings (pools, SL anchor/buffer, targets, Judas/exit
 * hours, costs) come from the caller's base options — the engine changes
 * only the dimensions above. Signals are derived from the branch result:
 * an OPEN trade is a live BUY/SELL; a confirmed signal awaiting its entry
 * bar, a resting limit, or an eligible setup still watching is amber
 * "waiting"; everything else is grey no-signal with the engine's own reason.
 * A stale feed (caller-supplied wall clock far past the last closed bar)
 * suppresses every signal to "unavailable" instead of pretending to be live.
 *
 * Coverage honesty: the 40 combinations span ONLY the enumerated dimensions
 * above. They are not "every possible combination of every setting" — pool
 * selections, the open-cross requirement, SL/targets and hours are shared
 * Base Configuration values applied identically to every row, and the UI
 * must say so.
 *
 * Freshness ladder (single reconciled source of truth, shared with the
 * connection-status bar): data older than DELAYED_AFTER is flagged
 * `delayed` (signals still evaluated, but the UI must label them as
 * delayed); data older than STALE_AFTER is `stale` and every signal is
 * suppressed to unavailable.
 */

import {
  analyzeModule2Day,
  type M2Bar,
  type M2Branch,
  type M2Direction,
  type M2FvgEntry,
  type M2FvgTimeframe,
  type M2StTrigger,
  type M2Trade,
  type M2WorkingOrder,
  type Module2Options,
  type ResolvedModule2Options,
} from "./module2.ts"

export type M2ComboBiasId =
  | "prev-daily"
  | "prev-4h"
  | "d4h-agree"
  | "manual-bullish"
  | "manual-bearish"

export type M2ComboSignal = "BUY" | "SELL" | "NONE"
export type M2ComboStatus = "active" | "waiting" | "no-signal" | "unavailable"
export type M2ComboLight = "green" | "red" | "amber" | "grey"

export interface M2CombinationDef {
  id: string
  branch: M2Branch
  biasId: M2ComboBiasId
  biasLabel: string
  stTrigger: M2StTrigger | null
  fvgTimeframe: M2FvgTimeframe | null
  fvgEntry: M2FvgEntry | null
  /** Full options for this combination (base options + this row's dimensions). */
  options: Partial<Module2Options>
}

export interface M2CombinationResult {
  id: string
  branch: M2Branch
  branchLabel: string
  biasId: M2ComboBiasId
  biasLabel: string
  stTrigger: M2StTrigger | null
  fvgTimeframe: M2FvgTimeframe | null
  fvgEntry: M2FvgEntry | null
  signal: M2ComboSignal
  light: M2ComboLight
  status: M2ComboStatus
  /** Short human reason (branch detail / ineligibility reasons / stale note). */
  reason: string
  /** Raw branch status label from the engine (IN POSITION, WATCHING JUDAS, ...). */
  statusLabel: string
  evaluatedAt: number
  /** Epoch sec the current signal became active (trade entry), if any. */
  signalSince: number | null
  /** Epoch sec the last signal became inactive (trade exit), if closed. */
  signalUntil: number | null
  /** Direction of a not-yet-entered confirmed signal or resting limit. */
  pendingDirection: M2Direction | null
  trade: M2Trade | null
  workingOrder: M2WorkingOrder | null
  searchText: string
}

export interface M2CombinationEvaluation {
  results: M2CombinationResult[]
  evaluatedAt: number
  stale: boolean
  /** True when the feed is past the delayed threshold but not yet stale: signals are computed from delayed data and must be labelled as such. */
  delayed: boolean
  /** Epoch sec of the last closed bar used, or null when no bars were supplied. */
  lastBarEnd: number | null
}

const BIAS_VARIANTS: Array<{ id: M2ComboBiasId; label: string; options: Partial<Module2Options> }> = [
  { id: "prev-daily", label: "D · prior day", options: { biasSource: "prev-daily" } },
  { id: "prev-4h", label: "4H · prior 4H", options: { biasSource: "prev-4h" } },
  { id: "d4h-agree", label: "D+4H agree", options: { biasSource: "d4h-agree" } },
  { id: "manual-bullish", label: "Manual bullish", options: { biasSource: "manual", manualBias: "bullish" } },
  { id: "manual-bearish", label: "Manual bearish", options: { biasSource: "manual", manualBias: "bearish" } },
]

export const M2_ST_TRIGGERS: readonly M2StTrigger[] = ["mss", "turtle-soup"]
export const M2_FVG_TIMEFRAMES: readonly M2FvgTimeframe[] = ["5m", "15m", "30m"]
export const M2_FVG_ENTRIES: readonly M2FvgEntry[] = ["mss", "limit-ce"]

/** Feed-age budget before signals are suppressed as stale (wall clock vs last closed bar). */
export const M2_COMBO_STALE_AFTER_MS = 30 * 60_000
/**
 * Feed-age budget before data is flagged DELAYED (two missed 5m bars).
 * Between this and STALE_AFTER the engine still evaluates, but the UI must
 * identify the data as delayed next to any green/red signal. The panel's
 * connection status uses these same two constants — one ladder, no drift.
 */
export const M2_COMBO_DELAYED_AFTER_MS = 10 * 60_000

/**
 * Enumerate every valid Module 2 combination over the caller's base options:
 * 10 Stophunt (5 bias x 2 triggers) + 30 FVG (5 bias x 3 timeframes x 2 entries).
 */
export function enumerateModule2Combinations(base: ResolvedModule2Options): M2CombinationDef[] {
  const defs: M2CombinationDef[] = []
  for (const bias of BIAS_VARIANTS) {
    for (const stTrigger of M2_ST_TRIGGERS) {
      defs.push({
        id: `ST|${bias.id}|${stTrigger}`,
        branch: "stophunt",
        biasId: bias.id,
        biasLabel: bias.label,
        stTrigger,
        fvgTimeframe: null,
        fvgEntry: null,
        options: { ...base, ...bias.options, models: "stophunt", stTrigger },
      })
    }
    for (const fvgTimeframe of M2_FVG_TIMEFRAMES) {
      for (const fvgEntry of M2_FVG_ENTRIES) {
        defs.push({
          id: `FVG|${bias.id}|${fvgTimeframe}|${fvgEntry}`,
          branch: "fvg",
          biasId: bias.id,
          biasLabel: bias.label,
          stTrigger: null,
          fvgTimeframe,
          fvgEntry,
          options: { ...base, ...bias.options, models: "fvg", fvgTimeframe, fvgEntry },
        })
      }
    }
  }
  return defs
}

function directionToSignal(direction: M2Direction | null): M2ComboSignal {
  return direction === "bullish" ? "BUY" : direction === "bearish" ? "SELL" : "NONE"
}

function comboSearchText(def: M2CombinationDef, extra: string): string {
  return [
    def.id,
    def.branch,
    def.biasId,
    def.biasLabel,
    def.stTrigger ?? "",
    def.fvgTimeframe ?? "",
    def.fvgEntry ?? "",
    extra,
  ]
    .join(" ")
    .toLowerCase()
}

export interface EvaluateCombinationsOptions {
  /**
   * Wall-clock ms used ONLY for the freshness gates. Pass it when evaluating
   * the current NY trading day; omit for historical days (never delayed/stale).
   */
  nowMs?: number
  staleAfterMs?: number
  delayedAfterMs?: number
}

/**
 * Evaluate every enumerated combination independently for one NY trading day.
 * Evaluation is a pure function of (bars, dayKey, base options, asOf): the
 * same inputs always produce the same results, so re-running on unchanged
 * data can never duplicate a signal event.
 */
export function evaluateModule2Combinations(
  bars: M2Bar[],
  dayKey: string,
  base: ResolvedModule2Options,
  asOf?: number,
  evalOptions: EvaluateCombinationsOptions = {},
): M2CombinationEvaluation {
  const defs = enumerateModule2Combinations(base)
  const preparedEnds = bars.filter((b) => Number.isFinite(b.time))
  const lastBarEnd = preparedEnds.length ? Math.max(...preparedEnds.map((b) => b.time)) + 300 : null
  const evaluatedAt = asOf ?? (lastBarEnd ?? 0)
  // Freshness is measured against the last bar closed AT OR BEFORE the
  // evaluation clock — bars after asOf (e.g. a full-day fixture evaluated
  // mid-session) must not make a stale feed look fresh.
  const lastBarEndAtAsOf = preparedEnds.length
    ? Math.max(...preparedEnds.filter((b) => b.time + 300 <= evaluatedAt).map((b) => b.time + 300), 0) || null
    : null

  const staleAfterMs = evalOptions.staleAfterMs ?? M2_COMBO_STALE_AFTER_MS
  const delayedAfterMs = evalOptions.delayedAfterMs ?? M2_COMBO_DELAYED_AFTER_MS
  const feedAgeMs =
    evalOptions.nowMs !== undefined && lastBarEndAtAsOf !== null
      ? evalOptions.nowMs - lastBarEndAtAsOf * 1000
      : null
  const stale = feedAgeMs !== null && feedAgeMs > staleAfterMs
  const delayed = !stale && feedAgeMs !== null && feedAgeMs > delayedAfterMs

  if (!bars.length || lastBarEnd === null) {
    return {
      stale: false,
      delayed: false,
      lastBarEnd: null,
      evaluatedAt,
      results: defs.map((def) => ({
        id: def.id,
        branch: def.branch,
        branchLabel: def.branch === "stophunt" ? "Stophunt / Turtle Soup" : "FVG Displacement",
        biasId: def.biasId,
        biasLabel: def.biasLabel,
        stTrigger: def.stTrigger,
        fvgTimeframe: def.fvgTimeframe,
        fvgEntry: def.fvgEntry,
        signal: "NONE",
        light: "amber",
        status: "unavailable",
        reason: "No closed 5m bars loaded — combination cannot be evaluated.",
        statusLabel: "UNAVAILABLE",
        evaluatedAt,
        signalSince: null,
        signalUntil: null,
        pendingDirection: null,
        trade: null,
        workingOrder: null,
        searchText: comboSearchText(def, "unavailable no bars"),
      })),
    }
  }

  if (stale) {
    const ageMin = Math.round((evalOptions.nowMs! - (lastBarEndAtAsOf ?? 0) * 1000) / 60_000)
    return {
      stale: true,
      delayed: false,
      lastBarEnd,
      evaluatedAt,
      results: defs.map((def) => ({
        id: def.id,
        branch: def.branch,
        branchLabel: def.branch === "stophunt" ? "Stophunt / Turtle Soup" : "FVG Displacement",
        biasId: def.biasId,
        biasLabel: def.biasLabel,
        stTrigger: def.stTrigger,
        fvgTimeframe: def.fvgTimeframe,
        fvgEntry: def.fvgEntry,
        signal: "NONE",
        light: "amber",
        status: "unavailable",
        reason: `Stale feed — last closed 5m bar ended ${ageMin} min ago; signals suppressed until fresh data arrives.`,
        statusLabel: "STALE FEED",
        evaluatedAt,
        signalSince: null,
        signalUntil: null,
        pendingDirection: null,
        trade: null,
        workingOrder: null,
        searchText: comboSearchText(def, "unavailable stale"),
      })),
    }
  }

  const results: M2CombinationResult[] = defs.map((def) => {
    const analysis = analyzeModule2Day(bars, dayKey, def.options, asOf)
    const branch = analysis.branches.find((b) => b.branch === def.branch) ?? null
    const trade = branch?.trade ?? null
    const workingOrder = branch?.workingOrder ?? null
    const statusLabel = branch?.statusLabel ?? "UNAVAILABLE"
    const detail = branch?.detail ?? "Branch result missing."

    let signal: M2ComboSignal = "NONE"
    let light: M2ComboLight = "grey"
    let status: M2ComboStatus = "no-signal"
    let reason = detail
    let signalSince: number | null = null
    let signalUntil: number | null = null
    let pendingDirection: M2Direction | null = null

    if (!branch || !branch.enabled) {
      status = "unavailable"
      light = "amber"
      reason = `Branch not enabled by its models filter (${detail})`
    } else if (trade?.status === "open") {
      signal = directionToSignal(trade.direction)
      light = signal === "BUY" ? "green" : "red"
      status = "active"
      signalSince = trade.entryTime
      reason = detail
    } else if (trade?.status === "closed") {
      // The signal existed but the position is closed: grey, with the
      // activation/inactivation times recorded — never shown as live.
      signalUntil = trade.exitTime
      signalSince = trade.entryTime
      reason = `${detail} Signal inactive — ${trade.direction} trade closed${trade.exitReason ? ` (${trade.exitReason})` : ""}.`
    } else if (workingOrder) {
      pendingDirection = workingOrder.direction
      status = "waiting"
      light = "amber"
      reason = detail
    } else if (branch.pendingEntryNote) {
      // Confirmed on a closed bar; entry fills at the next 5m open.
      const m = /^(bullish|bearish)\b/.exec(detail)
      pendingDirection = m ? (m[1] as M2Direction) : null
      status = "waiting"
      light = "amber"
      reason = branch.pendingEntryNote
    } else if (branch.setupEligible && statusLabel.startsWith("WATCHING")) {
      status = "waiting"
      light = "amber"
      reason = detail
    }

    return {
      id: def.id,
      branch: def.branch,
      branchLabel: branch?.label ?? (def.branch === "stophunt" ? "Stophunt / Turtle Soup" : "FVG Displacement"),
      biasId: def.biasId,
      biasLabel: def.biasLabel,
      stTrigger: def.stTrigger,
      fvgTimeframe: def.fvgTimeframe,
      fvgEntry: def.fvgEntry,
      signal,
      light,
      status,
      reason,
      statusLabel,
      evaluatedAt,
      signalSince,
      signalUntil,
      pendingDirection,
      trade,
      workingOrder,
      searchText: comboSearchText(def, `${signal} ${status} ${statusLabel} ${reason}`),
    }
  })

  return { results, evaluatedAt, stale: false, delayed, lastBarEnd }
}
