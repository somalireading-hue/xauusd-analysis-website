import { NextResponse } from "next/server"
import { authorizeStrategyAdmin } from "@/lib/admin-auth"
import { getServiceClient } from "@/lib/supabase"
import { runSpotScans, scanSummary } from "@/lib/scan"

export const runtime = "nodejs"
// The scan + broker execution pass (up to 3 new orders, each with a 20s
// execution timeout, plus leg closes/amends) needs real headroom; the exec
// loop also enforces its own wall-clock budget so this is a ceiling, not a
// target.
export const maxDuration = 180
export const dynamic = "force-dynamic"

/** Dashboard manual scan — XAU/USD spot only (GC=F is never scanned from the
 *  button). Cron uses its separate CRON_SECRET authorization. */
export async function POST(req: Request) {
  const auth = authorizeStrategyAdmin(req)
  if ("response" in auth) return auth.response

  const body = await req.json().catch(() => null)
  const force = body?.force === true
  const supabase = getServiceClient()
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase service client not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      { status: 500 },
    )
  }

  const results = await runSpotScans(supabase, { force, adminKey: auth.key })
  const summary = scanSummary(results)
  return NextResponse.json(
    { ok: summary.ok, timestamp: new Date().toISOString(), intervals: results, note: summary.note },
    { status: summary.ok ? 200 : 500, headers: { "Cache-Control": "no-store" } },
  )
}
