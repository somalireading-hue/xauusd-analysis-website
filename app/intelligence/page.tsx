import type { Metadata } from "next"
import IntelligencePanel from "@/app/components/IntelligencePanel"
import { getAnonClient } from "@/lib/supabase"

export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "XAUUSD Intelligence — In Development",
  description: "Experimental cTrader-first XAUUSD analysis, 15m bias and 10 AM New York PO3 context.",
}

export default async function IntelligencePage() {
  // Public metadata records the actual authenticated connection's host.
  // Do not guess LIVE when the environment variable is missing or conflicting.
  const client = getAnonClient()
  const { data } = client ? await client.from("ctrader_meta").select("value").eq("key", "symbol").maybeSingle() : { data: null }
  const host = typeof data?.value === "object" && data.value !== null && "host" in data.value
    ? String(data.value.host) : ""
  const environment = host.includes("demo.ctraderapi.com") ? "demo" :
    host.includes("live.ctraderapi.com") ? "live" :
    process.env.CTRADER_ENV === "demo" ? "demo" :
    process.env.CTRADER_ENV === "live" ? "live" : "unknown"
  return <IntelligencePanel environment={environment} />
}
