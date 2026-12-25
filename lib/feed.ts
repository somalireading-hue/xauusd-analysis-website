/** Shared feed identity and display labels; labels do not imply causal alignment. */

export const FUTURES_SYMBOL = "GC=F"
export const SPOT_SYMBOL = "XAU/USD"

function normalized(source: string | null | undefined): string {
  return (source ?? "").trim().toLowerCase()
}

export function isSpotSource(source: string | null | undefined): boolean {
  const value = normalized(source)
  return value === "spot" || value.includes("twelvedata") || value.includes("ctrader")
}

export function feedSymbol(fallback: string, source: string | null | undefined): string {
  const value = normalized(source)
  // A dual-feed label still needs its original futures symbol. The current
  // scanner's spot fallback is single-feed and is persisted as XAU/USD.
  return isSpotSource(source) && !value.includes("yfinance") ? SPOT_SYMBOL : fallback
}

export function feedLabel(source: string | null | undefined): string {
  const value = normalized(source)
  if (!value) return "Feed not recorded"
  if (value.includes("ctrader")) return "cTrader spot"
  if (value.includes("yfinance") && value.includes("twelvedata")) {
    return "GC=F futures + TwelveData spot"
  }
  if (value.includes("twelvedata")) return "TwelveData spot (legacy)"
  if (value === "spot") return "XAU/USD spot"
  if (value.includes("yfinance") || value === "futures" || value === "gc=f") {
    return "GC=F futures · Yahoo proxy"
  }
  return source ?? "Feed not recorded"
}
