import type { Metadata } from "next"

import StrategyBlueprint from "@/app/components/StrategyBlueprint"
import { getAnonClient } from "@/lib/supabase"
import { EMPTY_SERIES, loadStrategyH1Series } from "@/lib/strategyH1"

/**
 * Server render is only the first paint: the chart hydrates with this series
 * and then polls `/api/strategy-blueprint/series` so the page stays live
 * without a manual reload.
 */
export const dynamic = "force-dynamic"

export const metadata: Metadata = {
  title: "XAU/USD Strategy Blueprint & Upgrade Ideas | XAU/USD SMC Terminal",
  description:
    "Live cTrader XAU/USD H1 Brk10_Slope_Spread_2R signal map (stored H1 + real M1 rollup), 2-year Supabase Mega Swarm results, and interactive risk calculator.",
}

export default async function StrategyBlueprintPage() {
  const client = getAnonClient()
  const series = client ? await loadStrategyH1Series(client, Date.now()) : EMPTY_SERIES
  return <StrategyBlueprint series={series} />
}
