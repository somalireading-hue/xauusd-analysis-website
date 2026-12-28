/**
 * Module 2 Combination Signal Engine — FULL dependency-aware enumeration.
 *
 * Every valid combination of every evaluative Module 2 setting is enumerated
 * and independently evaluable — there is NO shared "base configuration":
 *
 *   Bias (5: prior-day / prior-4H / D+4H-agree / manual-bullish / manual-bearish)
 *   x Branch (Stophunt | FVG)
 *   x branch-specific dimensions (Stophunt trigger; FVG timeframe + entry mode)
 *   x liquidity-pool configuration (quiet pools for Stophunt; sweep pools +
 *     either-side rule for FVG)
 *   x filters (open-cross requirement where the branch actually reads it;
 *     skip-pre-midnight-FVG-touch for FVG)
 *   x SL anchor (FVG only — Stophunt always anchors at the Judas extreme)
 *   x SL buffer presets {0, 0.25, 0.5, 1} x ATR(5m)
 *   x target presets (Ch11 $2.5/$4.5, Ch11 $25/$45, liquidity, ADR(5),
 *     fixed-R {1, 1.5, 2, 2.5, 3})
 *   x all 99 valid (Judas-end, flat) hour pairs (Judas 01-10, exit 05-16, exit>Judas)
 *
 * Dependency rules respected (never blindly multiplied):
 *   - Stophunt triggers / quiet pools only exist on the Stophunt branch.
 *   - FVG timeframes, entry modes, sweep pools, either-side rule,
 *     skip-pre-midnight and SL anchor only exist on the FVG branch.
 *   - FVG Limit-CE never reads `requireOpenCross` (its arming bar is always the
 *     first counter-bias open-cross), so that dimension is NOT enumerated for
 *     Limit-CE rows — it would only duplicate identical configurations.
 *   - `costPerOz` changes only net-R labelling, never any signal, so it stays
 *     ONE global display assumption (session-level), not a dimension.
 *
 * Space size (computed dynamically from the preset arrays below):
 *   Stophunt 570,240 + FVG-MSS 6,842,880 + FVG-LimitCE 3,421,440 = 10,834,560.
 *
 * Evaluation is staged/lazy and factorized: the day base (Asian range, prior
 * pools, ADR, raw biases) is computed ONCE per session and shared; each row
 * reuses the exact existing Module 2 mathematics via the shared base plus its
 * own stamps/scope. Rows are evaluated on demand (visible page / filter scan)
 * and cached — 10.8M rows are never evaluated up front, and no combination is
 * ever silently omitted: any index in [0, totalValid) decodes to its complete
 * configuration and evaluates independently. Deterministic: evaluation is a
 * pure function of (bars, dayKey, configuration, cost, asOf).
 */
import {
  analyzePreparedDay,
  computeDayBase,
  nyEpoch,
  prepareModule2Bars,
  type M2Bar,
  type M2Branch,
  type M2FvgEntry,
  type M2FvgTimeframe,
  type M2PoolGroup,
  type M2SlAnchor,
  type M2StTrigger,
  type M2TargetMode,
  type M2Trade,
  type M2WorkingOrder,
  type Module2EngineBase,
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

/**
 * Complete identity of one combination. Every evaluative setting appears;
 * fields that do not apply to the branch/entry are null (rendered "—").
 * `costPerOz` is deliberately absent: it is a global labelling assumption.
 */
export interface M2CombinationConfig {
  biasSource: ResolvedModule2Options["biasSource"]
  manualBias: "bullish" | "bearish" | null
  branch: M2Branch
  stTrigger: M2StTrigger | null
  fvgTimeframe: M2FvgTimeframe | null
  fvgEntry: M2FvgEntry | null
  /** null for FVG Limit-CE (engine never reads it there) and never null for Stophunt/MSS. */
  requireOpenCross: boolean | null
  quietPools: M2PoolGroup[] | null
  fvgPools: M2PoolGroup[] | null
  fvgAnyPoolSide: boolean | null
  skipPreMidnightFvgTouch: boolean | null
  slAnchor: M2SlAnchor | null
  stopBufferAtr: number
  targetMode: M2TargetMode
  targetR: number | null
  tp1Usd: number | null
  tp2Usd: number | null
  judasEndHour: number
  exitHour: number
}

export interface M2CombinationDef {
  /** Global index in [0, totalValid): Stophunt block, then FVG-MSS, then FVG-LimitCE. */
  index: number
  id: string
  branch: M2Branch
  biasId: M2ComboBiasId
  biasLabel: string
  /** Legacy convenience mirrors of config fields. */
  stTrigger: M2StTrigger | null
  fvgTimeframe: M2FvgTimeframe | null
  fvgEntry: M2FvgEntry | null
  config: M2CombinationConfig
  /** One-line human-readable complete configuration. */
  configLabel: string
  /** Lowercase searchable text describing ONLY the configuration (no bars needed). */
  configSearchText: string
}

export interface M2CombinationResult {
  id: string
  index: number
  branch: M2Branch
  branchLabel: string
  biasId: M2ComboBiasId
  biasLabel: string
  stTrigger: M2StTrigger | null
  fvgTimeframe: M2FvgTimeframe | null
  fvgEntry: M2FvgEntry | null
  /** Complete configuration identity (every evaluative setting). */
  config: M2CombinationConfig
  configLabel: string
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
  pendingDirection: "bullish" | "bearish" | null
  trade: M2Trade | null
  workingOrder: M2WorkingOrder | null
  /** Global cost assumption used for this session's net-R labelling ($/oz). */
  costPerOz: number
  searchText: string
}

export interface M2ComboCounts {
  buy: number
  sell: number
  waiting: number
  noSignal: number
  unavailable: number
}

/**
 * Single-snapshot counter view of a session. Every UI surface (tiles, filter
 * chips, helper text, scan progress, footer) must read THIS one object so
 * they can never disagree. Invariant: buy + sell + waiting + noSignal +
 * unavailable === evaluated (each cached row tallies into exactly one bucket
 * at the single cache-insert site).
 */
export interface M2ComboStats {
  evaluated: number
  buy: number
  sell: number
  waiting: number
  noSignal: number
  unavailable: number
}

/* ------------------------------------------------------------------ */
/* Dimension values (relevance-first ordering: defaults come first so  */
/* early pages/scans surface the workbook-default configurations).     */
/* ------------------------------------------------------------------ */

const BIAS_VARIANTS: Array<{
  id: M2ComboBiasId
  label: string
  biasSource: M2CombinationConfig["biasSource"]
  manualBias: "bullish" | "bearish" | null
}> = [
  { id: "prev-daily", label: "D · prior day", biasSource: "prev-daily", manualBias: null },
  { id: "prev-4h", label: "4H · prior 4H", biasSource: "prev-4h", manualBias: null },
  { id: "d4h-agree", label: "D+4H agree", biasSource: "d4h-agree", manualBias: null },
  { id: "manual-bullish", label: "Manual bullish", biasSource: "manual", manualBias: "bullish" },
  { id: "manual-bearish", label: "Manual bearish", biasSource: "manual", manualBias: "bearish" },
]

export const M2_ST_TRIGGERS: readonly M2StTrigger[] = ["mss", "turtle-soup"]
export const M2_FVG_TIMEFRAMES: readonly M2FvgTimeframe[] = ["15m", "5m", "30m"]
export const M2_FVG_ENTRIES: readonly M2FvgEntry[] = ["mss", "limit-ce"]
export const M2_SL_ANCHORS: readonly M2SlAnchor[] = ["judas-extreme", "fvg-edge"]

/** SL buffer presets (x ATR5m): {0, 0.25, 0.5, 1}; 0.5 (workbook default) first. */
export const M2_BUFFER_PRESETS: readonly number[] = [0.5, 0, 0.25, 1]

export interface M2TargetPreset {
  id: string
  label: string
  targetMode: M2TargetMode
  targetR: number | null
  tp1Usd: number | null
  tp2Usd: number | null
}

export const M2_TARGET_PRESETS: readonly M2TargetPreset[] = [
  { id: "ch11-25-45", label: "Ch11 $25/$45", targetMode: "ch11", targetR: null, tp1Usd: 25, tp2Usd: 45 },
  { id: "liquidity", label: "Liquidity pools", targetMode: "liquidity", targetR: null, tp1Usd: null, tp2Usd: null },
  { id: "adr5", label: "5 ADR", targetMode: "adr5", targetR: null, tp1Usd: null, tp2Usd: null },
  { id: "ch11-2p5-4p5", label: "Ch11 $2.5/$4.5", targetMode: "ch11", targetR: null, tp1Usd: 2.5, tp2Usd: 4.5 },
  { id: "fixed-2", label: "Fixed 2R", targetMode: "fixed-r", targetR: 2, tp1Usd: null, tp2Usd: null },
  { id: "fixed-1.5", label: "Fixed 1.5R", targetMode: "fixed-r", targetR: 1.5, tp1Usd: null, tp2Usd: null },
  { id: "fixed-1", label: "Fixed 1R", targetMode: "fixed-r", targetR: 1, tp1Usd: null, tp2Usd: null },
  { id: "fixed-2.5", label: "Fixed 2.5R", targetMode: "fixed-r", targetR: 2.5, tp1Usd: null, tp2Usd: null },
  { id: "fixed-3", label: "Fixed 3R", targetMode: "fixed-r", targetR: 3, tp1Usd: null, tp2Usd: null },
]

export interface M2HourPair {
  judasEndHour: number
  exitHour: number
}

/** All 99 valid (JudasEnd, flat) pairs: Judas 1-10, exit 5-16, exit > Judas. Default (5,12) first. */
export const M2_HOUR_PAIRS: readonly M2HourPair[] = (() => {
  const all: M2HourPair[] = []
  for (let j = 1; j <= 10; j++) {
    for (let e = 5; e <= 16; e++) {
      if (e > j) all.push({ judasEndHour: j, exitHour: e })
    }
  }
  all.sort((a, b) => {
    const da = a.judasEndHour === 5 && a.exitHour === 12 ? 0 : 1
    const db = b.judasEndHour === 5 && b.exitHour === 12 ? 0 : 1
    return da - db || a.judasEndHour - b.judasEndHour || a.exitHour - b.exitHour
  })
  return all
})()

const POOL_KEYS: readonly M2PoolGroup[] = ["pdhl", "lo", "ny"]

/** All 8 liquidity-pool subsets (including empty = rule off); workbook default [pdhl] first. */
export const M2_POOL_SUBSETS: readonly M2PoolGroup[][] = (() => {
  const subs: M2PoolGroup[][] = []
  for (let mask = 0; mask < 8; mask++) {
    subs.push(POOL_KEYS.filter((_, i) => (mask & (1 << i)) !== 0))
  }
  const isDefault = (s: M2PoolGroup[]) => s.length === 1 && s[0] === "pdhl"
  subs.sort((a, b) => {
    const da = isDefault(a) ? 0 : 1
    const db = isDefault(b) ? 0 : 1
    return da - db || a.length - b.length || a.join(",").localeCompare(b.join(","))
  })
  return subs
})()

/* ------------------------------------------------------------------ */
/* Space size — always derived from the dimension arrays above.        */
/* ------------------------------------------------------------------ */

const COMMON_DIMS =
  BIAS_VARIANTS.length * M2_TARGET_PRESETS.length * M2_BUFFER_PRESETS.length * M2_HOUR_PAIRS.length

export function countStophuntCombinations(): number {
  // trigger x openCross x quietPools
  return COMMON_DIMS * M2_ST_TRIGGERS.length * 2 * M2_POOL_SUBSETS.length
}

export function countFvgMssCombinations(): number {
  // timeframe x pools x eitherSide x skipPreMidnight x slAnchor x openCross
  return (
    COMMON_DIMS *
    M2_FVG_TIMEFRAMES.length *
    M2_POOL_SUBSETS.length *
    2 *
    2 *
    M2_SL_ANCHORS.length *
    2
  )
}

export function countFvgLimitCeCombinations(): number {
  // timeframe x pools x eitherSide x skipPreMidnight x slAnchor (NO openCross — never read)
  return (
    COMMON_DIMS *
    M2_FVG_TIMEFRAMES.length *
    M2_POOL_SUBSETS.length *
    2 *
    2 *
    M2_SL_ANCHORS.length
  )
}

export function countFvgCombinations(): number {
  return countFvgMssCombinations() + countFvgLimitCeCombinations()
}

export function totalModule2Combinations(): number {
  return countStophuntCombinations() + countFvgCombinations()
}

/* ------------------------------------------------------------------ */
/* Index decoding (mixed radix; bias innermost so any scan page        */
/* contains every bias variant quickly).                               */
/* ------------------------------------------------------------------ */

function p2(n: number): string {
  return String(n).padStart(2, "0")
}

function poolLabel(pools: M2PoolGroup[] | null): string {
  if (!pools) return "n/a"
  if (!pools.length) return "none (rule off)"
  return pools
    .map((k) => (k === "pdhl" ? "PDH/PDL" : k === "lo" ? "Prev London H/L" : "Prev NY H/L"))
    .join(" + ")
}

export function comboConfigLabel(config: M2CombinationConfig, biasLabel: string): string {
  const target =
    config.targetMode === "ch11"
      ? `Ch11 $${config.tp1Usd}/$${config.tp2Usd}`
      : config.targetMode === "fixed-r"
        ? `Fixed ${config.targetR}R`
        : config.targetMode === "liquidity"
          ? "Liquidity pools"
          : "5 ADR"
  const hours = `Judas 00–${p2(config.judasEndHour)} NY · Flat ${p2(config.exitHour)}:00 NY`
  const sl =
    config.branch === "stophunt"
      ? `SL Judas extreme +${config.stopBufferAtr}xATR`
      : `SL ${config.slAnchor === "fvg-edge" ? "FVG far edge" : "Judas extreme"} +${config.stopBufferAtr}xATR`
  if (config.branch === "stophunt") {
    return (
      `Stophunt · Bias ${biasLabel} · ${config.stTrigger === "turtle-soup" ? "Turtle Soup" : "MSS"} · ` +
      `O-cross ${config.requireOpenCross ? "required" : "off"} · Quiet pools ${poolLabel(config.quietPools)} · ${hours} · ${sl} · Targets ${target}`
    )
  }
  const entry = config.fvgEntry === "limit-ce" ? "Limit CE" : "MSS"
  const oc =
    config.fvgEntry === "limit-ce"
      ? "O-cross n/a (Limit CE arms on counter-bias cross)"
      : `O-cross ${config.requireOpenCross ? "required" : "off"}`
  return (
    `FVG ${config.fvgTimeframe} ${entry} · Bias ${biasLabel} · ${oc} · Sweep pools ${poolLabel(config.fvgPools)} · ` +
    `Either-side sweep ${config.fvgAnyPoolSide ? "allowed" : "counter-bias only"} · ` +
    `Skip pre-midnight tap ${config.skipPreMidnightFvgTouch ? "on" : "off"} · ${hours} · ${sl} · Targets ${target}`
  )
}

export function configSearchText(def: M2CombinationDef): string {
  const c = def.config
  return [
    def.id,
    c.branch,
    def.biasLabel,
    c.biasSource,
    c.manualBias ?? "",
    c.stTrigger ?? "",
    c.fvgTimeframe ?? "",
    c.fvgEntry ?? "",
    c.requireOpenCross == null ? "ocross-na" : `ocross-${c.requireOpenCross ? "required" : "off"}`,
    poolLabel(c.quietPools),
    poolLabel(c.fvgPools),
    c.fvgAnyPoolSide == null ? "" : `either-side-${c.fvgAnyPoolSide}`,
    c.skipPreMidnightFvgTouch == null ? "" : `skip-premidnight-${c.skipPreMidnightFvgTouch}`,
    c.slAnchor ?? "",
    `buffer-${c.stopBufferAtr}`,
    c.targetMode,
    c.targetR != null ? `target-${c.targetR}r` : "",
    c.tp1Usd != null ? `tp-${c.tp1Usd}-${c.tp2Usd}` : "",
    `judas-${c.judasEndHour}`,
    `exit-${c.exitHour}`,
    def.configLabel,
  ]
    .join(" ")
    .toLowerCase()
}

interface DecodedCommon {
  bias: (typeof BIAS_VARIANTS)[number]
  target: M2TargetPreset
  buffer: number
  hours: M2HourPair
  rest: number
}

function decodeCommon(index: number): DecodedCommon {
  let n = index
  const biasIdx = n % BIAS_VARIANTS.length
  n = Math.floor(n / BIAS_VARIANTS.length)
  const targetIdx = n % M2_TARGET_PRESETS.length
  n = Math.floor(n / M2_TARGET_PRESETS.length)
  const bufferIdx = n % M2_BUFFER_PRESETS.length
  n = Math.floor(n / M2_BUFFER_PRESETS.length)
  const hourIdx = n % M2_HOUR_PAIRS.length
  n = Math.floor(n / M2_HOUR_PAIRS.length)
  return {
    bias: BIAS_VARIANTS[biasIdx],
    target: M2_TARGET_PRESETS[targetIdx],
    buffer: M2_BUFFER_PRESETS[bufferIdx],
    hours: M2_HOUR_PAIRS[hourIdx],
    rest: n,
  }
}

function buildDef(index: number, config: M2CombinationConfig): M2CombinationDef {
  const bias = BIAS_VARIANTS.find(
    (b) => b.biasSource === config.biasSource && b.manualBias === config.manualBias,
  )!
  const idParts = [
    config.branch === "stophunt" ? "ST" : "FVG",
    bias.id,
    config.stTrigger ?? config.fvgTimeframe ?? "",
    config.fvgEntry ?? "",
    `j${config.judasEndHour}e${config.exitHour}`,
    `b${config.stopBufferAtr}`,
    config.targetMode === "ch11"
      ? `ch11-${config.tp1Usd}-${config.tp2Usd}`
      : config.targetMode === "fixed-r"
        ? `fix${config.targetR}`
        : config.targetMode,
    config.requireOpenCross == null ? "oc-na" : `oc-${config.requireOpenCross ? 1 : 0}`,
    `qp-${(config.quietPools ?? []).map((k) => k[0]).join("") || "-"}`,
    `fp-${(config.fvgPools ?? []).map((k) => k[0]).join("") || "-"}`,
    config.fvgAnyPoolSide == null ? "" : `any-${config.fvgAnyPoolSide ? 1 : 0}`,
    config.skipPreMidnightFvgTouch == null ? "" : `skip-${config.skipPreMidnightFvgTouch ? 1 : 0}`,
    config.slAnchor ? `sl-${config.slAnchor === "fvg-edge" ? "edge" : "judas"}` : "",
  ].filter(Boolean)
  const def: M2CombinationDef = {
    index,
    id: idParts.join("|"),
    branch: config.branch,
    biasId: bias.id,
    biasLabel: bias.label,
    stTrigger: config.stTrigger,
    fvgTimeframe: config.fvgTimeframe,
    fvgEntry: config.fvgEntry,
    config,
    configLabel: comboConfigLabel(config, bias.label),
    configSearchText: "",
  }
  def.configSearchText = configSearchText(def)
  return def
}

/**
 * Decode any global index in [0, totalValid) to its complete configuration.
 * Pure arithmetic — no bars needed. Throws RangeError outside the space.
 */
export function decodeModule2Combination(index: number): M2CombinationDef {
  const stCount = countStophuntCombinations()
  const mssCount = countFvgMssCombinations()
  const total = stCount + countFvgCombinations()
  if (!Number.isInteger(index) || index < 0 || index >= total) {
    throw new RangeError(`Combination index ${index} outside [0, ${total})`)
  }

  if (index < stCount) {
    const c = decodeCommon(index)
    let n = c.rest
    const qpIdx = n % M2_POOL_SUBSETS.length
    n = Math.floor(n / M2_POOL_SUBSETS.length)
    const ocIdx = n % 2
    n = Math.floor(n / 2)
    const trigIdx = n % M2_ST_TRIGGERS.length
    return buildDef(index, {
      biasSource: c.bias.biasSource,
      manualBias: c.bias.manualBias,
      branch: "stophunt",
      stTrigger: M2_ST_TRIGGERS[trigIdx],
      fvgTimeframe: null,
      fvgEntry: null,
      requireOpenCross: ocIdx === 0,
      quietPools: [...M2_POOL_SUBSETS[qpIdx]],
      fvgPools: null,
      fvgAnyPoolSide: null,
      skipPreMidnightFvgTouch: null,
      slAnchor: null,
      stopBufferAtr: c.buffer,
      targetMode: c.target.targetMode,
      targetR: c.target.targetR,
      tp1Usd: c.target.tp1Usd,
      tp2Usd: c.target.tp2Usd,
      judasEndHour: c.hours.judasEndHour,
      exitHour: c.hours.exitHour,
    })
  }

  const fvgLocal = index - stCount
  const isMss = fvgLocal < mssCount
  const local = isMss ? fvgLocal : fvgLocal - mssCount
  const c = decodeCommon(local)
  let n = c.rest
  const slIdx = n % M2_SL_ANCHORS.length
  n = Math.floor(n / M2_SL_ANCHORS.length)
  const skipIdx = n % 2
  n = Math.floor(n / 2)
  const anyIdx = n % 2
  n = Math.floor(n / 2)
  const poolIdx = n % M2_POOL_SUBSETS.length
  n = Math.floor(n / M2_POOL_SUBSETS.length)
  const tfIdx = n % M2_FVG_TIMEFRAMES.length
  n = Math.floor(n / M2_FVG_TIMEFRAMES.length)
  const ocIdx = isMss ? n % 2 : 0
  return buildDef(index, {
    biasSource: c.bias.biasSource,
    manualBias: c.bias.manualBias,
    branch: "fvg",
    stTrigger: null,
    fvgTimeframe: M2_FVG_TIMEFRAMES[tfIdx],
    fvgEntry: isMss ? "mss" : "limit-ce",
    requireOpenCross: isMss ? ocIdx === 0 : null,
    quietPools: null,
    fvgPools: [...M2_POOL_SUBSETS[poolIdx]],
    fvgAnyPoolSide: anyIdx === 1,
    skipPreMidnightFvgTouch: skipIdx === 1,
    slAnchor: M2_SL_ANCHORS[slIdx],
    stopBufferAtr: c.buffer,
    targetMode: c.target.targetMode,
    targetR: c.target.targetR,
    tp1Usd: c.target.tp1Usd,
    tp2Usd: c.target.tp2Usd,
    judasEndHour: c.hours.judasEndHour,
    exitHour: c.hours.exitHour,
  })
}

/* ------------------------------------------------------------------ */
/* Freshness gates (unchanged semantics from the 40-combination era).  */
/* ------------------------------------------------------------------ */

export const M2_COMBO_STALE_AFTER_MS = 30 * 60_000
export const M2_COMBO_DELAYED_AFTER_MS = 10 * 60_000

export interface EvaluateCombinationsOptions {
  /**
   * Wall-clock ms used ONLY for the freshness gates. Pass it when evaluating
   * the current NY trading day; omit for historical days (never delayed/stale).
   */
  nowMs?: number
  staleAfterMs?: number
  delayedAfterMs?: number
}

function directionToSignal(direction: "bullish" | "bearish"): M2ComboSignal {
  return direction === "bullish" ? "BUY" : "SELL"
}

/** Resolved engine options for one configuration (+ session-global cost). */
export function resolvedOptionsForConfig(
  config: M2CombinationConfig,
  costPerOz: number,
): ResolvedModule2Options {
  return {
    biasSource: config.biasSource,
    manualBias: config.manualBias ?? "bearish",
    models: config.branch === "stophunt" ? "stophunt" : "fvg",
    fvgTimeframe: config.fvgTimeframe ?? "15m",
    fvgEntry: config.fvgEntry ?? "mss",
    stTrigger: config.stTrigger ?? "mss",
    judasEndHour: config.judasEndHour,
    exitHour: config.exitHour,
    requireOpenCross: config.requireOpenCross ?? false,
    quietPools: config.quietPools ? [...config.quietPools] : ["pdhl"],
    fvgPools: config.fvgPools ? [...config.fvgPools] : ["pdhl"],
    fvgAnyPoolSide: config.fvgAnyPoolSide ?? false,
    skipPreMidnightFvgTouch: config.skipPreMidnightFvgTouch ?? false,
    slAnchor: config.slAnchor ?? "judas-extreme",
    stopBufferAtr: config.stopBufferAtr,
    targetMode: config.targetMode,
    targetR: config.targetR ?? 2,
    tp1Usd: config.tp1Usd ?? 25,
    tp2Usd: config.tp2Usd ?? 45,
    costPerOz,
  }
}

/* ------------------------------------------------------------------ */
/* Lazy factorized session.                                            */
/* ------------------------------------------------------------------ */

export interface Module2CombinationSession {
  readonly totalValid: number
  readonly stale: boolean
  readonly delayed: boolean
  readonly evaluatedAt: number
  readonly lastBarEnd: number | null
  readonly dayKey: string
  readonly costPerOz: number
  /** Distinct rows evaluated so far in this session. */
  readonly evaluatedCount: number
  /** Signal/status counts over EVALUATED rows only (never extrapolated). */
  counts(): M2ComboCounts
  /** THE single counter snapshot for all UI surfaces (see M2ComboStats). */
  stats(): M2ComboStats
  /** Evaluate (or return cached) one combination by global index. */
  get(index: number): M2CombinationResult
  getRange(start: number, endExclusive: number): M2CombinationResult[]
  has(index: number): boolean
}

/**
 * Create an evaluation session for one (bars, dayKey, cost, asOf). The shared
 * day base is computed once; rows evaluate lazily via get()/getRange() and are
 * cached. Stale/no-bar sessions return honest UNAVAILABLE stubs for every row
 * (configurations still decode fully) without evaluating any signal.
 */
export function createModule2CombinationSession(
  bars: M2Bar[],
  dayKey: string,
  base: Pick<ResolvedModule2Options, "costPerOz">,
  asOf?: number,
  evalOptions: EvaluateCombinationsOptions = {},
): Module2CombinationSession {
  const totalValid = totalModule2Combinations()
  const preparedEnds = bars.filter((b) => Number.isFinite(b.time))
  const lastBarEnd = preparedEnds.length
    ? Math.max(...preparedEnds.map((b) => b.time)) + 300
    : null
  const evaluatedAt = asOf ?? lastBarEnd ?? 0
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

  const noBars = !bars.length || lastBarEnd === null
  const unavailableAll = noBars || stale
  const unavailableReason = noBars
    ? "No closed 5m bars loaded — combination cannot be evaluated."
    : `Stale feed — last closed 5m bar ended ${Math.round((evalOptions.nowMs! - (lastBarEndAtAsOf ?? 0) * 1000) / 60_000)} min ago; signals suppressed until fresh data arrives.`
  const unavailableStatusLabel = noBars ? "UNAVAILABLE" : "STALE FEED"

  const prepared = unavailableAll ? [] : prepareModule2Bars(bars)
  const clock = evaluatedAt
  const baseObj: Module2EngineBase | null = unavailableAll
    ? null
    : computeDayBase(prepared, dayKey, clock)

  const cache = new Map<number, M2CombinationResult>()
  const tally: M2ComboCounts = { buy: 0, sell: 0, waiting: 0, noSignal: 0, unavailable: 0 }

  function tallyResult(r: M2CombinationResult): void {
    if (r.signal === "BUY") tally.buy++
    else if (r.signal === "SELL") tally.sell++
    if (r.status === "waiting") tally.waiting++
    else if (r.status === "no-signal") tally.noSignal++
    else if (r.status === "unavailable") tally.unavailable++
  }

  function evaluateIndex(index: number): M2CombinationResult {
    const def = decodeModule2Combination(index)
    const costPerOz = base.costPerOz
    if (unavailableAll || !baseObj) {
      return {
        id: def.id,
        index,
        branch: def.branch,
        branchLabel: def.branch === "stophunt" ? "Stophunt / Turtle Soup" : "FVG Displacement",
        biasId: def.biasId,
        biasLabel: def.biasLabel,
        stTrigger: def.stTrigger,
        fvgTimeframe: def.fvgTimeframe,
        fvgEntry: def.fvgEntry,
        config: def.config,
        configLabel: def.configLabel,
        signal: "NONE",
        light: "amber",
        status: "unavailable",
        reason: unavailableReason,
        statusLabel: unavailableStatusLabel,
        evaluatedAt,
        signalSince: null,
        signalUntil: null,
        pendingDirection: null,
        trade: null,
        workingOrder: null,
        costPerOz,
        searchText: `${def.configSearchText} unavailable ${unavailableStatusLabel.toLowerCase()}`,
      }
    }

    const opts = resolvedOptionsForConfig(def.config, costPerOz)
    const stamps = {
      judasEnd: nyEpoch(dayKey, def.config.judasEndHour, 0),
      exitTime: nyEpoch(dayKey, def.config.exitHour, 0),
    }
    const scope = def.branch === "stophunt" ? "stophunt" : "fvg"
    const analysis = analyzePreparedDay(prepared, dayKey, opts, clock, stamps, scope, baseObj)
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
    let pendingDirection: "bullish" | "bearish" | null = null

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
      pendingDirection = m ? (m[1] as "bullish" | "bearish") : null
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
      index,
      branch: def.branch,
      branchLabel: branch?.label ?? (def.branch === "stophunt" ? "Stophunt / Turtle Soup" : "FVG Displacement"),
      biasId: def.biasId,
      biasLabel: def.biasLabel,
      stTrigger: def.stTrigger,
      fvgTimeframe: def.fvgTimeframe,
      fvgEntry: def.fvgEntry,
      config: def.config,
      configLabel: def.configLabel,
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
      costPerOz,
      searchText: `${def.configSearchText} ${signal} ${status} ${statusLabel} ${reason}`.toLowerCase(),
    }
  }

  return {
    totalValid,
    stale,
    delayed,
    evaluatedAt,
    lastBarEnd,
    dayKey,
    costPerOz: base.costPerOz,
    get evaluatedCount() {
      return cache.size
    },
    counts() {
      return { ...tally }
    },
    stats() {
      return {
        evaluated: cache.size,
        buy: tally.buy,
        sell: tally.sell,
        waiting: tally.waiting,
        noSignal: tally.noSignal,
        unavailable: tally.unavailable,
      }
    },
    get(index: number) {
      const hit = cache.get(index)
      if (hit) return hit
      const result = evaluateIndex(index)
      cache.set(index, result)
      tallyResult(result)
      return result
    },
    getRange(start: number, endExclusive: number) {
      const out: M2CombinationResult[] = []
      for (let i = Math.max(0, start); i < Math.min(totalValid, endExclusive); i++) out.push(this.get(i))
      return out
    },
    has(index: number) {
      return cache.has(index)
    },
  }
}

export interface M2CombinationRangeEvaluation {
  results: M2CombinationResult[]
  evaluatedAt: number
  stale: boolean
  delayed: boolean
  lastBarEnd: number | null
  totalValid: number
}

/** Evaluate a contiguous index range through a throwaway session (tests/tools). */
export function evaluateModule2CombinationRange(
  bars: M2Bar[],
  dayKey: string,
  base: ResolvedModule2Options,
  asOf: number | undefined,
  start: number,
  endExclusive: number,
  evalOptions: EvaluateCombinationsOptions = {},
): M2CombinationRangeEvaluation {
  const session = createModule2CombinationSession(bars, dayKey, base, asOf, evalOptions)
  return {
    results: session.getRange(start, endExclusive),
    evaluatedAt: session.evaluatedAt,
    stale: session.stale,
    delayed: session.delayed,
    lastBarEnd: session.lastBarEnd,
    totalValid: session.totalValid,
  }
}
