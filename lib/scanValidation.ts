import { FUTURES_SYMBOL, SPOT_SYMBOL } from "./feed.ts"
import { parseTimestamp } from "./indicators.ts"

export const FUTURE_BAR_TOLERANCE_MS = 5 * 60 * 1000

export interface ServiceIdentity {
  symbol: string
  source: string
}

/** Validate the service's reported identity before using it as a storage key. */
export function resolveServiceIdentity(payload: {
  symbol?: unknown
  source?: unknown
}): ServiceIdentity {
  const symbol = typeof payload.symbol === "string" ? payload.symbol : ""
  const source = typeof payload.source === "string" ? payload.source.trim().toLowerCase() : ""

  if (source === "spot" && symbol === SPOT_SYMBOL) return { symbol, source }
  if (source === "futures" && symbol === FUTURES_SYMBOL) return { symbol, source }

  throw new Error(
    `service identity mismatch: symbol=${JSON.stringify(symbol)} source=${JSON.stringify(source)}`,
  )
}

const TIMESTAMP_COLLECTIONS = [
  "candles",
  "signals",
  "swings",
  "bos_choch",
  "order_blocks",
  "fvgs",
  "liquidity_zones",
  "previous_high_low",
  "waves",
] as const

/**
 * Reject invalid/future provider timestamps before persistence. Provider
 * datetime is a bar open, so a small clock-skew allowance is intentional.
 */
export function validateServiceTimestamps(
  payload: Record<string, unknown>,
  nowMs = Date.now(),
): string | null {
  if (!Array.isArray(payload.candles) || payload.candles.length === 0) {
    return "service returned no candles"
  }

  for (const collection of TIMESTAMP_COLLECTIONS) {
    const rows = payload[collection]
    if (!Array.isArray(rows)) continue

    for (const row of rows) {
      if (!row || typeof row !== "object") continue
      const value = (row as { time?: unknown }).time
      if (value == null) continue
      if (typeof value !== "string") return `invalid ${collection} timestamp`
      const timeMs = parseTimestamp(value).getTime()
      if (!Number.isFinite(timeMs)) return `invalid ${collection} timestamp: ${String(value)}`
      if (timeMs > nowMs + FUTURE_BAR_TOLERANCE_MS) {
        const kind = collection === "candles" ? "bar-open" : "timestamp"
        return [
          `rejected future ${collection} ${kind} ${value}`,
          `scan time ${new Date(nowMs).toISOString()}`,
        ].join("; ")
      }
    }
  }

  return null
}
