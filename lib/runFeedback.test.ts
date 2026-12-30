import assert from "node:assert/strict"
import test from "node:test"

import { buildScanFeedback } from "./runFeedback"

test("a full successful spot scan summarizes cleanly instead of dumping two raw log strings", () => {
  const data = {
    ok: true,
    intervals: [
      { symbol: "XAU/USD", source: "spot", interval: "1h", status: "ok", rows: 500, note: "Saved 500 closed spot candles atomically" },
      { symbol: "XAU/USD", source: "spot", interval: "4h", status: "ok", rows: 500, confirmed: true, note: "Saved 500 closed spot candles atomically" },
    ],
  }

  const summary = buildScanFeedback(true, 200, data)
  assert.equal(summary.kind, "ok")
  assert.match(summary.message, /XAU\/USD 1H 500 · 4H 500/)
  assert.doesNotMatch(summary.message, /GC=F/)
  assert.ok(summary.message.length < 110, `message too long: ${summary.message.length}`)
  assert.doesNotMatch(summary.message, /atomically|forming row/)
  assert.match(summary.details ?? "", /Saved 500 closed spot candles atomically/)
})

test("all-skipped and partial-skipped scans are short and explicit", () => {
  const skipped = ["1h", "4h"].map((interval) => ({
    symbol: "XAU/USD", source: "spot", interval, status: "skipped", note: "fresh spot snapshot",
  }))
  const all = buildScanFeedback(true, 200, { ok: true, intervals: skipped })
  assert.equal(all.kind, "skipped")
  assert.match(all.message, /No new scan needed/)

  const partial = buildScanFeedback(true, 200, {
    ok: true,
    intervals: skipped.map((row, index) =>
      index < 1 ? { ...row, status: "ok", rows: 420 } : row,
    ),
  })
  assert.equal(partial.kind, "skipped")
  assert.match(partial.message, /updated 1\/2, skipped 1/)
  assert.ok(partial.message.length < 100)
})

test("scan failures surface the error rather than presenting partial success", () => {
  const summary = buildScanFeedback(false, 500, {
    ok: false,
    error: "spot verification failed",
    intervals: [
      { symbol: "XAU/USD", source: "spot", interval: "1h", status: "error", error: "spot verification failed" },
      { symbol: "XAU/USD", source: "spot", interval: "4h", status: "ok", rows: 500 },
    ],
  })
  assert.equal(summary.kind, "error")
  assert.match(summary.message, /spot verification failed/)
})
