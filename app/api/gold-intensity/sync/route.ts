import { NextResponse } from "next/server"
import { authorizeStrategyAdmin } from "@/lib/admin-auth"
import { getServiceClient } from "@/lib/supabase"
import { ingestGoldVenueBars } from "@/lib/gold-intensity/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

/**
 * POST /api/gold-intensity/sync
 *
 * Authenticated same-origin proxy for the dashboard "Sync now" button so
 * `CRON_SECRET` is never exposed to client code. Reuses STRATEGY_ADMIN_KEY
 * via `authorizeStrategyAdmin`.
 */
export async function POST(req: Request) {
  const auth = authorizeStrategyAdmin(req)
  if ("response" in auth) return auth.response

  const supabase = getServiceClient()
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: "Supabase service client not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }

  const result = await ingestGoldVenueBars({ supabase })
  const status = result.ok ? 200 : result.error?.startsWith("All upstream") ? 502 : 500
  return NextResponse.json(result, {
    status,
    headers: { "Cache-Control": "no-store" },
  })
}
