/**
 * Explanations for labels drawn on the four spot chart panes.
 *
 * Copy is deliberately written to match THIS dashboard's code
 * (`app/page.tsx`, `lib/signalMarkers.ts`, `app/components/panels.tsx` and
 * `service/lib/analysis.py` / `waves.py` / `signals.py`), not generic claims:
 * where the site draws a specific subset (e.g. EQH/EQL drawn at the latest swing
 * levels, `BULL`/`BEAR` context dots from swing lows/highs) the popup says so.
 */

export type LabelGuideKey =
  | "bos"
  | "choch"
  | "swing"
  | "ob"
  | "fvg"
  | "pdh"
  | "pdl"
  | "eqh"
  | "eql"
  | "swept"
  | "liq-band"
  | "wave-bull"
  | "wave-bear"
  | "wave-r"
  | "ema20"
  | "ema50"
  | "sig-bull"
  | "sig-bear"
  | "sig-scan"
  | "sig-sweep"
  | "sig-signal"
  | "sig-3-3"
  | "light-struct"
  | "light-liq"
  | "light-waves"

export type LabelSwatchVisual =
  | "dashed"   // horizontal dashed structure/liquidity line
  | "dot"      // circle marker (plus optional dot look)
  | "arrowUp"  // bullish up arrow
  | "arrowDown"// bearish down arrow
  | "zone"     // shaded rectangular zone (OB / FVG)
  | "band"     // glowing contour band (yellow/teal)
  | "line"     // solid EMA line
  | "chip"     // rectangular badge (SCAN / 3/3 / confluence lights)

export interface LabelGuideEntry {
  key: LabelGuideKey
  /** Label text shown big in the popup header. */
  badge: string
  /** Shorter label on the compact legend chip (defaults to `badge`). */
  chipLabel?: string
  /** Full human-readable name shown next to the badge. */
  title: string
  /** Accent color matching the label on chart (can be overridden per chart). */
  color: string
  /** Secondary badge fill color for tags that draw on dark badge boxes. */
  visual: LabelSwatchVisual
  /** Plain-English explanation of the concept (1–2 short paragraphs). */
  meaning: string[]
  /** Bullets on how this site draws/uses it (kept short for phone screens). */
  onThisChart: string[]
  /** Optional honest caveat (what it does NOT guarantee). */
  note?: string
  /** Suggested related label keys inside the popup. */
  related?: LabelGuideKey[]
}

export const LABEL_GUIDE_ENTRIES: Record<LabelGuideKey, LabelGuideEntry> = {
  bos: {
    key: "bos",
    badge: "BOS",
    title: "Break of Structure",
    color: "#d9d0ff",
    visual: "dashed",
    meaning: [
      "Price broke through an earlier swing high or swing low in the same direction the trend was already going — so the existing structure is continuing.",
    ],
    onThisChart: [
      "Dashed horizontal line at the broken swing level, with its price in the tag on the right axis (e.g. BOS 3711.84).",
      "Light lavender tag/line = bullish break upward; pink tag/line = bearish break downward.",
      "Drawn from closed candles in the last cached scan, not recalculated on every live tick.",
    ],
    note: "Marks a past trend-continuation break — context to read, not an automatic buy or sell order.",
    related: ["choch", "swing"],
  },
  choch: {
    key: "choch",
    badge: "CHoCH",
    title: "Change of Character",
    color: "#c792ea",
    visual: "dashed",
    meaning: [
      "Price broke an important swing point against the prior trend — for example breaking above a swing high during a downtrend — hinting the trend's character may be shifting.",
    ],
    onThisChart: [
      "Purple dashed line with a purple CHoCH price tag on the right axis (like CHoCH 3673.23 or CHoCH 3612.59).",
      "Computed from swing highs/lows in the last cached scan on closed candles.",
    ],
    note: "Early structural-shift hint, not a guaranteed trend reversal — sideways chop can produce several CHoCHs.",
    related: ["bos", "swing"],
  },
  swing: {
    key: "swing",
    chipLabel: "× Swing",
    badge: "Swing ×",
    title: "Swing High / Swing Low",
    color: "#c4b5fd",
    visual: "dot",
    meaning: [
      "Local turning points from the scanner's swing detector. A swing high is a local price peak; a swing low is a local price trough.",
    ],
    onThisChart: [
      "White circle above a candle = swing high; soft purple circle below a candle = swing low.",
      "Each swing point is a small circle drawn with an × label (white above a bar = swing high, soft purple below a bar = swing low). BOS, CHoCH, EQH and EQL levels come from these swings.",
    ],
    note: "Swings are confirmed on closed candles from the last scan, so very recent ones can sit a few bars back.",
    related: ["bos", "choch", "ob"],
  },
  ob: {
    key: "ob",
    badge: "OB",
    title: "Order Block",
    color: "#a78bfa",
    visual: "zone",
    meaning: [
      "The small price zone right before a strong impulsive move — an area traders associate with larger orders entering the market. Price may react again if it revisits it.",
    ],
    onThisChart: [
      "These are shaded boxes with no text on the chart: purple = bullish order block, pink/red = bearish order block.",
      "Drawn from the last cached scan (only still-active blocks, up to 6), stretching rightward from where each formed.",
    ],
    note: "Overlaps visually with FVG boxes on this pane — purple/pink shaded rectangles can be either or both.",
    related: ["fvg", "bos", "swing"],
  },
  fvg: {
    key: "fvg",
    badge: "FVG",
    title: "Fair Value Gap",
    color: "#a78bfa",
    visual: "zone",
    meaning: [
      "A 3-candle imbalance: price moved so fast that the space between candle 1 and candle 3 was skipped over by a big middle candle.",
    ],
    onThisChart: [
      "Drawn as purple/violet (bullish) or pink/red (bearish) shaded bands from the last cached scan.",
      "Shares the same shaded-zone layer on Pane 01 as Order Blocks, which is why bands can sit right next to or overlap OB boxes.",
    ],
    note: "A price imbalance to watch, not a promise that price must fill the gap.",
    related: ["ob", "swing"],
  },
  pdh: {
    key: "pdh",
    badge: "PDH",
    title: "Previous Day High",
    color: "#eab308",
    visual: "dashed",
    meaning: [
      "The highest price reached during the previous completed UTC day (00:00–24:00 UTC). Buy stops and breakout orders often cluster above it.",
    ],
    onThisChart: [
      "Horizontal dashed line with its price in the PDH badge on the right axis.",
      "Yellow/gold line = not broken on the scan data; pink/red line and tag (like PDH 3629.50 in pink) = broken above on the scan data.",
    ],
    note: "A reference level from the last completed UTC day — not a guaranteed reversal point.",
    related: ["pdl", "eqh", "eql", "swept"],
  },
  pdl: {
    key: "pdl",
    badge: "PDL",
    title: "Previous Day Low",
    color: "#38bdf8",
    visual: "dashed",
    meaning: [
      "The lowest price reached during the previous completed UTC day (00:00–24:00 UTC). Sell stops often cluster just below it.",
    ],
    onThisChart: [
      "Horizontal dashed line with its price in the PDL badge on the right axis.",
      "Sky blue line and tag (like PDL 3568.75) = not broken on scan data; turns pink/red when broken.",
    ],
    note: "Like PDH, it comes from the last cached scan's daily range rows.",
    related: ["pdh", "eqh", "eql", "swept"],
  },
  eqh: {
    key: "eqh",
    badge: "EQH",
    title: "Equal Highs (Swing-High Level)",
    color: "#94a3b8",
    visual: "dashed",
    meaning: [
      "EQH usually stands for Equal Highs — swing highs clustered near the same price. Traders watch above them because stop orders pool there.",
    ],
    onThisChart: [
      "On this pane, the grey EQH dashed line is drawn at the most recent swing-high price from the last cached scan, with its price in the grey EQH tag (e.g. EQH 3663.22).",
    ],
    note: "Unlike PDH (yesterday's high), EQH is tied to swing highs rather than a calendar day.",
    related: ["eql", "pdh", "pdl", "swept"],
  },
  eql: {
    key: "eql",
    badge: "EQL",
    title: "Equal Lows (Swing-Low Level)",
    color: "#94a3b8",
    visual: "dashed",
    meaning: [
      "EQL stands for Equal Lows — swing lows sitting at a similar price. Sell-stop orders tend to gather below them.",
    ],
    onThisChart: [
      "On this pane, the grey EQL dashed line is drawn at the most recent swing-low price from the last cached scan, with its price in the grey EQL tag (e.g. EQL 3628.84).",
    ],
    note: "Unlike PDL (yesterday's low), EQL is tied to swing lows.",
    related: ["eqh", "pdh", "pdl", "swept"],
  },
  swept: {
    key: "swept",
    badge: "SWEPT",
    title: "Liquidity Swept",
    color: "#ff2a6d",
    visual: "dot",
    meaning: [
      "Price pushed through a liquidity zone and triggered the stop orders waiting there — that pocket of liquidity has been taken out.",
    ],
    onThisChart: [
      "Pink/red circle dot with SWEPT text on the candle that swept the zone: above the bar for high-side liquidity, below for low-side.",
      "If dots appear with no SWEPT text on a narrow phone screen, their text was simply hidden so labels don't collide — same marker.",
    ],
    note: "Recorded from liquidity rows in the last cached scan on closed candles — a past sweep does not guarantee a bounce.",
    related: ["liq-band", "pdh", "eqh"],
  },
  "liq-band": {
    key: "liq-band",
    chipLabel: "Glow bands",
    badge: "Bands",
    title: "Liquidity Contour Bands",
    color: "#eab308",
    visual: "band",
    meaning: [
      "The glowing horizontal bands showing where liquidity zones were detected in the last cached scan — areas packed with resting stop orders.",
    ],
    onThisChart: [
      "Yellow/gold glow = liquidity pool at highs (high-side); teal/cyan glow = liquidity pool at lows (low-side).",
      "Brighter glow = not yet swept at scan time; softer/dimmer glow = already swept.",
    ],
    related: ["swept", "eqh", "eql"],
  },
  "wave-bull": {
    key: "wave-bull",
    badge: "Bull",
    title: "Bullish Wave Swing",
    color: "#22d3ee",
    visual: "arrowUp",
    meaning: [
      "A wave-swing record whose direction field is 'up' from the scanner's swing list — marks a swing leg in the waves series.",
    ],
    onThisChart: [
      "Cyan up-arrow with Bull text drawn below the candle that the wave-swing record is attached to (last cached scan's wave rows).",
      "On Market Waves Pro the cyan line is EMA20 and purple line is EMA50; arrows sit relative to swing candles, not EMA crossovers.",
    ],
    note: "Different from pane 04's BULL: Bull (cyan arrow here) comes from wave_swings rows, whereas green BULL dots in Signal Engine mark swing lows.",
    related: ["wave-bear", "ema20", "ema50"],
  },
  "wave-bear": {
    key: "wave-bear",
    badge: "Bear",
    title: "Bearish Wave Swing",
    color: "#f472b6",
    visual: "arrowDown",
    meaning: [
      "A wave-swing record whose direction field is 'down' from the scanner's swing list — marks a downward-classified swing leg in the waves series.",
    ],
    onThisChart: [
      "Pink down-arrow with Bear text drawn above the candle that the wave-swing record is attached to (last cached scan's wave rows).",
      "When price moves sideways, Bull and Bear swing markers can cluster near each other.",
    ],
    note: "Different from pane 04's BEAR: Bear (pink arrow here) comes from wave_swings rows, whereas red BEAR dots in Signal Engine mark swing highs.",
    related: ["wave-bull", "ema20", "ema50"],
  },
  "wave-r": {
    key: "wave-r",
    badge: "R",
    title: "Wave Exhaustion Marker",
    color: "#ef4444",
    visual: "dot",
    meaning: [
      "Red R circle drawn when a wave-swing row is flagged with exhaustion = true — a visual hint that a wave leg's momentum is tiring.",
    ],
    onThisChart: [
      "Currently stored per-swing wave rows are saved with exhaustion: false, so Bull/Bear arrows appear and R rarely shows on swing rows.",
      "The scan's latest exhaustion summary is used for the [WAVES] confluence light instead.",
    ],
    related: ["wave-bull", "wave-bear"],
  },
  ema20: {
    key: "ema20",
    badge: "EMA20",
    title: "20-Period Exponential Moving Average",
    color: "#22d3ee",
    visual: "line",
    meaning: [
      "Average of roughly the last 20 closing prices with extra weight on recent candles — a fast trend line that reacts quickly to new moves.",
    ],
    onThisChart: [
      "Cyan line on Market Waves Pro and teal/green line on Signal Engine, recomputed on drawn closed candles.",
      "Above EMA50 it is on the bullish side of the trend pair; below EMA50 on the bearish side.",
    ],
    related: ["ema50"],
  },
  ema50: {
    key: "ema50",
    badge: "EMA50",
    title: "50-Period Exponential Moving Average",
    color: "#a78bfa",
    visual: "line",
    meaning: [
      "Slower moving average over roughly 50 closes. Smooths out small noise to show the medium-term direction on this timeframe.",
    ],
    onThisChart: [
      "Purple line on Market Waves Pro and white line on Signal Engine, recomputed on drawn closed candles.",
      "On Market Waves Pro they form the Dual-EMA ribbon; on Signal Engine they run as two separate trend lines. Close, twisting lines mean a flatter market.",
    ],
    related: ["ema20"],
  },
  "sig-bull": {
    key: "sig-bull",
    badge: "BULL",
    title: "Bullish Swing-Low Dot",
    color: "#2dd4bf",
    visual: "dot",
    meaning: [
      "Context marker for a swing low — a local bottom from the scan's swing list where price previously stopped falling and bounced.",
    ],
    onThisChart: [
      "Green/teal circle below the bar with BULL text on the Signal Engine chart.",
      "Plain green circles with no text (like the other green dots near your screenshot) are these exact BULL markers — overlapping labels hide text on small screens.",
    ],
    note: "This is swing context, not a confirmed trade signal — it is separate from the 3/3 confluence signal rows.",
    related: ["sig-bear", "sig-3-3", "light-struct"],
  },
  "sig-bear": {
    key: "sig-bear",
    badge: "BEAR",
    title: "Bearish Swing-High Dot",
    color: "#f43f5e",
    visual: "dot",
    meaning: [
      "Context marker for a swing high — a local peak from the scan's swing list where price previously peaked and pulled back.",
    ],
    onThisChart: [
      "Red circle above the bar with BEAR text on the Signal Engine chart.",
      "Plain red dots with no BEAR text (like the other red dots on your chart) are BEAR markers whose text was collapsed to avoid overlap.",
    ],
    note: "Context from cached swing data, not a live sell signal on its own.",
    related: ["sig-bull", "sig-3-3", "light-struct"],
  },
  "sig-scan": {
    key: "sig-scan",
    badge: "SCAN",
    title: "SCAN Structure Event",
    color: "#60a5fa",
    visual: "chip",
    meaning: [
      "A stored SCAN signal row: a BOS or CHoCH structure break occurred within the scanner's last 20 closed candles (the scan / STRUCT confluence flag).",
    ],
    onThisChart: [
      "Blue square with SCAN text above the candle when that row's timestamp matches a drawn bar.",
    ],
    related: ["bos", "choch", "light-struct"],
  },
  "sig-sweep": {
    key: "sig-sweep",
    badge: "SWEEP",
    title: "SWEEP Confluence Event",
    color: "#f5c542",
    visual: "dot",
    meaning: [
      "A stored SWEEP signal row: a liquidity zone was swept within the scanner's last 20 closed candles (the sweep / LIQ confluence flag).",
    ],
    onThisChart: [
      "Gold circle with SWEEP text on the bar. Different from pane 02's pink SWEPT dots, which mark each individual swept liquidity zone.",
    ],
    related: ["swept", "light-liq"],
  },
  "sig-signal": {
    key: "sig-signal",
    badge: "SIGNAL",
    title: "Wave Exhaustion Signal",
    color: "#2dd4bf",
    visual: "arrowUp",
    meaning: [
      "A stored SIGNAL row triggered by wave/momentum exhaustion (price extending while RSI(14) fails to confirm over ~10 bars) where the stored row's three flags are not all true together.",
    ],
    onThisChart: [
      "Teal up-arrow below bar for bullish rows or red down-arrow above bar for bearish rows, labeled SIGNAL.",
    ],
    related: ["sig-3-3", "light-waves"],
  },
  "sig-3-3": {
    key: "sig-3-3",
    badge: "3/3",
    title: "Three-Way Confluence Marker",
    color: "#34f5c5",
    visual: "chip",
    meaning: [
      "A SIGNAL marker on a stored signal row that carries all three confluence flags set to true at once: STRUCT (scan), LIQ (sweep) and WAVES (signal).",
    ],
    onThisChart: [
      "Arrow above or below the bar with 3/3 text instead of SIGNAL — matching the 3/3 badge mentioned in the alert rule below.",
    ],
    note: "Comes from cached scan records — research context, not a guaranteed outcome.",
    related: ["light-struct", "light-liq", "light-waves"],
  },
  "light-struct": {
    key: "light-struct",
    badge: "[STRUCT]",
    title: "Structure Confluence Light",
    color: "#34f5c5",
    visual: "chip",
    meaning: [
      "First of the three confluence lights. Lit when a BOS or CHoCH structure break happened in the last 20 closed candles of the scan; dim grey when none did.",
    ],
    onThisChart: [
      "Tied to the scan flag of the latest signal row. When lit it adds +1 to CONFLUENCE (out of 3); when dim like your screenshot it adds 0.",
    ],
    related: ["light-liq", "light-waves", "bos", "choch"],
  },
  "light-liq": {
    key: "light-liq",
    badge: "[LIQ]",
    title: "Liquidity Confluence Light",
    color: "#f59e0b",
    visual: "chip",
    meaning: [
      "Second confluence light. Lit when a liquidity zone was swept in the last 20 closed candles of the scan; dim grey when there was no recent sweep.",
    ],
    onThisChart: [
      "Tied to the sweep flag (liquidity sweeps — pane 02). When lit it adds +1 to CONFLUENCE (out of 3).",
    ],
    related: ["light-struct", "light-waves", "swept"],
  },
  "light-waves": {
    key: "light-waves",
    badge: "[WAVES]",
    title: "Waves Exhaustion Confluence Light",
    color: "#a78bfa",
    visual: "chip",
    meaning: [
      "Third confluence light. Lit purple when wave exhaustion is flagged on the scan — price moved over ~10 bars while RSI(14) failed to confirm that move.",
    ],
    onThisChart: [
      "Tied to the signal flag. When lit it adds +1 to CONFLUENCE (out of 3); all three lit together show 3/3 PRESENT / 3/3.",
      "It is based on price-vs-RSI divergence over 10 bars, which is why it can differ from the separate RSI-based MOMENTUM label in the card.",
    ],
    related: ["light-struct", "light-liq"],
  },
}

export const CONFLUENCE_LIGHT_KEYS: LabelGuideKey[] = ["light-struct", "light-liq", "light-waves"]

/** Default legend keys for each of the four spot panes (left-to-right on desktop). */
export const SPOT_PANE_LABEL_GUIDES = {
  hms: ["bos", "choch", "swing", "ob", "fvg"],
  liquidity: ["pdh", "pdl", "eqh", "eql", "swept", "liq-band"],
  waves: ["wave-bull", "wave-bear", "ema20", "ema50"],
  signals: ["sig-bull", "sig-bear", "ema20", "ema50"],
} as const satisfies Record<string, readonly LabelGuideKey[]>

const KEY_SET = new Set<string>(Object.keys(LABEL_GUIDE_ENTRIES))

export function isLabelGuideKey(value: unknown): value is LabelGuideKey {
  return typeof value === "string" && KEY_SET.has(value)
}

export function getLabelGuide(key: LabelGuideKey | string): LabelGuideEntry | undefined {
  return isLabelGuideKey(key) ? LABEL_GUIDE_ENTRIES[key] : undefined
}

export function legendLabelOf(key: LabelGuideKey): string {
  const entry = LABEL_GUIDE_ENTRIES[key]
  return entry.chipLabel ?? entry.badge
}

/** Map a chart marker (text if present, else its visual shape/color) to its glossary entry key. */
export function markerGuideKey(marker: { text?: string; shape?: string; color?: string }): LabelGuideKey | null {
  const text = marker.text?.trim()
  if (text) {
    switch (text) {
      case "BOS": return "bos"
      case "CHoCH":
      case "CHOCH": return "choch"
      case "×": return "swing"
      case "SWEPT": return "swept"
      case "Bull": return "wave-bull"
      case "Bear": return "wave-bear"
      case "BULL": return "sig-bull"
      case "BEAR": return "sig-bear"
      case "SCAN": return "sig-scan"
      case "SWEEP": return "sig-sweep"
      case "SIGNAL": return "sig-signal"
      case "3/3": return "sig-3-3"
      case "R": return "wave-r"
      default: break
    }
  }

  // Text can be collapsed on narrow screens — recognize bare dots/arrows by color.
  const color = (marker.color ?? "").toUpperCase()
  if (marker.shape === "circle") {
    if (color === "#2DD4BF") return "sig-bull"
    if (color === "#F43F5E") return "sig-bear"
    if (color === "#C4B5FD" || color === "#FFFFFF") return "swing"
    if (color === "#FF2A6D") return "swept"
  }
  if (marker.shape === "arrowUp" && color === "#22D3EE") return "wave-bull"
  if (marker.shape === "arrowDown" && color === "#F472B6") return "wave-bear"
  return null
}

/** Map a horizontal price line's title (`BOS`, `CHoCH`, `PDH`, `PDL`, `EQH`, `EQL`) to its glossary key. */
export function priceLineGuideKey(line: { title?: string }): LabelGuideKey | null {
  const title = line.title?.trim()
  if (!title) return null
  switch (title) {
    case "BOS": return "bos"
    case "CHoCH":
    case "CHOCH": return "choch"
    case "PDH": return "pdh"
    case "PDL": return "pdl"
    case "EQH": return "eqh"
    case "EQL": return "eql"
    default: return null
  }
}

export function emaPeriodGuideKey(period: number | undefined): LabelGuideKey | null {
  if (period === 20) return "ema20"
  if (period === 50) return "ema50"
  return null
}

const EXTRA_MARKER_ORDER: LabelGuideKey[] = ["sig-scan", "sig-sweep", "sig-signal", "sig-3-3", "wave-r"]

/** Legend chips for a pane: its fixed base keys plus any extra drawn signal markers present right now. */
export function buildLegendKeys(
  base: readonly LabelGuideKey[],
  markers: ReadonlyArray<{ text?: string; shape?: string; color?: string }> = [],
): LabelGuideKey[] {
  const out: LabelGuideKey[] = []
  for (const key of base) {
    if (isLabelGuideKey(key) && !out.includes(key)) out.push(key)
  }
  const extra = new Set<LabelGuideKey>()
  for (const marker of markers) {
    const key = markerGuideKey(marker)
    if (key && EXTRA_MARKER_ORDER.includes(key) && !out.includes(key)) extra.add(key)
  }
  for (const key of EXTRA_MARKER_ORDER) {
    if (extra.has(key)) out.push(key)
  }
  return out
}

export interface LabelDialogSelection {
  key: LabelGuideKey
  /** Instance detail, e.g. "Level: 3,673.23" — cleared when jumping to related labels. */
  context?: string
  /** Accent color override matching the specific chart's colors. */
  color?: string
  /** True when the label/level comes from the last cached Supabase scan. */
  cachedSource?: boolean
  /** Related label chips shown inside the popup. */
  related?: LabelGuideKey[]
}

export type LabelDialogAction =
  | { type: "open"; selection: LabelDialogSelection }
  | { type: "open-related"; key: LabelGuideKey }
  | { type: "close" }

function cleanSelection(sel: LabelDialogSelection): LabelDialogSelection {
  const related = sel.related ? Array.from(new Set(sel.related.filter((k) => isLabelGuideKey(k) && k !== sel.key))) : undefined
  return {
    key: sel.key,
    ...(sel.context ? { context: sel.context } : {}),
    ...(sel.color ? { color: sel.color } : {}),
    ...(sel.cachedSource !== undefined ? { cachedSource: sel.cachedSource } : {}),
    ...(related && related.length ? { related } : {}),
  }
}

export function labelDialogReducer(state: LabelDialogSelection | null, action: LabelDialogAction): LabelDialogSelection | null {
  switch (action.type) {
    case "open":
      return cleanSelection(action.selection)
    case "open-related": {
      if (state === null || !isLabelGuideKey(action.key)) return state
      // Related chip switches concept: drop the previous label's specific level and color override.
      const next: LabelDialogSelection = {
        key: action.key,
        ...(state?.cachedSource !== undefined ? { cachedSource: state.cachedSource } : {}),
        ...(state?.related ? { related: state.related.filter((k) => k !== action.key) } : {}),
      }
      return cleanSelection(next)
    }
    case "close":
      return null
    default:
      return state
  }
}
