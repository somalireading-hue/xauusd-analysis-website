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
  | "fut-price-gap"
  | "ms-anchor-flow"
  | "ms-struct"
  | "ms-wave"
  | "ms-liquid"
  | "ms-divergent"
  | "rsi-14"
  | "liq-zones"
  | "liq-high-low"
  | "liq-swept-count"
  | "liq-unswept"
  | "liq-newest"
  | "liq-scale"
  | "mtf-3m"
  | "mtf-wave"
  | "cf-ema-align"
  | "cf-momentum"
  | "cf-structure"
  | "cf-score"
  | "cf-trade-plan"
  | "risk-atr"
  | "risk-ref"
  | "risk-dist"
  | "risk-entry"
  | "risk-tp"
  | "po3-open"
  | "po3-bias"
  | "po3-status"
  | "po3-a"
  | "po3-m"
  | "po3-r"
  | "po3-d"
  | "po3-entry"
  | "po3-stop"
  | "po3-target"
  | "po3-risk"
  | "po3-candles"
  | "m2-timezones"
  | "m2-phase"
  | "m2-windows"
  | "m2-ar"
  | "m2-mido"
  | "m2-daily-bias"
  | "m2-pools"
  | "m2-stophunt"
  | "m2-st-trigger"
  | "m2-quiet"
  | "m2-judas"
  | "m2-fvg-zone"
  | "m2-fvg-entry"
  | "m2-ce"
  | "m2-fvg-pools"
  | "m2-premidnight"
  | "m2-sl"
  | "m2-targets"
  | "m2-lunch"
  | "m2-cost"
  | "m2-net-r"
  | "m2-entry"
  | "m2-day-trade"
  | "m2-backtest"
  | "sl-winrate"
  | "sl-pf"
  | "sl-maxdd"
  | "sl-pnl"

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
  // Side-panel stat cards, RiskMap, Power of 3 and Module 2 tap-to-explain entries.
  "ms-anchor-flow": {
    key: "ms-anchor-flow",
    badge: "ANCHOR FLOW",
    title: "Anchor Flow (10-Bar Net Price Move)",
    color: "#2dd4bf",
    visual: "chip",
    meaning: [
      "Anchor Flow measures which way price actually travelled over the last 10 closed candles of this scan compared with an average candle body. Despite the name, it is price movement math — it does NOT read bank order flow or trading volume.",
    ],
    onThisChart: [
      "BULLISH = last close minus open of 10 bars ago rose by more than max(0.4 × average candle body, $0.10). BEARISH = fell by that same amount.",
      "NEUTRAL = net 10-bar move was smaller than that threshold. Calculated in lib/summary.ts from cached candles on the timeframe selected (1H or 4H).",
    ],
    note: "Comes from the last cached closed candles — it does not update on every live tick and it is not an order-flow feed.",
    related: ["ms-struct", "ms-wave", "rsi-14"],
  },
  "ms-struct": {
    key: "ms-struct",
    badge: "STRUCTURE",
    title: "Microstructure Structure State",
    color: "#c4b5fd",
    visual: "chip",
    meaning: [
      "This row summarizes the current swing structure from the scanner's closed-candle data into three states: TREND UP, TREND DOWN or RANGING.",
    ],
    onThisChart: [
      "Uses the direction of the newest BOS/CHoCH event row in the cache first: bullish becomes TREND UP and bearish becomes TREND DOWN.",
      "If no BOS/CHoCH row exists, it falls back to the latest two swing highs/lows from swings — and shows RANGING if that pattern is mixed.",
    ],
    note: "Different from the STRUCTURE row in the Signal Engine scorecard, which just prints the newest bos row direction (or neutral).",
    related: ["bos", "choch", "ms-wave"],
  },
  "ms-wave": {
    key: "ms-wave",
    badge: "WAVE",
    title: "Wave Direction Summary",
    color: "#22d3ee",
    visual: "chip",
    meaning: [
      "A quick label for the wave direction stored on the latest scan run — BULL, BEAR or NEUTRAL — from higher/lower swing comparisons.",
    ],
    onThisChart: [
      "Reads scan.wave_direction from the cached scan run: BULL/BULLISH shows BULL, BEAR/BEARISH shows BEAR.",
      "If no scan wave_direction is stored, lib/summary.ts falls back to the newest two swing rows (higher low after swing high = BULL, lower high after swing low = BEAR, else NEUTRAL).",
    ],
    note: "Related to the wave swings shown on Market Waves Pro, not to PO3's O-A-M-D-R sequence.",
    related: ["wave-bull", "wave-bear", "mtf-wave"],
  },
  "ms-liquid": {
    key: "ms-liquid",
    badge: "LIQUIDITY",
    title: "Microstructure Liquidity State",
    color: "#eab308",
    visual: "chip",
    meaning: [
      "A simple 3-state summary of the liquidity zones saved by the last scan: BUILDING, HIGH or SWEPT.",
    ],
    onThisChart: [
      "SWEPT (pink) = at least 1 zone in cached liquidity rows is marked swept.",
      "HIGH (teal) = 4 or more cached liquidity zones are stored and NONE of them are marked swept yet.",
      "BUILDING (default) = fewer than 4 zones stored and none marked swept.",
    ],
    note: "Counts only the liquidity rows kept in the database cache (display capped in some places) — not a live heatmap of all exchange stops.",
    related: ["liq-zones", "liq-swept-count", "liq-band"],
  },
  "ms-divergent": {
    key: "ms-divergent",
    badge: "DIVERGENT",
    title: "Price vs RSI Divergence (10 Closed Bars)",
    color: "#f472b6",
    visual: "chip",
    meaning: [
      "Flags when price and momentum are disagreeing over the last 10 closed bars: price pushes one way while RSI(14) does not follow.",
    ],
    onThisChart: [
      "BEAR DIV (pink) = price rose over the last 10 closed bars but RSI change was +0.5 or less (price up while momentum faded).",
      "BULL DIV (teal) = price fell or stayed flat over 10 closed bars (price change ≤ 0) while RSI change was −0.5 or better.",
      "NONE = price and RSI moved in the same general direction over the window.",
    ],
    note: "Computed in lib/summary.ts on cached closed candles (Wilder RSI). Similar idea to the [WAVES] light, which uses its own slightly stricter thresholds.",
    related: ["rsi-14", "light-waves", "ms-anchor-flow"],
  },
  "rsi-14": {
    key: "rsi-14",
    badge: "RSI(14)",
    title: "RSI(14) on Cached Closed Candles",
    color: "#f5c542",
    visual: "chip",
    meaning: [
      "Wilder's Relative Strength Index over 14 periods — a 0–100 scale measuring whether recent closes gained or lost more strength.",
    ],
    onThisChart: [
      "Recalculated on the site (rsiOfLast in lib/summary.ts) from the cached closed candles of the selected 1H or 4H timeframe.",
      "Higher numbers mean recent closes were mostly up; above 70 is traditionally called overbought and below 30 oversold (see MOMENTUM rules for exact labels here).",
    ],
    note: "Not tick-by-tick live RSI — it uses the candles saved in the last cached scan.",
    related: ["cf-momentum", "ms-divergent", "ema20"],
  },
  "liq-zones": {
    key: "liq-zones",
    badge: "ZONES",
    title: "Cached Liquidity Zones Count",
    color: "#eab308",
    visual: "chip",
    meaning: [
      "How many liquidity zone rows are currently stored in the database cache for this symbol and timeframe. Each zone marks a level where resting stops were detected.",
    ],
    onThisChart: [
      "Counts every row in data.liquidity (the total shown at the top of the table).",
      "The chart itself only draws glow bands for up to the first 8 of those zones (liqContours slices to 8), so the number on this card can be higher than the number of visible glow bands.",
    ],
    note: "Rows come from the last completed scan, so counts change after a new scan replaces them — not on live ticks.",
    related: ["liq-high-low", "liq-unswept", "liq-band"],
  },
  "liq-high-low": {
    key: "liq-high-low",
    badge: "HIGH / LOW",
    title: "High-Side vs Low-Side Liquidity Zones",
    color: "#eab308",
    visual: "chip",
    meaning: [
      "Splits the cached liquidity zones into those sitting above price (at highs) and those sitting below price (at lows).",
    ],
    onThisChart: [
      "First number = count with direction 'high' (buy-stop liquidity above highs, shown in gold glow on the chart).",
      "Second number = count with direction 'low' (sell-stop liquidity below lows, shown in teal glow on the chart).",
    ],
    note: "Direction comes from the cached zone row's direction field, not whether price is currently moving up or down.",
    related: ["liq-zones", "liq-band", "eqh"],
  },
  "liq-swept-count": {
    key: "liq-swept-count",
    badge: "SWEPT",
    title: "Swept Zones Count and Percentage",
    color: "#ff2a6d",
    visual: "chip",
    meaning: [
      "How many of the cached liquidity zones have already been swept (price traded through them and took out the resting stops), plus their share of all cached zones.",
    ],
    onThisChart: [
      "Number = count of rows with swept = true in the cached liquidity list.",
      "Percentage in brackets = (swept count ÷ total cached zones) rounded to a whole % — 0 zones gives 0%.",
    ],
    note: "Marked from the last scan on closed candles; unswept on cache does not mean price has not touched it live.",
    related: ["swept", "liq-unswept", "liq-scale"],
  },
  "liq-unswept": {
    key: "liq-unswept",
    badge: "UNSWEPT",
    title: "Unswept Liquidity Zones Count",
    color: "#14b8a6",
    visual: "chip",
    meaning: [
      "How many cached liquidity zones have not been marked swept yet — computed simply as total cached zones minus swept zones.",
    ],
    onThisChart: [
      "Equals ZONES minus SWEPT in this side card.",
      "On the chart, unswept bands draw with stronger glow (strength 2) while swept bands draw softer (strength 1).",
    ],
    note: "A snapshot from the last cached scan — a zone can be swept on live prices before a new scan records it.",
    related: ["liq-swept-count", "liq-scale", "liq-band"],
  },
  "liq-newest": {
    key: "liq-newest",
    badge: "NEWEST",
    title: "Newest Cached Liquidity Zone",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "Shows the first row in the cached liquidity list (data.liquidity[0]) as HIGH or LOW plus its price level.",
    ],
    onThisChart: [
      "Format is DIRECTION price — e.g. HIGH 3720.50 means a high-side liquidity zone at 3720.50.",
      "Shows — when no liquidity zones are stored in the cache.",
    ],
    note: "Uses the ordering returned from the cached liquidity query (newest rows first).",
    related: ["liq-zones", "liq-band", "swept"],
  },
  "liq-scale": {
    key: "liq-scale",
    badge: "GLOW SCALE",
    title: "Liquidity Contour Glow and ACTIVE / SWEPT Tag",
    color: "#eab308",
    visual: "band",
    meaning: [
      "The small vertical color strip under the Liquidity Contour stats is a visual legend, not a computed probability gauge. Its 90% / 65% / 40% / 15% labels are fixed scale text — they do NOT mean there is a 90% chance of a reversal.",
    ],
    onThisChart: [
      "Bottom tag says SWEPT when the cached zone list contains at least one swept zone, and ACTIVE when swept count is 0.",
      "Actual chart bands come from up to 8 cached zones with half-width max($5, 0.11% of level): gold for high-side, teal for low-side, brighter when unswept and dimmer when swept.",
    ],
    note: "Tap the SWEPT glow markers on the chart too — pink SWEPT dots mark candles where cached zones were taken.",
    related: ["liq-swept-count", "liq-unswept", "liq-band"],
  },
  "mtf-3m": {
    key: "mtf-3m",
    badge: "3M",
    title: "MTF TREND Row ’3M’ — What It Really Uses",
    color: "#3b82f6",
    visual: "chip",
    meaning: [
      "Despite the label MTF TREND and the name 3M, this row is NOT fetched from a 3-month (or 3-minute) chart. It is a best-effort display mapping of a field from THIS scan's cached data.",
    ],
    onThisChart: [
      "It reads run.exhaustion.trend from the last cached scan: when that value is 'up' it shows BULL, when 'down' it shows BEAR, otherwise NEUTRAL.",
      "In the Python scanner (exhaustion_flag), exhaustion.trend is simply 'up' if the last close is higher than 10 closed bars ago and 'down' otherwise — on the selected 1H or 4H scan timeframe.",
    ],
    note: "Honest takeaway: 3M here is short-term 10-bar price direction from one scan timeframe, not multi-month trend analysis.",
    related: ["mtf-wave", "wave-bull", "ema20"],
  },
  "mtf-wave": {
    key: "mtf-wave",
    badge: "1M / 1H",
    title: "MTF TREND Rows ’1M’ and ’1H’ — Same Source",
    color: "#3b82f6",
    visual: "chip",
    meaning: [
      "The 1M and 1H rows in this box are NOT separate scans of the 1-month or 1-hour chart — BOTH are copied from the same cached wave_direction field of whichever timeframe scan is open.",
    ],
    onThisChart: [
      "Both 1M and 1H read scan.wave_direction (swing-based BULL/BEAR direction from the last two swings) — so they usually show the exact same label.",
      "If wave_direction is missing, this table falls back to NEUTRAL — and changing between the 1H and 4H scan tabs changes what these rows show.",
    ],
    note: "Treat this card as a quick summary of cached swing/exhaustion fields, not a true multi-timeframe scan.",
    related: ["mtf-3m", "ms-wave", "wave-bear"],
  },
  "cf-ema-align": {
    key: "cf-ema-align",
    badge: "EMA ALIGN",
    title: "EMA Align — EMA20 vs EMA50 Spread",
    color: "#22d3ee",
    visual: "chip",
    meaning: [
      "Shows whether the 20-period Exponential Moving Average is above or below the 50-period EMA in the last cached scan.",
    ],
    onThisChart: [
      "SPREAD + = EMA20 minus EMA50 is zero or positive (EMA20 ≥ EMA50). SPREAD − = negative (EMA20 below EMA50).",
      "It prints the sign AND magnitude of ema_spread from scan.momentum (e.g. SPREAD +0.64) — judge the gap yourself; a near-zero spread like +0.64 is a near-cross, not a strong trend.",
    ],
    note: "An EMA spread sign is trend context, not a crossover timing signal on its own.",
    related: ["ema20", "ema50", "cf-momentum"],
  },
  "cf-momentum": {
    key: "cf-momentum",
    badge: "MOMENTUM",
    title: "Momentum State (RSI + EMA20 Slope)",
    color: "#2dd4bf",
    visual: "chip",
    meaning: [
      "The momentum state saved by the Python scanner (momentum_state in service/lib/waves.py) using RSI(14) and the slope of EMA20.",
    ],
    onThisChart: [
      "OVERBOUGHT when RSI ≥ 70; OVERSOLD when RSI ≤ 30.",
      "BULLISH when RSI ≥ 55 AND EMA20 is rising (last minus 3 bars ago > 0); BEARISH when RSI ≤ 45 AND EMA20 is falling.",
      "NEUTRAL for everything in between — for example RSI around 49 is NEUTRAL unless it also meets a 55+/≤45 threshold with matching EMA slope.",
    ],
    note: "Computed on closed candles at scan time and saved in scan_runs.momentum — not live ticking momentum.",
    related: ["rsi-14", "cf-ema-align", "light-waves"],
  },
  "cf-structure": {
    key: "cf-structure",
    badge: "STRUCTURE",
    title: "Structure Row — Newest BOS/CHoCH Row",
    color: "#c792ea",
    visual: "chip",
    meaning: [
      "Shows the direction of the newest structure-break row stored in the cache (data.bos[0].direction).",
    ],
    onThisChart: [
      "Prints Bullish when the newest cached break row is bullish and Bearish when it is bearish, followed by that row's UTC timestamp (e.g. Bullish · 23 Dec 20:00 UTC) so its age is visible — it can be days old.",
      "Shows 'neutral' (lowercase in data, printed as 'neutral') when there is no BOS/CHoCH row in cache — it does NOT fall back to the RANGING swing logic used on Pane 01.",
    ],
    note: "Historical structural context from the last scan — not proof price is breaking out right now.",
    related: ["bos", "choch", "ms-struct"],
  },
  "cf-score": {
    key: "cf-score",
    badge: "CONFLUENCE",
    title: "3-Way Confluence Score (0/3 to 3/3)",
    color: "#2dd4bf",
    visual: "chip",
    meaning: [
      "Counts how many of the three condition flags — SCAN, SWEEP and SIGNAL — are true on the newest saved signal row that carries confluence flags.",
    ],
    onThisChart: [
      "Reads the confluence object from the latest row in the cached signals table (not by live-checking lights right now).",
      "Shows 3/3 · AGREE only on futures with a valid default strategy setup, 3/3 · PRESENT on spot when all 3 flags are true, or N/3 otherwise.",
    ],
    note: "Each Run scan REPLACES the signals table for that symbol/timeframe with only fresh signals from the last 20 closed bars — so 0/3 (or a plain count with none stored) means the latest scan saved no recent signal rows.",
    related: ["light-struct", "light-liq", "light-waves", "cf-trade-plan"],
  },
  "cf-trade-plan": {
    key: "cf-trade-plan",
    badge: "TRADE PLAN",
    title: "Trade Plan Row — Spot vs Futures Meaning",
    color: "#f5c542",
    visual: "chip",
    meaning: [
      "Despite its name TRADE PLAN, on the spot feed this row is just a label repeating your spot confluence count — it is NOT an entry, stop loss or target plan.",
    ],
    onThisChart: [
      "On SPOT (XAU/USD) it always reads SPOT · N/3 using the current confluence score from above.",
      "On FUTURES (GC=F) only it runs the default strategy filter: VALID · BULLISH / VALID · BEARISH when that setup passes, otherwise NO TRADE · N/3.",
    ],
    note: "Risk and entry plans never come from this spot row. PO3 and Module 2 have their own rules and cards.",
    related: ["cf-score", "risk-atr", "light-struct"],
  },
  "risk-atr": {
    key: "risk-atr",
    badge: "ATR(14)",
    title: "ATR(14) — Average True Range Volatility",
    color: "#eab308",
    visual: "chip",
    meaning: [
      "Average True Range over 14 periods measures how much price typically moves (in dollars per ounce) per closed candle — a volatility ruler, not a direction forecast.",
    ],
    onThisChart: [
      "The number in bold is current ATR(14) in price dollars and the % beside it is ATR as a share of price.",
      "Independent of PO3 and PO3's stop buffer (which uses 0.1×ATR by default on 1H candles) — this strip uses 14-period ATR from lib/risk.ts.",
    ],
    note: "High ATR means bigger typical swings, which also means stops placed too tight get hit more easily.",
    related: ["risk-dist", "risk-ref", "po3-stop"],
  },
  "risk-ref": {
    key: "risk-ref",
    badge: "Last close",
    title: "Reference Price — Last Closed Price",
    color: "#94a3b8",
    visual: "chip",
    meaning: [
      "The closing price of the last closed candle available to this calculation. It is shown as a reference anchor, NOT a live entry fill.",
    ],
    onThisChart: [
      "Used when no validated futures setup is active so the strip can display pure ATR distance context.",
      "When a valid paper plan IS active, the Entry cell uses this last closed price for display while the paper journal fills hypothetically at the immediate next candle open with slippage.",
    ],
    note: "Live market price may differ — check the live XAU/USD ticker at the top for current spot quotes.",
    related: ["risk-atr", "risk-entry", "risk-dist"],
  },
  "risk-dist": {
    key: "risk-dist",
    badge: "1.5×ATR",
    title: "1.5 × ATR Distance (Volatility vs Stop)",
    color: "#ff5f7e",
    visual: "chip",
    meaning: [
      "One and a half times the current ATR(14) — equal to STOP_ATRS = 1.5 in lib/strategies.ts.",
    ],
    onThisChart: [
      "On the volatility-only strip (no valid trade) it shows that distance and its % of price purely as volatility info — NOT a recommended stop.",
      "On a valid paper plan, Stop · 1.5 ATR places a stop 1.5×ATR beyond the reference price in the direction opposite the trade (below entry for BULLISH, above entry for BEARISH).",
    ],
    note: "Distance is in dollars per ounce; multiply by position size for money at risk.",
    related: ["risk-atr", "risk-tp", "risk-entry"],
  },
  "risk-entry": {
    key: "risk-entry",
    badge: "Entry",
    title: "Paper Plan Entry (Research Reference)",
    color: "#22c55e",
    visual: "chip",
    meaning: [
      "Reference entry price for a validated Account 04 strategy setup — shown for research comparison only.",
    ],
    onThisChart: [
      "Only appears when plan.valid is true (default strategy passed all its rules on closed candles, symbol futures GC=F).",
      "Equals the last closed price on screen, but the paper journal's actual simulated fill is the immediate next candle open plus adverse slippage.",
    ],
    note: "Not a broker order or guaranteed fill. Realized/paper results belong in Strategy Lab.",
    related: ["risk-ref", "risk-dist", "risk-tp"],
  },
  "risk-tp": {
    key: "risk-tp",
    badge: "TP1–3",
    title: "Take-Profit Reference Ladder (TP1, TP2, TP3)",
    color: "#22c55e",
    visual: "chip",
    meaning: [
      "Three hypothetical target prices spaced at multiples of the initial 1.5×ATR risk distance from the reference entry.",
    ],
    onThisChart: [
      "TP1 is 1× the risk distance from entry (reward:risk 1:1), TP2 is 2× (1:2) and TP3 is 3× (1:3), measured above entry for bullish plans and below for bearish.",
      "The small text under each price shows that risk multiple (R:R) — note strategy accounts in Strategy Lab use a common 2R exit.",
    ],
    note: "Research reference levels only — not limit orders placed for you.",
    related: ["risk-dist", "risk-entry", "sl-pnl"],
  },
  "po3-open": {
    key: "po3-open",
    badge: "O",
    chipLabel: "O open",
    title: "Session Open (O)",
    color: "#94a3b8",
    visual: "dot",
    meaning: [
      "The anchor price of the Power of 3 session — the open of the first 1H candle at the session open hour you chose (default 00:00 in the selected timezone).",
    ],
    onThisChart: [
      "Grey O dot marks the session open candle and open price in the side card ('Open').",
      "Session open is measured in the timezone shown in PO3 settings (default UTC, selectable America/New_York etc.) — and must be earlier than your entry hour.",
    ],
    note: "PO3 always runs on 1H candles so session open and entry-hour timestamps are exact.",
    related: ["po3-bias", "po3-a", "po3-candles"],
  },
  "po3-bias": {
    key: "po3-bias",
    badge: "Bias",
    title: "PO3 Session Bias (Opening Drive)",
    color: "#f5c542",
    visual: "chip",
    meaning: [
      "Directional lean decided from the first few CLOSED candles after session open (default 3 closed 1H candles, called biasBars).",
    ],
    onThisChart: [
      "bullish when the biasBars-th candle closes above the session open price — expected path Open > Low > High (first dips down, then rises).",
      "bearish when it closes below session open — expected path Open > High > Low (first rallies up, then drops).",
      "If it closes exactly at session open, bias is neutral and status becomes NO TRADE (expected path Open > range).",
    ],
    note: "Counter-bias moves that break the wrong side instead are treated as bias conflicts, never as entries.",
    related: ["po3-open", "po3-a", "po3-status"],
  },
  "po3-status": {
    key: "po3-status",
    badge: "Status",
    title: "PO3 Session Status Labels",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "Where the latest session stands inside the PO3 step-by-step checklist — decided on closed candles only (plus clearly marked forming checks).",
    ],
    onThisChart: [
      "WAITING / WATCHING: still building opening bias or accumulation range (before M).",
      "SETUP READY: M is reclaimed on a closed candle, but the entry candle has not opened/closed yet — NOT a position yet. ENTRY MARKED: closed-candle entry recorded.",
      "D CONFIRMED: distribution target side closed beyond A range; INVALIDATED: price hit sweep stop before entry; NO TRADE: no valid setup; BIAS CONFLICT: opposing sweep instead of bias direction.",
    ],
    note: "Even ENTRY MARKED is a research signal record — the card says explicitly it is not a live order.",
    related: ["po3-bias", "po3-entry", "po3-d"],
  },
  "po3-a": {
    key: "po3-a",
    badge: "A",
    chipLabel: "A accum.",
    title: "Accumulation (A) and A Range Box",
    color: "#60a5fa",
    visual: "zone",
    meaning: [
      "The sideways trading range built after the opening drive — the box whose high and low price later manipulates away from and then trades back through.",
    ],
    onThisChart: [
      "Needs the set number of CLOSED overlapping bars (default 4, called accumulationBars) inside a total width between min and max ATR multiples (default 0.1 to 2.5 × ATR(14)) with no missing candles.",
      "Blue shaded box is that range; 'A range' in facts prints its low – high prices (Range target in trade card is its high for longs, low for shorts).",
    ],
    note: "A only becomes confirmed on closed candles — ranges that fail width rules are not confirmed.",
    related: ["po3-bias", "po3-m", "po3-target"],
  },
  "po3-m": {
    key: "po3-m",
    badge: "M",
    chipLabel: "M / M?",
    title: "Manipulation Sweep (M) and Pending M?",
    color: "#f59e0b",
    visual: "dot",
    meaning: [
      "The 'Judas' move: price breaks out of the accumulation range on the side OPPOSITE to the bias (below A low for bullish bias, above A high for bearish bias) to sweep stops.",
    ],
    onThisChart: [
      "M (solid amber circle 'M · L' or 'M · H') is recorded when an expected-side wick breaks A — the first sweep break registers M.",
      "M? (grey dot, often labelled M? · L/H) is PENDING: a forming or unconfirmed sweep from live/forming candle data. It never counts as confirmed M.",
      "'M sweep' in facts shows the sweep price and time (tagged pending when unconfirmed); 'Sweep extreme' is the furthest wick price of that move.",
    ],
    note: "M alone is NOT an entry — it needs a separate confirmed reclaim (R) and still respects the entry hour gate.",
    related: ["po3-a", "po3-r", "po3-stop"],
  },
  "po3-r": {
    key: "po3-r",
    badge: "R",
    chipLabel: "R / R?",
    title: "Reclaim (R) and Pending R?",
    color: "#f5c542",
    visual: "chip",
    meaning: [
      "Reclaim means price snaps BACK inside the accumulation range after the sweep — closing back above A's low for bullish setups or back below A's high for bearish setups.",
    ],
    onThisChart: [
      "Confirmed R is a square marker labelled R and a time/price in the Reclaim row: bullish needs a closed bar close > A low; bearish needs closed bar close < A high.",
      "R? or 'forming / pending' (Reclaim fact 'pending' wording / 'Awaiting close') means current price is past the reclaim level but the candle has NOT closed yet.",
    ],
    note: "A forming candle touching back inside never confirms reclaim. Entry is evaluated only after the reclaim close.",
    related: ["po3-m", "po3-entry", "po3-stop"],
  },
  "po3-d": {
    key: "po3-d",
    badge: "D",
    chipLabel: "D distrib.",
    title: "Distribution (D) — Confirmed Move Away",
    color: "#2dd4bf",
    visual: "dot",
    meaning: [
      "The directional move in the bias direction after the sweep and reclaim — the payoff leg of Power of 3.",
    ],
    onThisChart: [
      "D CONFIRMED (phases card) when a closed candle from the manipulation position onward CLOSES beyond the far side of A: above A's high for bullish, below A's low for bearish.",
      "Teal D circle (pink/teal matching bias) marks that bar. If entry happened on the exact same bar, the arrow says LONG · D or SHORT · D.",
    ],
    note: "Code comment: 'D has its own timestamp/price/status and never rewrites M or the entry' — D is confirmation of the move, not the entry trigger itself.",
    related: ["po3-entry", "po3-target", "po3-status"],
  },
  "po3-entry": {
    key: "po3-entry",
    badge: "Entry",
    chipLabel: "Entry",
    title: "PO3 Entry — Closed-Candle Next-Open Rule",
    color: "#2dd4bf",
    visual: "arrowUp",
    meaning: [
      "PO3 enters at the OPEN price of a specific 1H candle after reclaim is confirmed — never at some arbitrary live price and never on a forming candle.",
    ],
    onThisChart: [
      "Entry is gated by your entry hour (default 10:00 in selected timezone): eligible candle time = later of (reclaim candle close time) and scheduled entry time.",
      "Price recorded is entryBar.open. Label 'entry-window open' = entered right at scheduled entry hour open when reclaim finished by then; 'next-candle open' = later candle open after reclaim.",
    ],
    note: "The code refuses to skip a missing or not-yet-closed entry candle — and price breaking the sweep stop before entry makes it INVALIDATED with no trade.",
    related: ["po3-r", "po3-stop", "po3-target"],
  },
  "po3-stop": {
    key: "po3-stop",
    badge: "Stop",
    chipLabel: "Stop",
    title: "Sweep Stop and Stop Buffer",
    color: "#ff5f7e",
    visual: "dashed",
    meaning: [
      "The invalidation price for a PO3 setup — placed just beyond the furthest extreme of the manipulation sweep.",
    ],
    onThisChart: [
      "Formula: sweep extreme MINUS stopBufferAtr × ATR for longs, PLUS stopBufferAtr × ATR for shorts. Default buffer is 0.1×ATR (shown in footer as sweep extreme ± buffer).",
      "Red dashed line on latest levels and Stop / Sweep stop values. If price trades through this stop before the eligible entry candle, session is invalidated.",
    ],
    note: "'Sweep stop' on a trade-less session is only the level where the setup would be cancelled — it is not an order to buy.",
    related: ["po3-m", "po3-entry", "po3-risk"],
  },
  "po3-target": {
    key: "po3-target",
    badge: "Range target",
    chipLabel: "Target",
    title: "PO3 Range Target",
    color: "#f5c542",
    visual: "dashed",
    meaning: [
      "The target price is the far side of the accumulation box in the direction of your trade — the expected distribution destination.",
    ],
    onThisChart: [
      "For LONG (bullish bias): accumulation high. For SHORT (bearish bias): accumulation low.",
      "Shown as the dotted gold RANGE TARGET line and 'Range target' in the trade card. If that price is not ahead of entry price (e.g. entry already past it), target is null and shows —.",
    ],
    note: "A logical range target from the model's geometry, not a promise price reaches it.",
    related: ["po3-a", "po3-risk", "po3-d"],
  },
  "po3-risk": {
    key: "po3-risk",
    badge: "Risk",
    title: "Risk Distance (Entry to Stop)",
    color: "#fb7185",
    visual: "chip",
    meaning: [
      "How far price would have to move against the hypothetical entry to hit the sweep stop, measured in dollars per ounce of gold.",
    ],
    onThisChart: [
      "Formula in code: risk = absolute value of (entryBar.open − stop) — price distance per ounce, not a % of your account.",
      "Can also be read against Range target (range target − entry) to compare reward vs this risk distance.",
    ],
    note: "This card is a rules-based historical signal map — position sizing and real account risk are not computed here.",
    related: ["po3-stop", "po3-entry", "po3-target"],
  },
  "po3-candles": {
    key: "po3-candles",
    badge: "Candles",
    title: "Closed Candles, Forming Count and Snapshot",
    color: "#94a3b8",
    visual: "chip",
    meaning: [
      "Shows how many 1H candles used for PO3 have fully finished (closed) versus how many are still open on screen (forming), plus when the data snapshot is taken.",
    ],
    onThisChart: [
      "Candles row reads 'N closed · M forming'. Phases A/M/D, reclaim, stops and entries are confirmed from closed candles only.",
      "Data snapshot (or Cached snapshot on historical fallback) is the result's reference time in the selected timezone; forming bars only feed pending (?) values.",
    ],
    note: "Cached snapshot mode means current PO3 is unavailable — cached pending values are stale and not live signals.",
    related: ["po3-open", "po3-m", "po3-status"],
  },
  "m2-timezones": {
    key: "m2-timezones",
    badge: "Clocks",
    title: "Clocks: New York, UTC and Borama",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "Module 2 is anchored to New York's clock — not to Borama time and not to a fixed UTC offset.",
    ],
    onThisChart: [
      "America/New_York uses daylight saving automatically (EST = UTC−5 in winter, EDT = UTC−4 in summer). Borama uses Africa/Mogadishu (fixed UTC+3 all year, never changes for DST).",
      "Borama is 8 hours ahead of New York in winter (EST) and 7 hours ahead in summer (EDT). 12:00 noon in New York = 20:00 in Borama in winter, 19:00 in Borama in summer.",
    ],
    note: "Always check the Borama column in the session map below for today's exact local cutoff times.",
    related: ["m2-windows", "m2-phase", "m2-lunch"],
  },
  "m2-phase": {
    key: "m2-phase",
    badge: "Phase",
    title: "Module 2 Session Phase",
    color: "#a78bfa",
    visual: "chip",
    meaning: [
      "Which part of the New York trading-day schedule the selected simulation clock is in right now — five named phases based on cutoffs on trading day (NY date).",
    ],
    onThisChart: [
      "pre-asian: before 19:00 NY on the previous calendar evening. asian: 19:00–00:00 NY (building the Asian range).",
      "judas: 00:00 NY up to the Judas cutoff hour (default 05:00 NY). distribution: after Judas cutoff up to lunch hour (default 12:00 NY). after-lunch: at or after lunch hour (default 12:00 NY).",
    ],
    note: "The 4th clock card uses wall-clock/simulation time label shown beside it, while the sim-as-of time inside the card is what actually drives closed-bar decisions.",
    related: ["m2-timezones", "m2-windows", "m2-day-trade"],
  },
  "m2-windows": {
    key: "m2-windows",
    badge: "Windows",
    title: "NY / UTC / Borama Session Map",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "Side-by-side clock times for each stage of the day — in New York, UTC and your Borama time — so you do not have to convert mentally.",
    ],
    onThisChart: [
      "Asian / Accumulation: 19:00–00:00 NY on the PREVIOUS calendar day shown in brackets (for Monday's dayKey, Asian is Sunday 19:00 NY to Monday 00:00 NY).",
      "Daily Open midO is 00:00 NY on the trading date. Manipulation / Judas runs 00:00 NY to your chosen Judas end hour (default 05:00 NY).",
    ],
    note: "Times are calculated with New York's timezone database, so UTC and Borama times shift by 1 hour when US daylight saving switches.",
    related: ["m2-timezones", "m2-ar", "m2-lunch"],
  },
  "m2-ar": {
    key: "m2-ar",
    badge: "ARH / ARL",
    chipLabel: "ARH / ARL",
    title: "Asian Range (ARH, ARL, Width and Bars)",
    color: "#38bdf8",
    visual: "band",
    meaning: [
      "The high and low price band formed during the Asian session between 19:00 New York on the previous calendar day and 00:00 New York on the trading day.",
    ],
    onThisChart: [
      "ARH = highest high of closed 5m bars in that 19:00–00:00 NY window; ARL = lowest low. AR width = ARH minus ARL in $/oz.",
      "Asian 5m bars shows closed bars counted vs the minimum of 60 required (turns green when ≥ 60). The blue shaded box on the chart is the same Asian range.",
    ],
    note: "Honest caveat shown in the panel: 19:00–00:00 NY is a 3rd-party ICT tutorial convention — the PDF itself never states Asian clock hours, and ≥60 bars is our data-coverage proxy.",
    related: ["m2-mido", "m2-windows", "m2-quiet"],
  },
  "m2-mido": {
    key: "m2-mido",
    badge: "midO",
    chipLabel: "midO (O)",
    title: "Midnight Open Price — O / midO (00:00 NY)",
    color: "#f59e0b",
    visual: "line",
    meaning: [
      "midO (called O in the PDF) is the Daily Open price — the open price of the 5-minute candle that starts at 00:00 midnight New York time on the trading date.",
    ],
    onThisChart: [
      "Drawn as a solid orange horizontal line titled O (00:00 NY) and shown in the kv strip as midO (00:00).",
      "Many rules check which side of O price is on or whether Judas crosses O counter-bias (e.g. low < midO for longs, high > midO for shorts). If that 00:00 bar has not closed in the dataset yet, midO is unavailable.",
    ],
    note: "New York midnight (00:00 NY) is not 00:00 Borama and not 00:00 UTC.",
    related: ["m2-windows", "m2-ar", "m2-judas"],
  },
  "m2-daily-bias": {
    key: "m2-daily-bias",
    badge: "Daily Bias",
    title: "Daily Bias — Direction and Sources",
    color: "#a78bfa",
    visual: "chip",
    meaning: [
      "Which way Module 2 wants to trade today (BULLISH or BEARISH). The community PDF leaves Daily Bias to your own higher-timeframe read and gives NO formula — so the panel offers 4 explicit sources, 3 of them labelled proxies.",
    ],
    onThisChart: [
      "prev-daily (default proxy D): prior Mon–Fri weekday's NY 00:00–24:00 close vs open (needs ≥60 closed 5m bars; O == C doji gives no bias).",
      "prev-4h (proxy): last closed NY-aligned 4H bucket close vs the previous 4H bucket close (each needs ≥6 closed 5m bars before midnight).",
      "d4h-agree: trades only if D and 4H directions match — otherwise NO BIAS — NO TRADE. manual: you tap Bullish or Bearish yourself.",
    ],
    note: "Without a non-null biasDirection, BOTH Stophunt and FVG branches fail eligibility — you will see that listed under NOT ELIGIBLE reasons.",
    related: ["m2-mido", "m2-pools", "m2-day-trade"],
  },
  "m2-pools": {
    key: "m2-pools",
    badge: "Pools",
    chipLabel: "Pools",
    title: "Liquidity Pools and ’Swept in Asian?’",
    color: "#fb923c",
    visual: "dashed",
    meaning: [
      "Reference high/low levels from earlier sessions or days where stop orders tend to sit — the pools Module 2 checks for Asian quietness or Asian sweeps.",
    ],
    onThisChart: [
      "PDH / PDL = prior Mon–Fri WEEKDAY's 00:00–24:00 New York high/low (e.g. Friday for Monday — not UTC day like Pane 02's PDH).",
      "Prev London 02–05 NY = prior weekday 02:00–05:00 NY (needs ≥20 bars); Prev NY 07–16 NY = prior weekday 07:00–16:00 NY (needs ≥60 bars).",
      "Prior Mon–Sun week H/L = last Mon–Sun week H/L (Mon 00:00 NY to this Mon 00:00 NY, needs ≥60 bars) — our proxy for Weekly H/L, shown as a reference pool.",
      "Swept in Asian?: 'H swept' (orange) when Asian high ARH went above pool high; 'L swept' when Asian low ARL went below pool low; 'None' when neither.",
      "Small grey text under each pool name prints its exact source date/window.",
    ],
    note: "On the 5m chart these pools are dotted/dashed reference lines — hovering/tapping them here explains how they are measured.",
    related: ["m2-ar", "m2-quiet", "m2-fvg-pools"],
  },
  "m2-stophunt": {
    key: "m2-stophunt",
    badge: "Stophunt",
    title: "Branch 1 · Stophunt / Turtle Soup",
    color: "#22d3ee",
    visual: "chip",
    meaning: [
      "Branch 1 of Module 2 for when the Asian session stays quiet — price later sweeps the Asian low/high during Judas (after midnight) and then turns back in the direction of Daily Bias.",
    ],
    onThisChart: [
      "Eligibility checklist (ELIGIBLE vs NOT ELIGIBLE): Asian session finished with ≥60 closed 5m bars, Daily Bias set, 00:00 midO bar closed, Asian did NOT sweep your selected 'quiet' pools.",
      "Once eligible, the trade simulation ALSO requires Judas (00:00 up to Judas cutoff) to sweep ARL for bullish bias or ARH for bearish bias — plus your chosen trigger and optional open cross.",
    ],
    note: "The PDF's Stophunt/Turtle Soup details and Chapter 8 examples were JPG images unavailable to us — entry triggers here are labelled proxies.",
    related: ["m2-quiet", "m2-st-trigger", "m2-judas"],
  },
  "m2-st-trigger": {
    key: "m2-st-trigger",
    badge: "Trigger",
    title: "Stophunt Trigger: 5m MSS vs Turtle Soup",
    color: "#22d3ee",
    visual: "chip",
    meaning: [
      "What closed 5m event fires the entry once Judas has swept Asian liquidity — you can switch between our two explicit proxy definitions.",
    ],
    onThisChart: [
      "5m MSS close (proxy default): after Judas swept Asian extreme, a CLOSED 5m bar closes in bias direction beyond the prior 3 contiguous closed 5m bars — bullish close > highest high of the 3 prior bars; bearish close < lowest low of the 3 prior bars.",
      "Turtle Soup close back inside AR (proxy): after Judas broke Asian H/L, a closed 5m bar closes back INSIDE the Asian range (close > ARL for longs, close < ARH for shorts). PDF marks Turtle Soup for experienced traders.",
      "When both fire, market entry is at the immediate next contiguous 5m bar OPEN (missing/non-contiguous next bar = no trade).",
    ],
    note: "Both trigger formulas are our backtest proxies because the exact PDF diagram mechanics were image-only.",
    related: ["m2-stophunt", "m2-ar", "m2-sl"],
  },
  "m2-quiet": {
    key: "m2-quiet",
    badge: "Quiet Asian",
    title: "Stophunt Pool Filter — Asian Must Stay Quiet",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "Pools you tick here are NOT allowed to be swept during the Asian session (19:00–00:00 NY) if you want Stophunt to be eligible.",
    ],
    onThisChart: [
      "For a pool group, 'quiet' means Asian high did not exceed its high AND Asian low did not drop below its low (ARH ≤ pool high and ARL ≥ pool low). On the PDH / PDL group that checks both PDH and PDL stayed intact.",
      "Default ticked group is PDH / PDL only — because the panel's help notes say Asian crosses London 02–05 or NY 07–16 levels about 46–59% of days, making multi-pool quiet too rare.",
    ],
    note: "This is the OPPOSITE requirement from Branch 2 (FVG), which WANTS a liquidity pool swept during Asian.",
    related: ["m2-pools", "m2-stophunt", "m2-fvg-pools"],
  },
  "m2-judas": {
    key: "m2-judas",
    badge: "Judas",
    title: "Judas Window, Open Cross and Judas Extreme",
    color: "#f59e0b",
    visual: "dot",
    meaning: [
      "Judas is the counter-bias move after 00:00 midnight New York where price runs stops (like running below Asian low for a bullish day) before the real directional move.",
    ],
    onThisChart: [
      "Judas window runs from 00:00 NY to your Judas cutoff hour (judasEndHour, default 05:00 NY — shown in Session map and clock map).",
      "Judas extreme = lowest 5m LOW (for bullish) or highest 5m HIGH (for bearish) recorded on closed 5m bars in that Judas window up to trigger.",
      "Require counter-bias cross of Daily Open O (default ON): during Judas price must also wick across midO against bias direction first — for longs low < midO, for shorts high > midO — as well as sweeping Asian ARL (longs) or ARH (shorts).",
    ],
    note: "Stophunt signals must still be confirmed on closed 5m bars by the Judas cutoff; late triggers do not count.",
    related: ["m2-mido", "m2-st-trigger", "m2-sl"],
  },
  "m2-fvg-zone": {
    key: "m2-fvg-zone",
    badge: "FVG",
    chipLabel: "FVG zone",
    title: "FVG Zone and Displacement Model (Branch 2)",
    color: "#a78bfa",
    visual: "zone",
    meaning: [
      "Branch 2 of Module 2 for when Asian ALREADY swept a liquidity pool — it looks for a Fair Value Gap (FVG) to enter on a retrace back in the direction of Daily Bias.",
    ],
    onThisChart: [
      "Branch is ELIGIBLE when: Asian is finished (≥60 bars), Daily Bias set, midO closed, and Asian swept a chosen pool (on counter-bias side by default).",
      "Zone math (3 candles on 5m/15m/30m — your FVG timeframe): bullish FVG when bar 3 low > bar 1 high and bar 2 closed up → box runs from bar 1 high (lo) to bar 3 low (hi).",
      "Bearish FVG is the mirror: bar 3 high < bar 1 low and bar 2 closed down → box runs from bar 3 high (lo) to bar 1 low (hi).",
      "The FVG info box above shows the chosen FVG candidate: must be on bias side of O (bullish lo ≤ midO, bearish hi ≥ midO), not closed through before midnight, and closest to midO among candidates.",
      "The shaded FVG box and dashed CE line on the 5m chart draw when the FVG branch is eligible (with selectedFvg); the side info box can show a candidate even when a pool/bias filter is still failing.",
    ],
    note: "Zone / Width / Confirmed at bullets refer to the selected zone on your chosen timeframe — smaller 15m/30m zones can form wider boxes than 5m ones.",
    related: ["m2-fvg-pools", "m2-ce", "m2-fvg-entry", "m2-premidnight"],
  },
  "m2-fvg-entry": {
    key: "m2-fvg-entry",
    badge: "FVG entry",
    title: "FVG Entry Mode — MSS vs Limit at CE",
    color: "#67e8f9",
    visual: "chip",
    meaning: [
      "How the FVG branch turns a retrace into an entry price — using market-style confirmation or a resting limit at the midpoint.",
    ],
    onThisChart: [
      "Mode 1 — MSS market (proxy default): during Judas (00:00 to cutoff) price wicks into the FVG (and crosses midO counter-bias when toggle on), then a closed 5m bar prints an MSS close.",
      "MSS fill = next contiguous closed 5m bar's OPEN price (same market-entry timing as Stophunt).",
      "Mode 2 — Limit at CE (proxy): order arms at the close of the first closed 5m bar in Judas whose wick crosses midO counter-bias, then rests at midpoint CE = (lo + hi) / 2.",
      "Limit never fills on its arming bar and cancels unfilled at the Judas cutoff hour (default 05:00 NY).",
    ],
    note: "Both fill mechanics are disclosed backtest proxies — forming 5m bars never fill or confirm them.",
    related: ["m2-fvg-zone", "m2-ce", "m2-judas", "m2-entry"],
  },
  "m2-ce": {
    key: "m2-ce",
    badge: "CE (mid)",
    chipLabel: "CE mid",
    title: "CE (mid) — Consequent Encroachment",
    color: "#67e8f9",
    visual: "dashed",
    meaning: [
      "CE is short for Consequent Encroachment — the exact 50% midpoint of the Fair Value Gap zone, halfway between its lower and upper edge.",
    ],
    onThisChart: [
      "Formula in code: mid = (lo + hi) / 2. Width is hi − lo (in $/oz).",
      "Drawn as a dashed cyan/pink line titled FVG (timeframe) CE on the 5m chart — cyan-ish for bullish FVG, pink-ish for bearish.",
    ],
    note: "Price touching CE does not guarantee an entry on its own — the chosen entry mode rules (MSS or armed limit) still apply.",
    related: ["m2-fvg-zone", "m2-fvg-entry", "m2-sl"],
  },
  "m2-fvg-pools": {
    key: "m2-fvg-pools",
    badge: "Sweep pools",
    title: "FVG Pools — Asian Must Sweep Liquidity",
    color: "#fb923c",
    visual: "chip",
    meaning: [
      "Pools ticked here are the ones Asian SHOULD take out (sweep) before midnight for Branch 2 (FVG Displacement Model) to be eligible.",
    ],
    onThisChart: [
      "Default setting (EITHER side OFF): checks the COUNTER-bias side of each selected pool — for bullish bias it checks Asian low broke below pool low (ARL < pool low); for bearish bias it checks Asian high broke above pool high (ARH > pool high).",
      "Allow EITHER side pool swept in Asia (ON): accepts either ARH > pool high OR ARL < pool low during Asian — panel notes PDF lists pool names without specifying which side to sweep.",
      "Requires pools group selected (0 selected fails eligibility) and pool levels available from enough prior bars.",
    ],
    note: "Different from Stophunt, which wants Asian NOT to take out its quiet pools.",
    related: ["m2-pools", "m2-fvg-zone", "m2-quiet"],
  },
  "m2-premidnight": {
    key: "m2-premidnight",
    badge: "Pre-midnight",
    title: "Pre-Midnight FVG Touch Warning and Skip",
    color: "#f59e0b",
    visual: "chip",
    meaning: [
      "Flags when price already wicked back into the selected FVG between its confirmation and 00:00 New York midnight (i.e. before the NY trading day officially begins).",
    ],
    onThisChart: [
      "Check: a closed bar after the FVG's 3rd candle closed (b3Close) and before midnight had a wick overlapping the zone (bar low ≤ hi and bar high ≥ lo). Also reports pre-midnight extreme and whether it pierced the FAR edge (low < lo bull / high > hi bear).",
      "The PDF gives NO pre-midnight touch rule — so by default (switch OFF) it is ONLY a warning banner and is NOT a pass/fail filter.",
      "Turn ON 'Skip FVGs...' (our optional filter) to reject those candidates from being chosen — the reason list shows 'already wick-tapped pre-midnight (skipped by setting)' when it filters one out.",
    ],
    note: "This warning only appears when an FVG candidate exists and was pre-midnight wick-tapped.",
    related: ["m2-fvg-zone", "m2-ce", "m2-fvg-entry"],
  },
  "m2-sl": {
    key: "m2-sl",
    badge: "SL",
    chipLabel: "SL stop",
    title: "Stop Loss (SL), ATR Buffer and Risk ($/oz)",
    color: "#ef4444",
    visual: "dashed",
    meaning: [
      "Where a Module 2 hypothetical trade is cut for a loss, and how wide the initial risk is in dollars per ounce.",
    ],
    onThisChart: [
      "Stophunt ALWAYS uses Judas extreme ∓ buffer (minus buffer for longs, plus for shorts). FVG branch uses your 'SL anchor' dropdown: 'judas-extreme' (backtest default) or 'fvg-edge' = FVG far edge (lo for bullish, hi for bearish) ∓ buffer.",
      "Buffer = SL buffer multiplier (default 0.5) × 5m ATR(14) on closed 5m bars. ATR at signal in the trade card is that 5m ATR value when the signal happened.",
      "Initial SL = fixed stop price for that trade; Risk ($/oz) = |entry price − initial SL| (per ounce). Within each 5m bar the model tests SL FIRST before targets (conservative 'SL-first').",
    ],
    note: "The PDF's FVG stop-loss clause is cut off mid-sentence — FVG SL anchor choice and buffer size are disclosed choices/proxies, not verbatim PDF rules.",
    related: ["m2-judas", "m2-entry", "m2-net-r"],
  },
  "m2-targets": {
    key: "m2-targets",
    badge: "Targets",
    chipLabel: "Targets",
    title: "Targets, Ch 11 Partials and Gold ’Pip’ Scale",
    color: "#22c55e",
    visual: "chip",
    meaning: [
      "Where profits are taken on the hypothetical trade. Chapter 11 lists partial ideas, but XAU's 'pip' size is never defined in the PDF — so dollar-per-ounce sizes are chosen explicitly.",
    ],
    onThisChart: [
      "ch11 ladder (default): closes 25% at tp1Usd and the rest (75%) at tp2Usd — from PDF quotes '20–30 pips close 25%' and '40–50 pips' (midpoints 25p & 45p). Preset A: 1 pip = $0.10 gives +$2.5 / +$4.5 per oz. Preset B: 1 pip = $1.00 gives +$25 / +$45 per oz.",
      "liquidity pool mode: 100% exits at the NEAREST pool ahead of entry (simple proxy — PDF lists Asia H/L, PDH/PDL, Weekly H/L without exact partial shares); else SL or lunch.",
      "adr5 mode: 70% off at midO ± ADR(5), where ADR(5) here = mean H−L of the prior 5 Mon–Fri NY days (approximation — PDF's TradingView purple-band formula is not in the PDF).",
      "fixed-r mode: exits at the fixed R multiple you type (for backtest comparison).",
    ],
    note: "Panel's own research note: $25/$45 targets with ~$8 stops gave ~21% win rate in backtest, while tiny $2.5/$4.5 partials can hit often yet still lose after ~$8 stops. 1 standard lot = 100 oz ($X/oz = $100×X on 1 lot before costs).",
    related: ["m2-sl", "m2-lunch", "m2-net-r"],
  },
  "m2-lunch": {
    key: "m2-lunch",
    badge: "Lunch",
    chipLabel: "Lunch flat",
    title: "Lunch Exit Rule — Close by 12:00 NY",
    color: "#f43f5e",
    visual: "chip",
    meaning: [
      "Ch 11's intraday flat rule: do not hold leftover position past lunch (12 noon New York time) if the main target has not been hit.",
    ],
    onThisChart: [
      "PDF quote shown in the panel: 'if your trade target is still not hit by 12 aim to close it'.",
      "Engine rule: closes any remaining fraction at the last closed 5m candle close BEFORE exitHour (default 12:00 NY → the 11:55 bar close).",
      "12:00 NY = 17:00 UTC = 20:00 Borama in winter (EST); 16:00 UTC = 19:00 Borama in summer (EDT). Exact converted times for today are in the Session map table.",
    ],
    note: "Markers labelled 'Lunch flat' on the 5m chart show closed-bar legs exited by this rule.",
    related: ["m2-windows", "m2-timezones", "m2-targets"],
  },
  "m2-cost": {
    key: "m2-cost",
    badge: "Cost",
    title: "Cost Model — Round-Trip Cost ($/oz)",
    color: "#eab308",
    visual: "chip",
    meaning: [
      "A flat cost assumption (spread + commission equivalent in dollars per ounce) subtracted from the simulated profit of a trade so results do not assume zero friction.",
    ],
    onThisChart: [
      "In today's trade card the label Cost model shows −$X/oz once: lib/module2.ts computes net move per oz = gross move per oz − costPerOz (subtracted ONCE for the trade, not multiplied by remaining share).",
      "Today's card and default backtest use the costPerOz field (default option $0.45/oz). The Backtest card also has quick buttons $0 cost, $0.30/oz cost (the $0.30 used in the 16-month reference study) and $0.50/oz.",
    ],
    note: "Changing this assumption changes Net R — higher costs reduce net R on every trade.",
    related: ["m2-net-r", "m2-backtest", "m2-targets"],
  },
  "m2-net-r": {
    key: "m2-net-r",
    badge: "Net R",
    title: "Net R, Mark Price and Remaining Position",
    color: "#22c55e",
    visual: "chip",
    meaning: [
      "R measures profit or loss in units of the trade's initial risk — how much you made (or lost) compared to how much you originally risked to SL.",
    ],
    onThisChart: [
      "Formula: Net R = net move per oz ÷ riskUsd, where riskUsd = |entry − initial SL|. Positive means profit after the cost assumption.",
      "Gross move per oz = sum over booked exit legs of (share % × direction × leg profit per oz) PLUS (still-remaining share × direction × (last closed 5m mark price − entry)) if the trade is still OPEN.",
      "Mark / Avg exit box: while open, shows last closed 5m close used to mark leftover position; once closed, shows weighted average exit price. Status / Remaining shows how much % of position is left (or why it closed).",
    ],
    note: "Open trades are marked to last CLOSED 5m candle — forming candles are never used.",
    related: ["m2-cost", "m2-sl", "m2-lunch"],
  },
  "m2-entry": {
    key: "m2-entry",
    badge: "Entry",
    chipLabel: "Entry",
    title: "Module 2 Entry Fill and Resting Limit Orders",
    color: "#22c55e",
    visual: "arrowUp",
    meaning: [
      "How and when the engine's simulated buy/sell price is recorded — always from CLOSED 5m candles with explicit next-bar or limit mechanics.",
    ],
    onThisChart: [
      "Market-style entries (Stophunt MSS/Turtle Soup or FVG MSS) enter at the immediate next contiguous 5m candle's OPEN after the signal bar closes — entry price = entry bar open, and Entry bar (NY) shows that bar's NY open–close time window.",
      "Limit entries rest at CE price; they only fill on LATER bars (never on the bar that armed them) and cancel unfilled at the Judas cutoff hour. If next 5m open gaps past the stop anchor, code logs 'Next 5m open gapped past stop anchor; no trade taken.'",
      "Entry style in the trade card says which method produced the trade (e.g. market at next 5m open vs FVG limit). Green 'Entry ...' line/marker on chart = filled entry.",
    ],
    note: "All of this is a simulation on spot 5m bars — no real orders are placed at any broker.",
    related: ["m2-sl", "m2-day-trade", "m2-fvg-entry"],
  },
  "m2-day-trade": {
    key: "m2-day-trade",
    badge: "Day trade",
    title: "Day’s Trade and Max One Trade Per Day",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "The single simulated trade chosen for the selected New York trading day, combining whichever model(s) you enabled.",
    ],
    onThisChart: [
      "Rule: max 1 ENTERED trade per NY trading day. When 'Branches enabled' is 'Both', the engine takes whichever branch enters FIRST (earliest entry time) and skips the other for the day's combined trade.",
      "BranchOutcome inside each branch card shows that branch's own separate simulation (labelled branch-only signal when another branch took today's slot).",
      "Branch / side shows which model was used and LONG or SHORT (bullish = LONG, bearish = SHORT). statusLabel / summaryReason at top explains why no trade happened on days without one.",
    ],
    note: "Historical/simulated day record on closed 5m bars — not a live position you hold right now.",
    related: ["m2-stophunt", "m2-fvg-zone", "m2-entry"],
  },
  "m2-backtest": {
    key: "m2-backtest",
    badge: "Backtest",
    title: "Module 2 Backtest and Small-Sample Warning",
    color: "#f59e0b",
    visual: "chip",
    meaning: [
      "Runs this exact Module 2 engine over the closed 5m bars currently loaded in the browser — to see how the rules played out recently with a chosen cost assumption.",
    ],
    onThisChart: [
      "Runs client-side ONLY when you click Run backtest (never on page mount or tab switch). Window covers last COMPLETE trading days in loaded Twelve Data history — roughly 2–4 recent trading weeks (up to ~5,000 bars), far too short for statistical confidence.",
      "Results show days tested, trades taken, win rate (net > 0%), mean net R per trade, total net R and max drawdown in R, plus reasons for no-trade days. Cost buttons pick $0, $0.30 or $0.50 per oz.",
      "Reference study context from our own notes: in a prior 16-month MT5 5m study (N=346 weekdays, Jan 2025–May 2026), 0 out of 90 PO3 combos with at least 10 trades had a 95% confidence interval above zero at $0.30/oz cost (at $0 cost only 1/90 did).",
    ],
    note: "Prior notes quoting ARH 3687.86 / pre-midnight 3670.13 used Twelve Data 1H bars — 5m bars here can have slightly different highs and lows.",
    related: ["m2-cost", "m2-net-r", "sl-pf"],
  },
  "sl-winrate": {
    key: "sl-winrate",
    badge: "Win rate",
    title: "Win Rate (Closed Trades Only)",
    color: "#22c55e",
    visual: "chip",
    meaning: [
      "Share of CLOSED hypothetical trades in the backtest that made money (closed trade pnl > 0).",
    ],
    onThisChart: [
      "Formula verified in lib/backtest.ts: wins (closed trades with pnl > 0) divided by closed trade count, expressed as %.",
      "Open trades still running are NOT in the closed trade denominator.",
    ],
    note: "High win rate alone can still lose money if average losers are much bigger than winners — look at Total P&L and Profit factor too.",
    related: ["sl-pf", "sl-pnl", "sl-maxdd"],
  },
  "sl-pf": {
    key: "sl-pf",
    badge: "Profit factor",
    title: "Profit Factor (Gross Profit vs Gross Loss)",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "Compares total hypothetical gross profit from winning closed trades with total hypothetical gross loss from losing ones.",
    ],
    onThisChart: [
      "Shows summary.profit_factor to 2 decimals: above 1.00 means gross wins exceeded gross losses; below 1.00 means they did not.",
      "The card deliberately shows ∞ when there were no gross losses (gross_loss = 0) and gross_profit > 0, and — when there are no closed numbers to compare.",
    ],
    note: "Backtest values are hypothetical — small sample sizes (marked SAMPLE < 5) are not ranked as leaders.",
    related: ["sl-winrate", "sl-pnl", "m2-backtest"],
  },
  "sl-maxdd": {
    key: "sl-maxdd",
    badge: "Max DD",
    title: "Max Drawdown (Including Open PandL)",
    color: "#f43f5e",
    visual: "chip",
    meaning: [
      "Max DD is the worst peak-to-trough percentage drop in hypothetical account equity during the backtest — how deep the roughest losing stretch got.",
    ],
    onThisChart: [
      "Card label says 'Max DD · incl. open' because the drawdown calculation includes open positions' unrealized mark-to-market profit/loss (hover/title basis: Includes open mark-to-market P&L).",
      "Unlike realized P&L, an open trade swinging down can push drawdown lower before it closes.",
    ],
    note: "Paper accounts start from the same starting equity and risk % listed in the assumptions chips above.",
    related: ["sl-pnl", "sl-winrate", "sl-pf"],
  },
  "sl-pnl": {
    key: "sl-pnl",
    badge: "P&L",
    title: "Realized, Open and Total Hypothetical PandL",
    color: "#2dd4bf",
    visual: "chip",
    meaning: [
      "Profit and loss of the virtual account measured in dollars — labelled P&L because these are paper/backtest accounts with NO real money.",
    ],
    onThisChart: [
      "Realized P&L (summary.net_pnl) = profit/loss from positions already closed. Open P&L (open_unrealized_pnl) = current paper gain/loss on positions still open.",
      "Total P&L = Realized + Open (totalPnl sums net_pnl + open_unrealized_pnl). 'Total return' is that return relative to starting equity.",
    ],
    note: "Leaderboard ranking uses Total P&L, requires at least 5 closed trades and excludes accounts with analysis errors.",
    related: ["sl-maxdd", "sl-winrate", "sl-pf"],
  },
  "fut-price-gap": {
    key: "fut-price-gap",
    badge: "FUTURES GAP",
    title: "Why Gold Futures Price Differs from Spot",
    color: "#38bdf8",
    visual: "chip",
    meaning: [
      "COMEX gold futures (GC=F on this dashboard) and global OTC spot gold (XAU/USD) are two different markets on two different data feeds, so they rarely print the exact same number.",
      "Futures prices include financing (interest rates), storage and insurance until delivery — a positive gap is called contango — while XAU/USD is the immediate OTC spot price.",
    ],
    onThisChart: [
      "The GOLD FUTURES card comes from Yahoo Finance COMEX (exchange CMX/COMEX) under rolling symbol GC=F — a front-month ticker whose contract label (e.g. Gold Feb 27, exchange code GCG27 where G = February and 27 = 2027) tells you which delivery month it tracks.",
      "The GOLD PRICE spot card comes from Twelve Data. CHECKED is when our server fetched the quote; QUOTE on the futures card is Yahoo's last-trade timestamp, which can lag during exchange delays, market breaks or holiday early closes like Christmas Eve.",
      "Fast news moves often hit deep COMEX futures order books first and banks reprice spot seconds later. Bank arbitrage (buying spot and selling rich futures) plus GLD ETF share creation/redemption and twice-daily LBMA auctions tie the markets back together.",
      "Scroll below the price cards in Feed and source status for the full 4-point breakdown and why prices do not match.",
    ],
    note: "All 4 comparison prices now sit together inside Feed & source status: Spot XAU/USD (Twelve Data), Futures GC=F (Yahoo Finance), Benchmark LBMA Gold Price AM and PM in USD per troy oz (from World Gold Council Goldhub, published daily on LBMA delayed schedule, not a live tick), and ETF GLD share price (Yahoo Finance — about 0.09 troy oz of gold per share, not 1 oz). GC=F candles in the GC=F Futures badge and Strategy Lab come from yfinance stored in Supabase.",
    related: [],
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

/** Legend chips under the Power of 3 chart — every chip is tappable. */
export const PO3_CHART_LABEL_GUIDE = [
  "po3-open", "po3-a", "po3-m", "po3-r", "po3-d", "po3-entry", "po3-stop", "po3-target",
] as const satisfies readonly LabelGuideKey[]

/** Legend chips under the Module 2 5m chart — every chip is tappable. */
export const M2_CHART_LABEL_GUIDE = [
  "m2-ar", "m2-mido", "m2-pools", "m2-fvg-zone", "m2-ce", "m2-entry", "m2-sl", "m2-targets", "m2-lunch",
] as const satisfies readonly LabelGuideKey[]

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
    // PO3 / Module 2 specific labels — only open on charts whose labelGuide includes them.
    if (text.startsWith("M?") || text.startsWith("M · ")) return "po3-m"
    if (text === "LONG" || text === "SHORT" || text === "LONG · D" || text === "SHORT · D") return "po3-entry"
    if (text.startsWith("Entry ")) return "m2-entry"
    if (text === "Lunch flat") return "m2-lunch"
    if (/^\d+%$/.test(text)) return "m2-targets"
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
      case "O": return "po3-open"
      case "A": return "po3-a"
      case "D": return "po3-d"
      case "M": return "po3-m"
      case "R?": return "po3-r"
      case "SL": return "m2-sl"
      case "R": return marker.shape === "square" ? "po3-r" : "wave-r"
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
export function priceLineGuideKey(line: { title?: string; guideKey?: LabelGuideKey }): LabelGuideKey | null {
  if (line.guideKey) return line.guideKey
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
    case "PO3 LONG":
    case "PO3 SHORT": return "po3-entry"
    case "PO3 STOP": return "po3-stop"
    case "RANGE TARGET": return "po3-target"
    case "ARH":
    case "ARL": return "m2-ar"
    case "O (00:00 NY)": return "m2-mido"
    case "Planned SL": return "m2-sl"
    default: break
  }
  // Prefix rules are only actionable on charts whose labelGuide lists those keys.
  if (title.startsWith("Entry ") || title.startsWith("Resting limit ")) return "m2-entry"
  if (title.startsWith("SL ")) return "m2-sl"
  if (title.startsWith("FVG ") && title.endsWith(" CE")) return "m2-ce"
  return null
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
