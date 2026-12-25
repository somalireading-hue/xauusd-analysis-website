import type { Metadata } from "next"
import IntelligencePanel from "@/app/components/IntelligencePanel"

export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "XAUUSD Intelligence — In Development",
  description: "Experimental cTrader-first XAUUSD analysis, 15m bias and 10 AM New York PO3 context.",
}

export default function IntelligencePage() {
  // Only the non-secret environment label is sent to the browser.
  const environment = process.env.CTRADER_ENV === "live" ? "live" :
    process.env.CTRADER_ENV === "demo" ? "demo" : "unknown"
  return <IntelligencePanel environment={environment} />
}
