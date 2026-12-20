import type { SeriesMarker, UTCTimestamp } from "lightweight-charts"

export interface ChartMarker {
  time: number
  position: "aboveBar" | "belowBar" | "inBar"
  shape: "circle" | "square" | "arrowUp" | "arrowDown"
  color: string
  text?: string
  size?: number
  /** Used only for client-side label collision handling. */
  labelPriority?: number
}

/**
 * Convert chart markers while removing only exact visual duplicates.
 *
 * Lightweight Charts supports multiple markers at one timestamp and stacks
 * them above/below the bar. Deduplicating by timestamp alone silently hides
 * SCAN / SWEEP / SIGNAL events that share a candle.
 */
export function dedupeMarkers(markers: ChartMarker[]): SeriesMarker<UTCTimestamp>[] {
  const seen = new Set<string>()
  const out: SeriesMarker<UTCTimestamp>[] = []

  for (const marker of markers) {
    if (!Number.isFinite(marker.time) || marker.time <= 0) continue

    const text = marker.text || null
    const size = marker.size ?? 1
    const key = JSON.stringify([
      marker.time,
      marker.position,
      marker.shape,
      marker.color,
      text,
      size,
    ])
    if (seen.has(key)) continue
    seen.add(key)

    out.push({
      time: marker.time as UTCTimestamp,
      position: marker.position,
      shape: marker.shape,
      color: marker.color,
      ...(text ? { text } : {}),
      ...(marker.size != null ? { size: marker.size } : {}),
    } as SeriesMarker<UTCTimestamp>)
  }

  // Modern JavaScript sorts are stable, so markers at the same timestamp keep
  // their caller-defined stacking order.
  return out.sort((a, b) => a.time - b.time)
}
