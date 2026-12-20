export interface ChartLabelCandidate {
  /** Stable index into the caller's drawing list. */
  index: number
  text: string
  /** Desired top-left position in canvas media coordinates. */
  x: number
  y: number
  width: number
  height: number
  /** Older/secondary labels may be collapsed when no free box exists. */
  opacity?: number
  /** Higher-priority labels are placed first. */
  priority?: number
}

export interface PlacedChartLabel extends ChartLabelCandidate {
  opacity: number
  priority: number
}

export interface ChartLabelBounds {
  width: number
  height: number
}

export interface ChartMarkerLabel {
  time: number
  position: string
  text?: string
  labelPriority?: number
}

/** Collapse built-in marker text when its estimated canvas boxes overlap. */
export function collapseMarkerLabels<T extends ChartMarkerLabel>(
  markers: T[],
  intervalSeconds: number,
  pixelsPerBar: number,
  domain?: { firstTime: number; lastTime: number },
): T[] {
  if (!markers.length || !(intervalSeconds > 0) || !(pixelsPerBar > 0)) return markers.map((marker) => ({ ...marker }))
  const firstTime = domain?.firstTime ?? Math.min(...markers.map((marker) => marker.time))
  const lastTime = domain?.lastTime ?? Math.max(...markers.map((marker) => marker.time))
  const rightEdge = Math.max(0, (lastTime - firstTime) / intervalSeconds * pixelsPerBar)
  const occupied: Array<{ x: number; width: number; position: string }> = []
  const ordered = markers
    .map((marker, order) => ({ marker, order }))
    .sort((a, b) =>
      (b.marker.labelPriority ?? 0) - (a.marker.labelPriority ?? 0) ||
      a.marker.time - b.marker.time ||
      a.order - b.order,
    )

  const result = ordered.map(({ marker }) => {
    const copy = { ...marker }
    if (copy.text) {
      const width = copy.text.length * 7 + 8
      const x = (copy.time - firstTime) / intervalSeconds * pixelsPerBar
      const collides = occupied.some((other) =>
        other.position === copy.position && Math.abs(x - other.x) < (width + other.width) / 2 + 4,
      )
      const crossesEdge = domain ? x - width / 2 - 4 < 0 || x + width / 2 + 4 > rightEdge : false
      if (collides || crossesEdge) copy.text = undefined
      else occupied.push({ x, width, position: copy.position })
    }
    return copy
  })
  return result.sort((a, b) => a.time - b.time)
}

/** Collapse measured label rectangles that collide; unlike trend labels, do not stagger them. */
export function collapseLabelCollisions(
  candidates: ChartLabelCandidate[],
  bounds: ChartLabelBounds,
): PlacedChartLabel[] {
  if (bounds.width <= PAD * 2 || bounds.height <= PAD * 2) return []
  const ordered = candidates
    .map((candidate, order) => ({ candidate, order }))
    .sort((a, b) => (b.candidate.priority ?? 0) - (a.candidate.priority ?? 0) || a.order - b.order)
  const occupied: Rect[] = []
  const placed: PlacedChartLabel[] = []
  for (const { candidate } of ordered) {
    const { width, height } = candidate
    if (
      !candidate.text ||
      !Number.isFinite(candidate.x) ||
      !Number.isFinite(candidate.y) ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 || height <= 0 ||
      width > bounds.width - PAD * 2 || height > bounds.height - PAD * 2
    ) continue
    const rect = {
      x: Math.max(PAD, Math.min(candidate.x, bounds.width - width - PAD)),
      y: Math.max(PAD, Math.min(candidate.y, bounds.height - height - PAD)),
      width,
      height,
    }
    if (occupied.some((other) => intersects(rect, other))) continue
    occupied.push(rect)
    placed.push({
      ...candidate,
      ...rect,
      opacity: Math.max(0, Math.min(1, candidate.opacity ?? 0.8)),
      priority: candidate.priority ?? 0,
    })
  }
  return placed.sort((a, b) => a.index - b.index)
}

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const PAD = 2
const GAP = 2
const STEP = 14

function intersects(a: Rect, b: Rect): boolean {
  return !(
    a.x + a.width + GAP <= b.x ||
    b.x + b.width + GAP <= a.x ||
    a.y + a.height + GAP <= b.y ||
    b.y + b.height + GAP <= a.y
  )
}

/**
 * Deterministic canvas-label placement. Every returned rectangle is inside the
 * pane and separated from every other returned rectangle. If no free position
 * exists the label is collapsed rather than overprinted.
 */
export function layoutChartLabels(
  candidates: ChartLabelCandidate[],
  bounds: ChartLabelBounds,
): PlacedChartLabel[] {
  if (bounds.width <= PAD * 2 || bounds.height <= PAD * 2) return []
  const ordered = candidates
    .map((candidate, order) => ({ candidate, order }))
    .sort((a, b) =>
      (b.candidate.priority ?? 0) - (a.candidate.priority ?? 0) || a.order - b.order,
    )
  const occupied: Rect[] = []
  const placed: PlacedChartLabel[] = []
  const maxSteps = Math.ceil(bounds.height / STEP) + 2
  const xOffsets = [0, 8, -8, 16, -16]

  for (const { candidate, order } of ordered) {
    const width = candidate.width
    const height = candidate.height
    if (
      !candidate.text ||
      !Number.isFinite(width) ||
      !Number.isFinite(height) ||
      width <= 0 ||
      height <= 0 ||
      width > bounds.width - PAD * 2 ||
      height > bounds.height - PAD * 2
    ) continue

    let accepted: Rect | null = null
    for (let step = 0; step <= maxSteps && !accepted; step++) {
      const magnitude = Math.ceil(step / 2) * STEP
      const yOffset = step === 0 ? 0 : step % 2 === 1 ? magnitude : -magnitude
      for (const xOffset of xOffsets) {
        const rect = {
          x: Math.max(PAD, Math.min(candidate.x + xOffset, bounds.width - width - PAD)),
          y: Math.max(PAD, Math.min(candidate.y + yOffset, bounds.height - height - PAD)),
          width,
          height,
        }
        if (occupied.some((other) => intersects(rect, other))) continue
        accepted = rect
        break
      }
    }
    if (!accepted) continue

    occupied.push(accepted)
    placed.push({
      ...candidate,
      ...accepted,
      opacity: Math.max(0, Math.min(1, candidate.opacity ?? 0.8)),
      priority: candidate.priority ?? 0,
      // Preserve the caller's stable order for deterministic paint/tests.
      index: candidate.index ?? order,
    })
  }
  return placed.sort((a, b) => a.index - b.index)
}
