import test from "node:test"
import assert from "node:assert/strict"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import PowerOf3Panel from "@/app/components/PowerOf3Panel"
import LivePowerOf3Panel from "@/app/components/LivePowerOf3Panel"
import { RiskMap } from "@/app/components/panels"
import type { RiskPlan } from "@/lib/risk"
import { analyzePowerOf3 } from "./powerOf3"
import { HOUR, mirrorPowerOf3Fixture, po3Bar, powerOf3Fixture } from "./powerOf3.fixtures"

function textOf(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
}

function panelText(result: ReturnType<typeof analyzePowerOf3>): string {
  return textOf(renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" defaultExpanded />))
}

test("nonempty PO3 panel renders its chart, historical entry record and session table", () => {
  const { bars, asOf } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf })
  const trade = result.sessions.find((item) => item.key === "2026-12-14")?.trade
  assert.ok(trade)

  const html = renderToStaticMarkup(<PowerOf3Panel result={result} selectedInterval="1h" defaultExpanded />)
  const text = textOf(html)

  assert.match(html, /chart-container/)
  assert.match(html, /height:250px/)
  assert.doesNotMatch(html, /height:560px/)
  assert.match(html, /Power of 3 — accumulation, manipulation and marked entries/)
  assert.match(html, /po3-chart-legend/)
  assert.match(html, /po3-chart-trade/)
  assert.match(html, /po3-session-table/)
  assert.match(text, /10 AM Power of 3 · Trade Map/)
  assert.match(text, /Open > Low > High/)
  assert.doesNotMatch(text, /→|▲|▼/)
  assert.match(text, /LATEST CLOSED-CANDLE ENTRY/)
  assert.match(text, /Historical reference only; not a current entry or live order/)
  assert.doesNotMatch(text, /CURRENT TRADE LEVELS/)
  assert.match(text, /Data snapshot/)
  assert.match(text, /LONG/)
  assert.match(text, new RegExp(trade.price.toFixed(2)))
  assert.match(text, new RegExp(trade.stop.toFixed(2)))
  assert.match(text, new RegExp(trade.target!.toFixed(2)))
  assert.match(text, /D CONFIRMED/)
  assert.doesNotMatch(text, /No complete session open/)
  assert.match(text, /O · session open/)
  assert.match(text, /A · accumulation/)
  assert.match(text, /M \/ M\? · sweep \/ pending/)
  assert.match(text, /R \/ R\? · reclaim \/ pending/)
  assert.match(text, /D · distribution/)
  assert.match(text, /LONG \/ SHORT · entry/)
  assert.match(text, /Entry gate/)
  assert.match(text, /Sweep stop/)
  assert.match(text, /Range target/)
  assert.match(text, /latest visible closed-candle record/)
  assert.match(text, /Risk distance \/ oz/)
  assert.match(text, new RegExp(trade.risk.toFixed(2)))
  assert.match(text, /snapshot .* UTC/)
})

test("live PO3 chart identifies cTrader and keeps chart context visible", () => {
  const { bars, asOf } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf })
  const html = renderToStaticMarkup(
    <PowerOf3Panel
      result={result}
      selectedInterval="1h"
      defaultExpanded
      liveHistory={{ fetchedAt: new Date(asOf).toISOString(), truncated: false, hasForming: false }}
    />,
  )
  const text = textOf(html)

  assert.match(text, /LIVE CTRADER SPOT HISTORY/)
  assert.match(text, /Live cTrader spot history/)
  assert.doesNotMatch(text, /TWELVE DATA SPOT HISTORY/)
  assert.match(text, /snapshot .* UTC/)
})

test("unavailable PO3 history also identifies cTrader rather than Twelve Data", () => {
  const { bars, asOf } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf })
  const html = renderToStaticMarkup(
    <LivePowerOf3Panel
      fallbackResult={{ ...result, candles: [], sessions: [] }}
      options={{}}
      selectedInterval="1h"
    />,
  )
  const text = textOf(html)

  assert.match(text, /PO3 UNAVAILABLE · CTRADER SPOT HISTORY/)
  assert.doesNotMatch(text, /TWELVE DATA SPOT HISTORY/)
})

test("unavailable live history keeps historical phases and previous opens visible", () => {
  const { bars, asOf } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf })
  const trade = result.sessions.find((item) => item.trade)?.trade
  assert.ok(trade)

  const html = renderToStaticMarkup(
    <LivePowerOf3Panel fallbackResult={result} options={{}} selectedInterval="1h" defaultExpanded />,
  )
  const text = textOf(html)

  assert.match(text, /CURRENT PO3 UNAVAILABLE/)
  assert.match(text, /HISTORICAL CACHED SUPABASE SNAPSHOT/)
  assert.match(text, /stale snapshot state, not current confirmations/)
  assert.match(text, /HISTORICAL SESSION/)
  assert.match(text, /Accum\./)
  assert.match(text, /Manip\./)
  assert.match(text, /Distrib\./)
  assert.match(text, /PREVIOUS SESSION OPENS & ENTRIES/)
  assert.match(text, /Session open/)
  assert.match(text, /Confirmed entry/)
  assert.match(text, new RegExp(trade.price.toFixed(2)))
  assert.match(text, /Historical closed-candle record; not a current entry, signal, or live order/)
  assert.doesNotMatch(html, /chart-forming-candle/)
})

test("forming sweep renders as pending with no confirmed M or current entry", () => {
  const { bars, start } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf: start * 1000 + 7.5 * HOUR * 1000 })
  const text = panelText(result)
  assert.match(text, /pending/i)
  assert.match(text, /Forming low wick/i)
  assert.match(text, /No entry is marked in the latest cached session/)
  assert.match(text, /CURRENT PO3 STATUS/)
  assert.doesNotMatch(text, /LATEST CLOSED-CANDLE ENTRY/)
})

test("a later forming sweep is visible beside confirmed M without becoming an entry", () => {
  const { bars, start } = powerOf3Fixture()
  const at = (hour: number, bar: ReturnType<typeof po3Bar>) => {
    const index = bars.findIndex((item) => item.time === start + hour * HOUR)
    bars[index] = bar
  }
  at(7, po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100))
  at(8, po3Bar(start + 8 * HOUR, 100, 100.8, 99.2, 100.1))
  const result = analyzePowerOf3(bars.filter((item) => item.time <= start + 8 * HOUR), {
    asOf: start * 1000 + 8.5 * HOUR * 1000,
  })
  const current = result.sessions[result.sessions.length - 1]
  const text = panelText(result)

  assert.equal(current.manipulation?.sweepPrice, 99.6)
  assert.equal(current.pendingManipulation?.sweepPrice, 99.2)
  assert.match(text, /Forming sweep/)
  assert.match(text, /99\.20/)
  assert.match(text, /No entry is marked in the latest cached session/)
})

test("unreclaimed sweep renders M and its stop but explicitly has no entry", () => {
  const { bars, start } = powerOf3Fixture()
  const index = bars.findIndex((item) => item.time === start + 7 * HOUR)
  bars[index] = po3Bar(start + 7 * HOUR, 100.8, 101.2, 99.6, 100)
  const unreclaimed = bars.filter((item) => item.time <= start + 7 * HOUR)
  const result = analyzePowerOf3(unreclaimed, { asOf: start * 1000 + 8 * HOUR * 1000 })
  const text = panelText(result)
  assert.match(text, /awaiting close back above/i)
  assert.match(text, /Sweep stop/)
  assert.match(text, /99\.49/)
  assert.match(text, /No entry is marked in the latest cached session/)
  assert.match(text, /Awaiting close/)
})

test("counter-bias sweep renders a visible conflict rather than a trade", () => {
  const { bars, start } = powerOf3Fixture()
  const mirrored = mirrorPowerOf3Fixture(bars)
  const index = mirrored.findIndex((item) => item.time === start + 7 * HOUR)
  mirrored[index] = po3Bar(start + 7 * HOUR, 99.2, 99.4, 98.0, 99.2)
  const result = analyzePowerOf3(mirrored.filter((item) => item.time <= start + 7 * HOUR), {
    asOf: start * 1000 + 8 * HOUR * 1000,
  })
  const text = panelText(result)
  assert.match(text, /BIAS CONFLICT/)
  assert.match(text, /No counter-bias entry is allowed/)
  assert.match(text, /No entry is marked in the latest cached session/)
})

test("ATR strip is volatility-only and cannot render a generic bearish trade plan", () => {
  const plan: RiskPlan = {
    valid: false,
    reason: "volatility-only fixture; execution levels must remain hidden",
    strategyId: "research-only",
    strategyName: "Research only",
    confluenceScore: 0,
    setupKey: null,
    signalTime: null,
    entry: 100,
    atr: 2,
    atrPct: 2,
    risk: 3,
    riskPct: 3,
    bias: "BEARISH",
    stop: { price: 97, dist: 3, rr: 1 },
    tp1: { price: 94, dist: 6, rr: 2 },
    tp2: { price: 91, dist: 9, rr: 3 },
    tp3: { price: 88, dist: 12, rr: 4 },
  }
  const html = renderToStaticMarkup(<RiskMap plan={plan} />)
  const text = textOf(html)
  assert.match(text, /ATR\(14\) volatility · not a trade signal/)
  assert.match(text, /INDEPENDENT OF PO3/)
  assert.match(text, /last close · not an entry/)
  assert.match(text, /no generic ATR entry, SL or TP/)
  assert.doesNotMatch(text, /BEARISH|TP1|TP2|TP3|97\.00|94\.00/)
  assert.doesNotMatch(html, /risk-cell-stop|risk-cell-tp/)
})
