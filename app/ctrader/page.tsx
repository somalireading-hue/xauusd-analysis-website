import type { Metadata } from "next"
import XauusdLiveChart from "@/app/components/XauusdLiveChart"

export const metadata: Metadata = {
  title: "XAU/USD Live — cTrader M1",
  description:
    "Realtime XAU/USD minute candles fed by the data-only cTrader Open API pipeline (pg_cron → Supabase Edge Function → Realtime).",
}

export const dynamic = "force-dynamic"

export default function CtraderLivePage() {
  return (
    <main id="main-content" className="ui-shell mx-auto flex w-full max-w-6xl flex-col gap-4">
      <XauusdLiveChart />
    </main>
  )
}
