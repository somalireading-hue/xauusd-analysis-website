import test from "node:test"
import assert from "node:assert/strict"
import { buildNyH4, h4BucketStart, tradingDayKey, evaluateHierarchy } from "../lib/intelligence/hierarchy"
import { detectAlerts } from "../lib/intelligence/alerts"
import { isSpotMarketClosed } from "../lib/intelligence/dataQuality"
import { marketSessions, timesUtcEat } from "../lib/intelligence/sessions"
import type { OhlcBar } from "../lib/indicators"
const sec=(s:string)=>Date.parse(s)/1000
function hours(start:string):OhlcBar[]{const t=sec(start);return Array.from({length:4},(_,i)=>({time:t+3600*i,open:1,high:3,low:0,close:2}))}
test("H4 NY 17:00 boundaries shift with DST and require four consecutive H1",()=>{
  assert.equal(h4BucketStart(sec("2026-01-15T22:00:00Z")),sec("2026-01-15T22:00:00Z"))
  assert.equal(h4BucketStart(sec("2026-07-15T21:00:00Z")),sec("2026-07-15T21:00:00Z"))
  assert.equal(tradingDayKey(sec("2026-03-09T20:59:00Z")),"2026-03-08")
  assert.equal(buildNyH4(hours("2026-01-15T22:00:00Z"),sec("2026-01-16T02:00:00Z")).length,1)
  assert.equal(buildNyH4(hours("2026-01-15T22:00:00Z").filter((_,i)=>i!==2),sec("2026-01-16T02:00:00Z")).length,0)
  assert.equal(buildNyH4(hours("2026-01-15T22:00:00Z"),sec("2026-01-16T01:59:00Z")).length,0)
})
test("conflicting or absent higher timeframes mean no valid setup, independent of 10 AM",()=>{
  const r=evaluateHierarchy([],[],sec("2026-07-15T19:00:00Z"))
  assert.equal(r.state,"no-valid-setup")
  assert.equal(r.entry,null)
  assert.equal(r.fourHour.direction,"insufficient")
})
test("Christmas market closure is not a new-bar failure",()=>{
  assert.equal(isSpotMarketClosed(Date.parse("2026-12-25T14:00:00Z")),true)
  assert.equal(isSpotMarketClosed(Date.parse("2026-12-26T14:00:00Z")),true)
})
test("two-source spikes, baseline threshold, duplicate and stale suppression",()=>{
  const base={time:sec("2026-07-15T15:00:00Z"),value:20,baseline:[10,10,10,10,10],trueRange:1,atr14:1,unit:"broker_ticks",delayedSeconds:30,fresh:true,marketOpen:true}
  const inputs=[{...base,source:"ctrader" as const},{...base,source:"comex" as const,unit:"futures_contracts"}]
  const first=detectAlerts(inputs)
  assert.equal(first.alerts.length,2)
  assert.equal(first.simultaneous,true)
  assert.equal(detectAlerts(inputs,new Set(first.alerts.map(a=>a.id))).alerts.length,0)
  assert.equal(detectAlerts([{...inputs[0],fresh:false}]).alerts.length,0)
  assert.equal(detectAlerts([{...inputs[0],baseline:[10,10,10,10]}]).alerts.length,0)
  assert.equal(detectAlerts([{...inputs[0],source:"lbma",time:sec("2026-07-15T09:30:00Z")}]).alerts[0]?.kind,"benchmark-change")
  assert.equal(detectAlerts([{...inputs[0],source:"gld",time:sec("2026-07-15T01:30:00Z")}]).alerts.length,0)
})
test("all-session labels and UTC/EAT display without gating signals",()=>{
  assert.ok(marketSessions(Date.parse("2026-07-15T02:00:00Z")).includes("Asia"))
  assert.ok(marketSessions(Date.parse("2026-07-15T09:00:00Z")).includes("London"))
  assert.ok(marketSessions(Date.parse("2026-07-15T15:00:00Z")).includes("New York"))
  const label=timesUtcEat(sec("2026-07-15T09:00:00Z"))
  assert.match(label,/09:00:00.*UTC/)
  assert.match(label,/12:00:00.*EAT/)
})
test("stored H4 is authoritative for production; no silent H1 fallback",()=>{
  const now=sec("2026-07-15T19:00:00Z")
  const h1=hours("2026-07-15T09:00:00Z")
  const result=evaluateHierarchy(h1,[],now,undefined,.5,[])
  assert.equal(result.fourHour.direction,"insufficient")
  assert.equal(result.state,"no-valid-setup")
})
