import { NextRequest, NextResponse } from "next/server"
import { getLiveCandle } from "@/lib/liveCandles"
import { isLiveCandleInterval } from "@/lib/liveCandleModel"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

function invalidRequest(message: string) {
  return NextResponse.json(
    { ok: false, error: message, candle: null },
    { status: 400, headers: { "Cache-Control": "no-store, max-age=0" } },
  )
}

/** Browser refresh endpoint. Identity is fixed to Twelve Data XAU/USD spot. */
export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams
  const interval = params.get("interval") ?? "1h"
  if (!isLiveCandleInterval(interval)) {
    return invalidRequest("interval must be 1h or 4h")
  }
  if (["symbol", "source", "interval", "analysis"].some((key) => params.getAll(key).length > 1)) {
    return invalidRequest("identity, interval, and analysis must each be provided once")
  }
  const analysis = params.get("analysis") ?? "0"
  if (analysis !== "0" && analysis !== "1") {
    return invalidRequest("analysis must be 0 or 1")
  }
  const symbol = params.get("symbol")
  const source = params.get("source")
  if ((symbol !== null && symbol !== "XAU/USD") || (source !== null && source !== "spot")) {
    return invalidRequest("live candles require XAU/USD spot; futures are not supported")
  }

  const payload = await getLiveCandle(interval, analysis === "1")
  return NextResponse.json(payload, {
    status: 200,
    headers: { "Cache-Control": "no-store, max-age=0" },
  })
}
