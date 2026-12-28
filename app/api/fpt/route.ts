import { NextResponse } from "next/server"

import { getSpotHistoryRange } from "@/lib/module2Server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 180

/** Accepts epoch seconds or an ISO timestamp; returns epoch seconds or null. */
function parseTimeParam(v: string | null): number | null {
  if (!v) return null
  const n = Number(v)
  if (Number.isFinite(n) && n > 0) return Math.floor(n)
  const ms = Date.parse(v)
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null
}

/**
 * FPT long-history spot bars over an explicit range.
 * Defaults to the most recent ~12 months (capped by maxBars); the response
 * always states the ACTUAL retrieved coverage — partial retrieval is flagged,
 * never presented as complete history. Read-only; Module 2's route and
 * latest-5,000 behaviour are untouched.
 */
export async function GET(request: Request) {
  const url = new URL(request.url)
  const nowSec = Math.floor(Date.now() / 1000)
  const toSec = parseTimeParam(url.searchParams.get("to")) ?? nowSec
  const fromSec = parseTimeParam(url.searchParams.get("from")) ?? toSec - 366 * 86400
  const maxBarsRaw = Number(url.searchParams.get("maxBars"))
  const maxBars = Number.isFinite(maxBarsRaw) && maxBarsRaw > 0 ? Math.floor(maxBarsRaw) : 100000

  if (!(fromSec < toSec)) {
    return NextResponse.json(
      { ok: false, symbol: "XAU/USD", interval: "5m", source: "spot", provider: null, bars: [], count: 0, fetchedAt: null, coverage: null, error: "Query parameter 'from' must be before 'to'" },
      { headers: { "Cache-Control": "no-store" } },
    )
  }

  try {
    const result = await getSpotHistoryRange({ fromSec, toSec, maxBars })
    return NextResponse.json(
      {
        ok: result.ok,
        symbol: "XAU/USD",
        interval: "5m",
        source: "spot",
        provider: result.provider,
        bars: result.bars,
        count: result.bars.length,
        fetchedAt: result.fetchedAt,
        coverage: result.coverage,
        error: result.error,
      },
      { headers: { "Cache-Control": "no-store" } },
    )
  } catch {
    return NextResponse.json(
      { ok: false, symbol: "XAU/USD", interval: "5m", source: "spot", provider: null, bars: [], count: 0, fetchedAt: null, coverage: null, error: "Spot history range fetch failed" },
      { headers: { "Cache-Control": "no-store" } },
    )
  }
}
