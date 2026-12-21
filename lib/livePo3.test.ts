import assert from "node:assert/strict"
import test from "node:test"

import { analyzeLivePowerOf3 } from "./livePo3"
import type { LiveCandle, LiveCandleHistoryBar, LiveCandlePayload } from "./liveCandleModel"
import { powerOf3Fixture } from "./powerOf3.fixtures"

const WEEK_SECONDS = 7 * 86_400

function payloadAt(iso: string): LiveCandlePayload {
  const now = Date.parse(iso)
  const { bars } = powerOf3Fixture()
  const history: LiveCandleHistoryBar[] = bars
    .map((bar) => ({ ...bar, time: bar.time + WEEK_SECONDS }))
    .filter((bar) => bar.time * 1000 <= now)
    .map((bar) => {
      const closed = bar.time * 1000 + 3_600_000 <= now
      return {
        symbol: "XAU/USD" as const,
        interval: "1h" as const,
        source: "spot" as const,
        provider: "twelvedata" as const,
        time: new Date(bar.time * 1000).toISOString(),
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: 10,
        status: closed ? "closed" as const : "forming" as const,
        closed,
      }
    })
  const latest = history[history.length - 1]
  const candle: LiveCandle | null = latest?.status === "forming" ? {
    ...latest,
    status: "forming",
    closed: false,
    checkedAt: iso,
  } : null
  return {
    ok: true,
    symbol: "XAU/USD",
    interval: "1h",
    source: "spot",
    provider: "twelvedata",
    fetchedAt: iso,
    candle,
    history,
    historyTruncated: false,
    historyFresh: true,
    error: null,
  }
}

test("fresh provider history drives the PO3 session and clock instead of the old cache", () => {
  const iso = "2026-12-21T12:30:00Z"
  const analysis = analyzeLivePowerOf3(payloadAt(iso), {}, Date.parse(iso))
  assert.ok(analysis.result, analysis.error ?? "missing result")
  assert.equal(analysis.result.asOf, Date.parse(iso))
  const latest = analysis.result.sessions[analysis.result.sessions.length - 1]
  assert.equal(latest.key, "2026-12-21")
  assert.equal(latest.formingCandleCount, 1)
  assert.equal(analysis.hasForming, true)
})

test("a forming 10:00 entry candle cannot confirm a PO3 trade", () => {
  const analysis = analyzeLivePowerOf3(payloadAt("2026-12-21T10:30:00Z"), {}, Date.parse("2026-12-21T10:30:00Z"))
  assert.ok(analysis.result, analysis.error ?? "missing result")
  const latest = analysis.result.sessions[analysis.result.sessions.length - 1]
  assert.equal(latest.key, "2026-12-21")
  assert.equal(latest.trade, null)
  assert.match(latest.reason, /still forming|cannot confirm/i)
  assert.equal(analysis.result.sessions.some((session) => session.trade?.time === Date.parse("2026-12-21T10:00:00Z") / 1000), false)
})

test("a future provider fetch clock cannot confirm a forming entry", () => {
  const now = Date.parse("2026-12-21T10:58:00Z")
  const payload = payloadAt("2026-12-21T10:58:00Z")
  payload.fetchedAt = "2026-12-21T11:03:00Z"
  const analysis = analyzeLivePowerOf3(payload, {}, now)
  assert.ok(analysis.result, analysis.error ?? "missing result")
  assert.equal(analysis.result.asOf, now)
  const latest = analysis.result.sessions[analysis.result.sessions.length - 1]
  assert.equal(latest.formingCandleCount, 1)
  assert.equal(latest.trade?.time === Date.parse("2026-12-21T10:00:00Z") / 1000, false)
})

test("stale provider history returns an explicit unavailable result", () => {
  const payload = payloadAt("2026-12-21T12:30:00Z")
  const analysis = analyzeLivePowerOf3(payload, {}, Date.parse("2026-12-21T12:36:31Z"))
  assert.equal(analysis.result, null)
  assert.match(analysis.error ?? "", /stale|invalid/i)
})

test("a gap next to the forming bar cannot be bridged into a PO3 setup", () => {
  const payload = payloadAt("2026-12-21T12:30:00Z")
  payload.history = payload.history!.filter((bar) => bar.time !== "2026-12-21T11:00:00.000Z")
  const analysis = analyzeLivePowerOf3(payload, {}, Date.parse("2026-12-21T12:30:00Z"))
  assert.equal(analysis.result, null)
  assert.match(analysis.error ?? "", /contiguous|gap|closed/i)
})
