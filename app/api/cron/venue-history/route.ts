import { timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import { getServiceClient } from '@/lib/supabase'
import {buildGcH4,buildGldH4,parseYahooVenue,PERIOD_MINUTES,YAHOO_LOOKBACK_DAYS,type VenuePeriod,type VenueSource} from '@/lib/venueHistory'
export const runtime='nodejs'
export const dynamic='force-dynamic'
export const maxDuration=60
const periods=['M5','M15','H1'] as const
const sources=['comex','gld'] as const
/** One bounded historical page per invocation; callers must record next cursor externally.
 * Yahoo may return fewer bars than requested and does not guarantee historical availability. */
export async function POST(req:Request){
 const secrets=[process.env.CRON_SECRET,process.env.SUPABASE_SERVICE_ROLE_KEY].filter((v):v is string=>Boolean(v))
 const token=(req.headers.get('authorization')??'').replace(/^Bearer /,'')
 if(!token||!secrets.some(secret=>Buffer.byteLength(secret)===Buffer.byteLength(token)&&timingSafeEqual(Buffer.from(secret),Buffer.from(token))))return NextResponse.json({ok:false,error:'unauthorized'},{status:401})
 const db=getServiceClient()
 if(!db)return NextResponse.json({ok:false,error:'service unavailable'},{status:503})
 const url=new URL(req.url),source=url.searchParams.get('source'),period=url.searchParams.get('period')
 if(!sources.includes(source as VenueSource)||!periods.includes(period as typeof periods[number]))return NextResponse.json({ok:false,error:'invalid source or period'},{status:400})
 const venue=source as VenueSource, tf=period as typeof periods[number],now=Date.now()
 const cursor=url.searchParams.get('end')
 const end=cursor?Date.parse(cursor):now
 if(!Number.isFinite(end)||end>now+60_000||end<now-YAHOO_LOOKBACK_DAYS[tf]*86_400_000)return NextResponse.json({ok:false,error:'end outside Yahoo lookback'},{status:400})
 // Yahoo intraday 5m/15m permits at most 60 days; avoid provider per-request range caps.
 const windowMs=(tf==='H1'?25:6)*86_400_000
 const begin=Math.max(end-windowMs,now-YAHOO_LOOKBACK_DAYS[tf]*86_400_000)
 const symbol=venue==='comex'?'GC=F':'GLD'
 const endpoint=`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${Math.floor(begin/1000)}&period2=${Math.floor(end/1000)}&interval=${tf==='H1'?'60m':`${PERIOD_MINUTES[tf]}m`}&events=false`
 let bars
 try{
  const response=await fetch(endpoint,{headers:{Accept:'application/json','User-Agent':'Mozilla/5.0 (compatible; market-history/1.0)'},signal:AbortSignal.timeout(10000),cache:'no-store'})
  if(!response.ok)throw new Error(`upstream status ${response.status}`)
  bars=parseYahooVenue(await response.json(),venue,tf,now)
 }catch(e){return NextResponse.json({ok:false,error:e instanceof Error?e.message:'upstream unavailable'},{status:502})}
 const all= tf==='H1'?[...bars,...(venue==='comex'?buildGcH4(bars,now):buildGldH4(bars,now))]:bars
 // Flag a roll switch landing exactly on this page's first bar of a period:
 // compare its inferred contract month with the latest stored bar before it.
 if(venue==='comex'){
  for(const p of [...new Set(all.map(b=>b.period))]){
   const first=[...all.filter(b=>b.period===p)].sort((a,b)=>a.ts.localeCompare(b.ts))[0]
   if(!first?.contract_month)continue
   const {data:prevRows}=await db.from('xauusd_analysis_candles').select('contract_month').eq('source','comex').eq('symbol','GC=F').eq('period',p).lt('ts',first.ts).order('ts',{ascending:false}).limit(1)
   const prevMonth=(prevRows?.[0] as {contract_month?:string|null}|undefined)?.contract_month
   if(prevMonth&&prevMonth!==first.contract_month)first.is_roll=true
  }
 }
 // Do not erase existing stored history if Yahoo temporarily reports missing volume/partial rows.
 let written=0
 for(let i=0;i<all.length;i+=200){
  const batch=all.slice(i,i+200).map(b=>({source:b.source,environment:b.environment,symbol:b.symbol,period:b.period,ts:b.ts,o:b.o,h:b.h,l:b.l,c:b.c,activity:b.activity,activity_unit:b.activity_unit,duration_minutes:b.duration_minutes,partial:b.partial,contract_month:b.contract_month??null,is_roll:b.is_roll??false,roll_source:b.roll_source??null}))
  const {error}=await db.from('xauusd_analysis_candles').upsert(batch,{onConflict:'source,environment,symbol,period,ts',ignoreDuplicates:true})
  if(error)return NextResponse.json({ok:false,error:'database write failed',written},{status:500})
  written+=batch.length
 }
 const coverage=Object.fromEntries(['M5','M15','H1','H4'].map(p=>[p,all.filter(b=>b.period===p).length]))
 return NextResponse.json({ok:true,source:venue,period:tf,requested:{begin:new Date(begin).toISOString(),end:new Date(end).toISOString()},returned:bars.length,submitted:written,period_counts:coverage,next_end:begin>now-YAHOO_LOOKBACK_DAYS[tf]*86_400_000?new Date(begin).toISOString():null,note:'submitted is not inserted count; overlapping pages are idempotent'})
}
