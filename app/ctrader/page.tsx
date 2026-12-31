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
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-4 px-4 py-6">
      <XauusdLiveChart />
      <p style={{ margin: 0, fontSize: 13.5 }}>
        <a href="/broker-test" style={{ color: "#89b9f5" }}>
          Broker connection &amp; order test →
        </a>
      </p>
    </main>
  )
}
