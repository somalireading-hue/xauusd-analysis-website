/**
 * Swarm API — runs the full Module 2 parameter sweep server-side.
 *
 * Fetches all ctrader M5 bars from Supabase (server-side, no truncation),
 * runs the staged swarm engine, and returns compact JSON results.
 *
 * Honesty: in-sample optimization on a 6-month window. The 2-fold walk-forward
 * split is a robustness screen, not a fresh out-of-sample holdout. No promotion.
 */

import { NextResponse } from "next/server"
import { getAnonClient, getServiceClient } from "@/lib/supabase"
import { runSwarm } from "@/lib/swarmEngine"
import type { M2Bar } from "@/lib/module2"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"

interface SwarmRow {
  ts: Date | string
  o: number
  h: number
  l: number
  c: number
}

function toEpoch(ts: Date | string): number {
  if (ts instanceof Date) return Math.floor(ts.getTime() / 1000)
  return Math.floor(new Date(ts).getTime() / 1000)
}

export async function GET() {
  try {
    const supabase = getServiceClient() ?? getAnonClient()
    if (!supabase) {
      return NextResponse.json(
        { error: "Supabase client not configured (missing SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY)." },
        { status: 500 },
      )
    }

    // Fetch ALL ctrader M5 bars via pagination. The anon key is RLS-capped at
    // 1000 rows/request, so we page through with .range() until a short page.
    const PAGE = 1000
    const MAX_ROWS = 60000
    const all: SwarmRow[] = []
    let offset = 0
    let fetchError: string | null = null

    while (offset < MAX_ROWS) {
      const { data, error } = await supabase
        .from("xauusd_analysis_candles")
        .select("ts,o,h,l,c")
        .eq("period", "M5")
        .eq("source", "ctrader")
        .eq("environment", "demo")
        .gte("ts", "2026-06-21T00:00:00Z")
        .lt("ts", "2026-12-29T00:00:00Z")
        .order("ts", { ascending: true })
        .range(offset, offset + PAGE - 1)

      if (error) {
        fetchError = error.message
        break
      }
      if (!data || data.length === 0) break
      all.push(...(data as SwarmRow[]))
      if (data.length < PAGE) break
      offset += PAGE
    }

    if (fetchError) {
      return NextResponse.json(
        { error: `Supabase fetch failed: ${fetchError}` },
        { status: 500 },
      )
    }

    if (all.length === 0) {
      return NextResponse.json(
        { error: "No ctrader M5 bars returned from Supabase." },
        { status: 500 },
      )
    }

    const bars: M2Bar[] = all.map((r) => ({
      time: toEpoch(r.ts),
      open: r.o,
      high: r.h,
      low: r.l,
      close: r.c,
    }))

    const result = runSwarm(bars)

    // Persist results to Supabase so they can be retrieved even when the
    // deployment is behind SSO (via cron trigger or direct read).
    try {
      await supabase.from("swarm_runs").insert({
        bars: result.meta.bars,
        first_date: result.meta.firstDate,
        last_date: result.meta.lastDate,
        passing_all: result.meta.passingAll,
        robust: result.meta.robust,
        result_json: result as unknown as Record<string, unknown>,
      })
    } catch {
      // Persistence is best-effort; the HTTP response is the primary channel.
    }

    return NextResponse.json(result)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    return NextResponse.json({ error: `Swarm failed: ${msg}` }, { status: 500 })
  }
}
