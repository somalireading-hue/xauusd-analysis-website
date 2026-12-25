import test from "node:test"
import assert from "node:assert/strict"
import { replayHierarchy } from "../lib/intelligence/hierarchyBacktest"
import type { OhlcBar } from "../lib/indicators"

test("untouched chronological test split and deterministic assumed spreads",()=>{
  const start=Date.parse("2026-07-15T00:00:00Z")/1000
  const m15:OhlcBar[]=Array.from({length:100},(_,i)=>({time:start+i*900,open:3600,high:3602,low:3598,close:3601}))
  const a=replayHierarchy([],[],m15,.2), b=replayHierarchy([],[],m15,.2)
  assert.deepEqual(a,b)
  assert.equal(a.testStart,m15[70].time+900)
  assert.equal(a.trainEnd,m15[69].time+900)
  assert.equal(a.untouchedTest.signals,0)
  assert.equal(a.untouchedTest.averageR,null)
  assert.match(a.label,/ASSUMED SPREAD/)
  assert.throws(()=>replayHierarchy([],[],m15,-1))
})
