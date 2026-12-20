import { getPythonServiceHeaders, getPythonServiceUrl } from "./service.ts"
import {
  normalizeCurrentQuotes,
  unavailableCurrentQuotes,
  type CurrentQuotesPayload,
} from "./quoteModel.ts"

const QUOTE_TIMEOUT_MS = 15_000

/** Fetch current-only quotes on the server; never persists or returns candles. */
export async function getCurrentQuotes(): Promise<CurrentQuotesPayload> {
  const baseUrl = getPythonServiceUrl()
  if (!baseUrl) return unavailableCurrentQuotes("Quote service is not configured")

  try {
    const response = await fetch(`${baseUrl}/api/quotes`, {
      method: "GET",
      headers: getPythonServiceHeaders(),
      cache: "no-store",
      signal: AbortSignal.timeout(QUOTE_TIMEOUT_MS),
    })
    if (!response.ok) return unavailableCurrentQuotes(`Quote service HTTP ${response.status}`)
    return normalizeCurrentQuotes(await response.json())
  } catch {
    return unavailableCurrentQuotes("Quote service unavailable")
  }
}
