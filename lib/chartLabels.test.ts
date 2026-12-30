import test from "node:test"
import assert from "node:assert/strict"

import { collapseLabelCollisions, collapseMarkerLabels, layoutChartLabels, type ChartLabelCandidate } from "./chartLabels"

const label = (index: number, overrides: Partial<ChartLabelCandidate> = {}): ChartLabelCandidate => ({
  index,
  text: `L${index}`,
  x: 20,
  y: 20,
  width: 50,
  height: 13,
  ...overrides,
})

function overlaps(a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) {
  return !(a.x + a.width + 2 <= b.x || b.x + b.width + 2 <= a.x || a.y + a.height + 2 <= b.y || b.y + b.height + 2 <= a.y)
}

test("colliding chart labels are staggered into non-overlapping boxes", () => {
  const placed = layoutChartLabels([label(0), label(1), label(2)], { width: 300, height: 160 })
  assert.equal(placed.length, 3)
  assert.ok(new Set(placed.map((item) => `${item.x}:${item.y}`)).size > 1)
  for (let i = 0; i < placed.length; i++) {
    assert.ok(placed[i].x >= 2 && placed[i].y >= 2)
    assert.ok(placed[i].x + placed[i].width <= 298)
    assert.ok(placed[i].y + placed[i].height <= 158)
    for (let j = i + 1; j < placed.length; j++) assert.equal(overlaps(placed[i], placed[j]), false)
  }
})

test("latest-session priority wins and an older collision is collapsed", () => {
  const bounds = { width: 58, height: 19 }
  const placed = layoutChartLabels([
    label(0, { text: "OLD", opacity: 0.18, priority: 1 }),
    label(1, { text: "LATEST", opacity: 1, priority: 100 }),
  ], bounds)
  assert.equal(placed.length, 1)
  assert.equal(placed[0].text, "LATEST")
  assert.equal(placed[0].opacity, 1)
})

test("measured vertical-label collisions keep the latest priority without staggering", () => {
  const placed = collapseLabelCollisions([
    label(0, { text: "10:00", x: 20, y: 3, width: 38, height: 15, priority: 90 }),
    label(1, { text: "10:00", x: 40, y: 3, width: 38, height: 15, priority: 100 }),
    label(2, { text: "10:00", x: 200, y: 3, width: 38, height: 15, priority: 80 }),
  ], { width: 300, height: 560 })
  assert.deepEqual(placed.map((item) => item.index), [1, 2])
  assert.ok(placed.every((item) => item.y === 3))
})

test("marker label collisions keep priority and preserve different vertical positions", () => {
  const placed = collapseMarkerLabels([
    { time: 0, position: "aboveBar", text: "M · H", labelPriority: 65 },
    { time: 3600, position: "aboveBar", text: "SHORT", labelPriority: 100 },
    { time: 3600, position: "inBar", text: "R", labelPriority: 50 },
  ], 3600, 10)
  assert.equal(placed.find((item) => item.text === "M · H"), undefined)
  assert.ok(placed.some((item) => item.text === "SHORT"))
  assert.ok(placed.some((item) => item.text === "R"))
  assert.equal(placed.find((item) => item.time === 0)?.text, undefined)
})

test("non-colliding historical marker labels remain available", () => {
  const placed = collapseMarkerLabels([
    { time: 2 * 3600, position: "belowBar", text: "O", labelPriority: 1 },
    { time: 6 * 3600, position: "belowBar", text: "LONG", labelPriority: 100 },
  ], 3600, 10, { firstTime: 0, lastTime: 10 * 3600 })

  assert.equal(placed.find((item) => item.time === 2 * 3600)?.text, "O")
  assert.equal(placed.find((item) => item.time === 6 * 3600)?.text, "LONG")
})

test("marker labels cross neither the left nor right chart edge", () => {
  const placed = collapseMarkerLabels([
    { time: 0, position: "belowBar", text: "OPEN", labelPriority: 100 },
    { time: 5 * 3600, position: "belowBar", text: "M", labelPriority: 90 },
    { time: 10 * 3600, position: "aboveBar", text: "SHORT", labelPriority: 100 },
  ], 3600, 10, { firstTime: 0, lastTime: 10 * 3600 })
  assert.equal(placed.find((item) => item.time === 0)?.text, undefined)
  assert.equal(placed.find((item) => item.time === 5 * 3600)?.text, "M")
  assert.equal(placed.find((item) => item.time === 10 * 3600)?.text, undefined)
})

test("non-colliding historical labels remain visible at reduced opacity", () => {
  const placed = layoutChartLabels([
    label(0, { opacity: 0.18, priority: 1 }),
    label(1, { x: 150, y: 100, opacity: 1, priority: 100 }),
  ], { width: 300, height: 160 })
  assert.equal(placed.length, 2)
  assert.equal(placed.find((item) => item.index === 0)?.opacity, 0.18)
  assert.equal(placed.find((item) => item.index === 1)?.opacity, 1)
})
