export type QuoteKind = "spot" | "futures"

export type QuoteProvider = "Twelve Data" | "Yahoo Finance" | "cTrader (database)"

/** Spot provider label when the quote is served from the cTrader database tail (see lib/quotes.ts). */
export const SPOT_CTRADER_PROVIDER: QuoteProvider = "cTrader (database)"

export interface CurrentQuote {
  kind: QuoteKind
  symbol: "XAU/USD" | "GC=F"
  price: number | null
  currency: "USD"
  provider: QuoteProvider
  contract: string | null
  marketState: string | null
  quotedAt: string | null
  checkedAt: string
  delayMinutes: number | null
  error: string | null
}

export interface CurrentQuotesPayload {
  ok: boolean
  fetchedAt: string
  quotes: [CurrentQuote, CurrentQuote]
}

const SPECS = [
  { kind: "spot", symbol: "XAU/USD", provider: "Twelve Data" },
  { kind: "futures", symbol: "GC=F", provider: "Yahoo Finance" },
] as const

/**
 * Providers whose rows may be accepted per quote kind. Spot is served by
 * Twelve Data normally, but by the cTrader database tail whenever that tail
 * is fresher (see lib/quotes.ts) — that row must be accepted and keep its
 * real provider label, never rejected for not matching one fixed name.
 */
const ALLOWED_PROVIDERS: Record<QuoteKind, readonly QuoteProvider[]> = {
  spot: ["Twelve Data", SPOT_CTRADER_PROVIDER],
  futures: ["Yahoo Finance"],
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function textOrNull(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  return value.trim().slice(0, maxLength)
}

function unavailable(kind: QuoteKind, checkedAt: string, error: string): CurrentQuote {
  const spec = SPECS.find((item) => item.kind === kind)!
  return {
    kind,
    symbol: spec.symbol,
    price: null,
    currency: "USD",
    provider: spec.provider,
    contract: null,
    marketState: null,
    quotedAt: null,
    checkedAt,
    delayMinutes: null,
    error,
  }
}

export function unavailableCurrentQuotes(error: string): CurrentQuotesPayload {
  const fetchedAt = new Date().toISOString()
  return {
    ok: false,
    fetchedAt,
    quotes: [
      unavailable("spot", fetchedAt, error),
      unavailable("futures", fetchedAt, error),
    ],
  }
}

/**
 * Allow only the current-quote contract to cross the service/browser boundary.
 * In particular, candles, previous closes, deltas, and chart series are dropped.
 */
export function normalizeCurrentQuotes(payload: unknown): CurrentQuotesPayload {
  if (!payload || typeof payload !== "object") {
    return unavailableCurrentQuotes("Invalid quote service response")
  }
  const source = payload as Record<string, unknown>
  const fetchedAt = isoOrNull(source.fetchedAt) ?? new Date().toISOString()
  const rows = Array.isArray(source.quotes)
    ? source.quotes.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    : []

  const quotes = SPECS.map((spec): CurrentQuote => {
    const row = rows.find((candidate) => candidate.kind === spec.kind)
    const allowedProviders = ALLOWED_PROVIDERS[spec.kind]
    if (!row || row.symbol !== spec.symbol ||
        typeof row.provider !== "string" ||
        !(allowedProviders as readonly string[]).includes(row.provider)) {
      return unavailable(spec.kind, fetchedAt, "Quote identity unavailable")
    }
    const provider = row.provider as QuoteProvider

    const checkedAt = isoOrNull(row.checkedAt) ?? fetchedAt
    const rawPrice = row.price
    const validPrice = typeof rawPrice === "number" && Number.isFinite(rawPrice) && rawPrice > 0
    if (!validPrice) {
      return {
        ...unavailable(spec.kind, checkedAt, textOrNull(row.error, 160) ?? "Current price unavailable"),
        marketState: textOrNull(row.marketState, 24)?.toUpperCase() ?? null,
      }
    }

    const rawDelay = row.delayMinutes
    const delayMinutes = typeof rawDelay === "number" && Number.isFinite(rawDelay) && rawDelay >= 0
      ? Math.round(rawDelay)
      : null

    return {
      kind: spec.kind,
      symbol: spec.symbol,
      price: rawPrice,
      currency: "USD",
      provider,
      contract: spec.kind === "futures" ? textOrNull(row.contract, 100) : null,
      marketState: textOrNull(row.marketState, 24)?.toUpperCase() ?? null,
      quotedAt: isoOrNull(row.quotedAt),
      checkedAt,
      delayMinutes,
      error: null,
    }
  }) as [CurrentQuote, CurrentQuote]

  return {
    ok: quotes.every((quote) => quote.price !== null),
    fetchedAt,
    quotes,
  }
}
