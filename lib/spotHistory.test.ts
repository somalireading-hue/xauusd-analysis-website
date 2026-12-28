import test from "node:test"
import assert from "node:assert/strict"

import {
  detectSpotGaps,
  fetchPagedSpotBars,
  mergeSpotBarLists,
  summarizeSpotCoverage,
} from "./spotHistory"
import type { M2Bar } from "./module2"

const bar = (time: number, over: Partial<M2Bar> = {}): M2Bar => ({
  time,
  open: 100,
  high: 100.5,
  low: 99.5,
  close: 100,
  ...over,
})

const seq = (fromSec: number, count: number, intervalSec = 300, skip?: Set<number>): M2Bar[] =>
  Array.from({ length: count }, (_, i) => fromSec + i * intervalSec)
    .filter((t) => !skip?.has(t))
    .map((time) => bar(time))

test("mergeSpotBarLists: overlay wins at equal times, invalid rows dropped, output sorted", () => {
  const base = [bar(300), bar(0), bar(600, { close: 101 })]
  const overlay = [bar(600, { close: 105, high: 106 }), bar(900), bar(1200, { high: 90 })] // last has high<low
  const merged = mergeSpotBarLists(base, overlay)
  assert.deepEqual(merged.map((b) => b.time), [0, 300, 600, 900])
  assert.equal(merged[2].close, 105)
})

test("gaps: Mon-Thu 17:00-18:00 NY daily break is expected, not a data hole", () => {
  const start = Math.floor(Date.parse("2026-01-12T14:00:00Z") / 1000) // Mon 09:00 EST
  const skip = new Set<number>()
  for (let t = Math.floor(Date.parse("2026-01-12T22:00:00Z") / 1000); t < Math.floor(Date.parse("2026-01-12T23:00:00Z") / 1000); t += 300) {
    skip.add(t) // NY 17:00..17:55 bars absent (market closed)
  }
  const bars = seq(start, 288, 300, skip)
  const report = detectSpotGaps(bars, 300)
  assert.equal(report.gaps.length, 0)
  assert.equal(report.expectedBreaks, 1)
})

test("gaps: Friday 17:00 NY close -> Sunday 18:00 NY reopen is expected (weekend)", () => {
  const friStart = Math.floor(Date.parse("2026-01-16T20:00:00Z") / 1000) // Fri 15:00 EST
  const sunStart = Math.floor(Date.parse("2026-01-18T23:00:00Z") / 1000) // Sun 18:00 EST
  const bars = [...seq(friStart, 24), ...seq(sunStart, 24)]
  const report = detectSpotGaps(bars, 300)
  assert.equal(report.gaps.length, 0)
  assert.equal(report.expectedBreaks, 1)
})

test("gaps: a midday hole is reported with missing bar count and longest span", () => {
  const start = Math.floor(Date.parse("2026-01-14T14:00:00Z") / 1000) // Wed 09:00 EST
  const skip = new Set([start + 12 * 300, start + 13 * 300, start + 14 * 300])
  const bars = seq(start, 100, 300, skip)
  const report = detectSpotGaps(bars, 300)
  assert.equal(report.gaps.length, 1)
  assert.equal(report.gaps[0].missingBars, 3)
  assert.equal(report.gaps[0].from, start + 11 * 300)
  assert.equal(report.gaps[0].to, start + 15 * 300)
  assert.equal(report.longestGapSec, 900)
  assert.equal(report.expectedBreaks, 0)
})

test("pagination: 12,345 synthetic bars across 13 pages, complete, ordered, deduplicated", async () => {
  const start = Math.floor(Date.parse("2026-01-05T00:00:00Z") / 1000)
  const all = seq(start, 12345)
  const fetchPage = async (offset: number, limit: number) => all.slice(offset, offset + limit)
  const res = await fetchPagedSpotBars(fetchPage, {
    pageSize: 1000,
    maxBars: 100000,
    fromSec: start,
    toSec: start + 12345 * 300,
  })
  assert.equal(res.complete, true)
  assert.equal(res.truncated, false)
  assert.equal(res.error, null)
  assert.equal(res.pagesFetched, 13)
  assert.equal(res.bars.length, 12345)
  assert.equal(new Set(res.bars.map((b) => b.time)).size, 12345)
  assert.equal(res.bars[0].time, start)
  assert.equal(res.bars[res.bars.length - 1].time, start + 12344 * 300)
})

test("pagination: overlapping page boundaries are deduplicated", async () => {
  const start = Math.floor(Date.parse("2026-01-05T00:00:00Z") / 1000)
  const all = seq(start, 2505)
  // Simulate a provider whose pages overlap by one row at each boundary.
  const fetchPage = async (offset: number, limit: number) => {
    const from = offset === 0 ? 0 : offset - 1
    return all.slice(from, from + limit)
  }
  const res = await fetchPagedSpotBars(fetchPage, {
    pageSize: 1000,
    maxBars: 100000,
    fromSec: start,
    toSec: start + 2505 * 300,
  })
  assert.equal(res.bars.length, 2505)
  assert.equal(new Set(res.bars.map((b) => b.time)).size, 2505)
})

test("pagination: maxBars truncation is flagged and stops retrieval (no unbounded pull)", async () => {
  const start = Math.floor(Date.parse("2026-01-05T00:00:00Z") / 1000)
  const all = seq(start, 12345)
  let calls = 0
  const fetchPage = async (offset: number, limit: number) => {
    calls++
    return all.slice(offset, offset + limit)
  }
  const res = await fetchPagedSpotBars(fetchPage, {
    pageSize: 1000,
    maxBars: 5000,
    fromSec: start,
    toSec: start + 12345 * 300,
  })
  assert.equal(res.truncated, true)
  assert.equal(res.complete, false)
  assert.equal(res.bars.length, 5000)
  assert.equal(calls, 5)
})

test("pagination: provider error mid-stream returns partial bars, never presented as complete", async () => {
  const start = Math.floor(Date.parse("2026-01-05T00:00:00Z") / 1000)
  const all = seq(start, 12345)
  let call = 0
  const fetchPage = async (offset: number, limit: number) => {
    call++
    if (call === 3) throw new Error("provider 503 on page 3")
    return all.slice(offset, offset + limit)
  }
  const res = await fetchPagedSpotBars(fetchPage, {
    pageSize: 1000,
    maxBars: 100000,
    fromSec: start,
    toSec: start + 12345 * 300,
  })
  assert.equal(res.complete, false)
  assert.equal(res.truncated, false)
  assert.match(res.error ?? "", /provider 503/)
  assert.equal(res.bars.length, 2000)
  assert.equal(res.pagesFetched, 2)
})

test("pagination: rows outside the requested range are clipped", async () => {
  const start = Math.floor(Date.parse("2026-01-05T00:00:00Z") / 1000)
  const all = seq(start - 3600, 2000)
  const fetchPage = async (offset: number, limit: number) => all.slice(offset, offset + limit)
  const res = await fetchPagedSpotBars(fetchPage, {
    pageSize: 1000,
    maxBars: 100000,
    fromSec: start,
    toSec: start + 500 * 300,
  })
  assert.equal(res.bars[0].time, start)
  assert.equal(res.bars[res.bars.length - 1].time, start + 499 * 300)
  assert.equal(res.bars.length, 500)
})

test("coverage: contiguous full-range data is complete; a hole or truncation is not", () => {
  const start = Math.floor(Date.parse("2026-01-13T00:00:00Z") / 1000)
  const bars = seq(start, 288)
  const ok = summarizeSpotCoverage(bars, start, start + 288 * 300)
  assert.equal(ok.complete, true)
  assert.equal(ok.count, 288)
  assert.equal(ok.from, start)
  assert.equal(ok.to, start + 288 * 300)
  assert.equal(ok.gapCount, 0)

  const holed = bars.filter((_, i) => i !== 100 && i !== 101)
  const bad = summarizeSpotCoverage(holed, start, start + 288 * 300)
  assert.equal(bad.complete, false)
  assert.equal(bad.gapCount, 1)
  assert.equal(bad.gaps[0].missingBars, 2)

  const trunc = summarizeSpotCoverage(bars, start, start + 288 * 300, { truncated: true })
  assert.equal(trunc.complete, false)

  const empty = summarizeSpotCoverage([], start, start + 86400)
  assert.equal(empty.complete, false)
  assert.equal(empty.from, null)
  assert.equal(empty.count, 0)
})
