/**
 * Trade replay model — pure, framework-free, unit-tested.
 *
 * Everything the cinematic canvas needs to know *before* it draws: which bars
 * belong in the window, where the gaps are, what the money actually did, and
 * how far through the three animation phases a given progress value is.
 *
 * Kept out of the React/canvas layer so the maths can be proven without a DOM.
 */

export type ReplayDirection = "bullish" | "bearish"

export interface ReplayBar {
  /** Bar open time, ms UTC. */
  t: number
  o: number
  h: number
  l: number
  c: number
}

export interface ReplayWindow {
  bars: ReplayBar[]
  /** Bars shown before entry so the entry candle has context. */
  leadBars: number
  /** Index (into `bars`) of the entry candle, or null if entry is outside. */
  entryIndex: number | null
  /** Index of the exit candle (or last bar while open). */
  exitIndex: number | null
  /** Missing-timestamp runs inside the window, in bars. */
  gaps: Array<{ afterMs: number; beforeMs: number; missingBars: number }>
  /** True when every expected bar timestamp is present. */
  contiguous: boolean
}

export interface TradeMath {
  /** Price move in the trade's favour, in quote currency per unit. */
  priceMove: number
  pnl: number
  pct: number
  multiple: number
  rMultiple: number | null
  stakeUsd: number
}

/**
 * The best hypothetical exit found inside a losing trade's actual lifetime.
 * `timeMs` is the opening time of the source bar (UTC); lower-timeframe bars do
 * not pretend to know an intrabar timestamp that the OHLC feed does not contain.
 */
export interface BestExit {
  timeMs: number
  time: string
  price: number
  pnl: number
  r: number | null
  afterEntryMs: number
  /** Index in the same bar array passed to analyzeBestExit. */
  barIndex: number
}

export interface BestExitAnalysis {
  bestExit: BestExit | null
  /** True only when a valid search found no strictly profitable extreme. */
  neverInProfit: boolean
  /** Whether at least one eligible bar was valid and the search completed. */
  searched: boolean
  resolution: string
  /** Coarse bars cannot order the exit bar's wick against the stop. */
  exitBarExcluded: boolean
}

export const MIN_LEAD_BARS = 12

/**
 * Slice `[entry - leadBars, exit (or last)]` out of a candle series and report
 * gaps. Missing timestamps are skipped, never interpolated or fabricated.
 */
export function buildReplayWindow(
  bars: ReplayBar[],
  opts: { entryMs: number | null; exitMs: number | null; intervalMs: number; leadBars?: number },
): ReplayWindow {
  const leadBars = Math.max(MIN_LEAD_BARS, Math.floor(opts.leadBars ?? MIN_LEAD_BARS))
  const clean = [...bars]
    .filter((bar) => Number.isFinite(bar.t) && [bar.o, bar.h, bar.l, bar.c].every((v) => Number.isFinite(v) && v > 0))
    .sort((a, b) => a.t - b.t)
    .filter((bar, i, arr) => i === 0 || bar.t !== arr[i - 1].t)

  if (!clean.length) {
    return { bars: [], leadBars, entryIndex: null, exitIndex: null, gaps: [], contiguous: false }
  }

  const lastMs = clean[clean.length - 1].t
  const entryMs = opts.entryMs ?? clean[0].t
  const exitMs = Math.min(opts.exitMs ?? lastMs, lastMs)

  let entryIndex = clean.findIndex((bar) => bar.t >= entryMs)
  if (entryIndex === -1) entryIndex = clean.length - 1
  let exitIndex = clean.findIndex((bar) => bar.t >= exitMs)
  if (exitIndex === -1) exitIndex = clean.length - 1
  if (exitIndex < entryIndex) exitIndex = entryIndex

  const start = Math.max(0, entryIndex - leadBars)
  const end = Math.min(clean.length - 1, Math.max(exitIndex, entryIndex))
  const window = clean.slice(start, end + 1)

  const gaps: ReplayWindow["gaps"] = []
  for (let i = 1; i < window.length; i += 1) {
    const expected = window[i - 1].t + opts.intervalMs
    if (window[i].t > expected + 1) {
      gaps.push({
        afterMs: window[i - 1].t,
        beforeMs: window[i].t,
        missingBars: Math.max(1, Math.round((window[i].t - expected) / opts.intervalMs)),
      })
    }
  }

  return {
    bars: window,
    leadBars,
    entryIndex: entryIndex - start,
    exitIndex: exitIndex - start,
    gaps,
    contiguous: gaps.length === 0,
  }
}

/**
 * pnl = (direction === 'BULLISH' ? price - entry : entry - price) * units
 * pct = (pnl / stakeUsd) * 100 · multiple = (stakeUsd + pnl) / stakeUsd
 */
export function computeTradeMath(input: {
  direction: ReplayDirection
  entryPrice: number
  markPrice: number
  quantity: number
  stakeUsd: number
  riskPerUnit?: number | null
}): TradeMath | null {
  const { direction, entryPrice, markPrice, quantity, stakeUsd } = input
  if (
    ![entryPrice, markPrice, quantity, stakeUsd].every((v) => Number.isFinite(v)) ||
    quantity <= 0 ||
    stakeUsd <= 0
  ) {
    return null
  }
  const priceMove = (direction === "bullish" ? 1 : -1) * (markPrice - entryPrice) * quantity
  const pnl = priceMove
  const pct = (pnl / stakeUsd) * 100
  const multiple = (stakeUsd + pnl) / stakeUsd
  const riskPerUnit = input.riskPerUnit ?? null
  const rMultiple =
    riskPerUnit && Number.isFinite(riskPerUnit) && riskPerUnit > 0
      ? ((direction === "bullish" ? 1 : -1) * (markPrice - entryPrice)) / riskPerUnit
      : null
  return { priceMove, pnl, pct, multiple, rMultiple, stakeUsd }
}

/**
 * Find the most favourable hypothetical exit for a losing trade.
 *
 * The search is deliberately bounded by the resolved entry and exit bars, not
 * by the end of the feed. A short uses the lowest low and a long the highest
 * high. Only a strictly positive P&L is a best exit; an extreme that merely
 * breaks even is reported as `Never in profit`.
 *
 * On 1H/4H (and other coarse) bars the exit bar is excluded: its high/low does
 * not say whether the favourable extreme happened before or after the stop.
 * Lower-timeframe series retain the exit bar, as requested, while all times
 * remain the bar-open UTC times supplied by the feed.
 */
export function analyzeBestExit(input: {
  bars: ReplayBar[]
  entryIndex: number
  exitIndex: number
  entryPrice: number
  direction: ReplayDirection
  quantity: number
  stakeUsd: number
  riskPerUnit?: number | null
  entryTimeMs?: number | null
  /** Recorded exit time; when supplied, bars after it are never considered. */
  exitTimeMs?: number | null
  resolution?: string
}): BestExitAnalysis {
  const resolution = (input.resolution || "1h").toLowerCase()
  const lowerTimeframe = resolution === "1m" || resolution === "5m" || resolution === "15m"
  const empty = (): BestExitAnalysis => ({
    bestExit: null,
    neverInProfit: false,
    searched: false,
    resolution,
    exitBarExcluded: !lowerTimeframe,
  })
  if (
    !input.bars.length ||
    !Number.isInteger(input.entryIndex) ||
    !Number.isInteger(input.exitIndex) ||
    input.entryIndex < 0 ||
    input.exitIndex < input.entryIndex ||
    input.exitIndex >= input.bars.length ||
    (input.direction !== "bullish" && input.direction !== "bearish") ||
    ![input.entryPrice, input.quantity, input.stakeUsd].every((value) => Number.isFinite(value) && value > 0) ||
    input.riskPerUnit == null || !Number.isFinite(input.riskPerUnit) || input.riskPerUnit <= 0
  ) {
    return empty()
  }

  const entryMs = input.entryTimeMs ?? input.bars[input.entryIndex]?.t
  const exitBar = input.bars[input.exitIndex]
  const exitMs = input.exitTimeMs ?? exitBar?.t
  if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs) || exitMs < entryMs || !exitBar) return empty()
  // When a recorded boundary is supplied, it must resolve to that exact bar.
  // Using the first bar at/after an off-grid timestamp would credit the whole
  // candle, including price from before the recorded entry or exit.
  if (input.entryTimeMs != null && input.bars[input.entryIndex]?.t !== entryMs) return empty()
  if (input.exitTimeMs != null && exitBar.t !== exitMs) return empty()
  const exitBarExcluded = !lowerTimeframe
  let best: BestExit | null = null
  let candidates = 0
  let eligibleBars = 0
  let invalidEligibleBar = false

  for (let index = input.entryIndex; index <= input.exitIndex; index += 1) {
    // In particular, do not let a coarse exit bar's wick credit a profit that
    // may have occurred after the recorded stop.
    if (exitBarExcluded && index === input.exitIndex) continue
    const bar = input.bars[index]
    if (!bar || bar.t < entryMs || bar.t > exitMs) continue
    eligibleBars += 1
    const prices = [bar.o, bar.h, bar.l, bar.c]
    const validBar = Number.isFinite(bar.t) &&
      prices.every((value) => Number.isFinite(value) && value > 0) &&
      bar.h >= Math.max(bar.o, bar.c, bar.l) && bar.l <= Math.min(bar.o, bar.c, bar.h)
    if (!validBar) {
      invalidEligibleBar = true
      continue
    }
    const extreme = input.direction === "bearish" ? bar.l : bar.h
    const math = computeTradeMath({
      direction: input.direction,
      entryPrice: input.entryPrice,
      markPrice: extreme,
      quantity: input.quantity,
      stakeUsd: input.stakeUsd,
      riskPerUnit: input.riskPerUnit ?? null,
    })
    if (!math) {
      invalidEligibleBar = true
      continue
    }
    if (math.pnl <= 0) continue
    candidates += 1
    // Strictly greater keeps the earliest bar when two bars tie for the same
    // favourable extreme; no later bar can rewrite the earlier evidence.
    if (best && math.pnl <= best.pnl) continue
    best = {
      timeMs: bar.t,
      time: new Date(bar.t).toISOString(),
      price: extreme,
      pnl: math.pnl,
      r: math.rMultiple,
      afterEntryMs: Math.max(0, bar.t - entryMs),
      barIndex: index,
    }
  }

  const searched = eligibleBars > 0 && !invalidEligibleBar
  return {
    bestExit: searched ? best : null,
    neverInProfit: searched && candidates === 0,
    searched,
    resolution,
    exitBarExcluded,
  }
}

export interface WorstExit {
  timeMs: number
  time: string
  price: number
  pnl: number
  r: number | null
  afterEntryMs: number
  /** Index in the same bar array passed to analyzeWorstExit. */
  barIndex: number
}

export interface WorstExitAnalysis {
  worstExit: WorstExit | null
  /** True only when a valid search found no strictly losing extreme. */
  neverInLoss: boolean
  /** Whether at least one eligible bar was valid and the search completed. */
  searched: boolean
  resolution: string
  /** Coarse bars cannot order the exit bar's wick against the stop. */
  exitBarExcluded: boolean
}

/**
 * Find the most adverse hypothetical exit inside a trade's actual lifetime —
 * the mirror image of `analyzeBestExit`. A long uses the lowest low and a
 * short the highest high. Only a strictly negative P&L is a worst exit; an
 * extreme that merely breaks even is reported as `Never in loss`. Unlike the
 * best exit this runs for winners too: how far a trade went against its
 * holder before paying is the excursion risk the result alone hides.
 *
 * The same honesty rules apply: entry/exit boundaries must resolve to exact
 * bars, the coarse exit bar is excluded (its wick cannot be ordered against
 * the stop), and an invalid eligible bar voids the whole search.
 */
export function analyzeWorstExit(input: {
  bars: ReplayBar[]
  entryIndex: number
  exitIndex: number
  entryPrice: number
  direction: ReplayDirection
  quantity: number
  stakeUsd: number
  riskPerUnit?: number | null
  entryTimeMs?: number | null
  exitTimeMs?: number | null
  resolution?: string
}): WorstExitAnalysis {
  const resolution = (input.resolution || "1h").toLowerCase()
  const lowerTimeframe = resolution === "1m" || resolution === "5m" || resolution === "15m"
  const empty = (): WorstExitAnalysis => ({
    worstExit: null,
    neverInLoss: false,
    searched: false,
    resolution,
    exitBarExcluded: !lowerTimeframe,
  })
  if (
    !input.bars.length ||
    !Number.isInteger(input.entryIndex) ||
    !Number.isInteger(input.exitIndex) ||
    input.entryIndex < 0 ||
    input.exitIndex < input.entryIndex ||
    input.exitIndex >= input.bars.length ||
    (input.direction !== "bullish" && input.direction !== "bearish") ||
    ![input.entryPrice, input.quantity, input.stakeUsd].every((value) => Number.isFinite(value) && value > 0) ||
    input.riskPerUnit == null || !Number.isFinite(input.riskPerUnit) || input.riskPerUnit <= 0
  ) {
    return empty()
  }

  const entryMs = input.entryTimeMs ?? input.bars[input.entryIndex]?.t
  const exitBar = input.bars[input.exitIndex]
  const exitMs = input.exitTimeMs ?? exitBar?.t
  if (!Number.isFinite(entryMs) || !Number.isFinite(exitMs) || exitMs < entryMs || !exitBar) return empty()
  if (input.entryTimeMs != null && input.bars[input.entryIndex]?.t !== entryMs) return empty()
  if (input.exitTimeMs != null && exitBar.t !== exitMs) return empty()
  const exitBarExcluded = !lowerTimeframe
  let worst: WorstExit | null = null
  let candidates = 0
  let eligibleBars = 0
  let invalidEligibleBar = false

  for (let index = input.entryIndex; index <= input.exitIndex; index += 1) {
    if (exitBarExcluded && index === input.exitIndex) continue
    const bar = input.bars[index]
    if (!bar || bar.t < entryMs || bar.t > exitMs) continue
    eligibleBars += 1
    const prices = [bar.o, bar.h, bar.l, bar.c]
    const validBar = Number.isFinite(bar.t) &&
      prices.every((value) => Number.isFinite(value) && value > 0) &&
      bar.h >= Math.max(bar.o, bar.c, bar.l) && bar.l <= Math.min(bar.o, bar.c, bar.h)
    if (!validBar) {
      invalidEligibleBar = true
      continue
    }
    const extreme = input.direction === "bearish" ? bar.h : bar.l
    const math = computeTradeMath({
      direction: input.direction,
      entryPrice: input.entryPrice,
      markPrice: extreme,
      quantity: input.quantity,
      stakeUsd: input.stakeUsd,
      riskPerUnit: input.riskPerUnit ?? null,
    })
    if (!math) {
      invalidEligibleBar = true
      continue
    }
    if (math.pnl >= 0) continue
    candidates += 1
    // Strictly smaller keeps the earliest bar when two bars tie for the same
    // adverse extreme.
    if (worst && math.pnl >= worst.pnl) continue
    worst = {
      timeMs: bar.t,
      time: new Date(bar.t).toISOString(),
      price: extreme,
      pnl: math.pnl,
      r: math.rMultiple,
      afterEntryMs: Math.max(0, bar.t - entryMs),
      barIndex: index,
    }
  }

  const searched = eligibleBars > 0 && !invalidEligibleBar
  return {
    worstExit: searched ? worst : null,
    neverInLoss: searched && candidates === 0,
    searched,
    resolution,
    exitBarExcluded,
  }
}

/**
 * Closing maths that agrees with the journal row it came from.
 *
 * The stored `pnl` / `pnl_r` win when present: the paper journal applies costs
 * and slippage the bar replay cannot see, and a fee-free replay must never
 * print a different number than the row the user clicked. When only a price is
 * stored we derive the money from it, and when only money is stored we back the
 * closing price out of it so the chart can still mark the exit level.
 */
export function finalTradeMath(input: {
  direction: ReplayDirection
  entryPrice: number | null
  exitPrice: number | null
  markPrice: number | null
  quantity: number | null
  stakeUsd: number | null
  pnl: number | null
  pnlR: number | null
  riskPerUnit?: number | null
}): (TradeMath & { markPrice: number }) | null {
  const { direction, entryPrice, quantity, stakeUsd } = input
  const finite = (value: number | null | undefined): value is number =>
    typeof value === "number" && Number.isFinite(value)

  const units = finite(quantity) && quantity > 0 ? quantity : null
  const stake = finite(stakeUsd) && stakeUsd > 0 ? stakeUsd : null
  const entry = finite(entryPrice) ? entryPrice : null
  if (entry == null || units == null || stake == null) return null

  const sign = direction === "bullish" ? 1 : -1
  let mark: number | null = null
  if (finite(input.exitPrice)) mark = input.exitPrice
  else if (finite(input.markPrice)) mark = input.markPrice
  else if (finite(input.pnl)) mark = entry + input.pnl / (sign * units)
  else mark = entry

  const fromPrices = computeTradeMath({
    direction,
    entryPrice: entry,
    markPrice: mark,
    quantity: units,
    stakeUsd: stake,
    riskPerUnit: input.riskPerUnit ?? null,
  })
  if (!fromPrices) return null

  const pnl = finite(input.pnl) ? input.pnl : fromPrices.pnl
  const pct = (pnl / stake) * 100
  const multiple = (stake + pnl) / stake
  const rMultiple = finite(input.pnlR) ? input.pnlR : fromPrices.rMultiple
  return { priceMove: fromPrices.priceMove, pnl, pct, multiple, rMultiple, stakeUsd: stake, markPrice: mark }
}

/** "1d 12h", "3h 05m", "12m" — the hold duration on the badge. */
export function formatHoldDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "0m"
  const minutes = Math.floor(ms / 60_000)
  const days = Math.floor(minutes / 1440)
  const hours = Math.floor((minutes % 1440) / 60)
  const mins = minutes % 60
  if (days > 0) return `${days}d ${String(hours).padStart(2, "0")}h`
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, "0")}m`
  return `${mins}m`
}

export function formatUsd(value: number, opts: { sign?: boolean; digits?: number } = {}): string {
  if (!Number.isFinite(value)) return "—"
  const digits = opts.digits ?? 2
  const abs = Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })
  const negative = value < 0
  const sign = negative ? "−" : opts.sign && value > 0 ? "+" : ""
  return `${sign}$${abs}`
}

export function formatPct(value: number, opts: { sign?: boolean; digits?: number } = {}): string {
  if (!Number.isFinite(value)) return "—"
  const digits = opts.digits ?? 2
  const sign = value < 0 ? "−" : opts.sign && value > 0 ? "+" : ""
  return `${sign}${Math.abs(value).toFixed(digits)}%`
}

export type ReplayPhase = "intro" | "reveal" | "outro"

export const PHASE_INTRO_END = 0.18
export const PHASE_REVEAL_END = 0.85

export function phaseAt(progress: number): ReplayPhase {
  const p = clamp01(progress)
  if (p < PHASE_INTRO_END) return "intro"
  if (p < PHASE_REVEAL_END) return "reveal"
  return "outro"
}

/** Local 0..1 progress inside the current phase. */
export function phaseProgress(progress: number): number {
  const p = clamp01(progress)
  if (p < PHASE_INTRO_END) return p / PHASE_INTRO_END
  if (p < PHASE_REVEAL_END) return (p - PHASE_INTRO_END) / (PHASE_REVEAL_END - PHASE_INTRO_END)
  return (p - PHASE_REVEAL_END) / (1 - PHASE_REVEAL_END)
}

/** How many bars have been revealed, fractional, for interpolated growth. */
export function revealedBars(progress: number, total: number): number {
  const p = clamp01(progress)
  if (p <= PHASE_INTRO_END) return 0
  if (p >= PHASE_REVEAL_END) return total
  const local = (p - PHASE_INTRO_END) / (PHASE_REVEAL_END - PHASE_INTRO_END)
  // Ease so the first bars land quickly and the last ones breathe.
  return Math.min(total, total * (1 - Math.pow(1 - local, 1.8)))
}

export function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0
}

export function easeOutCubic(t: number): number {
  const x = clamp01(t)
  return 1 - Math.pow(1 - x, 3)
}

export function easeInOutQuad(t: number): number {
  const x = clamp01(t)
  return x < 0.5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2
}

/** Y-axis auto-fit with padding, ignoring non-finite values. */
export function priceRange(bars: ReplayBar[], extra: number[] = []): { min: number; max: number } {
  const values = [
    ...bars.flatMap((bar) => [bar.l, bar.h]),
    ...extra.filter((v) => Number.isFinite(v)),
  ].filter((v) => Number.isFinite(v))
  if (!values.length) return { min: 0, max: 1 }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const pad = Math.max((max - min) * 0.08, 0.0001)
  return { min: min - pad, max: max + pad }
}

export const REPLAY_INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
}

/** Canonical market identity used to prevent cross-market replay fallback. */
export function isNativeSpotReplay(symbol: string | null | undefined): boolean {
  return symbol?.trim() === "XAU/USD"
}

/**
 * The replay only draws the two closed intervals the journal trades. Anything
 * else returns null so the route can refuse rather than serve 1H bars for a 5m
 * trade and draw candles the trade never saw.
 */
export function replayIntervalOf(value: string | null | undefined): "1h" | "4h" | null {
  const raw = (value ?? "").trim().toLowerCase()
  if (raw === "4h") return "4h"
  if (raw === "1h" || raw === "") return "1h"
  return null
}

export function intervalMsOf(interval: string): number {
  return REPLAY_INTERVAL_MS[interval] ?? REPLAY_INTERVAL_MS["1h"]
}

/** One partial fill of a scale-out trade, as handed to the replay modal. */
export interface ReplayLeg {
  leg: number
  fraction: number
  quantity: number
  targetPrice: number | null
  exitTime: string | null
  exitPrice: number
  exitReason: string
  pnl: number
  pnlR: number
}

/** One stop tightening after a scale-out leg fill. */
export interface ReplayStopAdjustment {
  time: string | null
  fromPrice: number
  toPrice: number
  reason: string
}

/** One horizontal level slice (TP1/TP2/TP3 or a stop segment) for the replay chart. */
export interface ReplayLevelSegment {
  kind: "stop" | "tp1" | "tp2" | "tp3"
  price: number
  fromTime: string | null
  toTime: string | null
}

/** One leg-fill marker for the replay chart. */
export interface ReplayLegMarker {
  time: string | null
  price: number
  label: string
}

/**
 * Pure decoration builder for scale-out replays: TP1/TP2/TP3 slices from
 * entry to each leg's fill, the stop path as entry → −0.5R → break-even
 * segments, and a marker per filled leg. Times are resolved to bar indices
 * by the modal (bar coverage differs per resolution).
 */
export function scaleOutReplayDecor(trade: ReplayTrade): { segments: ReplayLevelSegment[]; markers: ReplayLegMarker[] } {
  const segments: ReplayLevelSegment[] = []
  const markers: ReplayLegMarker[] = []
  if (trade.exitMode !== "scale_out") return { segments, markers }
  const legs = trade.legs ?? []
  const legAt = (n: number) => legs.find((leg) => leg.leg === n)
  const tpDefs = [
    { kind: "tp1" as const, price: trade.leg1TargetPrice, leg: 1 },
    { kind: "tp2" as const, price: trade.leg2TargetPrice, leg: 2 },
    { kind: "tp3" as const, price: trade.leg3TargetPrice ?? trade.targetPrice, leg: 3 },
  ]
  for (const def of tpDefs) {
    if (def.price == null) continue
    segments.push({ kind: def.kind, price: def.price, fromTime: trade.entryTime, toTime: legAt(def.leg)?.exitTime ?? trade.exitTime })
  }
  let stopPrice = trade.initialStopPrice ?? trade.stopPrice
  let stopFrom = trade.entryTime
  for (const adj of trade.stopAdjustments ?? []) {
    if (stopPrice != null) segments.push({ kind: "stop", price: stopPrice, fromTime: stopFrom, toTime: adj.time })
    stopPrice = adj.toPrice
    stopFrom = adj.time
  }
  if (stopPrice != null) segments.push({ kind: "stop", price: stopPrice, fromTime: stopFrom, toTime: trade.exitTime })
  for (const leg of legs) {
    markers.push({
      time: leg.exitTime,
      price: leg.exitPrice,
      label: `L${leg.leg} ${Math.round(leg.fraction * 100)}% ${leg.pnlR >= 0 ? "+" : "−"}${Math.abs(leg.pnlR).toFixed(2)}R`,
    })
  }
  return { segments, markers }
}

/** One trade handed to the replay modal. Built by StrategyLab from a journal row. */
export interface ReplayTrade {
  accountLabel: string
  strategyName: string
  /** Canonical candle-cache symbol to read: GC=F for futures or XAU/USD for native spot. */
  dataSymbol: string
  /** Symbol to SHOW, e.g. XAU/USD. */
  displaySymbol: string
  interval: string
  direction: ReplayDirection
  status: "open" | "closed"
  signalTime: string | null
  entryTime: string | null
  entryPrice: number | null
  stopPrice: number | null
  targetPrice: number | null
  exitTime: string | null
  exitPrice: number | null
  /** Journal's own reason string: TP / SL / target / stop / manual … */
  exitReason?: string | null
  stakeUsd: number | null
  quantity: number | null
  pnl: number | null
  pnlR: number | null
  markPrice: number | null
  /** Optional persisted hindsight fields; the replay recomputes from raw bars. */
  bestExitTime?: string | null
  bestExitPrice?: number | null
  bestPnl?: number | null
  bestR?: number | null
  bestExitAfterEntryMs?: number | null
  bestExitNeverInProfit?: boolean | null
  /** Scale-out decoration: exit mode + leg targets + fills + stop path. */
  exitMode?: "fixed" | "scale_out" | null
  initialStopPrice?: number | null
  currentStopPrice?: number | null
  leg1TargetPrice?: number | null
  leg2TargetPrice?: number | null
  leg3TargetPrice?: number | null
  legs?: ReplayLeg[]
  stopAdjustments?: ReplayStopAdjustment[]
}

export interface ReplayPayload {
  ok: boolean
  symbol?: string
  source?: string
  interval?: string
  intervalMs?: number
  bars?: ReplayBar[]
  notes?: string[]
  error?: string
}

/**
 * Coverage rule for replay series selection: a candidate series may be used
 * only if it actually contains the trade's entry bar (and, for a closed
 * trade, the exit bar). Availability alone is not coverage — a 1m cache that
 * starts after the trade entered must fall through to the trade's own
 * interval series, and if nothing covers the window the route refuses
 * instead of substituting bars from another day. `bars` must be time-sorted.
 */
export function seriesCoversWindow(
  bars: ReplayBar[],
  entryMs: number | null,
  exitMs: number | null,
  stepMs: number,
): boolean {
  if (!bars.length || !(stepMs > 0)) return false
  if (entryMs == null) return true
  if (bars[0].t > entryMs) return false
  const hasBarAt = (ms: number) => bars.some((bar) => bar.t <= ms && ms < bar.t + stepMs)
  if (!hasBarAt(entryMs)) return false
  if (exitMs != null && (bars[bars.length - 1].t < exitMs || !hasBarAt(exitMs))) return false
  return true
}

/** Short human range label for refusal messages, e.g. "2026-12-24 18:35 → 2026-12-30 14:44 UTC (2000 bars)". */
export function seriesRangeLabel(bars: ReplayBar[]): string {
  if (!bars.length) return "no bars"
  const fmt = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ")
  return `${fmt(bars[0].t)} → ${fmt(bars[bars.length - 1].t)} UTC (${bars.length} bars)`
}
