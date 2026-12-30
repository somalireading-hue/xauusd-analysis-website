import { timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"

import { getServiceClient } from "@/lib/supabase"
import {
  CANDLE_PERIODS,
  assessSpotFreshness,
  catchUpPeriods,
  fetchNewestBarTimes,
  recordGapWarningIfNeeded,
  type CandlePeriod,
} from "@/lib/spotFreshness"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

/**
 * POST|GET /api/cron/ctrader-backfill[?period=H1|H4|M15|M5]
 *
 * Broker catch-up for the stored spot history (`xauusd_analysis_candles`).
 * Each run backfills from just before the newest stored bar to now via the
 * `xauusd-sync` Edge Function, which only ever writes fully closed bars and
 * upserts with ignoreDuplicates — safe to run twice, never overwrites good
 * rows, and creates no signals or paper trades (candles only).
 *
 * Schedule on cron-job.org every 30 minutes with
 * `Authorization: Bearer ${CRON_SECRET}` (same pattern as ctrader-sync).
 * The route answers 502 — so the job shows red in cron-job.org — when any
 * period fails or truncates, when the stored H1 history is still stale
 * while the M1 feed proves the market is open, or when a feed-silence gap
 * warning (>26h of missed session-open time) is recorded in `ctrader_meta`
 * under `spot_gap_warning`. Spot scans independently catch up before
 * analyzing (lib/scan.ts), so this job is the always-fresh safety net.
 */

function secretsEqual(expected: string, received: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

function json(body: unknown, status: number): Response {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

async function runBackfill(req: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET ?? ""
  if (!cronSecret) {
    return json(
      { ok: false, error: "CRON_SECRET is not set — refusing to backfill unauthenticated" },
      500,
    )
  }

  const authHeader = req.headers.get("authorization") ?? ""
  const prefix = "Bearer "
  const token = authHeader.startsWith(prefix) ? authHeader.slice(prefix.length) : ""
  if (!token || !secretsEqual(cronSecret, token)) {
    return json({ ok: false, error: "unauthorized" }, 401)
  }

  const supabase = getServiceClient()
  if (!supabase) {
    return json(
      { ok: false, error: "Supabase service client not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      500,
    )
  }

  const url = new URL(req.url)
  const periodParam = url.searchParams.get("period")
  const allPeriods = CANDLE_PERIODS.map((p) => p.period) as CandlePeriod[]
  let periods: readonly CandlePeriod[] = allPeriods
  if (periodParam) {
    if (!allPeriods.includes(periodParam as CandlePeriod)) {
      return json(
        { ok: false, error: `unsupported period "${periodParam}"; expected one of ${allPeriods.join(", ")}` },
        400,
      )
    }
    periods = [periodParam as CandlePeriod]
  }

  const summaries = await catchUpPeriods(supabase, periods)
  const newest = await fetchNewestBarTimes(supabase)
  const verdict = assessSpotFreshness({
    nowSec: Math.floor(Date.now() / 1000),
    newestH1Sec: newest.H1,
    newestM1Sec: newest.M1,
  })
  const warningRecorded = await recordGapWarningIfNeeded(supabase, verdict, newest.H1, newest.M1)

  const failed =
    summaries.some((s) => !s.ok || s.truncated) || verdict.state === "stale"
  const ok = !failed && !warningRecorded
  return json(
    {
      ok,
      periods: summaries,
      freshness: verdict,
      warningRecorded,
      newest: {
        H1: newest.H1 != null ? new Date(newest.H1 * 1000).toISOString() : null,
        H4: newest.H4 != null ? new Date(newest.H4 * 1000).toISOString() : null,
        M15: newest.M15 != null ? new Date(newest.M15 * 1000).toISOString() : null,
        M5: newest.M5 != null ? new Date(newest.M5 * 1000).toISOString() : null,
        M1: newest.M1 != null ? new Date(newest.M1 * 1000).toISOString() : null,
      },
    },
    ok ? 200 : 502,
  )
}

export async function POST(req: Request) {
  return runBackfill(req)
}

/** GET supported for quick curl checks; cron-job.org jobs should use POST. */
export async function GET(req: Request) {
  return runBackfill(req)
}
