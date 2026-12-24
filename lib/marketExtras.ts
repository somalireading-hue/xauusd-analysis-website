import {
  BENCHMARK_LABEL,
  BENCHMARK_PROVIDER,
  type MarketBenchmarkQuote,
  type MarketEtfQuote,
  type MarketExtrasPayload,
} from "./marketExtrasModel"

/**
 * Server-only fetcher for the two extra comparison prices shown next to spot and futures:
 *  - ETF: GLD (SPDR Gold Shares) from Yahoo Finance chart `meta` (regularMarketPrice, never candle close).
 *  - Benchmark: LBMA Gold Price AM and PM USD/oz via World Gold Council Goldhub's public daily series.
 *
 * Spot (XAU/USD from Twelve Data) and futures (GC=F from Yahoo Finance) keep using the existing
 * CurrentQuoteProvider so this never doubles Twelve Data API credit usage. Nothing is persisted here.
 */

const YAHOO_GLD_URLS = [
  "https://query1.finance.yahoo.com/v8/finance/chart/GLD?range=1d&interval=1m&includePrePost=false",
  "https://query2.finance.yahoo.com/v8/finance/chart/GLD?range=1d&interval=1m&includePrePost=false",
] as const

export const WGC_LBMA_URL = "https://fsapi.gold.org/api/goldprice/v13/chart/main?period=1y"

const ETF_TTL_MS = 60_000
const BENCHMARK_TTL_MS = 5 * 60_000
const UPSTREAM_TIMEOUT_MS = 10_000

let etfCache: { at: number; value: MarketEtfQuote } | null = null
let benchmarkCache: { at: number; value: MarketBenchmarkQuote } | null = null
let etfInflight: Promise<MarketEtfQuote> | null = null
let benchmarkInflight: Promise<MarketBenchmarkQuote> | null = null

/** Test-only helper so sequential tests never reuse cached fetches. */
export function clearMarketExtrasCache(): void {
  etfCache = null
  benchmarkCache = null
  etfInflight = null
  benchmarkInflight = null
}

function unavailableEtf(checkedAt: string, error: string): MarketEtfQuote {
  return {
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
    checkedAt,
    delayMinutes: null,
    error,
  }
}

function unavailableBenchmark(checkedAt: string, error: string): MarketBenchmarkQuote {
  return {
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
    checkedAt,
    error,
  }
}

function validIsoFromEpochSeconds(raw: unknown): string | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null
  const ms = raw * 1000
  const d = new Date(ms)
  if (!Number.isFinite(d.getTime())) return null
  // Guard against obviously corrupt epoch values (pre-2000 or absurdly far future).
  if (ms < Date.UTC(2000, 0, 1) || ms > Date.UTC(2100, 0, 1)) return null
  return d.toISOString()
}

function nonEmptyString(value: unknown, max: number): string | null {
  if (typeof value !== "string" || !value.trim()) return null
  return value.trim().slice(0, max)
}

async function readJsonWithTimeout(url: string, headers: Record<string, string>) {
  const response = await fetch(url, {
    method: "GET",
    cache: "no-store",
    headers,
    signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return response.json()
}

export function parseGldQuoteFromYahoo(raw: unknown, checkedAt: string): MarketEtfQuote {
  const chart = (raw as { chart?: { error?: unknown; result?: Array<{ meta?: Record<string, unknown> }> } } | null)?.chart
  if (!chart || chart.error) throw new Error("provider returned an error")
  const meta = (chart.result ?? []).find((row) => row && typeof row.meta === "object" && row.meta)?.meta
  if (!meta) throw new Error("missing meta")
  if (meta.symbol !== "GLD" || String(meta.instrumentType ?? "").toUpperCase() !== "ETF") {
    throw new Error("instrument identity mismatch")
  }
  if (meta.currency !== undefined && meta.currency !== null && meta.currency !== "USD") {
    throw new Error("unexpected currency")
  }
  if (typeof meta.regularMarketPrice !== "number" || !Number.isFinite(meta.regularMarketPrice) || meta.regularMarketPrice <= 0) {
    throw new Error("no valid regularMarketPrice")
  }

  const price = meta.regularMarketPrice
  const quotedAt = validIsoFromEpochSeconds(meta.regularMarketTime)
  const marketState = nonEmptyString(meta.marketState, 24)?.toUpperCase() ?? null
  const rawDelay = meta.exchangeDataDelayedBy
  const delayMinutes = typeof rawDelay === "number" && Number.isFinite(rawDelay) && rawDelay >= 0 ? Math.round(rawDelay) : null
  const fullVenue = nonEmptyString(meta.fullExchangeName, 40)
  const shortVenue = nonEmptyString(meta.exchangeName, 20)
  const venue = fullVenue ?? (shortVenue === "PCX" ? "NYSE Arca" : shortVenue)
  const name = nonEmptyString(meta.shortName, 60) ?? nonEmptyString(meta.longName, 60) ?? "SPDR Gold Shares"

  return {
    kind: "etf",
    symbol: "GLD",
    name,
    price,
    currency: "USD",
    unit: "USD/share",
    provider: "Yahoo Finance",
    venue,
    marketState,
    quotedAt,
    checkedAt,
    delayMinutes,
    error: null,
  }
}

async function loadEtfQuote(): Promise<MarketEtfQuote> {
  for (const url of YAHOO_GLD_URLS) {
    try {
      const raw = await readJsonWithTimeout(url, {
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (compatible; GoldMarketBoard/1.0)",
      })
      return parseGldQuoteFromYahoo(raw, new Date().toISOString())
    } catch (err) {
      console.warn("[market-extras] GLD fetch failed:", err instanceof Error ? err.message : "unknown")
    }
  }
  return unavailableEtf(new Date().toISOString(), "GLD ETF quote from Yahoo Finance is temporarily unavailable")
}

function parseSeriesByDate(raw: unknown): Map<string, number> {
  const map = new Map<string, number>()
  if (!Array.isArray(raw)) return map
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 2) continue
    const ms = item[0]
    const price = item[1]
    if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) continue
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0) continue
    const d = new Date(ms)
    if (!Number.isFinite(d.getTime())) continue
    const isoDay = d.toISOString().slice(0, 10)
    // Series rows represent daily fix dates; sort by date string later so unsorted rows never mislead.
    map.set(isoDay, price)
  }
  return map
}

export function parseBenchmarkFromGoldhub(raw: unknown, checkedAt: string): MarketBenchmarkQuote {
  const chartData = (raw as { chartData?: Record<string, unknown> } | null)?.chartData
  if (!chartData || typeof chartData !== "object") throw new Error("missing chartData")

  const amMap = parseSeriesByDate(chartData.lbma_am_usd)
  const pmMap = parseSeriesByDate(chartData.lbma_pm_usd)

  const allDates = Array.from(new Set([...amMap.keys(), ...pmMap.keys()])).sort()
  const fixDate = allDates.length ? allDates[allDates.length - 1] : null
  if (!fixDate) throw new Error("no usable LBMA AM/PM rows")

  const amPrice = amMap.get(fixDate) ?? null
  const pmPrice = pmMap.get(fixDate) ?? null
  const session: "PM" | "AM" | null = pmPrice !== null ? "PM" : amPrice !== null ? "AM" : null
  const price = session === "PM" ? pmPrice : session === "AM" ? amPrice : null
  if (price === null || session === null) throw new Error("no valid price on fixDate")

  const sessionLabel = session === "PM" ? "PM fix (15:00 London)" : "AM fix (10:30 London)"
  const asOfDateRaw = chartData.asOfDate
  const asOfDate = typeof asOfDateRaw === "string" && /^\d{4}-\d{2}-\d{2}$/.test(asOfDateRaw) ? asOfDateRaw : fixDate

  return {
    kind: "benchmark",
    symbol: "LBMA",
    label: BENCHMARK_LABEL,
    price,
    session,
    sessionLabel,
    fixDate,
    amPrice,
    pmPrice,
    asOfDate,
    currency: "USD",
    unit: "USD/oz",
    provider: BENCHMARK_PROVIDER,
    // LBMA/WGC series timestamps are midnight UTC date markers (fix dates), not tick times.
    quotedAt: null,
    checkedAt,
    error: null,
  }
}

async function loadBenchmarkQuote(): Promise<MarketBenchmarkQuote> {
  try {
    const raw = await readJsonWithTimeout(WGC_LBMA_URL, {
      Accept: "application/json",
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://www.gold.org/",
      "User-Agent": "Mozilla/5.0 (compatible; GoldMarketBoard/1.0)",
    })
    return parseBenchmarkFromGoldhub(raw, new Date().toISOString())
  } catch (err) {
    console.warn("[market-extras] LBMA benchmark fetch failed:", err instanceof Error ? err.message : "unknown")
    return unavailableBenchmark(
      new Date().toISOString(),
      "LBMA benchmark via World Gold Council is temporarily unavailable (never replaced with spot)",
    )
  }
}

export function getEtfQuote(options: { force?: boolean } = {}): Promise<MarketEtfQuote> {
  if (!options.force && etfCache && Date.now() - etfCache.at < ETF_TTL_MS) {
    return Promise.resolve(etfCache.value)
  }
  if (!etfInflight) {
    etfInflight = loadEtfQuote()
      .then((value) => {
        etfCache = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        etfInflight = null
      })
  }
  return etfInflight
}

export function getBenchmarkQuote(options: { force?: boolean } = {}): Promise<MarketBenchmarkQuote> {
  if (!options.force && benchmarkCache && Date.now() - benchmarkCache.at < BENCHMARK_TTL_MS) {
    return Promise.resolve(benchmarkCache.value)
  }
  if (!benchmarkInflight) {
    benchmarkInflight = loadBenchmarkQuote()
      .then((value) => {
        benchmarkCache = { at: Date.now(), value }
        return value
      })
      .finally(() => {
        benchmarkInflight = null
      })
  }
  return benchmarkInflight
}

export async function getMarketExtras(options: { force?: boolean } = {}): Promise<MarketExtrasPayload> {
  const [etfResult, bmResult] = await Promise.all([
    getEtfQuote(options).catch(() => unavailableEtf(new Date().toISOString(), "GLD quote unavailable")),
    getBenchmarkQuote(options).catch(() => unavailableBenchmark(new Date().toISOString(), "LBMA benchmark unavailable")),
  ])
  return {
    ok: etfResult.price !== null && bmResult.price !== null,
    fetchedAt: new Date().toISOString(),
    etf: etfResult,
    benchmark: bmResult,
  }
}
