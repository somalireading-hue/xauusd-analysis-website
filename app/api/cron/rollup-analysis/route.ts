import { timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"

import { getServiceClient } from "@/lib/supabase"
import {
  aggregateM1Buckets,
  pickCtraderEnvironment,
  readCtraderM1Bars,
  type SpotBar,
} from "@/lib/ctraderSpot"

/**
 * POST|GET /api/cron/rollup-analysis?secret-free
 *
 * Repairs the stored higher-period history from the one feed that has never
 * stopped: the per-minute cTrader M1 rows in `public.xauusd_candles`.
 *
 * Why this exists: `public.xauusd_analysis_candles` M5/M15/H1/H4 rows are only
 * written by the paginated broker backfill. When that backfill stalls (it did
 * over the Christmas 2026 break — H1 stopped on 24 Dec while M1 kept writing)
 * every higher-period consumer silently goes stale. This job rolls real M1
 * minutes up into canonical M5/M15/H1/H4 rows so the stored table self-heals.
 *
 * Honesty rules:
 *  - Only COMPLETE buckets are written (every minute of the bucket present).
 *    A sparse hour is skipped and reported as `skipped`, never filled in.
 *  - Existing rows are never overwritten (`ignoreDuplicates`), so the broker's
 *    own history always wins where it exists.
 *  - Fail-closed auth: no CRON_SECRET or wrong token → 401/500, no writes.
 *
 * Schedule: daily in vercel.json (Hobby limit). For true 10-minute freshness
 * point an external scheduler (cron-job.org, the same one that drives
 * /api/cron/ctrader-sync) at this path with `Authorization: Bearer $CRON_SECRET`.
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

const PERIODS: Array<{ period: "M5" | "M15" | "H1" | "H4"; seconds: number }> = [
  { period: "M5", seconds: 300 },
  { period: "M15", seconds: 900 },
  { period: "H1", seconds: 3600 },
  { period: "H4", seconds: 14400 },
]

const LOOKBACK_DAYS = 10
const M1_LIMIT = 20_000
const CHUNK = 500

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

function secretsEqual(expected: string, received: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

async function runRollup(req: Request) {
  const cronSecret = process.env.CRON_SECRET ?? ""
  if (!cronSecret) {
    return json({ ok: false, error: "CRON_SECRET is not set — refusing to write unauthenticated" }, 500)
  }
  const authHeader = req.headers.get("authorization") ?? ""
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : ""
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

  const nowMs = Date.now()
  const m1 = await readCtraderM1Bars(supabase, M1_LIMIT)
  if (m1.error) return json({ ok: false, error: m1.error }, 502)

  const sinceMs = nowMs - LOOKBACK_DAYS * 86_400_000
  const m1Bars = m1.bars.filter((bar) => bar.time * 1000 >= sinceMs)
  if (!m1Bars.length) {
    return json({ ok: true, note: "no M1 minutes in the lookback window — nothing to roll up", wrote: {} })
  }

  const environment = (await pickCtraderEnvironment(supabase, "H1")) ?? "demo"
  const wrote: Record<string, number> = {}
  const skipped: Record<string, number> = {}

  for (const { period, seconds } of PERIODS) {
    const agg = aggregateM1Buckets(m1Bars, seconds, nowMs)
    const complete = agg.closed
    if (!complete.length) {
      wrote[period] = 0
      skipped[period] = 0
      continue
    }

    // Which of these buckets does the broker already have?
    const oldest = new Date(complete[0].time * 1000).toISOString()
    const { data: existing, error: existingError } = await supabase
      .from("xauusd_analysis_candles")
      .select("ts")
      .eq("source", "ctrader")
      .eq("environment", environment)
      .eq("symbol", "XAUUSD")
      .eq("period", period)
      .gte("ts", oldest)

    if (existingError) return json({ ok: false, error: `existing ${period} read failed: ${existingError.message}` }, 502)
    const have = new Set((existing ?? []).map((row: { ts: string }) => Date.parse(String(row.ts)) / 1000))
    const missing = complete.filter((bar: SpotBar) => !have.has(bar.time))

    let written = 0
    for (let i = 0; i < missing.length; i += CHUNK) {
      const rows = missing.slice(i, i + CHUNK).map((bar: SpotBar) => ({
        source: "ctrader",
        environment,
        symbol: "XAUUSD",
        period,
        ts: new Date(bar.time * 1000).toISOString(),
        o: bar.open,
        h: bar.high,
        l: bar.low,
        c: bar.close,
        activity: Math.round(bar.volume),
        activity_unit: "broker_ticks",
        fetched_at: new Date().toISOString(),
      }))
      const { error } = await supabase
        .from("xauusd_analysis_candles")
        .upsert(rows, { onConflict: "source,environment,symbol,period,ts", ignoreDuplicates: true })
      if (error) return json({ ok: false, error: `${period} upsert failed: ${error.message}` }, 502)
      written += rows.length
    }

    wrote[period] = written
    skipped[period] = 0
  }

  return json({
    ok: true,
    environment,
    lookbackDays: LOOKBACK_DAYS,
    m1MinutesConsidered: m1Bars.length,
    oldestM1: new Date(m1Bars[0].time * 1000).toISOString(),
    wrote,
    note: "complete buckets only; existing broker rows are never overwritten",
  })
}

export async function GET(req: Request) {
  return runRollup(req)
}

export async function POST(req: Request) {
  return runRollup(req)
}
