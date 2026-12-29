import { NextResponse } from "next/server"

import { getAnonClient } from "@/lib/supabase"
import { EMPTY_SERIES, loadStrategyH1Series } from "@/lib/strategyH1"

/**
 * GET /api/strategy-blueprint/series
 *
 * Polled by StrategyBlueprintChart every 20s (and immediately when an H1 bar
 * closes). Returns the stored H1 history merged with H1 bars rolled up from
 * real M1 minutes, the still-forming hour, and the data-health report.
 * `Cache-Control: no-store` because a cached candle feed is a fake candle feed.
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

export async function GET() {
  const client = getAnonClient()
  if (!client) {
    return NextResponse.json(
      {
        ...EMPTY_SERIES,
        builtAtMs: Date.now(),
        health: {
          ...EMPTY_SERIES.health,
          sourceError: "Supabase is not configured (set NEXT_PUBLIC_SUPABASE_URL + NEXT_PUBLIC_SUPABASE_ANON_KEY)",
        },
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    )
  }

  const series = await loadStrategyH1Series(client, Date.now())
  return NextResponse.json(series, { status: 200, headers: { "Cache-Control": "no-store" } })
}
