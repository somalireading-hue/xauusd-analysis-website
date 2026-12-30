import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { runSpotScans, scanSummary } from "@/lib/scan"

export const runtime = "nodejs"
export const maxDuration = 60
export const dynamic = "force-dynamic"

/**
 * Vercel Schedule → XAU/USD spot SMC scanner (spot only: scheduled runs
 * create no GC=F trades or signals; GC=F price data is updated by the
 * separate quote/feed crons, never by this scan).
 *
 * Auth: the Schedule sends `Authorization: Bearer $CRON_SECRET` when that
 * environment variable is configured. Fail-closed — a missing secret or
 * service URL is reported, never silently swallowed. The static Schedule uses
 * GET explicitly; the candle-aware database claim skips unchanged intervals.
 */
export async function GET(req: Request) {
  const CRON_SECRET = process.env.CRON_SECRET
  if (!CRON_SECRET) {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET is not set — refusing to run the scanner unauthenticated" },
      { status: 500 }
    )
  }
  const auth = req.headers.get("authorization")
  if (auth !== `Bearer ${CRON_SECRET}`) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 })
  }
  const supabase = getServiceClient()
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase service client not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      { status: 500 }
    )
  }

  const results = await runSpotScans(supabase)
  const summary = scanSummary(results)
  return NextResponse.json(
    { ok: summary.ok, timestamp: new Date().toISOString(), intervals: results, note: summary.note },
    { status: summary.ok ? 200 : 500, headers: { "Cache-Control": "no-store" } }
  )
}
