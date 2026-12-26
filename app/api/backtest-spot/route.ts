import { NextResponse } from "next/server"
import { runSpotBacktest, type SpotBacktestInterval } from "@/lib/spotBacktest"
import { getAnonClient } from "@/lib/supabase"

export const runtime = "nodejs"
export const maxDuration = 300
export const dynamic = "force-dynamic"

/**
 * POST /api/backtest-spot { interval?: "1h" | "4h" }
 *
 * Compute-only cTrader spot backtest for the Strategy Lab "Spot backtest"
 * tab. Deliberately separate from POST /api/backtest (admin-authorized
 * GC=F futures, persisted via claim_strategy_backtest/save_strategy_backtest)
 * and from the ongoing paper journal (driven only by save_strategy_scan):
 * this route reads cTrader database history and writes NOTHING, so it needs
 * no admin key and cannot delete or alter paper positions or futures
 * results. A short in-memory cooldown discourages stampedes (best-effort
 * per instance); the site sits behind Vercel deployment protection.
 */

const COOLDOWN_MS = 30_000
let lastRunAt = 0

function json(body: unknown, status: number): Response {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null)
  const rawInterval = (body as { interval?: unknown } | null)?.interval
  if (rawInterval != null && rawInterval !== "1h" && rawInterval !== "4h") {
    return json({ ok: false, error: "interval must be 1h or 4h" }, 400)
  }
  const interval: SpotBacktestInterval = rawInterval === "4h" ? "4h" : "1h"

  const now = Date.now()
  if (now - lastRunAt < COOLDOWN_MS) {
    const retryAfter = Math.ceil((COOLDOWN_MS - (now - lastRunAt)) / 1000)
    return json(
      { ok: false, error: `Spot backtest already running or just finished; retry in ${retryAfter}s` },
      429,
    )
  }
  lastRunAt = now

  const client = getAnonClient()
  if (!client) {
    return json({ ok: false, error: "Supabase client is not configured; cannot read cTrader spot history" }, 503)
  }

  const { status, body: result } = await runSpotBacktest(client, interval)
  return json(result, status)
}
