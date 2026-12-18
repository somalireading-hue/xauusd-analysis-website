import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { runScan, scanSummary } from "@/lib/scan"

export const runtime = "nodejs"
export const maxDuration = 60

/**
 * Dashboard "Run scan" trigger — same work as the Vercel cron route, called
 * from the dashboard button.
 *
 * Not authenticated by design (the button uses the same fail-soft machinery;
 * the 30-minute cache guard makes over-triggering a cheap no-op and the scan
 * only reads from the public service + writes market data to the cache).
 * The full scanner's only secret-bearing route remains the cron.
 */
export async function POST() {
  const supabase = getServiceClient()
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase service client not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      { status: 500 }
    )
  }

  const results = await runScan(supabase)
  const summary = scanSummary(results)
  return NextResponse.json(
    { ok: summary.ok, timestamp: new Date().toISOString(), intervals: results, note: summary.note },
    { status: summary.ok ? 200 : 500 }
  )
}
