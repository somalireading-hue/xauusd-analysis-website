import { getPythonServiceHeaders, getPythonServiceUrl } from "./service.ts"
import {
  normalizeLiveCandle,
  unavailableLiveCandle,
  type LiveCandleInterval,
  type LiveCandlePayload,
} from "./liveCandleModel.ts"

const LIVE_CANDLE_TIMEOUT_MS = 15_000

/** Fetch one verified forming candle without exposing the provider key. */
export async function getLiveCandle(
  interval: LiveCandleInterval,
): Promise<LiveCandlePayload> {
  const baseUrl = getPythonServiceUrl()
  if (!baseUrl) return unavailableLiveCandle(interval, "Live candle service is not configured")

  const query = new URLSearchParams({
    symbol: "XAU/USD",
    source: "spot",
    interval,
  })
  try {
    const response = await fetch(`${baseUrl}/api/live_candle?${query}`, {
      method: "GET",
      headers: getPythonServiceHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(LIVE_CANDLE_TIMEOUT_MS),
    })
    if (!response.ok) return unavailableLiveCandle(interval, `Live candle service HTTP ${response.status}`)
    return normalizeLiveCandle(await response.json(), interval)
  } catch {
    return unavailableLiveCandle(interval, "Live candle service unavailable")
  }
}
