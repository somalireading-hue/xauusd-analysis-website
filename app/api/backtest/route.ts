import { NextResponse } from "next/server"
import { authorizeStrategyAdmin } from "@/lib/admin-auth"
import { runStrategyBacktest } from "@/lib/backtest"
import { getServiceClient } from "@/lib/supabase"

export const runtime = "nodejs"
export const maxDuration = 300
export const dynamic = "force-dynamic"

/** Authorized, same-origin strategy-lab backtest. Writes only virtual results. */
export async function POST(req: Request) {
  const auth = authorizeStrategyAdmin(req)
  if ("response" in auth) return auth.response

  const body = await req.json().catch(() => null)
  const interval = body?.interval === "4h" ? "4h" : body?.interval === "1h" ? "1h" : null
  if (!interval) return NextResponse.json({ ok: false, error: "interval must be 1h or 4h" }, { status: 400 })

  const supabase = getServiceClient()
  if (!supabase) {
    return NextResponse.json({ ok: false, error: "Supabase service client is not configured" }, { status: 500 })
  }
  const result = await runStrategyBacktest(supabase, interval, auth.key)
  return NextResponse.json(result, { status: result.status, headers: { "Cache-Control": "no-store" } })
}
