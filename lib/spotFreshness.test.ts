import assert from "node:assert/strict"
import test from "node:test"

import {
  GAP_WARN_MISSED_OPEN_MINUTES,
  assessSpotFreshness,
  isSessionOpenMinute,
  missedOpenMinutes,
} from "./spotFreshness"

const ts = (iso: string) => Math.floor(Date.parse(iso) / 1000)

test("session calendar matches broker hours (UTC): daily 22:00 break, weekend closure", () => {
  assert.equal(isSessionOpenMinute(ts("2026-12-24T10:00:00Z")), true) // Thu daytime
  assert.equal(isSessionOpenMinute(ts("2026-12-24T22:30:00Z")), false) // daily break
  assert.equal(isSessionOpenMinute(ts("2026-12-25T21:30:00Z")), true) // Fri before close
  assert.equal(isSessionOpenMinute(ts("2026-12-25T22:30:00Z")), false) // Fri close
  assert.equal(isSessionOpenMinute(ts("2026-12-26T12:00:00Z")), false) // Sat
  assert.equal(isSessionOpenMinute(ts("2026-12-27T22:30:00Z")), false) // Sun before reopen
  assert.equal(isSessionOpenMinute(ts("2026-12-27T23:30:00Z")), true) // Sun reopen
  assert.equal(isSessionOpenMinute(ts("2026-12-28T00:30:00Z")), true) // Mon early
})

test("missedOpenMinutes counts only session-open minutes", () => {
  // Fri 21:59 -> Sun 23:30: only Sun 23:00..23:30 are open minutes (31).
  assert.equal(
    missedOpenMinutes(ts("2026-12-25T21:59:00Z"), ts("2026-12-27T23:30:00Z")),
    31,
  )
  // Christmas: Thu 24 Dec 18:44 early close -> Fri 25 Dec 20:45.
  // Thu 18:45..21:59 (195) + Thu 23:00..23:59 (60, after the daily break)
  // + Fri 00:00..20:45 (1246) = 1501, still below the 26h (1560) warning
  // threshold — holidays must not false-warn.
  const christmas = missedOpenMinutes(ts("2026-12-24T18:44:00Z"), ts("2026-12-25T20:45:00Z"))
  assert.equal(christmas, 1501)
  assert.ok(christmas < GAP_WARN_MISSED_OPEN_MINUTES)
})

test("assessSpotFreshness: live M1 + H1 lag over 2h is stale; at 2h exactly is fresh", () => {
  const now = ts("2026-12-30T19:00:00Z")
  const m1 = ts("2026-12-30T18:59:00Z")
  const fresh = assessSpotFreshness({ nowSec: now, newestM1Sec: m1, newestH1Sec: ts("2026-12-30T16:59:00Z") })
  assert.equal(fresh.state, "fresh") // lag exactly 7200s
  const stale = assessSpotFreshness({ nowSec: now, newestM1Sec: m1, newestH1Sec: ts("2026-12-30T16:58:00Z") })
  assert.equal(stale.state, "stale") // lag 7260s
  assert.equal(stale.marketOpen, true)
  const frozen = assessSpotFreshness({ nowSec: now, newestM1Sec: m1, newestH1Sec: ts("2026-12-24T18:00:00Z") })
  assert.equal(frozen.state, "stale")
})

test("assessSpotFreshness: no fresh M1 means market-closed, never stale (no false failures)", () => {
  // Saturday: last M1 Friday close; stored H1 old — must not fail or warn.
  const weekend = assessSpotFreshness({
    nowSec: ts("2026-12-26T12:00:00Z"),
    newestM1Sec: ts("2026-12-25T21:59:00Z"),
    newestH1Sec: ts("2026-12-24T18:00:00Z"),
  })
  assert.equal(weekend.state, "market-closed")
  assert.equal(weekend.feedSilenceWarning, false)
  // Christmas Day itself: feed silent since the early close, still under threshold.
  const christmas = assessSpotFreshness({
    nowSec: ts("2026-12-25T20:45:00Z"),
    newestM1Sec: ts("2026-12-24T18:44:00Z"),
    newestH1Sec: ts("2026-12-24T18:00:00Z"),
  })
  assert.equal(christmas.state, "market-closed")
  assert.equal(christmas.feedSilenceWarning, false)
})

test("assessSpotFreshness: multi-day weekday feed silence raises the gap warning", () => {
  const outage = assessSpotFreshness({
    nowSec: ts("2026-12-30T12:00:00Z"),
    newestM1Sec: ts("2026-12-28T10:00:00Z"),
    newestH1Sec: ts("2026-12-28T09:00:00Z"),
  })
  assert.equal(outage.feedSilenceWarning, true)
  assert.ok((outage.missedOpenMinutes ?? 0) > GAP_WARN_MISSED_OPEN_MINUTES)
  // Missing data entirely: market-closed state, no crash.
  const empty = assessSpotFreshness({ nowSec: ts("2026-12-30T12:00:00Z"), newestM1Sec: null, newestH1Sec: null })
  assert.equal(empty.state, "market-closed")
  assert.equal(empty.lagSeconds, null)
})

import { laggingPeriodsToCatchUp } from "./spotFreshness"

test("laggingPeriodsToCatchUp fires only when a closed bar is missing while M1 is fresh", () => {
  const now = ts("2026-12-30T11:00:30Z")
  const inSync = {
    H1: ts("2026-12-30T10:00:00Z"),
    H4: ts("2026-12-30T08:00:00Z"),
    M15: ts("2026-12-30T10:45:00Z"),
    M5: ts("2026-12-30T10:55:00Z"),
    M1: ts("2026-12-30T10:59:00Z"),
  }
  assert.deepEqual(laggingPeriodsToCatchUp(inSync, now), [])
  // The 10:00 H1 bar closed at 11:00 but is not stored yet: ingest now.
  assert.deepEqual(
    laggingPeriodsToCatchUp({ ...inSync, H1: ts("2026-12-30T09:00:00Z") }, now),
    ["H1"],
  )
  // Market closed evidence (M1 stale) never triggers broker fetches.
  assert.deepEqual(
    laggingPeriodsToCatchUp({ ...inSync, H1: null, M1: ts("2026-12-30T08:00:00Z") }, now),
    [],
  )
  // Missing H4 with fresh M1 also catches up; M15/M5 within tolerance do not.
  assert.deepEqual(laggingPeriodsToCatchUp({ ...inSync, H4: null }, now), ["H4"])
  // Mid-hour the newest closed H1 is the previous hour: still in sync.
  assert.deepEqual(laggingPeriodsToCatchUp(inSync, ts("2026-12-30T11:59:00Z")), [])
})
