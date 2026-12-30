import assert from "node:assert/strict"
import test from "node:test"

import {
  aggregateM1Buckets,
  buildUtcIntervalBars,
  fetchRowsInPages,
  mergeSpotBars,
  readCtraderSpotCandles,
  type SpotBar,
} from "./ctraderSpot"

const HOUR = 3600
const DAY0 = Date.UTC(2026, 11, 20, 0) / 1000 // 2026-12-20T00:00:00Z

function hourBar(index: number): SpotBar {
  return { time: DAY0 + index * HOUR, open: 100 + index, high: 102 + index, low: 99 + index, close: 101 + index, volume: 1 }
}

function minuteBar(minuteIndex: number): SpotBar {
  return { time: DAY0 + minuteIndex * 60, open: 100, high: 101, low: 99, close: 100.5, volume: 1 }
}

test("UTC 4H aggregation emits only complete four-hour buckets", () => {
  const now = (DAY0 + 40 * HOUR) * 1000
  const hours = Array.from({ length: 12 }, (_, i) => hourBar(i)) // 00:00–11:00
  const bars = buildUtcIntervalBars(hours, "4h", now)
  assert.deepEqual(bars.map((b) => b.time), [DAY0, DAY0 + 4 * HOUR, DAY0 + 8 * HOUR])
  assert.equal(bars[0].open, 100)
  assert.equal(bars[0].close, 104)
  assert.equal(bars[0].high, 105)
  assert.equal(bars[0].low, 99)

  const withGap = hours.filter((b) => b.time !== DAY0 + 5 * HOUR)
  const gapped = buildUtcIntervalBars(withGap, "4h", now)
  assert.deepEqual(gapped.map((b) => b.time), [DAY0, DAY0 + 8 * HOUR], "incomplete bucket is dropped, never fabricated")
})

test("UTC 4H aggregation drops a still-forming bucket and misaligned hours", () => {
  const now = (DAY0 + 10 * HOUR + 1800) * 1000 // 10:30, bucket 08:00–12:00 forming
  const hours = [...Array.from({ length: 12 }, (_, i) => hourBar(i)), { ...hourBar(0), time: DAY0 + 1800 }]
  const bars = buildUtcIntervalBars(hours, "4h", now)
  assert.deepEqual(bars.map((b) => b.time), [DAY0, DAY0 + 4 * HOUR])
})

test("M1 aggregation requires complete minutes for closed buckets and isolates the forming bucket", () => {
  const now = (DAY0 + 2 * HOUR + 10 * 60) * 1000
  const minutes = Array.from({ length: 130 }, (_, i) => minuteBar(i)) // 00:00–02:09
  const agg = aggregateM1Buckets(minutes, HOUR, now)
  assert.equal(agg.closed.length, 2)
  assert.equal(agg.forming?.time, DAY0 + 2 * HOUR)
  assert.equal(agg.formingMinutes, 10)

  const withGap = minutes.filter((b) => b.time !== DAY0 + 70 * 60) // missing one minute in hour 2
  const gapped = aggregateM1Buckets(withGap, HOUR, now)
  assert.equal(gapped.closed.length, 1)
  assert.equal(gapped.closed[0].time, DAY0)
})

test("mergeSpotBars lets the fresher tail win at equal timestamps", () => {
  const base = [hourBar(0), hourBar(1)]
  const overlay = [{ ...hourBar(1), close: 102.5, high: 103 }, hourBar(2)]
  const merged = mergeSpotBars(base, overlay)
  assert.deepEqual(merged.map((b) => b.time), [DAY0, DAY0 + HOUR, DAY0 + 2 * HOUR])
  assert.equal(merged[1].close, 102.5)
})

function mockDb(analysisRows: any[], m1Rows: any[] = []) {
  const tables: string[] = []
  return {
    tables,
    from(table: string) {
      tables.push(table)
      const all = table === "xauusd_analysis_candles" ? analysisRows : table === "xauusd_candles" ? m1Rows : []
      let page: any[] | null = null
      const chain: any = {
        select: () => chain, eq: () => chain, order: () => chain, limit: () => chain,
        range: (from: number, to: number) => { page = all.slice(from, to + 1); return chain },
        then: (resolve: any, reject: any) => Promise.resolve({
          data: page ?? all,
          error: null,
        }).then(resolve, reject),
      }
      return chain
    },
  }
}

test("readCtraderSpotCandles maps stored H1 rows to validated ctrader dashboard candles", async () => {
  const now = (DAY0 + 80 * HOUR) * 1000
  const rows = Array.from({ length: 70 }, (_, i) => {
    const bar = hourBar(10 + i) // starts 10:00, all closed by `now`
    return {
      ts: new Date(bar.time * 1000).toISOString(),
      o: bar.open, h: bar.high, l: bar.low, c: bar.close,
      activity: 42, environment: "demo", fetched_at: new Date(now).toISOString(),
    }
  })
  const db = mockDb(rows)
  const read = await readCtraderSpotCandles(db, "1h", now, 500)
  assert.equal(read.error, null)
  assert.equal(read.environment, "demo")
  assert.equal(read.candles.length, 70)
  assert.ok(read.candles.every((c) => c.symbol === "XAU/USD" && c.source === "ctrader" && c.provider === "ctrader"))
  assert.equal(read.candles[0].volume, 42)
  assert.ok(db.tables.includes("xauusd_analysis_candles"))
})

test("readCtraderSpotCandles builds UTC 4H from stored H1 without using stored NY H4", async () => {
  const now = (DAY0 + 200 * HOUR) * 1000
  const rows = Array.from({ length: 120 }, (_, i) => {
    const bar = hourBar(i)
    return {
      ts: new Date(bar.time * 1000).toISOString(),
      o: bar.open, h: bar.high, l: bar.low, c: bar.close,
      activity: 7, environment: "demo", fetched_at: new Date(now).toISOString(),
    }
  })
  const read = await readCtraderSpotCandles(mockDb(rows), "4h", now, 500)
  assert.equal(read.error, null)
  assert.equal(read.candles.length, 30)
  assert.equal(read.candles[0].time, new Date(DAY0 * 1000).toISOString())
  assert.ok(read.candles.every((c) => Date.parse(c.time) % (4 * 3600_000) === 0))
})

test("empty cTrader history reads as empty, never fabricated rows", async () => {
  const read = await readCtraderSpotCandles(mockDb([]), "1h", Date.UTC(2026, 11, 25))
  assert.equal(read.error, null)
  assert.deepEqual(read.candles, [])
  assert.equal(read.environment, null)
})

test("fetchRowsInPages reads past the 1000-row single-response cap", async () => {
  const table = Array.from({ length: 2500 }, (_, i) => i)
  const calls: Array<[number, number]> = []
  const fetchPage = async (from: number, to: number) => {
    calls.push([from, to])
    return { data: table.slice(from, to + 1), error: null }
  }
  const { rows, error } = await fetchRowsInPages(fetchPage, 3000, "boom", "non-array")
  assert.equal(error, null)
  assert.equal(rows.length, 2500)
  assert.equal(rows[0], 0)
  assert.equal(rows[2499], 2499)
  assert.deepEqual(calls, [[0, 999], [1000, 1999], [2000, 2999]])
})

test("fetchRowsInPages stops at the requested limit and propagates errors", async () => {
  const table = Array.from({ length: 5000 }, (_, i) => i)
  const fetchPage = async (from: number, to: number) => ({ data: table.slice(from, to + 1), error: null })
  const limited = await fetchRowsInPages(fetchPage, 1500, "boom", "non-array")
  assert.equal(limited.rows.length, 1500)
  const failing = await fetchRowsInPages(
    async () => ({ data: null, error: { message: "db down" } }),
    10,
    "boom",
    "non-array",
  )
  assert.equal(failing.error, "db down")
  assert.deepEqual(failing.rows, [])
})
