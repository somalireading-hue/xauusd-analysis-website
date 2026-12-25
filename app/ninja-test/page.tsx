import Link from 'next/link'

export const dynamic = 'force-dynamic'
export const metadata = {title:'Futures API status | XAU/USD Terminal'}
type Status = {state:'not_configured'|'available'|'empty'|'denied'|'unavailable'; status?:number; reason?:'http_error'|'invalid_json'|'unexpected_response'|'timeout'|'network_error'; bars?:number; first?:string; last?:string; checkedAt?:string}

async function check():Promise<Status> {
 const key=process.env.API_NINJAS_KEY
 if(!key)return {state:'not_configured'}
 const checkedAt=new Date().toISOString()
 // One closed historical hour, not a moving window. Cached for 15 minutes to avoid repeat usage.
 const start=Math.floor(Date.parse('2026-12-22T13:00:00Z')/1000)
 const end=start+3600
 try {
  const response=await fetch(`https://api.api-ninjas.com/v1/goldpricehistorical?period=5m&start=${start}&end=${end}`,{
   headers:{'X-Api-Key':key,Accept:'application/json'},next:{revalidate:900},signal:AbortSignal.timeout(12000),
  })
  if(!response.ok)return {state:response.status===401||response.status===403?'denied':'unavailable',reason:'http_error',status:response.status,checkedAt}
  let value:unknown
  try {value=await response.json()}catch{return {state:'unavailable',reason:'invalid_json',status:response.status,checkedAt}}
  if(!Array.isArray(value))return {state:'unavailable',reason:'unexpected_response',status:response.status,checkedAt}
  const times=value.flatMap((row:unknown)=>{
   if(!row||typeof row!=='object')return []
   const entry=row as Record<string,unknown>
   return typeof entry.time==='number'&&['open','high','low','close'].every(k=>typeof entry[k]==='number')?[entry.time]:[]
  }).sort((a:number,b:number)=>a-b)
  return {state:times.length?'available':'empty',bars:times.length,first:times.length?new Date(times[0]*1000).toISOString():undefined,last:times.length?new Date(times.at(-1)!*1000).toISOString():undefined,checkedAt}
 }catch(error){return {state:'unavailable',reason:error instanceof Error&&error.name==='TimeoutError'?'timeout':'network_error',checkedAt}}
}

export default async function NinjaTestPage(){
 const result=await check()
 const title={not_configured:'Not configured',available:'Historical API responded',empty:'No valid historical bars returned',denied:'Access denied',unavailable:'API unavailable'}[result.state]
 return <main style={{maxWidth:720,margin:'48px auto',padding:'24px',color:'#e8edf5',background:'#131b2a',borderRadius:16,fontFamily:'system-ui'}}>
  <Link href="/gold-intensity" style={{color:'#89b9f5'}}>← Gold intensity</Link>
  <h1>Gold futures API check</h1>
  <p>API Ninjas · historical gold futures · 5-minute bars · 22 Dec 2026, 13:00–14:00 UTC</p>
  <div role="status" style={{padding:20,border:'1px solid #44546e',borderRadius:12}}>
   <strong>{title}</strong>
   {result.state==='not_configured'&&<p>API_NINJAS_KEY is missing from this preview deployment. No provider request was made.</p>}
   {result.state==='denied'&&<p>Provider returned HTTP {result.status}. The account may not have historical access. No market data was stored.</p>}
   {result.state==='unavailable'&&<p>Could not confirm historical access. Diagnostic: {result.reason}{result.status?` (HTTP ${result.status})`:''}. No market data was stored.</p>}
   {result.state==='empty'&&<p>The provider responded but returned no valid bars for this window.</p>}
   {result.state==='available'&&<p>Received {result.bars} valid OHLC bars from {result.first} to {result.last}. This does not establish GC=F roll identity or import any bars.</p>}
   {result.checkedAt&&<p>Checked: {result.checkedAt} (UTC). Provider fetch is cached up to 15 minutes.</p>}
  </div>
  <p style={{color:'#aebbd0'}}>Diagnostic only. No API key, response body, or price values are shown. A successful request does not mean historical backfill is complete.</p>
 </main>
}
