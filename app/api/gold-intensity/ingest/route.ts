import { timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { ingestGoldVenueBars } from "@/lib/gold-intensity/store"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

function secretsEqual(expected: string, received: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * POST /api/gold-intensity/ingest
 *
 * Triggered every 5 minutes by an external free scheduler (or once/day on Vercel Hobby)
 * with `Authorization: Bearer ${process.env.CRON_SECRET}`.
 *
 * Fetches latest fully closed 5m bars across venues (4000ms timeout per provider),
 * computes V_m, I_m, R_m, basisUsd, LBMA flags, and AMD regime, upserts into
 * `gold_venue_bars_5m`, and runs `prune_gold_venue_bars_5m()` when UTC hour === 0 && minute < 10.
 */
export async function POST(req: Request) {
  const cronSecret = process.env.CRON_SECRET ?? ""
  if (!cronSecret) {
    return NextResponse.json(
      { ok: false, error: "CRON_SECRET is not set — refusing to ingest unauthenticated" },
      { status: 500, headers: { "Cache-Control": "no-store" } },
    )
  }

  const authHeader = req.headers.get("authorization") ?? ""
  const prefix = "Bearer "
  const token = authHeader.startsWith(prefix) ? authHeader.slice(prefix.length) : ""
  if (!token || !secretsEqual(cronSecret, token)) {
    return NextResponse.json(
      { ok: false, error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    )
  }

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
