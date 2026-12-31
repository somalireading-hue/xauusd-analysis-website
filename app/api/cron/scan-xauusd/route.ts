import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { runSpotScans, scanSummary } from "@/lib/scan"

export const runtime = "nodejs"
// The scan + broker execution pass (up to 3 new orders, each with a 20s
// execution timeout, plus leg closes/amends) needs real headroom; the exec
// loop also enforces its own wall-clock budget so this is a ceiling, not a
// target.
export const maxDuration = 180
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
 *
 * Forward-testing exit mode: append `?exit_mode=scale_out` to run this scan
 * (and therefore the paper journal entries it creates) in scale-out mode
 * (50% @ +1R, 25% @ +2R, 25% runner @ +3R). Default — and the plain scheduled
 * URL — stays the legacy fixed +2R mode; existing open positions always keep
 * the mode they were activated with.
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
  const exitModeParam = new URL(req.url).searchParams.get("exit_mode")
  if (exitModeParam != null && exitModeParam !== "fixed" && exitModeParam !== "scale_out" && exitModeParam !== "auto") {
    return NextResponse.json(
      { ok: false, error: "exit_mode must be fixed, scale_out, or auto" },
      { status: 400 }
    )
  }
  const exitMode = exitModeParam === "scale_out" ? "scale_out" : exitModeParam === "auto" ? "auto" : "fixed"
  const supabase = getServiceClient()
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase service client not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      { status: 500 }
    )
  }

  const results = await runSpotScans(supabase, { exitMode })
  const summary = scanSummary(results)
  return NextResponse.json(
    { ok: summary.ok, timestamp: new Date().toISOString(), intervals: results, note: summary.note },
    { status: summary.ok ? 200 : 500, headers: { "Cache-Control": "no-store" } }
  )
}
