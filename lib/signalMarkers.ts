import type { ChartMarker } from "./chartMarkers.ts"
import { toSeconds } from "./indicators.ts"
import type { DashboardData, SignalRow } from "./types.ts"

interface PrioritizedMarker {
  marker: ChartMarker
  rank: number
}

function hasFullConfluence(row: SignalRow): boolean {
  return Boolean(
    row.type === "SIGNAL" &&
      row.confluence?.scan &&
      row.confluence?.sweep &&
      row.confluence?.signal,
  )
}

function signalMarker(row: SignalRow, time: number): ChartMarker {
  if (row.type === "SCAN") {
    return {
      time,
      position: "aboveBar",
      shape: "square",
      color: "#60a5fa",
      text: "SCAN",
      size: 0.75,
    }
  }

  if (row.type === "SWEEP") {
    return {
      time,
      position: "inBar",
      shape: "circle",
      color: "#f5c542",
      text: "SWEEP",
      size: 0.65,
    }
  }

  const bullish = row.direction === "bullish"
  const bearish = row.direction === "bearish"
  const confluence = hasFullConfluence(row)
  return {
    time,
    position: bullish ? "belowBar" : bearish ? "aboveBar" : "inBar",
    shape: bullish ? "arrowUp" : bearish ? "arrowDown" : "circle",
    color: bullish ? "#2dd4bf" : bearish ? "#f43f5e" : "#94a3b8",
    text: confluence ? "3/3" : "SIGNAL",
    size: confluence ? 1 : 0.85,
  }
}

/**
 * Build Signal Engine markers from the persisted signal rows, not just swings.
 * Only timestamps present in the rendered candles are returned. Specific
 * signal markers replace generic swing markers on the same bar; swings remain
 * as context on all other bars.
 */
export function buildSignalMarkers(
  data: DashboardData,
  chartData: Array<{ time: number }>,
): ChartMarker[] {
  const chartTimes = new Set(
    chartData.map((candle) => candle.time).filter((time) => Number.isFinite(time) && time > 0),
  )
  if (!chartTimes.size) return []

  const prioritized: PrioritizedMarker[] = []
  const signalTimes = new Set<number>()

  for (const row of data.signals ?? []) {
    if (!row?.time) continue
    const time = toSeconds(row.time)
    if (!time || !chartTimes.has(time)) continue

    prioritized.push({
      marker: signalMarker(row, time),
      rank: row.type === "SIGNAL" ? 0 : row.type === "SCAN" ? 1 : 2,
    })
    signalTimes.add(time)
  }

  for (const swing of (data.swings ?? []).slice(0, 8)) {
    if (!swing?.time) continue
    const time = toSeconds(swing.time)
    if (!time || !chartTimes.has(time) || signalTimes.has(time)) continue

    const bullish = swing.direction === "low"
    prioritized.push({
      marker: {
        time,
        position: bullish ? "belowBar" : "aboveBar",
        shape: "circle",
        color: bullish ? "#2dd4bf" : "#f43f5e",
        text: bullish ? "BULL" : "BEAR",
        size: 0.7,
      },
      rank: 3,
    })
  }

  return prioritized
    .sort((a, b) => a.marker.time - b.marker.time || a.rank - b.rank)
    .map(({ marker }) => marker)
}
