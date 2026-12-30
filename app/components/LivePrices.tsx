"use client"

import { useEffect, useRef } from "react"
import type { CurrentQuotesPayload } from "@/lib/quoteModel"
import SpotTicker from "./SpotTicker"
import {
  CurrentQuotesView,
  useCurrentQuotes,
  useOptionalCurrentQuoteState,
  utcClock,
  type CurrentQuoteState,
} from "./CurrentQuotes"

function LivePricesView({ data, refreshFailed }: CurrentQuoteState) {
  // Provider-agnostic: the spot quote may legitimately arrive from Twelve
  // Data or from the fresher cTrader database tail (see lib/quoteModel.ts).
  // Filtering by one provider name blanked the ticker whenever cTrader won.
  const spot = data.quotes.find((quote) => quote.kind === "spot" && quote.symbol === "XAU/USD")
  const latest = spot?.price ?? null
  const previousSpot = useRef<number | null>(null)

  // Compare successive live quotes, not a cached candle with a current quote.
  useEffect(() => {
    previousSpot.current = latest
  }, [latest])

  const time = refreshFailed
    ? "REFRESH FAILED · LAST CHECK SHOWN"
    : spot
      ? `CHECKED ${utcClock(spot.checkedAt)}`
      : null
  const unavailableReason = latest == null
    ? spot?.error ?? (refreshFailed ? "Quote refresh failed" : "Current price unavailable")
    : null

  return (
    <>
      <SpotTicker
        latest={latest}
        prev={previousSpot.current}
        time={time}
        live
        unavailableReason={unavailableReason}
      />
      <CurrentQuotesView data={data} refreshFailed={refreshFailed} />
    </>
  )
}

function StandaloneLivePrices({ initialData }: { initialData: CurrentQuotesPayload }) {
  const state = useCurrentQuotes(initialData)
  return <LivePricesView {...state} />
}

/** Keep the live ticker and current-quote cards on one refresh cycle. */
export default function LivePrices({ initialData }: { initialData: CurrentQuotesPayload }) {
  const shared = useOptionalCurrentQuoteState()
  return shared
    ? <LivePricesView {...shared} />
    : <StandaloneLivePrices initialData={initialData} />
}
