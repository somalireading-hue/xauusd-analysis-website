/**
 * Shared spot XAUUSD source selection for every surface.
 *
 * Primary: stored cTrader history (xauusd_candles for M1,
 * xauusd_analysis_candles for M5/M15/H1/H4 with source=ctrader and the
 * demo environment). Backup (TwelveData, then Yahoo XAUUSD=X) is used ONLY for
 * the live price and newer candles while the market is open and cTrader is
 * stale. Backup rows are display-only: they are never written into cTrader
 * tables and never feed indicators, signals or backtests.
 *
 * Pure functions here; the Supabase reader is passed a client so tests can
 * drive it with fakes.
 */

import { classifyFreshness, isSpotMarketClosed } from "./intelligence/dataQuality"

export const CTRADER_LABEL = "cTrader Demo"
export const BACKUP_LABELS = {
  twelvedata: "Backup: TwelveData",
  yahoo: "Backup: Yahoo",
} as const

export type SpotMode =
  | "ctrader-live" // cTrader fresh, market open
  | "ctrader-closed" // market closed: stored cTrader candles + their time
  | "ctrader-stale" // market open, cTrader stale, no backup available
  | "backup" // market open, cTrader stale, backup provider in use
  | "unavailable" // no cTrader history and no backup

export type BackupProvider = keyof typeof BACKUP_LABELS

export interface SpotSourceInput {
  /** Unix ms of the newest stored cTrader bar (bar-open time), or null. */
  ctraderLastBarMs: number | null
  /** Completed cTrader candles available (for the freshness minimum). */
  ctraderCandleCount: number
  /** Unix ms of the last successful cTrader sync, if known. */
  ctraderLastSyncMs?: number | null
  nowMs: number
  /** Backup providers that answered successfully just now, in priority order. */
  backupAvailable?: BackupProvider[]
  /** Expected cTrader cadence in ms (default 60s for the M1 sync). */
  expectedIntervalMs?: number
}

export interface SpotSourceDecision {
  mode: SpotMode
  /** Short user-facing label. */
  label: string
  /** Provider whose live price is shown in backup mode, else null. */
  backupProvider: BackupProvider | null
  /** Age of the newest cTrader bar in ms, or null. */
  ctraderAgeMs: number | null
  /** Age of the newest bar of the source actually in use, in ms. */
  displayedAgeMs: number | null
  marketClosed: boolean
  reasons: string[]
}

/** Pick the source to display and whether it is primary or backup. */
export function decideSpotSource(input: SpotSourceInput): SpotSourceDecision {
  const marketClosed = isSpotMarketClosed(input.nowMs)
  const backup = input.backupAvailable ?? []
  const hasCtrader = input.ctraderLastBarMs != null && input.ctraderCandleCount > 0

  if (!hasCtrader) {
    if (!marketClosed && backup.length > 0) {
      const provider = backup[0]
      return {
        mode: "backup",
        label: BACKUP_LABELS[provider],
        backupProvider: provider,
        ctraderAgeMs: null,
        displayedAgeMs: null,
        marketClosed,
        reasons: ["No stored cTrader history; showing backup live price (estimate)."],
      }
    }
    return {
      mode: "unavailable",
      label: "No data",
      backupProvider: null,
      ctraderAgeMs: null,
      displayedAgeMs: null,
      marketClosed,
      reasons: ["No stored cTrader history and no backup source answered."],
    }
  }

  const ctraderAgeMs = input.nowMs - (input.ctraderLastBarMs as number)

  if (marketClosed) {
    return {
      mode: "ctrader-closed",
      label: "Market closed",
      backupProvider: null,
      ctraderAgeMs,
      displayedAgeMs: ctraderAgeMs,
      marketClosed: true,
      reasons: ["Market closed: showing stored cTrader candles up to their time."],
    }
  }

  const fresh = classifyFreshness({
    lastBarMs: input.ctraderLastBarMs,
    lastSyncMs: input.ctraderLastSyncMs ?? null,
    nowMs: input.nowMs,
    candleCount: input.ctraderCandleCount,
    minCandles: 1,
    expectedIntervalMs: input.expectedIntervalMs,
  })

  if (fresh.state === "healthy" || fresh.state === "delayed") {
    return {
      mode: "ctrader-live",
      label: CTRADER_LABEL,
      backupProvider: null,
      ctraderAgeMs,
      displayedAgeMs: ctraderAgeMs,
      marketClosed: false,
      reasons: [`cTrader latest bar is ${Math.round(ctraderAgeMs / 1000)}s old.`],
    }
  }

  // cTrader stale while the market is open: fall back to backup if available.
  if (backup.length > 0) {
    const provider = backup[0]
    return {
      mode: "backup",
      label: BACKUP_LABELS[provider],
      backupProvider: provider,
      ctraderAgeMs,
      displayedAgeMs: null,
      marketClosed: false,
      reasons: [
        `cTrader is stale (${Math.round(ctraderAgeMs / 1000)}s old); showing backup estimate.`,
      ],
    }
  }
  return {
    mode: "ctrader-stale",
    label: "Stale",
    backupProvider: null,
    ctraderAgeMs,
    displayedAgeMs: ctraderAgeMs,
    marketClosed: false,
    reasons: [
      `cTrader is stale (${Math.round(ctraderAgeMs / 1000)}s old) and no backup answered.`,
    ],
  }
}

export interface SignalGateInput {
  mode: SpotMode
  /** True when the signal's trigger bar is completed (not forming). */
  triggerBarClosed: boolean
  /** Source of the bars the setup was computed from. */
  barSource: "ctrader" | "backup"
}

/**
 * Signals may only be confirmed from closed, primary cTrader bars while
 * cTrader is live. Anything else is WAIT (the last cTrader setup may be
 * shown as "Old" by the caller).
 */
export function signalGate(input: SignalGateInput): { allowed: boolean; reason: string } {
  if (input.barSource !== "ctrader") return { allowed: false, reason: "Backup data never confirms a signal." }
  if (!input.triggerBarClosed) return { allowed: false, reason: "Trigger bar is still forming." }
  if (input.mode !== "ctrader-live") return { allowed: false, reason: "cTrader is not live; signal is WAIT." }
  return { allowed: true, reason: "Closed cTrader bar with live cTrader feed." }
}

// ---------------------------------------------------------------------------
// Paged reader: no 1,000-row cutoff.
// ---------------------------------------------------------------------------

export type SpotPeriod = "M1" | "M5" | "M15" | "H1" | "H4"

export interface SpotBar {
  ts: string
  o: number
  h: number
  l: number
  c: number
  volume: number | null
}

export const SPOT_PAGE_SIZE = 1000

export function spotTableFor(period: SpotPeriod): { table: string; scoped: boolean } {
  return period === "M1"
    ? { table: "xauusd_candles", scoped: false }
    : { table: "xauusd_analysis_candles", scoped: true }
}

/**
 * Read every stored cTrader bar for a period, oldest-first, paging in chunks
 * of SPOT_PAGE_SIZE so no history is silently cut off. `environment` is
 * always "demo" for the cTrader primary source.
 */
export async function readSpotBars(
  supabase: any,
  period: SpotPeriod,
  options: { sinceIso?: string; maxRows?: number; environment?: "demo" | "live" } = {},
): Promise<{ bars: SpotBar[]; error: string | null }> {
  const { table, scoped } = spotTableFor(period)
  const environment = options.environment ?? "demo"
  const maxRows = options.maxRows ?? Number.POSITIVE_INFINITY
  const bars: SpotBar[] = []
  let from = 0

  while (bars.length < maxRows) {
    let request = supabase.from(table).select("ts,o,h,l,c,volume")
    if (scoped) {
      request = request.eq("source", "ctrader").eq("environment", environment).eq("period", period)
    }
    if (options.sinceIso) request = request.gte("ts", options.sinceIso)
    const { data, error } = await request
      .order("ts", { ascending: true })
      .range(from, from + SPOT_PAGE_SIZE - 1)
    if (error) return { bars, error: String(error.message ?? error) }
    if (!Array.isArray(data)) return { bars, error: `${table} returned a non-array result` }
    bars.push(...(data as SpotBar[]))
    if (data.length < SPOT_PAGE_SIZE) break
    from += SPOT_PAGE_SIZE
  }

  return { bars: bars.slice(0, maxRows), error: null }
}
