export interface ChartLogicalRange {
  from: number
  to: number
}

/**
 * Logical range for a compact, candle-only view: show only the most recent closed
 * bars (plus the forming bar when present) with a small gap after the last bar.
 *
 * `from` is deliberately an integer bar index. lightweight-charts autoscale uses
 * `Math.floor(logicalRange.from)` as the leftmost bar in its autoscale window, so
 * returning an integer start index guarantees that bar `from - 1` — an older bar
 * just outside the left edge that may have much higher/lower prices — is not
 * included in the price axis range.
 */
export function recentCandleLogicalRange(
  closedCount: number,
  lastClosedIndex?: number | null,
  formingIndex?: number | null,
  options?: { closedBars?: number; rightGapBars?: number },
): ChartLogicalRange | null {
  const closedBars = Math.max(1, Math.floor(options?.closedBars ?? 40))
  const rightGapBars = Math.max(0, options?.rightGapBars ?? 3)
  const safeCount = Number.isFinite(closedCount) ? Math.max(0, Math.floor(closedCount)) : 0
  const hasForming = formingIndex != null && Number.isFinite(formingIndex)
  if (safeCount === 0 && !hasForming) return null

  const rawLastClosed = lastClosedIndex != null && Number.isFinite(lastClosedIndex)
    ? lastClosedIndex
    : safeCount - 1
  const lastClosedIdx = Math.max(0, Math.floor(rawLastClosed))
  const startIdx = Math.max(0, lastClosedIdx - (closedBars - 1))
  const anchorIdx = hasForming ? Math.max(startIdx, Math.floor(formingIndex)) : lastClosedIdx
  const to = Math.max(startIdx + 1, anchorIdx + rightGapBars)
  return { from: startIdx, to }
}
