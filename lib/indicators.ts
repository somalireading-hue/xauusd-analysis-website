/**
 * Small pure-data helpers for the dashboard charts.
 * No network — safe to run at build time.
 */

import type { CandleRow } from "./types"

/** Parse an ISO timestamp (assumes UTC when no tz suffix) into unix seconds. */
export function toSeconds(iso: string): number {
  if (!iso) return 0
  const s = iso.endsWith("Z") || iso.includes("+") || iso.includes("-") ? iso : iso + "Z"
  const t = new Date(s).getTime()
  return Number.isFinite(t) ? Math.floor(t / 1000) : 0
}

export interface OhlcBar {
  time: number
  open: number
  high: number
  low: number
  close: number
}

/**
 * Convert the raw candidate closes into an EMA series aligned with the candle
 * timestamps. Returned as [time, value] pairs sorted by time.
 */
export function emaOf(candles: OhlcBar[], period: number): Array<{ time: number; value: number }> {
  if (!candles.length || period < 1) return []
  const closes = candles.map((c) => c.close)
  const out: Array<{ time: number; value: number }> = []
  if (closes.length < period) {
    for (let i = 0; i < closes.length; i++) out.push({ time: candles[i].time, value: closes[i] })
    return out
  }
  const alpha = 2 / (period + 1)
  let ema = 0
  for (let i = 0; i < candles.length; i++) {
    if (i < period) {
      ema += closes[i]
      if (i === period - 1) {
        ema = ema / period
        out.push({ time: candles[i].time, value: ema })
      }
      continue
    }
    ema = alpha * closes[i] + (1 - alpha) * ema
    out.push({ time: candles[i].time, value: ema })
  }
  return out
}

/** Downsample candles to the last `max` bars so charts stay responsive. */
export function tailBars(candles: OhlcBar[], max: number): OhlcBar[] {
  return candles.length > max ? candles.slice(candles.length - max) : candles
}

/** unix seconds -> "HH:MM" (UTC) for the signal terminal log. */
export function hhmm(iso: string | null | undefined): string {
  if (!iso) return "—"
  const t = new Date(iso).getTime()
  if (!Number.isFinite(t)) return "—"
  const d = new Date(t)
  const hh = String(d.getUTCHours()).padStart(2, "0")
  const mm = String(d.getUTCMinutes()).padStart(2, "0")
  return `${hh}:${mm}`
}

export type { CandleRow }
