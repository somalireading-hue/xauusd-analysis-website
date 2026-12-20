import { NextResponse } from "next/server"
import { authorizeStrategyAdmin } from "@/lib/admin-auth"
import { getServiceClient } from "@/lib/supabase"
import { runAllScans, scanSummary } from "@/lib/scan"

export const runtime = "nodejs"
export const maxDuration = 60
export const dynamic = "force-dynamic"

/** Dashboard manual scan. Cron uses its separate CRON_SECRET authorization. */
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

  const results = await runAllScans(supabase, { force, adminKey: auth.key })
  const summary = scanSummary(results)
  return NextResponse.json(
    { ok: summary.ok, timestamp: new Date().toISOString(), intervals: results, note: summary.note },
    { status: summary.ok ? 200 : 500, headers: { "Cache-Control": "no-store" } },
  )
}
