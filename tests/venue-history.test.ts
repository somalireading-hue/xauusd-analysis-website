import {test} from 'node:test'
import {strict as assert} from 'node:assert'
import {buildGcH4,buildGldH4,gcH4Start,inferGcContractMonth,parseYahooVenue,comexFuturesOz,estimatedGldOz,type VenueBar} from '../lib/venueHistory'
const bar=(source:'comex'|'gld',ts:string,duration_minutes=60):VenueBar=>({source,environment:'independent',symbol:source==='gld'?'GLD':'GC=F',period:'H1',ts,o:1,h:2,l:1,c:2,activity:3,activity_unit:source==='gld'?'etf_shares':'futures_contracts',duration_minutes,partial:duration_minutes<60})
test('GC NY 17:00 H4 windows shift in UTC at DST',()=>{
 assert.equal(new Date(gcH4Start(Date.parse('2026-01-05T22:00:00Z'))).toISOString(),'2026-01-05T22:00:00.000Z')
 assert.equal(new Date(gcH4Start(Date.parse('2026-07-06T21:00:00Z'))).toISOString(),'2026-07-06T21:00:00.000Z')
})
test('GC refuses incomplete H4, aggregates full window without inventing volume',()=>{
 const start=Date.parse('2026-01-05T22:00:00Z');const bars=[0,1,2,3].map(i=>bar('comex',new Date(start+i*3600000).toISOString()))
 assert.equal(buildGcH4(bars.slice(0,3),start+4*3600000).length,0)
 assert.equal(buildGcH4(bars,start+4*3600000)[0].activity,12)
 bars[1].activity=null
 assert.equal(buildGcH4(bars,start+4*3600000)[0].activity,null)
})
test('GLD produces regular-hours 240m and labelled 150m windows',()=>{
 const start=Date.parse('2026-01-05T14:30:00Z');const bars=[0,1,2,3,4,5,6].map(i=>bar('gld',new Date(start+i*3600000).toISOString(),i===6?30:60))
 const result=buildGldH4(bars,Date.parse('2026-01-05T21:00:00Z'))
 assert.deepEqual(result.map(b=>[b.duration_minutes,b.partial]),[[240,false],[150,true]])
})
test('Yahoo null OHLC rejected and estimated ounces require dated ratio',()=>{
 const ts=Math.floor(Date.parse('2026-01-05T14:30:00Z')/1000)
 const payload={chart:{result:[{timestamp:[ts,ts+300],indicators:{quote:[{open:[1,null],high:[2,2],low:[1,1],close:[2,2],volume:[4,5]}]}}]}}
 assert.equal(parseYahooVenue(payload,'gld','M5',Date.parse('2026-01-05T15:00:00Z')).length,1)
 assert.equal(comexFuturesOz(4),400)
 assert.equal(estimatedGldOz(4,null),null)
})
test('inferred COMEX GC contract month follows the first-notice calendar',()=>{
 // Mid-June 2026: June contract already past first notice -> August front.
 assert.equal(inferGcContractMonth(Date.parse('2026-06-18T18:00:00Z')),'2026-08')
 assert.equal(inferGcContractMonth(Date.parse('2026-07-31T12:00:00Z')),'2026-08')
 // Aug 1 2026 is a Saturday (first business day Mon Aug 3): still August front.
 assert.equal(inferGcContractMonth(Date.parse('2026-08-01T00:00:00Z')),'2026-08')
 assert.equal(inferGcContractMonth(Date.parse('2026-08-03T00:00:00Z')),'2026-10')
 // Feb 1 2026 is a Sunday (first business day Mon Feb 2).
 assert.equal(inferGcContractMonth(Date.parse('2026-02-01T00:00:00Z')),'2026-02')
 assert.equal(inferGcContractMonth(Date.parse('2026-02-02T00:00:00Z')),'2026-04')
 // December rolls into February of the next year.
 assert.equal(inferGcContractMonth(Date.parse('2026-12-01T12:00:00Z')),'2027-02')
 assert.equal(inferGcContractMonth(Date.parse('2026-12-24T18:00:00Z')),'2027-02')
 assert.equal(inferGcContractMonth(Date.parse('2026-01-15T12:00:00Z')),'2026-02')
})
test('parser stamps inferred contract month and flags the roll bar',()=>{
 const t1=Math.floor(Date.parse('2026-08-02T23:55:00Z')/1000)
 const t2=Math.floor(Date.parse('2026-08-03T00:00:00Z')/1000)
 const payload={chart:{result:[{timestamp:[t1,t2],indicators:{quote:[{open:[3640,3641],high:[3642,3643],low:[3639,3640],close:[3641,3642],volume:[100,260]}]}}]}}
 const bars=parseYahooVenue(payload,'comex','M5',Date.parse('2026-08-03T01:00:00Z'))
 assert.equal(bars.length,2)
 assert.equal(bars[0].contract_month,'2026-08')
 assert.equal(bars[0].is_roll,false)
 assert.equal(bars[1].contract_month,'2026-10')
 assert.equal(bars[1].is_roll,true)
 assert.equal(bars[1].roll_source,'inferred_calendar')
})
