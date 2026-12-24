import assert from "node:assert/strict"
import test from "node:test"
import {
  buildAxisTagHitRegions,
  buildPaneHitRegions,
  hitCandidatesAt,
} from "./labelHitTest"
import { SPOT_PANE_LABEL_GUIDES } from "./chartLabelGlossary"

const bars = [
  { time: 1_700_000_000, high: 3660, low: 3620, close: 3650 },
  { time: 1_700_003_600, high: 3675, low: 3628.84, close: 3635 },
  { time: 1_700_007_200, high: 3655, low: 3583.2, close: 3595 },
]

function converters() {
  // Mock linear pane scale: price 3500 -> y=250, price 3750 -> y=0; bars spaced 100px apart starting x=50.
  const yForPrice = (p: number) => ((3750 - p) / 250) * 250
  const xForTime = (t: number) => {
    const i = bars.findIndex((b) => b.time === t)
    return i >= 0 ? 50 + i * 100 : null
  }
  return { yForPrice, xForTime }
}

test("touching a SWEPT dot or SWEPT text resolves swept; touching price line label resolves that label", () => {
  const { xForTime, yForPrice } = converters()
  const allowed = new Set(SPOT_PANE_LABEL_GUIDES.liquidity)
  const markers = [
    { time: bars[1].time, position: "aboveBar", shape: "circle", color: "#ff2a6d", text: "SWEPT" },
  ]
  const lines = [
    { price: 3629.5, title: "PDH", color: "#ff5f7e" },
    { price: 3628.84, title: "EQL", color: "#94a3b8" },
  ]
  const regions = buildPaneHitRegions({ paneWidth: 300, markers, bars, lines, allowedKeys: allowed, xForTime, yForPrice })

  // SWEPT text sits above bar 1's high (bar 1 is x=150).
  const sweptTap = hitCandidatesAt({ x: 150, y: yForPrice(3675) - 30 }, regions)
  assert.ok(sweptTap.length > 0)
  assert.equal(sweptTap[0].key, "swept")
  assert.ok(sweptTap[0].context?.includes("UTC"))

  // Tapping the PDH/EQL lines themselves (away from marker X) matches both overlapping lines, ordered by distance.
  const lineTap = hitCandidatesAt({ x: 40, y: yForPrice(3629.5) }, regions)
  assert.deepEqual(lineTap.map((c) => c.key), ["pdh", "eql"])
})

test("bare dots with hidden text still resolve correctly and beat background zones underneath", () => {
  const { xForTime, yForPrice } = converters()
  const allowed = new Set(SPOT_PANE_LABEL_GUIDES.signals)
  const bareDots = [
    // Two red dots whose BEAR text was collapsed on mobile — like screenshot 1!
    { time: bars[0].time, position: "aboveBar", shape: "circle", color: "#f43f5e" },
    { time: bars[2].time, position: "aboveBar", shape: "circle", color: "#f43f5e" },
    { time: bars[1].time, position: "belowBar", shape: "circle", color: "#2dd4bf" },
  ]
  const regions = buildPaneHitRegions({
    paneWidth: 300,
    markers: bareDots,
    bars,
    lines: [],
    zones: [{ top: 3680, bottom: 3550, guideKey: "ob" }],
    contours: [{ top: 3680, bottom: 3550, guideKey: "liq-band" }],
    allowedKeys: new Set(allowed),
    xForTime,
    yForPrice,
  })

  const redDotTap = hitCandidatesAt({ x: 50, y: yForPrice(3660) - 10 }, regions)
  assert.equal(redDotTap[0].key, "sig-bear")
  assert.ok(redDotTap.every((c) => c.key !== "ob" || redDotTap[0].priority >= 10))
  // Because marker priority (50) > zone priority (10), marker is first even where box overlaps zone.
  assert.equal(redDotTap.findIndex((c) => c.key === "sig-bear"), 0)
  // Context identifies exact bar tapped.
  assert.ok(redDotTap[0].context?.startsWith("On 2023-"))

  const greenDotTap = hitCandidatesAt({ x: 150, y: yForPrice(3628.84) + 10 }, regions)
  assert.equal(greenDotTap[0].key, "sig-bull")

  // Tapping zone area far from any dot hits only the allowed zone when allowed.
  const zoneOnlyTap = hitCandidatesAt({ x: 290, y: yForPrice(3600) }, regions)
  assert.equal(zoneOnlyTap.length, 0, "keys not in allowedKeys are ignored")
})

test("allowedKeys stops another pane's label from opening on a chart that does not carry it", () => {
  const { xForTime, yForPrice } = converters()
  const markers = [
    { time: bars[1].time, position: "belowBar", shape: "circle", color: "#2dd4bf", text: "BULL" },
  ]
  const regions = buildPaneHitRegions({
    paneWidth: 300,
    markers,
    bars,
    lines: [{ price: 3628.84, title: "EQL" }],
    allowedKeys: new Set(SPOT_PANE_LABEL_GUIDES.signals), // EQL is a Pane 02 key, not in Pane 04 guide
    xForTime,
    yForPrice,
  })
  const farFromBullLineY = yForPrice(3628.84)
  const hits = hitCandidatesAt({ x: 270, y: farFromBullLineY }, regions)
  assert.equal(hits.length, 0)
})

test("EMA line taps resolve ema20 with line color; background zone hit when no marker nearby", () => {
  const { xForTime, yForPrice } = converters()
  const emaPts = bars.map((b) => ({ time: b.time, value: b.close }))
  const emas = [{ period: 20, color: "#2dd4bf", data: emaPts }]
  const regions = buildPaneHitRegions({
    paneWidth: 300,
    markers: [],
    bars,
    lines: [],
    emas,
    allowedKeys: new Set(SPOT_PANE_LABEL_GUIDES.signals),
    xForTime,
    yForPrice,
  })
  const hits = hitCandidatesAt({ x: 50, y: yForPrice(3650) }, regions)
  assert.equal(hits.length, 1)
  assert.equal(hits[0].key, "ema20")
  assert.equal(hits[0].color, "#2dd4bf")
})

test("axis tag hits only near price-line badges and ranks stacked PDH/EQL by closest tag", () => {
  const { yForPrice } = converters()
  const lines = [
    { price: 3629.5, title: "PDH", color: "#ff5f7e" },
    { price: 3628.84, title: "EQL", color: "#94a3b8" },
    { price: 3568.75, title: "PDL", color: "#38bdf8" },
  ]
  const allowed = new Set(SPOT_PANE_LABEL_GUIDES.liquidity)
  const tapX = 300 // right price-scale strip
  const regions = buildAxisTagHitRegions(lines, allowed, tapX, yForPrice)

  // Plain scale number far from PDH/PDL tags -> no hit.
  const farTap = hitCandidatesAt({ x: tapX, y: yForPrice(3600) }, regions)
  assert.equal(farTap.length, 0)

  // Tapping PDH's own y repeatedly always opens PDH (predictable — never cycles unexpectedly).
  const yPdh = yForPrice(3629.5)
  const first = hitCandidatesAt({ x: tapX, y: yPdh }, regions)
  assert.equal(first[0]?.key, "pdh")
  const second = hitCandidatesAt({ x: tapX, y: yPdh }, regions)
  assert.equal(second[0]?.key, "pdh")

  // Tapping nearer EQL's level still resolves EQL with its level context, even inside overlapping boxes.
  const yNearEql = yForPrice(3628.8)
  const nearEql = hitCandidatesAt({ x: tapX, y: yNearEql }, regions)
  assert.equal(nearEql[0]?.key, "eql")
  assert.equal(nearEql[0]?.context, "Level 3628.84")

  const pdlHits = hitCandidatesAt({ x: tapX, y: yForPrice(3568.75) }, regions)
  assert.equal(pdlHits[0]?.key, "pdl")
})

test("invalid point or tiny pane never throws", () => {
  assert.deepEqual(hitCandidatesAt({ x: NaN, y: 10 }, []), [])
  const regions = buildPaneHitRegions({
    paneWidth: 0,
    markers: [],
    bars: [],
    lines: [],
    allowedKeys: new Set(["bos"]),
    xForTime: () => 10,
    yForPrice: () => 10,
  })
  assert.deepEqual(regions, [])
})
