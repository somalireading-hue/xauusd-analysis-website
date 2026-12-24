import { NextResponse } from "next/server"
import { getAnonClient } from "@/lib/supabase"
import { clampLimit, fetchLatestGoldVenueBars } from "@/lib/gold-intensity/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

/**
 * GET /api/gold-intensity/latest?limit=120
 *
 * Reads ONLY from Supabase `gold_venue_bars_5m` (never calls upstream market APIs).
 * CDN-cached for 60s with 120s stale-while-revalidate to stay well inside free-tier quotas.
 */
export async function GET(req: Request) {
  const url = new URL(req.url)
  const limit = clampLimit(url.searchParams.get("limit"), 120)
  const supabase = getAnonClient()

  const payload = await fetchLatestGoldVenueBars(supabase, limit)
  return NextResponse.json(payload, {
    status: payload.ok ? 200 : supabase ? 500 : 503,
    headers: {
      "Cache-Control": payload.ok
        ? "public, s-maxage=60, stale-while-revalidate=120"
        : "no-store",
    },
  })
}
