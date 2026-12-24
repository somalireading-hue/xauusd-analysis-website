import { NextResponse } from "next/server"
import { getMarketExtras } from "@/lib/marketExtras"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

/** Browser refresh for the LBMA Gold Price benchmark and GLD ETF cards (spot/futures use /api/quotes). */
export async function GET() {
  const payload = await getMarketExtras()
  return NextResponse.json(payload, {
    status: 200,
    headers: { "Cache-Control": "no-store, max-age=0" },
  })
}
