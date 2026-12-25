/**
 * Unified types for the XAUUSD Intelligence engine (PR #15).
 *
 * One structured analysis result that the frontend consumes. Every result is
 * traceable to its source candles and calculation version. When required
 * inputs are missing the engines return explicit unavailable states — never
 * fabricated prices or a forced bullish/bearish call.
 *
 * Conventions (repo-wide):
 *  - Bar times are Unix seconds, UTC, aligned to the timeframe boundary.
 *  - Prices are display precision (XAUUSD digits = 2).
 *  - cTrader trendbar volume is TICK volume (broker quote updates), never
 *    exchange volume, trade count, ounces, or contracts.
 */

/** Calculation version stamped on every result for auditability/reproducibility. */
export const CALCULATION_VERSION = "xauusd-intelligence/1.0.0"

/** Primary price source identity. cTrader is the canonical XAUUSD source. */
export type PrimarySource = "ctrader" | "unavailable"

/** cTrader environment. Demo must never be presented as live proof. */
export type SourceEnvironment = "demo" | "live" | "unknown"

/** Data-quality states every source must report one of. */
export type DataQualityState =
  | "healthy"
  | "delayed"
  | "stale"
  | "market-closed"
  | "authentication-failed"
  | "provider-error"
  | "insufficient-history"

/** 15-minute directional bias outcomes. */
export type BiasDirection =
  | "bullish"
  | "bearish"
  | "neutral"
  | "conflicted"
  | "insufficient"

/** PO3 session phases (10:00 America/New_York model). */
export type Po3PhaseState =
  | "waiting"
  | "accumulation-developing"
  | "manipulation-detected"
  | "distribution-confirmed"
  | "setup-invalidated"
  | "session-completed"

/** 5-minute confirmation / signal lifecycle states. */
export type SetupState =
  | "no-setup"
  | "watching"
  | "accumulation-identified"
  | "sweep-detected"
  | "awaiting-confirmation"
  | "entry-trigger-confirmed"
  | "invalidated"
  | "expired"
  | "target-reached"
  | "stopped-out"

/** Exhaustion assessment outcomes. */
export type ExhaustionStatus =
  | "none"
  | "possible"
  | "strong"
  | "insufficient-data"

/** A single price level with its provenance. */
export interface PriceLevel {
  price: number
  /** Where the level comes from (e.g. "prior-session-high", "swing-high"). */
  source: string
  /** Bar-open time (Unix seconds, UTC) that established the level, if known. */
  time: number | null
}

/** 15-minute directional bias result. */
export interface Bias15mResult {
  direction: BiasDirection
  /** Model confluence score 0–100. A model score, NOT a proven probability. */
  score: number | null
  /** Bar-open time (Unix seconds) of the last completed M15 candle used. */
  asOf: number | null
  source: PrimarySource
  dataQuality: DataQualityState
  reasons: string[]
  conflictingEvidence: string[]
  /** Conditions that would invalidate this bias. */
  invalidation: string[]
  /** Previous New York session high/low (for context). */
  prevSessionHigh: number | null
  prevSessionLow: number | null
  /** Previous UTC day high/low (for context). */
  prevDayHigh: number | null
  prevDayLow: number | null
  /** ATR(14) on M15 at asOf, for volatility context. */
  atr: number | null
}

/** Accumulation range (PO3 phase 1). */
export interface AccumulationRange {
  high: number
  low: number
  startTime: number
  endTime: number
  /** Range width as a multiple of ATR(14). */
  atrMultiple: number
}

/** Liquidity sweep (PO3 phase 2). */
export interface LiquiditySweep {
  direction: "below" | "above"
  /** Sweep extreme price (the wick that took liquidity). */
  price: number
  time: number
  /** Accumulation edge that was swept. */
  sweptLevel: number
  /** Whether price reclaimed the swept edge on a later close. */
  reclaimed: boolean
  reclaimTime: number | null
  /** Displacement candle that followed the sweep, if any. */
  displacementTime: number | null
}

/** PO3 model result for the current 10:00 America/New_York session. */
export interface Po3Result {
  phase: Po3PhaseState
  /** Session date key in America/New_York (YYYY-MM-DD). */
  sessionDate: string | null
  /** 10:00 America/New_York event time (Unix seconds, UTC). */
  eventTime: number | null
  /** Opening reference price (documented: first M15 open of the NY day). */
  openingReference: number | null
  accumulationRange: AccumulationRange | null
  liquidityAbove: number | null
  liquidityBelow: number | null
  sweep: LiquiditySweep | null
  /** Whether the sweep/distribution agrees with the 15m bias. */
  agreesWithBias: boolean | null
  reasons: string[]
  dataQuality: DataQualityState
}

/** One confirmation condition with its pass/fail/unavailable state. */
export interface ConfirmationCondition {
  id: string
  label: string
  status: "pass" | "fail" | "unavailable"
  detail: string
}

/** 5-minute live-confirmation result. */
export interface Confirmation5mResult {
  state: SetupState
  /** Stable signal ID (deterministic from setup inputs) once a setup exists. */
  signalId: string | null
  /** Bar-open time (Unix seconds) of the confirming M5 close. */
  confirmationTime: number | null
  direction: "bullish" | "bearish" | null
  conditions: ConfirmationCondition[]
  /** Exact conditions that caused the current state. */
  transitionReasons: string[]
  dataQuality: DataQualityState
}

/** Entry zone derived from the confirmed setup. */
export interface EntryZone {
  low: number
  high: number
  reference: number
  confirmationTime: number
  /** Conditions still required before entry. */
  pendingConditions: string[]
}

/** Dynamic target plan (entry / stop / TP1-TP3 / exhaustion). */
export interface TargetPlan {
  entryZone: EntryZone | null
  stopLoss: number | null
  invalidationLevel: number | null
  invalidationReason: string | null
  tp1: PriceLevel | null
  tp2: PriceLevel | null
  tp3: PriceLevel | null
  /** Expected risk/reward per target (null when entry/stop invalid). */
  riskReward: { tp1: number | null; tp2: number | null; tp3: number | null }
  exhaustion: ExhaustionStatus
  exhaustionReasons: string[]
  opposingLiquidity: PriceLevel | null
}

/**
 * The unified XAUUSD analysis result (prompt section 9). Every field the
 * frontend needs, in one traceable object.
 */
export interface XauusdAnalysisResult {
  symbol: string
  primarySource: PrimarySource
  sourceEnvironment: SourceEnvironment
  /** Latest actual market-data timestamp (Unix seconds, UTC). */
  sourceTimestamp: number | null
  /** Last successful synchronization timestamp (Unix seconds, UTC). */
  lastSyncTimestamp: number | null
  dataFreshness: DataQualityState
  dataQuality: DataQualityState
  currentBid: number | null
  currentAsk: number | null
  currentSpread: number | null
  bias15m: Bias15mResult
  po3: Po3Result
  confirmation5m: Confirmation5mResult
  targets: TargetPlan
  /** Signal timestamp (Unix seconds) — never backdated. */
  signalTimestamp: number | null
  /** Signal expiry (Unix seconds). */
  signalExpiry: number | null
  reasonCodes: string[]
  calculationVersion: string
  /** Number of completed M15 candles the bias was computed from. */
  biasCandleCount: number
  /** Number of completed M5 candles available for confirmation. */
  confirmationCandleCount: number
}

/** Minimal input the orchestrator needs (already-fetched M1 rows). */
export interface IntelligenceInput {
  /** M1 candles, oldest-first, UTC. `volume` is cTrader TICK volume. */
  m1: Array<{
    ts: string
    o: number
    h: number
    l: number
    c: number
    volume: number | null
  }>
  environment: SourceEnvironment
  /** Last successful sync time (ISO string), if known. */
  lastSyncAt?: string | null
  /** Current bid/ask from cTrader quotes, if available. */
  bid?: number | null
  ask?: number | null
  /** Evaluation time (Unix ms). Defaults to Date.now(). */
  nowMs?: number
  /** Configurable 10:00 NY event hour (0-23). Default 10. */
  po3EventHour?: number
  /** Max acceptable spread for confirmation (price units). Default 0.5. */
  maxSpread?: number
}
