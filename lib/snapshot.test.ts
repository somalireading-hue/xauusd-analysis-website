import test from "node:test"
import assert from "node:assert/strict"

import { dashboardSnapshotMs } from "./fetch"

const fallback = Date.parse("2026-12-18T20:00:00Z")

test("PO3 uses the successful cache snapshot rather than a later render clock", () => {
  const value = dashboardSnapshotMs({
    candles: [
      { fetched_at: "2026-12-18T18:21:35.646Z" },
      { fetched_at: "2026-12-18T19:02:04.649Z" },
    ],
    scan: {
      status: "ok",
      data_rows: 200,
      finished_at: "2026-12-18T19:02:05.000Z",
      created_at: "2026-12-18T19:02:05.100Z",
    },
  } as any, fallback)
  assert.equal(value, Date.parse("2026-12-18T19:02:05.000Z"))
})

test("error runs and future fetched_at values cannot advance the PO3 snapshot", () => {
  const value = dashboardSnapshotMs({
    candles: [
      { fetched_at: "2026-12-18T19:02:04.649Z" },
      { fetched_at: "2999-12-18T19:02:04.649Z" },
    ],
    scan: {
      status: "error",
      data_rows: 0,
      finished_at: "2026-12-18T19:30:00.000Z",
      created_at: "2026-12-18T19:30:00.000Z",
    },
  } as any, fallback)
  assert.equal(value, fallback, "the future row is clamped; the error run is ignored")

  const withoutFutureRow = dashboardSnapshotMs({
    candles: [{ fetched_at: "2026-12-18T19:02:04.649Z" }],
    scan: {
      status: "error",
      data_rows: 0,
      finished_at: "2026-12-18T19:30:00.000Z",
      created_at: "2026-12-18T19:30:00.000Z",
    },
  } as any, fallback)
  assert.equal(withoutFutureRow, Date.parse("2026-12-18T19:02:04.649Z"))
})

test("missing snapshot metadata uses the explicit fallback", () => {
  assert.equal(dashboardSnapshotMs({ candles: [{}], scan: null } as any, fallback), fallback)
})
