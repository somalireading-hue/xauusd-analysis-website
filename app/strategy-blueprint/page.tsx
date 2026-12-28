import type { Metadata } from "next"
import StrategyBlueprint from "@/app/components/StrategyBlueprint"
import { getAnonClient } from "@/lib/supabase"
import { readCtraderSpotCandles } from "@/lib/ctraderSpot"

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
    // Reuse the exact same cTrader spot reader (H1 + M1-derived live tail) used by the other pages.
    const read = await readCtraderSpotCandles(client, "1h", 260)
    if (Array.isArray(read.candles) && read.candles.length > 0) {
      liveCandles = read.candles.map((r) => ({
        ts: String(r.time),
        o: Number(r.open),
        h: Number(r.high),
        l: Number(r.low),
        c: Number(r.close),
      }))
    }
  }

  return <StrategyBlueprint liveCandles={liveCandles} />
}
