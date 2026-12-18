/**
 * Small pure-data helpers for the dashboard charts.
 * No network — safe to run at build time.
 */

import type { CandleRow } from "./types"

export function parseTimestamp(iso: string): Date {
  let value = iso.trim().replace(" ", "T")
  const hasTime = /[T]\d{2}:/.test(value)
  if (hasTime) {
    // Supabase may return +00; ECMAScript requires +00:00 after a T separator.
    value = value.replace(/([+-]\d{2})(\d{2})$/, "$1:$2").replace(/([+-]\d{2})$/, "$1:00")
  }
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)
  return new Date(hasTime && !hasZone ? `${value}Z` : value)
}

/** Parse an ISO/Supabase timestamp (assumes UTC when no tz suffix) into seconds. */
export function toSeconds(iso: string): number {
  if (!iso) return 0
  const t = parseTimestamp(iso).getTime()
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

/** ISO timestamp -> "HH:MM" (UTC) for compact header metadata. */
export function hhmm(iso: string | null | undefined): string {
  if (!iso) return "—"
  const t = parseTimestamp(iso).getTime()
  if (!Number.isFinite(t)) return "—"
  const d = new Date(t)
  const hh = String(d.getUTCHours()).padStart(2, "0")
  const mm = String(d.getUTCMinutes()).padStart(2, "0")
  return `${hh}:${mm}`
}

/** Full bar-open/scan timestamp so a time never appears without its UTC date. */
export function utcDateTime(iso: string | null | undefined): string {
  if (!iso) return "—"
  const t = parseTimestamp(iso).getTime()
  if (!Number.isFinite(t)) return "—"
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`
}

export type { CandleRow }

/**
 * Minimal shape ATR needs. CandleRow/OhlcBar both satisfy it.
 */
export interface OhlcLike {
  high: number
  low: number
  close: number
}

/**
 * Wilder ATR series aligned with the candle indexes.
 * Returns one value per candle (NaN where undefined). Honest fallbacks:
 *  - < period+1 candles: simple average of the available TRs is reported on the last candle.
 * No data manufacturing — NaNs are left as NaNs; callers must handle them.
 */
export function wilderAtrSeries(candles: OhlcLike[], period = 14): number[] {
  const n = candles.length
  if (n === 0) return []
  const tr: number[] = new Array(n)
  for (let i = 0; i < n; i++) {
    if (i === 0) {
      tr[0] = candles[0].high - candles[0].low
      continue
    }
    const pc = candles[i - 1].close
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - pc),
      Math.abs(candles[i].low - pc),
    )
  }
  const out = new Array<number>(n).fill(NaN)
  if (n < period + 1) {
    const avg = tr.reduce((a, b) => a + b, 0) / n
    out[n - 1] = avg
    return out
  }
  let atr = 0
  for (let i = 0; i < period; i++) atr += tr[i]
  atr /= period
  out[period - 1] = atr
  for (let i = period; i < n; i++) {
    atr = (atr * (period - 1) + tr[i]) / period
    out[i] = atr
  }
  return out
}

/** Most recent ATR value, or null if unavailable. */
export function currentAtr(candles: OhlcLike[], period = 14): number | null {
  if (!candles.length) return null
  const series = wilderAtrSeries(candles, period)
  const v = series[series.length - 1]
  return Number.isFinite(v) && v > 0 ? v : null
}
