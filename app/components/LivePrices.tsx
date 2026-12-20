"use client"

import { useEffect, useRef } from "react"
import type { CurrentQuotesPayload } from "@/lib/quoteModel"
import SpotTicker from "./SpotTicker"
import { CurrentQuotesView, useCurrentQuotes, utcClock } from "./CurrentQuotes"

/** Keep the live ticker and current-quote cards on one refresh cycle. */
export default function LivePrices({ initialData }: { initialData: CurrentQuotesPayload }) {
  const { data, refreshFailed } = useCurrentQuotes(initialData)
  const spot = data.quotes.find((quote) => quote.kind === "spot")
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
