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
  }

  return <StrategyBlueprint liveCandles={liveCandles} />
}
