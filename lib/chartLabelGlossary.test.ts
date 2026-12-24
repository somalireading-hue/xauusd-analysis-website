import assert from "node:assert/strict"
import test from "node:test"
import {
  LABEL_GUIDE_ENTRIES,
  SPOT_PANE_LABEL_GUIDES,
  buildLegendKeys,
  emaPeriodGuideKey,
  getLabelGuide,
  isLabelGuideKey,
  labelDialogReducer,
  legendLabelOf,
  markerGuideKey,
  priceLineGuideKey,
  type LabelDialogSelection,
} from "./chartLabelGlossary"

test("every glossary entry has plain-English meaning and chart-specific explanation", () => {
  const keys = Object.keys(LABEL_GUIDE_ENTRIES)
  assert.ok(keys.length >= 25)
  for (const [k, entry] of Object.entries(LABEL_GUIDE_ENTRIES)) {
    assert.equal(entry.key, k)
    assert.ok(isLabelGuideKey(k), `expected valid key ${k}`)
    assert.ok(entry.badge.length > 0)
    assert.ok(entry.title.length > 2)
    assert.ok(entry.color.startsWith("#"))
    assert.ok(entry.meaning.length >= 1 && entry.meaning.every((s) => s.length >= 25))
    assert.ok(entry.onThisChart.length >= 1 && entry.onThisChart.every((s) => s.length >= 15))
    assert.equal(getLabelGuide(k), entry)
    assert.ok(typeof legendLabelOf(entry.key) === "string" && legendLabelOf(entry.key).length > 0)
  }
})

test("four spot panes have label guides and PO3/Module 2 are not in spot guide map", () => {
  assert.deepEqual(Object.keys(SPOT_PANE_LABEL_GUIDES), ["hms", "liquidity", "waves", "signals"])
  assert.deepEqual(SPOT_PANE_LABEL_GUIDES.hms, ["bos", "choch", "swing", "ob", "fvg"])
  assert.deepEqual(SPOT_PANE_LABEL_GUIDES.liquidity, ["pdh", "pdl", "eqh", "eql", "swept", "liq-band"])
  assert.deepEqual(SPOT_PANE_LABEL_GUIDES.waves, ["wave-bull", "wave-bear", "ema20", "ema50"])
  assert.deepEqual(SPOT_PANE_LABEL_GUIDES.signals, ["sig-bull", "sig-bear", "ema20", "ema50"])
  for (const list of Object.values(SPOT_PANE_LABEL_GUIDES)) {
    for (const key of list) assert.ok(getLabelGuide(key))
  }
})

test("markerGuideKey distinguishes case-sensitive wave labels from Signal Engine labels", () => {
  assert.equal(markerGuideKey({ text: "Bull" }), "wave-bull")
  assert.equal(markerGuideKey({ text: "Bear" }), "wave-bear")
  assert.equal(markerGuideKey({ text: "BULL" }), "sig-bull")
  assert.equal(markerGuideKey({ text: "BEAR" }), "sig-bear")
  assert.equal(markerGuideKey({ text: "SWEPT" }), "swept")
  assert.equal(markerGuideKey({ text: "SWEEP" }), "sig-sweep")
  assert.equal(markerGuideKey({ text: "SCAN" }), "sig-scan")
  assert.equal(markerGuideKey({ text: "3/3" }), "sig-3-3")
  assert.equal(markerGuideKey({ text: "SIGNAL" }), "sig-signal")
  assert.equal(markerGuideKey({ text: "×" }), "swing")
  assert.equal(markerGuideKey({ text: "R" }), "wave-r")
})

test("markers with collapsed text on narrow screens still resolve to their label via color/shape", () => {
  // Plain red/green dots on screenshot 04 (BULL/BEAR with text collapsed).
  assert.equal(markerGuideKey({ shape: "circle", color: "#2dd4bf" }), "sig-bull")
  assert.equal(markerGuideKey({ shape: "circle", color: "#f43f5e" }), "sig-bear")
  // Upper/lowercase hex-safe
  assert.equal(markerGuideKey({ shape: "circle", color: "#FF2A6D" }), "swept")
  // Pane 01 swing circles
  assert.equal(markerGuideKey({ shape: "circle", color: "#c4b5fd" }), "swing")
  assert.equal(markerGuideKey({ shape: "circle", color: "#ffffff" }), "swing")
  // Arrows keep color when text is dropped
  assert.equal(markerGuideKey({ shape: "arrowUp", color: "#22d3ee" }), "wave-bull")
  assert.equal(markerGuideKey({ shape: "arrowDown", color: "#f472b6" }), "wave-bear")
  assert.equal(markerGuideKey({ shape: "square", color: "#123456" }), null)
})

test("price line titles and EMA periods map to expected keys", () => {
  assert.equal(priceLineGuideKey({ title: "BOS" }), "bos")
  assert.equal(priceLineGuideKey({ title: "CHoCH" }), "choch")
  assert.equal(priceLineGuideKey({ title: "PDH" }), "pdh")
  assert.equal(priceLineGuideKey({ title: "PDL" }), "pdl")
  assert.equal(priceLineGuideKey({ title: "EQH" }), "eqh")
  assert.equal(priceLineGuideKey({ title: "EQL" }), "eql")
  assert.equal(priceLineGuideKey({ title: "ENTRY" }), null)
  assert.equal(priceLineGuideKey({}), null)
  assert.equal(emaPeriodGuideKey(20), "ema20")
  assert.equal(emaPeriodGuideKey(50), "ema50")
  assert.equal(emaPeriodGuideKey(200), null)
})

test("legend keys keep base order and only append signal markers actually drawn", () => {
  const markers = [
    { text: "BULL", shape: "circle", color: "#2dd4bf" },
    { text: "3/3", shape: "arrowUp", color: "#2dd4bf" },
    { text: "SCAN", shape: "square", color: "#60a5fa" },
    { text: "BULL", shape: "circle", color: "#2dd4bf" },
  ]
  assert.deepEqual(buildLegendKeys(SPOT_PANE_LABEL_GUIDES.signals, markers), [
    "sig-bull", "sig-bear", "ema20", "ema50", "sig-scan", "sig-3-3",
  ])
  // Without those markers present, legend stays the clean 4 base chips.
  assert.deepEqual(
    buildLegendKeys(SPOT_PANE_LABEL_GUIDES.signals, [{ text: "BULL", shape: "circle", color: "#2dd4bf" }]),
    ["sig-bull", "sig-bear", "ema20", "ema50"],
  )
})

test("labelDialogReducer opens, jumps to related labels (clearing prior price context), and closes", () => {
  let state: LabelDialogSelection | null = labelDialogReducer(null, {
    type: "open",
    selection: { key: "choch", context: "Level 3654.15", color: "#c792ea", cachedSource: true, related: ["bos", "choch", "swing", "bos"] },
  })
  assert.equal(state?.key, "choch")
  assert.equal(state?.context, "Level 3654.15")
  assert.equal(state?.cachedSource, true)
  assert.deepEqual(state?.related, ["bos", "swing"], "dedupes related and excludes current key")

  state = labelDialogReducer(state, { type: "open-related", key: "bos" })
  assert.equal(state?.key, "bos")
  assert.equal(state?.context, undefined, "related jump drops specific level of CHoCH so it is not misread as BOS price")
  assert.equal(state?.color, undefined, "drops prior accent override")
  assert.equal(state?.cachedSource, true, "keeps provenance honesty tag")

  state = labelDialogReducer(state, { type: "close" })
  assert.equal(state, null)
  assert.equal(labelDialogReducer(null, { type: "open-related", key: "bos" }), null)
})
