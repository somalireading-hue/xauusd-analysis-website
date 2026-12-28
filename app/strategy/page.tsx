import type { Metadata } from "next"
import StrategySynthesisPanel from "@/app/components/StrategySynthesisPanel"
import { getModule2SpotHistory } from "@/lib/module2Server"

export const dynamic = "force-dynamic"
export const metadata: Metadata = {
  title: "Strategy Synthesis — My Changes & Ideas",
  description:
    "My own XAU/USD strategy synthesis and ideas, grounded in the repo's PO3 engines, Module 2 backtest engine, and causal SMC quant audit. Non-promotional research.",
}

/**
 * Separate top-level route for my own strategy synthesis / changes / ideas.
 *
 * Fetches the same Module 2 5m spot bars the Desk dashboard uses (server-side,
 * via `getModule2SpotHistory`, with the 45s in-memory cache + shared in-flight
 * promise so it never stampedes the database/provider), then hands them to the
 * pure client panel. No existing dashboard logic is modified — this is additive.
 */
export default async function StrategyPage() {
  const feed = await getModule2SpotHistory().catch(() => ({
    ok: false,
    bars: [] as import("@/lib/module2").M2Bar[],
    fetchedAt: null,
    asOf: null,
    dataQuality: null,
    error: "Module 2 5m spot feed is temporarily unavailable",
    provider: null,
  }))

  return (
    <main style={{ minHeight: "100vh", padding: "20px clamp(12px, 3vw, 40px) 60px", maxWidth: 1280, margin: "0 auto" }}>
      <div style={{ marginBottom: 14 }}>
        <a href="/" style={{ color: "#89b9f5", fontSize: 13 }}>← Back to Desk</a>
      </div>
      <StrategySynthesisPanel
        initialBars={feed.bars}
        initialFetchedAt={feed.fetchedAt}
        initialProvider={feed.provider ?? null}
        initialDataQuality={feed.dataQuality ?? null}
      />
    </main>
  )
}
