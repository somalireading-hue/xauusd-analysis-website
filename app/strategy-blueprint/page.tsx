import type { Metadata } from "next"
import StrategyBlueprint from "@/app/components/StrategyBlueprint"
import { getAnonClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "XAU/USD Strategy Blueprint & Upgrade Ideas | XAU/USD SMC Terminal",
  description:
    "Live cTrader XAU/USD H1 Brk10_Slope_Spread_2R signal map, 2-year Supabase Mega Swarm results, and interactive risk calculator.",
}

export interface LiveH1Candle {
  ts: string
  o: number
  h: number
  l: number
  c: number
}

export default async function StrategyBlueprintPage() {
  const client = getAnonClient()
  let liveCandles: LiveH1Candle[] = []

  if (client) {
    // 1. Fetch completed H1 history straight from xauusd_analysis_candles
    const { data } = await client
      .from("xauusd_analysis_candles")
      .select("ts, o, h, l, c")
      .eq("source", "ctrader")
      .eq("environment", "demo")
      .eq("symbol", "XAUUSD")
      .eq("period", "H1")
      .order("ts", { ascending: false })
      .limit(260)

    if (Array.isArray(data) && data.length > 0) {
      liveCandles = data
        .map((r) => ({
          ts: String(r.ts),
          o: Number(r.o),
          h: Number(r.h),
          l: Number(r.l),
          c: Number(r.c),
        }))
        .reverse()
    }

    // 2. Append the live forming 1H candle aggregated from public.xauusd_candles (M1)
    // so the latest candle matches the main desk's live price.
    const { data: m1Rows } = await client
      .from("xauusd_candles")
      .select("ts, o, h, l, c")
      .order("ts", { ascending: false })
      .limit(60)

    if (Array.isArray(m1Rows) && m1Rows.length > 0) {
      const sorted = [...m1Rows].reverse()
      const lastTs = String(sorted[sorted.length - 1].ts)
      const hourBucket = new Date(lastTs)
      hourBucket.setUTCMinutes(0, 0, 0)
      const bucketMs = hourBucket.getTime()
      const inCurrentHour = sorted.filter((r) => new Date(String(r.ts)).getTime() >= bucketMs)
      if (inCurrentHour.length > 0) {
        const forming: LiveH1Candle = {
          ts: hourBucket.toISOString(),
          o: Number(inCurrentHour[0].o),
          h: Math.max(...inCurrentHour.map((r) => Number(r.h))),
          l: Math.min(...inCurrentHour.map((r) => Number(r.l))),
          c: Number(inCurrentHour[inCurrentHour.length - 1].c),
        }
        const prev = liveCandles[liveCandles.length - 1]
        if (prev && prev.ts === forming.ts) {
          liveCandles[liveCandles.length - 1] = forming
        } else {
          liveCandles.push(forming)
        }
      }
    }
  }

  return <StrategyBlueprint liveCandles={liveCandles} />
}
