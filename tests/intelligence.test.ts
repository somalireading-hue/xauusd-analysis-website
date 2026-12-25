import assert from "node:assert/strict"
import test from "node:test"
import { resampleM15, resampleM5 } from "../lib/intelligence/resample"
import { classifyFreshness } from "../lib/intelligence/dataQuality"
import { nyHourMs, nyDateKey } from "../lib/intelligence/nyTime"
import { computeBias15m } from "../lib/intelligence/bias15m"
import { computeConfirmation5m, signalIdFor } from "../lib/intelligence/confirm5m"
import { computeTargets } from "../lib/intelligence/targets"
import { analyzeXauusd } from "../lib/intelligence/analysis"
import { walkForward } from "../lib/intelligence/walkforward"
import type { OhlcBar } from "../lib/indicators"
import type { Bias15mResult, Po3Result } from "../lib/intelligence/types"

const start = Date.parse("2026-12-23T14:00:00Z")
function m1(n: number) { return Array.from({length:n}, (_, i) => ({ts:new Date(start+i*60_000).toISOString(),o:3600+i*.01,h:3601+i*.01,l:3599+i*.01,c:3600.2+i*.01,volume:10})) }
function m5(n: number): OhlcBar[] { return Array.from({length:n}, (_,i) => ({time:start/1000+i*300,open:3600,high:3602,low:3598,close:3601})) }
const bias: Bias15mResult = {direction:"bullish",score:75,asOf:start/1000,source:"ctrader",dataQuality:"healthy",reasons:[],conflictingEvidence:[],invalidation:[],prevSessionHigh:3610,prevSessionLow:3580,prevDayHigh:3620,prevDayLow:3570,atr:2}
const po3: Po3Result = {phase:"manipulation-detected",sessionDate:"2026-12-23",eventTime:start/1000,openingReference:3600,accumulationRange:{low:3598,high:3605,startTime:start/1000,endTime:start/1000+3600,atrMultiple:1},liquidityAbove:3605,liquidityBelow:3598,sweep:{direction:"below",price:3595,time:start/1000,sweptLevel:3598,reclaimed:true,reclaimTime:start/1000+300,displacementTime:null},agreesWithBias:true,reasons:[],dataQuality:"healthy"}

test("aggregation drops forming candle, dedupes rows and labels tick volume", () => {
  const rows=m1(16); rows.push({...rows[0],volume:20})
  const result=resampleM15(rows,start+15*60_000)
  assert.equal(result.bars.length,1)
  assert.equal(result.formingDropped,1)
  assert.equal(result.bars[0].tickVolume,160)
  assert.equal(result.bars[0].missingMinutes,0)
  assert.equal(resampleM5(rows,start+5*60_000).bars.length,1)
})
test("missing M1 minutes are flagged, never fabricated", () => {
  const rows=m1(15).filter((_,i)=>i!==7)
  const r=resampleM15(rows,start+15*60_000)
  assert.equal(r.bars[0].missingMinutes,1)
  assert.equal(r.bars[0].sourceBars,14)
})
test("New York 10 AM handles EST/EDT and DST dates", () => {
  assert.equal(new Date(nyHourMs("2026-01-15",10)).toISOString(),"2026-01-15T15:00:00.000Z")
  assert.equal(new Date(nyHourMs("2026-07-15",10)).toISOString(),"2026-07-15T14:00:00.000Z")
  assert.equal(new Date(nyHourMs("2026-03-08",10)).toISOString(),"2026-03-08T14:00:00.000Z")
  assert.equal(nyDateKey(nyHourMs("2026-11-01",10)),"2026-11-01")
})
test("successful sync with old candles is stale, market closure not a false failure", () => {
  const now=Date.parse("2026-12-23T15:00:00Z")
  assert.equal(classifyFreshness({lastBarMs:now-3_600_000,lastSyncMs:now,candleCount:50,nowMs:now}).state,"stale")
  assert.equal(classifyFreshness({lastBarMs:now-3_600_000,lastSyncMs:now,candleCount:2,nowMs:now}).state,"insufficient-history")
  assert.equal(classifyFreshness({lastBarMs:now-3_600_000,lastSyncMs:now,candleCount:50,nowMs:Date.parse("2026-12-26T15:00:00Z")}).state,"market-closed")
})
test("stale, insufficient and incomplete data suppress analysis and levels", () => {
  const r=analyzeXauusd({m1:m1(20),environment:"demo",nowMs:start+20*60_000})
  assert.equal(r.bias15m.direction,"insufficient")
  assert.equal(r.confirmation5m.state,"no-setup")
  assert.equal(r.targets.stopLoss,null)
  assert.equal(r.currentSpread,null)
  assert.equal(r.sourceEnvironment,"demo")
})
test("bias ignores insufficient and stale M15 history", () => {
  assert.equal(computeBias15m(m5(10)).direction,"insufficient")
  assert.equal(computeBias15m(m5(40),{dataQuality:"stale"}).direction,"insufficient")
})
test("sweep needs confirmed close, spread and HTF agreement; stable IDs", () => {
  const candles=m5(18)
  candles[candles.length-1]={...candles.at(-1)!,open:3598,close:3604,high:3605,low:3597}
  const noSpread=computeConfirmation5m(candles,bias,po3,null)
  assert.equal(noSpread.state,"awaiting-confirmation")
  assert.equal(noSpread.conditions.find(c=>c.id==="spread")?.status,"unavailable")
  assert.equal(computeConfirmation5m(candles,bias,po3,1).state,"awaiting-confirmation")
  const conflict=computeConfirmation5m(candles,{...bias,direction:"bearish"},po3,.1)
  assert.equal(conflict.state,"invalidated")
  const noReclaim=computeConfirmation5m(candles,bias,{...po3,sweep:{...po3.sweep!,reclaimed:false}},.1)
  assert.equal(noReclaim.state,"sweep-detected")
  assert.equal(signalIdFor("bullish",100,3600,200),signalIdFor("bullish",100,3600,200))
})
test("targets null without confirmation; valid plan orders TP1-3 and stop", () => {
  const candles=m5(35)
  const empty=computeTargets(candles,candles,bias,po3,{state:"awaiting-confirmation",signalId:null,confirmationTime:null,direction:null,conditions:[],transitionReasons:[],dataQuality:"healthy"})
  assert.equal(empty.stopLoss,null)
  const confirmed={state:"entry-trigger-confirmed" as const,signalId:"sig-test",confirmationTime:candles.at(-1)!.time,direction:"bullish" as const,conditions:[],transitionReasons:[],dataQuality:"healthy" as const}
  const plan=computeTargets(candles,candles,bias,po3,confirmed)
  assert.ok(plan.stopLoss != null && plan.stopLoss < 3595)
  assert.ok(plan.tp1 != null && plan.tp1.price > 3601)
  assert.ok(plan.tp2 != null && plan.tp2.price >= plan.tp1!.price)
  assert.ok(plan.riskReward.tp1 != null && plan.riskReward.tp1 > 0)
})
test("walk-forward ordering and deterministic empty-sample report", () => {
  const input={m1:m1(60),environment:"demo" as const}
  const a=walkForward(input), b=walkForward(input)
  assert.deepEqual(a,b)
  assert.equal(a.evaluated,0)
  assert.equal(a.directionalAccuracy,null)
  assert.equal(a.baseline,"no-trade")
})
