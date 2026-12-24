export interface MarketEtfQuote {
  kind: "etf"
  symbol: "GLD"
  name: string
  /** USD per ETF share — never per troy ounce and never a candle close. */
  price: number | null
  currency: "USD"
  unit: "USD/share"
  provider: "Yahoo Finance"
  venue: string | null
  marketState: string | null
  quotedAt: string | null
  checkedAt: string
  delayMinutes: number | null
  error: string | null
}

export interface MarketBenchmarkQuote {
  kind: "benchmark"
  symbol: "LBMA"
  label: "LBMA Gold Price"
  /** USD per troy ounce of the chosen fix on fixDate (PM preferred, else AM). */
  price: number | null
  session: "PM" | "AM" | null
  sessionLabel: string | null
  /** Auction date YYYY-MM-DD for fixDate, session, price, amPrice and pmPrice. */
  fixDate: string | null
  /** AM and PM USD/troy oz fixes for fixDate (null when that session is missing on fixDate). */
  amPrice: number | null
  pmPrice: number | null
  asOfDate: string | null
  currency: "USD"
  unit: "USD/oz"
  provider: "World Gold Council"
  /** Always null: benchmark rows carry auction date markers, not intraday tick timestamps. */
  quotedAt: null
  checkedAt: string
  error: string | null
}

export interface MarketExtrasPayload {
  ok: boolean
  fetchedAt: string
  etf: MarketEtfQuote
  benchmark: MarketBenchmarkQuote
}

export const BENCHMARK_PROVIDER = "World Gold Council" as const
export const BENCHMARK_LABEL = "LBMA Gold Price" as const

export function benchmarkSessionLabel(session: "PM" | "AM" | null): string | null {
  if (session === "PM") return "PM fix (15:00 London)"
  if (session === "AM") return "AM fix (10:30 London)"
  return null
}

function isoOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  const t = new Date(value).getTime()
  return Number.isFinite(t) ? new Date(t).toISOString() : null
}

function textOrNull(value: unknown, max: number): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  return value.trim().slice(0, max)
}

function dateOnlyOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const t = Date.parse(`${value}T00:00:00.000Z`)
  if (!Number.isFinite(t)) return null
  return new Date(t).toISOString().slice(0, 10) === value ? value : null
}

function positiveOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null
}

export function unavailableMarketExtras(error: string): MarketExtrasPayload {
  const now = new Date().toISOString()
  return {
    ok: false,
    fetchedAt: now,
    etf: {
      kind: "etf",
      symbol: "GLD",
      name: "SPDR Gold Shares",
      price: null,
      currency: "USD",
      unit: "USD/share",
      provider: "Yahoo Finance",
      venue: "NYSE Arca",
      marketState: null,
      quotedAt: null,
      checkedAt: now,
      delayMinutes: null,
      error: textOrNull(error, 160) ?? "GLD quote unavailable",
    },
    benchmark: {
      kind: "benchmark",
      symbol: "LBMA",
      label: BENCHMARK_LABEL,
      price: null,
      session: null,
      sessionLabel: null,
      fixDate: null,
      amPrice: null,
      pmPrice: null,
      asOfDate: null,
      currency: "USD",
      unit: "USD/oz",
      provider: BENCHMARK_PROVIDER,
      quotedAt: null,
      checkedAt: now,
      error: textOrNull(error, 160) ?? "LBMA benchmark unavailable",
    },
  }
}

/** Browser-safe allowlist normalizer for the benchmark and ETF cards. */
export function normalizeMarketExtras(payload: unknown): MarketExtrasPayload {
  if (!payload || typeof payload !== "object") return unavailableMarketExtras("Invalid market-extras response")
  const src = payload as Record<string, unknown>
  const fetchedAt = isoOrNull(src.fetchedAt) ?? new Date().toISOString()

  const rawEtf = src.etf && typeof src.etf === "object" ? (src.etf as Record<string, unknown>) : {}
  const etfPrice = rawEtf.kind === "etf" && rawEtf.symbol === "GLD" && rawEtf.provider === "Yahoo Finance"
    ? positiveOrNull(rawEtf.price)
    : null
  const rawDelay = rawEtf.delayMinutes
  const etfDelay = typeof rawDelay === "number" && Number.isFinite(rawDelay) && rawDelay >= 0 ? Math.round(rawDelay) : null
  const etfChecked = isoOrNull(rawEtf.checkedAt) ?? fetchedAt
  const etf: MarketEtfQuote = {
    kind: "etf",
    symbol: "GLD",
    name: textOrNull(rawEtf.name, 60) ?? "SPDR Gold Shares",
    price: etfPrice,
    currency: "USD",
    unit: "USD/share",
    provider: "Yahoo Finance",
    venue: textOrNull(rawEtf.venue, 40) ?? "NYSE Arca",
    marketState: textOrNull(rawEtf.marketState, 24)?.toUpperCase() ?? null,
    quotedAt: etfPrice !== null ? isoOrNull(rawEtf.quotedAt) : null,
    checkedAt: etfChecked,
    delayMinutes: etfPrice !== null ? etfDelay : null,
    error: etfPrice !== null ? null : textOrNull(rawEtf.error, 160) ?? "GLD quote unavailable",
  }

  const rawBm = src.benchmark && typeof src.benchmark === "object" ? (src.benchmark as Record<string, unknown>) : {}
  const rawSession = rawBm.session === "PM" || rawBm.session === "AM" ? rawBm.session : null
  const fixDate = dateOnlyOrNull(rawBm.fixDate)
  const amPrice = positiveOrNull(rawBm.amPrice)
  const pmPrice = positiveOrNull(rawBm.pmPrice)
  const rawPrice = positiveOrNull(rawBm.price)
  // A benchmark price is never surfaced without its exact session and fix date,
  // and it must match amPrice or pmPrice for that date (never substituted from another feed).
  const matchedPrice = rawPrice !== null && fixDate && rawSession
    ? rawSession === "PM"
      ? pmPrice === rawPrice ? rawPrice : null
      : amPrice === rawPrice ? rawPrice : null
    : null
  const session = matchedPrice !== null ? rawSession : null
  const bmChecked = isoOrNull(rawBm.checkedAt) ?? fetchedAt

  const benchmark: MarketBenchmarkQuote = {
    kind: "benchmark",
    symbol: "LBMA",
    label: BENCHMARK_LABEL,
    price: matchedPrice,
    session,
    sessionLabel: benchmarkSessionLabel(session),
    fixDate: matchedPrice !== null ? fixDate : null,
    amPrice: fixDate && matchedPrice !== null ? amPrice : null,
    pmPrice: fixDate && matchedPrice !== null ? pmPrice : null,
    asOfDate: dateOnlyOrNull(rawBm.asOfDate),
    currency: "USD",
    unit: "USD/oz",
    provider: BENCHMARK_PROVIDER,
    quotedAt: null,
    checkedAt: bmChecked,
    error: matchedPrice !== null ? null : textOrNull(rawBm.error, 160) ?? "LBMA benchmark unavailable",
  }

  return {
    ok: etf.price !== null && benchmark.price !== null,
    fetchedAt,
    etf,
    benchmark,
  }
}
