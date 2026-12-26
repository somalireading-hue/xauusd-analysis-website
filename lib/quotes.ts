import { getPythonServiceHeaders, getPythonServiceUrl } from "./service.ts"
import {
  normalizeCurrentQuotes,
  unavailableCurrentQuotes,
  SPOT_CTRADER_PROVIDER,
  type CurrentQuote,
  type CurrentQuotesPayload,
} from "./quoteModel.ts"
import { getServiceClient } from "./supabase"
import { readCtraderM1Bars } from "./ctraderSpot"

const QUOTE_TIMEOUT_MS = 15_000
/** cTrader DB tail counts as live when its last M1 bar closed within this window. */
const CTRADER_FRESH_MS = 5 * 60_000
/** Twelve Data quote counts as stale once its quote/check time is older than this. */
const TWELVE_STALE_MS = 15 * 60_000

export interface GetCurrentQuotesOptions {
  supabase?: any
  nowMs?: number
}

/**
 * cTrader-primary spot preference for the headline quote.
 *
 * The site's candles, scans and charts all read cTrader spot from the
 * database, so the headline spot should come from the same tail whenever it
 * is usable — otherwise the dashboard LIVE price disagrees with every chart
 * on the page. Rules:
 *  - DB tail fresh (closed ≤5 min ago): use it (sync healthy, matches chart).
 *  - DB tail stale but Twelve Data also stale/unavailable (e.g. market
 *    closure): use the DB tail so all spot prices on the site agree.
 *  - DB tail stale while Twelve Data is fresh: keep Twelve Data — never let
 *    a lagging sync freeze the live headline.
 * Any failure reading the DB leaves the Python quote untouched.
 */
async function preferCtraderSpot(
  payload: CurrentQuotesPayload,
  options: GetCurrentQuotesOptions,
): Promise<CurrentQuotesPayload> {
  try {
    const supabase = options.supabase ?? getServiceClient()
    if (!supabase) return payload
    const spot = payload.quotes.find((quote) => quote.kind === "spot")
    if (!spot) return payload
    const { bars } = await readCtraderM1Bars(supabase, 3)
    if (bars.length === 0) return payload
    const last = bars.reduce((latest, bar) => (bar.time >= latest.time ? bar : latest))
    if (!Number.isFinite(last.close) || last.close <= 0) return payload
    const nowMs = options.nowMs ?? Date.now()
    const closeMs = last.time * 1000 + 60_000
    if (closeMs > nowMs + 60_000) return payload // future-dated tail: ignore
    const dbFresh = nowMs - closeMs <= CTRADER_FRESH_MS
    // Freshness must be proven by the provider's own last-trade time. The
    // /price fallback (and any timestamp parse failure) leaves quotedAt null:
    // such a quote counts as stale-for-preference because checkedAt is merely
    // our retrieval time and says nothing about the last tick.
    const tdRefMs = Date.parse(spot.quotedAt ?? "")
    const tdStale = !Number.isFinite(tdRefMs) || nowMs - tdRefMs > TWELVE_STALE_MS
    if (!dbFresh && !tdStale && spot.price != null) return payload
    const ctraderQuote: CurrentQuote = {
      kind: "spot",
      symbol: "XAU/USD",
      price: last.close,
      currency: "USD",
      provider: SPOT_CTRADER_PROVIDER,
      contract: null,
      marketState: spot.marketState,
      quotedAt: new Date(closeMs).toISOString(),
      checkedAt: new Date(nowMs).toISOString(),
      delayMinutes: Math.max(0, Math.floor((nowMs - closeMs) / 60_000)),
      error: null,
    }
    const quotes = payload.quotes.map((quote) =>
      quote.kind === "spot" ? ctraderQuote : quote,
    ) as CurrentQuotesPayload["quotes"]
    return { ok: quotes.every((quote) => quote.price != null), fetchedAt: payload.fetchedAt, quotes }
  } catch {
    return payload
  }
}

/** Fetch current-only quotes on the server; never persists or returns candles. */
export async function getCurrentQuotes(
  options: GetCurrentQuotesOptions = {},
): Promise<CurrentQuotesPayload> {
  const baseUrl = getPythonServiceUrl()
  if (!baseUrl) {
    return preferCtraderSpot(unavailableCurrentQuotes("Quote service is not configured"), options)
  }

  try {
    const response = await fetch(`${baseUrl}/api/quotes`, {
      method: "GET",
      headers: getPythonServiceHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS),
    })
    if (!response.ok) {
      return preferCtraderSpot(unavailableCurrentQuotes(`Quote service HTTP ${response.status}`), options)
    }
    return preferCtraderSpot(normalizeCurrentQuotes(await response.json()), options)
  } catch {
    return preferCtraderSpot(unavailableCurrentQuotes("Quote service unavailable"), options)
  }
}
