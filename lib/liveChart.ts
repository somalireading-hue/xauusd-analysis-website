import type { CurrentQuotesPayload } from "./quoteModel"

export interface LiveSpotChartPresentation {
  price: number | null
  label: string
  status: string
  stale: boolean
  unavailable: boolean
}

/**
 * Derive a chart reference only from the normalized XAU/USD spot quote.
 * Historical candles are deliberately not used as a fallback live price.
 */
export function liveSpotChartPresentation(
  payload: CurrentQuotesPayload | null | undefined,
  refreshFailed: boolean,
  clock: (value: string) => string,
): LiveSpotChartPresentation {
  const spot = payload?.quotes.find((quote) =>
    quote.kind === "spot" && quote.symbol === "XAU/USD" && quote.provider === "Twelve Data"
  ) ?? null
  const quotedPrice = spot?.price
  const price = quotedPrice != null && Number.isFinite(quotedPrice) && quotedPrice > 0 ? quotedPrice : null
  const label = refreshFailed && price != null ? "LAST XAU/USD QUOTE" : "LIVE XAU/USD"
  const status = price == null
    ? spot?.error ?? (refreshFailed ? "Quote refresh failed" : "LIVE XAU/USD UNAVAILABLE")
    : refreshFailed
      ? "REFRESH FAILED · LAST QUOTE SHOWN"
      : `CHECKED ${clock(spot?.checkedAt ?? "")}`

  return {
    price,
    label,
    status,
    stale: refreshFailed && price != null,
    unavailable: price == null,
  }
}
