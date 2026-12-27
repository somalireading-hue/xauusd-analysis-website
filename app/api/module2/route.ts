import { NextResponse } from "next/server"
import { getModule2SpotHistory } from "@/lib/module2Server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(request: Request) {
  const url = new URL(request.url)
  const force = url.searchParams.get("refresh") === "1"
  const result = await getModule2SpotHistory({ force })
  return NextResponse.json(
    {
      ok: result.ok,
      symbol: "XAU/USD",
      interval: "5m",
      source: "spot",
      provider: result.provider ?? null,
      bars: result.bars,
      count: result.bars.length,
      fetchedAt: result.fetchedAt,
      asOf: result.asOf,
      dataQuality: result.dataQuality,
      error: result.error,
    },
    { headers: { "Cache-Control": "no-store" } },
  )
}
