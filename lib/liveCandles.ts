import { getPythonServiceHeaders, getPythonServiceUrl } from "./service.ts"
import {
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
  if (!baseUrl) return unavailableLiveCandle(interval, "Live candle service is not configured")
  try {
    const response = await fetch(`${baseUrl}/api/live_candle?${query}`, {
      method: "GET",
      headers: getPythonServiceHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) return unavailableLiveCandle(interval, `Live candle service HTTP ${response.status}`)
    return normalizeLiveCandle(await response.json(), interval)
  } catch {
    return unavailableLiveCandle(interval, "Live candle service unavailable")
  }
}

/** Fetch one verified forming candle without exposing the provider key. */
export async function getLiveCandle(
  interval: LiveCandleInterval,
  includeAnalysis = false,
): Promise<LiveCandlePayload> {
  const query = new URLSearchParams({
    symbol: "XAU/USD",
    source: "spot",
    interval,
    ...(includeAnalysis ? { analysis: "1" } : {}),
  })
  return requestLiveCandle(
    interval,
    query,
    includeAnalysis ? LIVE_CANDLE_ANALYSIS_TIMEOUT_MS : LIVE_CANDLE_TIMEOUT_MS,
  )
}

/**
 * Fetch validated spot history for charts/PO3. This path never requests the
 * provisional engine and never writes to the official cached dataset.
 */
export async function getLiveCandleHistory(
  interval: LiveCandleInterval,
): Promise<LiveCandlePayload> {
  const query = new URLSearchParams({
    symbol: "XAU/USD",
    source: "spot",
    interval,
    history: "1",
  })
  return requestLiveCandle(interval, query, LIVE_CANDLE_TIMEOUT_MS)
}
