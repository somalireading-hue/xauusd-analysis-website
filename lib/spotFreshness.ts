/**
 * Spot-candle freshness guard for XAU/USD (cTrader database history).
 *
 * Stored higher-period bars (H1/H4/M15/M5 in `xauusd_analysis_candles`) are
 * written by the broker backfill in the `xauusd-sync` Edge Function. When
 * that backfill stalls, the stored history silently freezes while the
 * per-minute M1 sync keeps writing — scans then analyze a stale series and
 * report "ok". This module closes that hole:
 *
 *  - `ensureSpotCandlesFresh` compares the newest stored H1 bar against the
 *    newest M1 minute. The M1 feed is the evidence of whether the market is
 *    actually trading: if M1 is fresh (bars within 30 minutes) the market is
 *    open *now*, regardless of holidays/weekends, so no calendar guesswork
 *    can false-trigger. If H1 lags live M1 by more than 2 hours, missing
 *    candles are caught up from the broker (closed bars only — the Edge
 *    backfill never writes a forming bar) and the lag is re-checked.
 *  - If H1 is still stale after catch-up, the verdict is `stale` and the
 *    spot scan must fail without creating signals (see lib/scan.ts).
 *  - `laggingPeriodsToCatchUp` is the proactive counterpart used by the
 *    per-minute M1 sync cron route: closed bars are ingested as soon as they
 *    close (lagging by more than one full period while M1 proves the market
 *    is open), instead of waiting for a scan to trip the 2h stale gate or
 *    for the separate 30-minute backfill schedule to fire. Market-closed
 *    weekends never trigger it (M1 evidence gates every period).
 *  - Independently, if the M1 feed itself has been silent through more than
 *    26 hours of *session-open* time (weekends and the daily 22:00–23:00 UTC
 *    break excluded), a `spot_gap_warning` row is recorded in
 *    `ctrader_meta` and the backfill cron route answers 502 so the failure
 *    is visible in cron-job.org. Christmas/New Year closures stay under the
 *    threshold (≤ ~25.3 session-open hours), so they do not false-warn.
 *
 * Session calendar (UTC, from broker data): continuous trading Sun 23:00 →
 * Fri 22:00 with a daily break 22:00–23:00. Individual holidays are handled
 * by the M1-evidence rule above, not by a holiday list.
 */

export const M1_FRESH_SECONDS = 1800
export const STALE_LAG_SECONDS = 7200
export const GAP_WARN_MISSED_OPEN_MINUTES = 26 * 60

const EDGE_TIMEOUT_MS = 25_000

export const CANDLE_PERIODS = [
  { period: "H1", overlapSeconds: 2 * 3600 },
  { period: "H4", overlapSeconds: 8 * 3600 },
  { period: "M15", overlapSeconds: 2 * 3600 },
  { period: "M5", overlapSeconds: 2 * 3600 },
] as const

export type CandlePeriod = (typeof CANDLE_PERIODS)[number]["period"]

export interface NewestBarTimes {
  H1: number | null
  H4: number | null
  M15: number | null
  M5: number | null
  M1: number | null
}

export interface SpotFreshnessVerdict {
  state: "fresh" | "stale" | "market-closed"
  /** True when the M1 feed proves the market is trading right now. */
  marketOpen: boolean
  /** Seconds between newest M1 minute and newest stored H1 bar (null if either is missing). */
  lagSeconds: number | null
  /** Session-open minutes with no M1 bar since the newest stored minute. */
  missedOpenMinutes: number | null
  /** True when the M1 feed has been silent through >26h of session-open time. */
  feedSilenceWarning: boolean
  reason: string
}

const PERIOD_SECONDS: Record<CandlePeriod, number> = { H1: 3600, H4: 14400, M15: 900, M5: 300 }
/** Grace beyond one full period before a stored series counts as lagging. */
const LAG_GRACE_SECONDS = 900

/**
 * Periods whose newest stored closed bar is more than one full period
 * behind the bar that should have closed by now — i.e. a closed bar exists
 * at the broker that is not yet in the database. Pure; used by the
 * per-minute sync cron's proactive guard. The newest M1 minute must prove
 * the market is trading (within `M1_FRESH_SECONDS`), so weekends, holidays
 * and the daily break never trigger broker fetches.
 */
export function laggingPeriodsToCatchUp(newest: NewestBarTimes, nowSec: number): CandlePeriod[] {
  if (newest.M1 == null || nowSec - newest.M1 > M1_FRESH_SECONDS) return []
  const lagging: CandlePeriod[] = []
  for (const { period } of CANDLE_PERIODS) {
    const periodSec = PERIOD_SECONDS[period]
    const expectedNewest = Math.floor(nowSec / periodSec) * periodSec
    const stored = newest[period]
    if (stored == null || expectedNewest - stored > periodSec + LAG_GRACE_SECONDS) {
      lagging.push(period)
    }
  }
  return lagging
}

export interface BackfillPeriodSummary {
  period: CandlePeriod
  from: string
  to: string
  ok: boolean
  rows?: number
  written?: number
  firstTs?: string | null
  lastTs?: string | null
  truncated?: boolean
  nextTo?: string | null
  error?: string
}

export interface SpotCatchUpResult {
  verdict: SpotFreshnessVerdict
  summaries: BackfillPeriodSummary[]
  warningRecorded: boolean
  newest: NewestBarTimes
}

/** Whether the given minute-start second falls inside a trading session (UTC). */
export function isSessionOpenMinute(sec: number): boolean {
  const d = new Date(sec * 1000)
  const day = d.getUTCDay() // 0 Sun … 6 Sat
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes()
  if (mins >= 22 * 60 && mins < 23 * 60) return false // daily break 22:00–23:00 UTC
  if (day === 6) return false // Saturday
  if (day === 5 && mins >= 22 * 60) return false // Friday close from 22:00 into the weekend
  if (day === 0 && mins < 23 * 60) return false // Sunday before the 23:00 reopen
  return true
}

/**
 * Count session-open minutes strictly after `newestSec` up to `nowSec`.
 * The lookback is capped at 8 days; beyond that the count is a lower bound
 * (already far above any warning threshold).
 */
export function missedOpenMinutes(newestSec: number, nowSec: number): number {
  if (!Number.isFinite(newestSec) || !Number.isFinite(nowSec) || nowSec <= newestSec) return 0
  const start = Math.max(newestSec, nowSec - 8 * 86400)
  let missed = 0
  for (let t = start + 60; t <= nowSec; t += 60) {
    if (isSessionOpenMinute(t)) missed += 1
  }
  return missed
}

export function assessSpotFreshness(input: {
  nowSec: number
  newestH1Sec: number | null
  newestM1Sec: number | null
}): SpotFreshnessVerdict {
  const { nowSec, newestH1Sec, newestM1Sec } = input
  const lagSeconds =
    newestH1Sec != null && newestM1Sec != null ? newestM1Sec - newestH1Sec : null
  const marketOpen = newestM1Sec != null && nowSec - newestM1Sec <= M1_FRESH_SECONDS
  const missed = newestM1Sec != null ? missedOpenMinutes(newestM1Sec, nowSec) : null
  const feedSilenceWarning = missed != null && missed > GAP_WARN_MISSED_OPEN_MINUTES

  let state: SpotFreshnessVerdict["state"]
  let reason: string
  if (marketOpen && (lagSeconds == null || lagSeconds > STALE_LAG_SECONDS)) {
    state = "stale"
    reason =
      lagSeconds == null
        ? "no stored H1 bars while the M1 feed is live"
        : `stored H1 lags the live M1 feed by ${(lagSeconds / 3600).toFixed(1)}h`
  } else if (marketOpen) {
    state = "fresh"
    reason = "stored H1 within 2h of the live M1 feed"
  } else {
    state = "market-closed"
    reason =
      "M1 feed is not fresh (market closure, holiday, or sync outage); freshness not enforced"
  }

  return { state, marketOpen, lagSeconds, missedOpenMinutes: missed, feedSilenceWarning, reason }
}

async function newestTsSeconds(supabase: any, build: () => any): Promise<number | null> {
  try {
    const { data, error } = await build()
    if (error || !Array.isArray(data) || !data.length) return null
    // limit(1) returns exactly the newest row in production; taking the max
    // over the returned rows is equivalent there and robust for fakes that
    // return a full fixture set unsliced.
    let newest: number | null = null
    for (const row of data) {
      const sec = Math.floor(Date.parse(String(row?.ts ?? "")) / 1000)
      if (Number.isFinite(sec) && sec > 0 && (newest == null || sec > newest)) newest = sec
    }
    return newest
  } catch {
    return null
  }
}

export async function fetchNewestBarTimes(supabase: any): Promise<NewestBarTimes> {
  const analysis = (period: CandlePeriod) =>
    supabase
      .from("xauusd_analysis_candles")
      .select("ts")
      .eq("source", "ctrader")
      .eq("symbol", "XAUUSD")
      .eq("period", period)
      .order("ts", { ascending: false })
      .limit(1)
  const [h1, h4, m15, m5, m1] = await Promise.all([
    newestTsSeconds(supabase, () => analysis("H1")),
    newestTsSeconds(supabase, () => analysis("H4")),
    newestTsSeconds(supabase, () => analysis("M15")),
    newestTsSeconds(supabase, () => analysis("M5")),
    newestTsSeconds(supabase, () =>
      supabase.from("xauusd_candles").select("ts").order("ts", { ascending: false }).limit(1),
    ),
  ])
  return { H1: h1, H4: h4, M15: m15, M5: m5, M1: m1 }
}

/**
 * Catch up the requested periods from the broker via the `xauusd-sync`
 * Edge Function backfill. Windows start slightly before the newest stored
 * bar (overlap) so the boundary is re-checked; the upsert uses
 * `ignoreDuplicates` on the (source, environment, symbol, period, ts)
 * unique key, so re-runs add no duplicates and never overwrite good rows.
 * The Edge backfill only ever writes fully closed bars. Periods run in
 * parallel; each summary reports the broker's own first/last written bar.
 */
export async function catchUpPeriods(
  supabase: any,
  periods: readonly CandlePeriod[],
): Promise<BackfillPeriodSummary[]> {
  const base = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  const toSec = Math.floor(Date.now() / 1000)
  const toISO = new Date(toSec * 1000).toISOString()
  const newest = await fetchNewestBarTimes(supabase)

  return Promise.all(
    periods.map(async (period): Promise<BackfillPeriodSummary> => {
      const overlap =
        CANDLE_PERIODS.find((p) => p.period === period)?.overlapSeconds ?? 2 * 3600
      const newestSec = newest[period]
      const fromSec = newestSec != null ? newestSec - overlap : toSec - 30 * 86400
      const fromISO = new Date(fromSec * 1000).toISOString()
      const summary: BackfillPeriodSummary = { period, from: fromISO, to: toISO, ok: false }
      if (!base || !key) {
        summary.error =
          "Supabase service configuration missing (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)"
        return summary
      }
      try {
        const resp = await fetch(
          `${base.replace(/\/$/, "")}/functions/v1/xauusd-sync?action=backfill&period=${period}` +
            `&from=${encodeURIComponent(fromISO)}&to=${encodeURIComponent(toISO)}`,
          {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: "{}",
            cache: "no-store",
            signal: AbortSignal.timeout(EDGE_TIMEOUT_MS),
          },
        )
        const payload = (await resp.json().catch(() => null)) as any
        if (!resp.ok || !payload?.ok) {
          summary.error =
            typeof payload?.error === "string" ? payload.error : `backfill HTTP ${resp.status}`
          return summary
        }
        summary.ok = true
        summary.rows = payload.rows
        summary.written = payload.written
        summary.firstTs = payload.firstTs ?? null
        summary.lastTs = payload.lastTs ?? null
        summary.truncated = payload.truncated === true
        summary.nextTo = payload.nextTo ?? null
        return summary
      } catch (cause) {
        summary.error = cause instanceof Error ? cause.message : String(cause)
        return summary
      }
    }),
  )
}

/**
 * Record a feed-silence warning in `ctrader_meta` (`spot_gap_warning`) when
 * the verdict demands it. This is the persistent, queryable alert channel;
 * the backfill cron route also answers 502 while a warning is active so the
 * failure is visible in cron-job.org.
 */
export async function recordGapWarningIfNeeded(
  supabase: any,
  verdict: SpotFreshnessVerdict,
  newestH1Sec: number | null,
  newestM1Sec: number | null,
): Promise<boolean> {
  if (!verdict.feedSilenceWarning) return false
  try {
    const { error } = await supabase.from("ctrader_meta").upsert(
      {
        key: "spot_gap_warning",
        value: {
          at: new Date().toISOString(),
          reason: verdict.reason,
          missedOpenMinutes: verdict.missedOpenMinutes,
          newestM1: newestM1Sec != null ? new Date(newestM1Sec * 1000).toISOString() : null,
          newestH1: newestH1Sec != null ? new Date(newestH1Sec * 1000).toISOString() : null,
        },
        updated_at: new Date().toISOString(),
      },
      { onConflict: "key" },
    )
    return !error
  } catch {
    return false
  }
}

/**
 * Catch-up orchestration used before spot scans and by the backfill cron
 * route: assess freshness, backfill from the broker when the stored H1
 * history lags a demonstrably open market, then re-assess. Never throws
 * for expected failure modes (broker/network errors are reported in the
 * per-period summaries and reflected in the final verdict).
 */
export async function ensureSpotCandlesFresh(supabase: any): Promise<SpotCatchUpResult> {
  const nowSec = () => Math.floor(Date.now() / 1000)
  const newest0 = await fetchNewestBarTimes(supabase)
  let verdict = assessSpotFreshness({
    nowSec: nowSec(),
    newestH1Sec: newest0.H1,
    newestM1Sec: newest0.M1,
  })
  let summaries: BackfillPeriodSummary[] = []
  let newest = newest0
  if (verdict.state === "stale") {
    summaries = await catchUpPeriods(
      supabase,
      CANDLE_PERIODS.map((p) => p.period),
    )
    newest = await fetchNewestBarTimes(supabase)
    verdict = assessSpotFreshness({
      nowSec: nowSec(),
      newestH1Sec: newest.H1,
      newestM1Sec: newest.M1,
    })
  }
  const warningRecorded = await recordGapWarningIfNeeded(supabase, verdict, newest.H1, newest.M1)
  return { verdict, summaries, warningRecorded, newest }
}
