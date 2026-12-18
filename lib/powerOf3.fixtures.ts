/** Synthetic OHLC fixtures used only by the PO3 unit/render tests. */

import type { OhlcBar } from "./indicators"

export const HOUR = 3600

export const day = (iso: string) => Math.floor(Date.parse(iso) / 1000)

export function po3Bar(time: number, open: number, high: number, low: number, close: number): OhlcBar {
  return { time, open, high, low, close }
}

export function powerOf3Fixture(): { bars: OhlcBar[]; asOf: number; start: number } {
  const warmupStart = day("2026-12-13T00:00:00Z")
  const start = day("2026-12-14T00:00:00Z")
  const bars: OhlcBar[] = []

  // ATR warm-up. Its flat opening drive deliberately produces no PO3 trade.
  for (let i = 0; i < 24; i++) {
    bars.push(po3Bar(warmupStart + i * HOUR, 100, 100.6, 99.4, 100))
  }

  const current = [
    // 00-02: bullish three-candle opening drive (100 -> 100.8).
    [100, 100.8, 99.8, 100.2],
    [100.2, 100.9, 100, 100.4],
    [100.4, 101, 100.2, 100.8],
    // 03-06: compressed, overlapping accumulation range.
    [100.8, 101.2, 100.4, 100.9],
    [100.9, 101.3, 100.5, 100.6],
    [100.6, 101.1, 100.3, 100.9],
    [100.9, 101.4, 100.6, 100.8],
    // 07: sweep below both the range and session open, then reclaim.
    [100.8, 101.2, 99.6, 101],
    [101, 101.4, 100.7, 101.1],
    [101.1, 101.5, 100.8, 101.2],
    // 10: entry at the open; close confirms distribution above range high.
    [101.2, 102.2, 101, 101.8],
    [101.8, 102.5, 101.5, 102.1],
    [102.1, 102.7, 101.8, 102.4],
    [102.4, 103, 102.1, 102.7],
    [102.7, 103.2, 102.4, 103],
    [103, 103.4, 102.7, 103.2],
  ]
  current.forEach((values, i) => {
    bars.push(po3Bar(start + i * HOUR, values[0], values[1], values[2], values[3]))
  })

  return { bars, start, asOf: Date.parse("2026-12-15T00:00:00Z") }
}

export function mirrorPowerOf3Fixture(bars: OhlcBar[]): OhlcBar[] {
  return bars.map((item) => ({
    time: item.time,
    open: 200 - item.open,
    high: 200 - item.low,
    low: 200 - item.high,
    close: 200 - item.close,
  }))
}
