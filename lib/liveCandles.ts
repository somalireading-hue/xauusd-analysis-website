import { getPythonServiceHeaders, getPythonServiceUrl } from "./service.ts"
import { getAnonClient } from "./supabase.ts"
import {
  aggregateM1Buckets,
  readCtraderM1Bars,
  readCtraderM5Bars,
  readCtraderSpotClosedBars,
} from "./ctraderSpot.ts"
import {
  LIVE_CANDLE_INTERVAL_SECONDS,
  normalizeLiveCandle,
  unavailableLiveCandle,
  type LiveCandleInterval,
  type LiveCandlePayload,
} from "./liveCandleModel.ts"

const LIVE_CANDLE_TIMEOUT_MS = 15_000
const LIVE_CANDLE_ANALYSIS_TIMEOUT_MS = 45_000

async function requestLiveCandle(
  interval: LiveCandleInterval,
  query: URLSearchParams,
  timeoutMs: number,
): Promise<LiveCandlePayload> {
  const baseUrl = getPythonServiceUrl()
  if (!baseUrl) return unavailableLiveCandle(interval, "Live candle service is not configured", undefined, "twelvedata")
  try {
    const response = await fetch(`${baseUrl}/api/live_candle?${query}`, {
      method: "GET",
      headers: getPythonServiceHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return unavailableLiveCandle(interval, `Live candle service HTTP ${response.status}`, undefined, "twelvedata")
    return normalizeLiveCandle(await response.json(), interval)
  } catch {
    return unavailableLiveCandle(interval, "Live candle service unavailable", undefined, "twelvedata")
  }
}

/**
 * PRIMARY live spot history: cTrader database data only.
 * Closed bars come from stored M5 (5m) or stored H1 (1H, UTC-aggregated for
 * 4H) plus complete M1-derived buckets; the forming bar is aggregated from
 * current-bucket M1 minutes in `xauusd_candles`. No Twelve Data call is made
 * on this path.
 */
export async function getCtraderLiveHistory(
  interval: LiveCandleInterval,
  now = Date.now(),
  client?: any,
): Promise<LiveCandlePayload> {
  const supabase = client ?? getAnonClient()
  const fetchedAt = new Date(now).toISOString()
  if (!supabase) {
    return unavailableLiveCandle(interval, "cTrader spot history is not configured (Supabase client unavailable)", fetchedAt)
  }
  const [closedRes, m1Res] = await Promise.all([
    // 5m closed bars come from stored M5 + complete M1-derived buckets; the
    // 1H/4H path keeps using stored H1 (UTC-aggregated for 4H).
    interval === "5m"
      ? readCtraderM5Bars(supabase, now, 500)
      : readCtraderSpotClosedBars(supabase, interval, now, 500),
    readCtraderM1Bars(supabase, 3000),
  ])
  if (closedRes.error) return unavailableLiveCandle(interval, closedRes.error.slice(0, 160), fetchedAt)
  if (m1Res.error) return unavailableLiveCandle(interval, m1Res.error.slice(0, 160), fetchedAt)

  const intervalSeconds = LIVE_CANDLE_INTERVAL_SECONDS[interval]
  const agg = aggregateM1Buckets(m1Res.bars, intervalSeconds, now)
  const forming = agg.forming && agg.forming.time > (closedRes.bars.at(-1)?.time ?? 0)
    ? agg.forming
    : null

  const baseRow = (bar: (typeof closedRes.bars)[number], status: "closed" | "forming") => ({
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "ctrader",
    time: new Date(bar.time * 1000).toISOString(),
    open: bar.open,
    high: bar.high,
    low: bar.low,
    close: bar.close,
    volume: bar.volume,
    status,
    closed: status === "closed",
  })

  // normalizeLiveCandle caps history at 500 rows including any forming row.
  const closedBars = closedRes.bars.slice(forming ? -499 : undefined)
  const history = [
    ...closedBars.map((bar) => baseRow(bar, "closed" as const)),
    ...(forming ? [baseRow(forming, "forming" as const)] : []),
  ]
  if (!history.length) {
    return unavailableLiveCandle(interval, "cTrader spot history is empty in the database; no candles fabricated", fetchedAt)
  }
  const latest = history[history.length - 1]
  const latestEndMs = Date.parse(latest.time) + intervalSeconds * 1000
  const historyFresh = latest.status === "forming" || now - latestEndMs <= 5 * 60_000
  // Newest source M1 record actually read — the honest "latest source data"
  // timestamp for this database-polled feed (no tick socket involved).
  const lastM1Sec = m1Res.bars.length ? Math.max(...m1Res.bars.map((b) => b.time)) : null
  return normalizeLiveCandle({
    ok: true,
    symbol: "XAU/USD",
    interval,
    source: "spot",
    provider: "ctrader",
    fetchedAt,
    sourceM1Time: lastM1Sec != null ? new Date(lastM1Sec * 1000).toISOString() : null,
    candle: forming ? { ...baseRow(forming, "forming" as const), checkedAt: fetchedAt } : null,
    history,
    historyFresh,
    error: null,
  }, interval, now)
}

/**
 * Fetch one verified forming candle. Default path is cTrader database M1
 * aggregation. `includeAnalysis=true` keeps the legacy Python provisional
 * path (Twelve Data frame) available for the provisional-only route option.
 */
export async function getLiveCandle(
  interval: LiveCandleInterval,
  includeAnalysis = false,
  client?: any,
): Promise<LiveCandlePayload> {
  if (includeAnalysis) {
    const query = new URLSearchParams({
      symbol: "XAU/USD",
      source: "spot",
      interval,
      analysis: "1",
    })
    return requestLiveCandle(interval, query, LIVE_CANDLE_ANALYSIS_TIMEOUT_MS)
  }
  return getCtraderLiveHistory(interval, Date.now(), client)
}

/**
 * Fetch validated spot history for charts/PO3 from cTrader database history.
 * This path never requests the provisional engine and never writes to the
 * official cached dataset.
 */
export async function getLiveCandleHistory(
  interval: LiveCandleInterval,
  client?: any,
): Promise<LiveCandlePayload> {
  return getCtraderLiveHistory(interval, Date.now(), client)
}
