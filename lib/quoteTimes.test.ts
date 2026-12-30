import assert from "node:assert/strict"
import test from "node:test"

import { londonFixAt, utcDateTime } from "./quoteTimes"

test("quote card timestamps include the full UTC date and clock", () => {
  assert.equal(utcDateTime("2026-12-30T00:55:22.123Z"), "30 Dec 2026 · 00:55:22 UTC")
  assert.equal(utcDateTime(null), "TIME UNKNOWN")
  assert.equal(utcDateTime("not-a-date"), "TIME UNKNOWN")
})

test("LBMA fix conversion respects GMT and BST", () => {
  assert.equal(londonFixAt("2026-12-23", "AM"), "2026-12-23T10:30:00.000Z")
  assert.equal(londonFixAt("2026-12-23", "PM"), "2026-12-23T15:00:00.000Z")
  assert.equal(londonFixAt("2026-07-23", "AM"), "2026-07-23T09:30:00.000Z")
  assert.equal(londonFixAt("2026-07-23", "PM"), "2026-07-23T14:00:00.000Z")
})

test("LBMA fix conversion rejects invalid or incomplete evidence", () => {
  assert.equal(londonFixAt(null, "AM"), null)
  assert.equal(londonFixAt("2026-12-23", null), null)
  assert.equal(londonFixAt("2026-02-30", "AM"), null)
  assert.equal(londonFixAt("23-12-2026", "AM"), null)
})
