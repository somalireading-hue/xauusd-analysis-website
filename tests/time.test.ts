import assert from "node:assert/strict"
import test from "node:test"

import { hhmm, toSeconds, utcDateTime } from "../lib/indicators.ts"

const expected = Date.UTC(2026, 11, 19, 4, 0, 0) / 1000

test("Supabase space-separated +00 timestamps retain their exact UTC instant", () => {
  const value = "2026-12-19 04:00:00+00"
  assert.equal(toSeconds(value), expected)
  assert.equal(hhmm(value), "04:00")
  assert.equal(utcDateTime(value), "2026-12-19 04:00 UTC")
})

test("naive provider datetimes are explicitly interpreted as UTC", () => {
  assert.equal(toSeconds("2026-12-19 04:00:00"), expected)
  assert.equal(toSeconds("2026-12-19T04:00:00"), expected)
})

test("explicit provider offsets are converted rather than relabeled", () => {
  assert.equal(toSeconds("2026-12-19T06:00:00+02:00"), expected)
  assert.equal(utcDateTime("2026-12-19T06:00:00+02:00"), "2026-12-19 04:00 UTC")
})
