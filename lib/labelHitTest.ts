/**
 * Geometry for resolving taps on chart labels drawn into Lightweight Charts
 * canvases (markers, price-line titles, axis tags, zones/bands and EMA lines).
 *
 * Pure functions so tap precision on touch screens is unit-testable without
 * a browser. Overlapping labels stay reachable via the tappable legend bar
 * under each pane and the related chips inside each popup.
 */

import { markerGuideKey, priceLineGuideKey, emaPeriodGuideKey, type LabelGuideKey } from "./chartLabelGlossary"

export interface HitRegion {
  key: LabelGuideKey
  /** Axis-aligned box in pane CSS pixels. */
  x1: number
  y1: number
  x2: number
  y2: number
  /** Reference point used to rank distance when several boxes overlap. */
  cx: number
  cy: number
  /** Higher priority wins (markers > lines > EMA lines > background zones). */
  priority: number
  /** Instance detail such as `Level: 3,673.23`. */
  context?: string
  /** Accent color override matching the drawn item's color. */
  color?: string
}

export interface HitMatch {
  key: LabelGuideKey
  context?: string
  color?: string
  priority: number
  distance: number
}

/** Keep only the best region per label key, ranked by priority then distance. */
export function dedupeMatches(matches: HitMatch[]): HitMatch[] {
  const byKey = new Map<LabelGuideKey, HitMatch>()
  for (const m of matches) {
    const prev = byKey.get(m.key)
    if (!prev || m.priority > prev.priority || (m.priority === prev.priority && m.distance < prev.distance)) {
      byKey.set(m.key, m)
    }
  }
  return [...byKey.values()].sort((a, b) => b.priority - a.priority || a.distance - b.distance)
}

/**
 * Return distinct label candidates touching `point`, best first (highest
 * priority, then closest reference point). Region rectangles should already
 * include the tap padding the caller wants.
 */
export function hitCandidatesAt(
  point: { x: number; y: number },
  regions: readonly HitRegion[],
): HitMatch[] {
  if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return []
  const out: HitMatch[] = []
  for (const r of regions) {
    const left = Math.min(r.x1, r.x2)
    const right = Math.max(r.x1, r.x2)
    const top = Math.min(r.y1, r.y2)
    const bottom = Math.max(r.y1, r.y2)
    if (point.x < left || point.x > right || point.y < top || point.y > bottom) continue
    out.push({
      key: r.key,
      ...(r.context !== undefined ? { context: r.context } : {}),
      ...(r.color !== undefined ? { color: r.color } : {}),
      priority: r.priority,
      distance: Math.hypot(point.x - r.cx, point.y - r.cy),
    })
  }
  return dedupeMatches(out)
}

export interface GuideMarkerInput {
  time: number
  position?: string
  shape?: string
  color?: string
  text?: string
}

export interface GuideLineInput {
  price: number
  title?: string
  guideKey?: LabelGuideKey
  color?: string
  axisLabelVisible?: boolean
}

export interface GuideZoneInput {
  top: number
  bottom: number
  from?: number
  to?: number
  band?: boolean
  guideKey?: LabelGuideKey
}

export interface GuideContourInput {
  top: number
  bottom: number
  guideKey?: LabelGuideKey
}

export interface GuideEmaInput {
  color: string
  period?: number
  data: ReadonlyArray<{ time: number; value: number }>
}

export interface PaneRegionInput {
  paneWidth: number
  markers: readonly GuideMarkerInput[]
  bars: ReadonlyArray<{ time: number; high: number; low: number; close: number }>
  lines: readonly GuideLineInput[]
  zones?: readonly GuideZoneInput[]
  contours?: readonly GuideContourInput[]
  emas?: readonly GuideEmaInput[]
  /** Only keys shown/learnable on this pane's label guide are matched. */
  allowedKeys: ReadonlySet<LabelGuideKey>
  xForTime: (time: number) => number | null
  yForPrice: (price: number) => number | null
}

function utcMinuteLabel(sec: number): string {
  try {
    return `${new Date(sec * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`
  } catch {
    return `${sec}`
  }
}

/**
 * Build tap regions for everything label-like on a chart pane, using live
 * price/time conversions so positions are accurate after pan/zoom.
 * Priorities: markers (50) > price lines (40) > EMA lines (30) > zones/bands (10).
 */
export function buildPaneHitRegions(input: PaneRegionInput): HitRegion[] {
  const { paneWidth, allowedKeys, xForTime, yForPrice } = input
  if (!(paneWidth > 0)) return []
  const regions: HitRegion[] = []
  const allowed = (key: LabelGuideKey | null): key is LabelGuideKey => key != null && allowedKeys.has(key)

  // 1. Background zones & bands (lowest priority — drawn behind candles).
  for (const z of input.zones ?? []) {
    if (!z.guideKey || !allowed(z.guideKey) || !Number.isFinite(z.top) || !Number.isFinite(z.bottom)) continue
    const yA = yForPrice(z.top)
    const yB = yForPrice(z.bottom)
    if (yA == null || yB == null) continue
    let x1 = 0
    let x2 = paneWidth
    if (!z.band) {
      if (z.from != null) x1 = xForTime(z.from) ?? 0
      if (z.to != null) x2 = xForTime(z.to) ?? paneWidth
    }
    const left = Math.max(0, Math.min(x1, paneWidth))
    const right = Math.max(left, Math.min(x2, paneWidth))
    if (right - left < 3) continue
    const top = Math.min(yA, yB)
    const bottom = Math.max(yA, yB)
    regions.push({
      key: z.guideKey,
      x1: left, y1: top, x2: right, y2: bottom,
      cx: (left + right) / 2, cy: (top + bottom) / 2,
      priority: 10,
    })
  }

  for (const c of input.contours ?? []) {
    if (!c.guideKey || !allowed(c.guideKey) || !Number.isFinite(c.top) || !Number.isFinite(c.bottom)) continue
    const yA = yForPrice(c.top)
    const yB = yForPrice(c.bottom)
    if (yA == null || yB == null) continue
    const top = Math.min(yA, yB)
    const bottom = Math.max(yA, yB)
    regions.push({
      key: c.guideKey,
      x1: 0, y1: top, x2: paneWidth, y2: bottom,
      cx: paneWidth / 2, cy: (top + bottom) / 2,
      priority: 10,
    })
  }

  // 2. EMA lines (thin band around drawn closed-bar EMA coordinates).
  for (const ema of input.emas ?? []) {
    const key = emaPeriodGuideKey(ema.period)
    if (!allowed(key) || !ema.data?.length) continue
    for (const p of ema.data) {
      const px = xForTime(p.time)
      const py = yForPrice(p.value)
      if (px == null || py == null) continue
      regions.push({
        key: key as LabelGuideKey,
        x1: px - 6, y1: py - 7, x2: px + 6, y2: py + 7,
        cx: px, cy: py,
        priority: 30,
        color: ema.color,
      })
    }
  }

  // 3. Price lines (BOS, CHoCH, PDH, PDL, EQH, EQL) + their label along the line.
  for (const l of input.lines) {
    const key = priceLineGuideKey(l)
    if (!allowed(key) || !Number.isFinite(l.price)) continue
    const yLine = yForPrice(l.price)
    if (yLine == null) continue
    regions.push({
      key: key as LabelGuideKey,
      x1: 0, y1: yLine - 7, x2: paneWidth, y2: yLine + 7,
      cx: paneWidth / 2, cy: yLine,
      priority: 40,
      context: `Level ${l.price.toFixed(2)}`,
      ...(l.color ? { color: l.color } : {}),
    })
  }

  // 4. Markers (dot/arrow + its text label stack above/below the bar).
  const barByTime = new Map<number, { time: number; high: number; low: number; close: number }>()
  for (const b of input.bars) barByTime.set(b.time, b)

  for (const m of input.markers) {
    const key = markerGuideKey(m)
    if (!allowed(key)) continue
    const x = xForTime(m.time)
    if (x == null) continue
    const bar = barByTime.get(m.time)
    const anchorPrice = m.position === "belowBar"
      ? bar?.low
      : m.position === "aboveBar"
        ? bar?.high
        : bar?.close
    const yBase = anchorPrice != null ? yForPrice(anchorPrice) : null
    if (yBase == null) continue
    const textStr = m.text?.trim() ?? ""
    const hasText = textStr.length > 0
    // Mirrors collapseMarkerLabels' width estimate for kept labels; tiny target for bare dots.
    const halfW = hasText ? (textStr.length * 7 + 8) / 2 + 2 : 11
    const context = `On ${utcMinuteLabel(m.time)} candle`
    if (m.position === "aboveBar") {
      regions.push({
        key, x1: x - halfW, y1: yBase - (hasText ? 54 : 22), x2: x + halfW, y2: yBase + 3,
        cx: x, cy: yBase - (hasText ? 25 : 10), priority: 50, context,
      })
    } else if (m.position === "belowBar") {
      regions.push({
        key, x1: x - halfW, y1: yBase - 3, x2: x + halfW, y2: yBase + (hasText ? 54 : 22),
        cx: x, cy: yBase + (hasText ? 25 : 10), priority: 50, context,
      })
    } else {
      regions.push({
        key, x1: x - halfW, y1: yBase - (hasText ? 12 : 12), x2: x + halfW, y2: yBase + (hasText ? 34 : 12),
        cx: x, cy: yBase + (hasText ? 10 : 0), priority: 50, context,
      })
    }
  }

  return regions
}

/** Regions for price-line axis tags on the right price scale (e.g. CHoCH 3673.23). */
export function buildAxisTagHitRegions(
  lines: readonly GuideLineInput[],
  allowedKeys: ReadonlySet<LabelGuideKey>,
  tapX: number,
  yForPrice: (price: number) => number | null,
): HitRegion[] {
  const regions: HitRegion[] = []
  for (const l of lines) {
    const key = priceLineGuideKey(l)
    if (!key || !allowedKeys.has(key) || l.axisLabelVisible === false || !Number.isFinite(l.price)) continue
    const yLine = yForPrice(l.price)
    if (yLine == null) continue
    regions.push({
      key,
      x1: tapX - 1, y1: yLine - 11, x2: tapX + 1, y2: yLine + 11,
      cx: tapX, cy: yLine,
      priority: 60,
      context: `Level ${l.price.toFixed(2)}`,
      ...(l.color ? { color: l.color } : {}),
    })
  }
  return regions
}
