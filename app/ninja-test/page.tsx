export const dynamic = 'force-dynamic'
export const metadata = {title:'Futures API status | XAU/USD Terminal'}
type Status = {state:'not_configured'|'available'|'empty'|'denied'|'unavailable'; status?:number; reason?:'premium_required'|'invalid_key'|'quota_exceeded'|'invalid_range_or_parameter'|'http_error'|'invalid_json'|'unexpected_response'|'timeout'|'network_error'; bars?:number; first?:string; last?:string; checkedAt?:string}

/** Only classify known provider error categories, never render upstream response text. */
function classifyNinjasError(body:string):Status['reason'] {
 const message=body.toLowerCase().slice(0,1500)
 if(/premium|developer plan|business plan|upgrade|subscription/.test(message))return 'premium_required'
 if(/invalid api key|missing api key|api key not found/.test(message))return 'invalid_key'
 if(/quota|monthly limit|exceeded.*calls/.test(message))return 'quota_exceeded'
 if(/invalid.*(period|start|end|range)|out of range|timestamp/.test(message))return 'invalid_range_or_parameter'
 return 'http_error'
}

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
  if(!response.ok){
   // API Ninjas documents premium/quota/invalid-key errors as HTTP 400.
   // Read only a bounded error body for classification; never expose its contents.
   const body=(await response.text().catch(()=>'' )).slice(0,1500)
   const reason=classifyNinjasError(body)
   return {state:response.status===401||response.status===403||reason==='premium_required'||reason==='invalid_key'?'denied':'unavailable',reason,status:response.status,checkedAt}
  }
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
 const tone = result.state === 'available' ? 'ui-banner-info' : 'ui-banner-warn'
 return (
  <main id="main-content" className="ui-shell ninja-shell">
   <header>
    <p className="ui-eyebrow">Diagnostics · Admin only · Provider connectivity</p>
    <h1>Gold futures API check</h1>
    <p className="ui-note">API Ninjas · historical gold futures · 5-minute bars · 22 Dec 2026, 13:00–14:00 UTC</p>
   </header>
   <section className={`ui-banner ${tone} ninja-status`} role="status" aria-live="polite">
    <strong className="ui-banner-title">{title}</strong>
    <div className="ui-banner-message">
     {result.state==='not_configured'&&<p>The provider key is not configured on this deployment. No provider request was made.</p>}
     {result.state==='denied'&&<p>The provider declined access (HTTP {result.status}, diagnostic: {result.reason}). No market data was stored.</p>}
     {result.state==='unavailable'&&<p>Could not confirm historical access (diagnostic: {result.reason}{result.status?`, HTTP ${result.status}`:''}). No market data was stored.</p>}
     {result.state==='empty'&&<p>The provider responded but returned no valid bars for this window.</p>}
     {result.state==='available'&&<p>Received {result.bars} valid OHLC bars from {result.first} to {result.last}. This does not establish GC=F roll identity or import any bars.</p>}
     {result.checkedAt&&<p className="ninja-checked">Checked: {result.checkedAt} (UTC). Provider fetch is cached up to 15 minutes.</p>}
    </div>
   </section>
   <details className="ui-panel ninja-notes">
    <summary>About this diagnostic</summary>
    <p>Diagnostic only. No API key, response body, or price values are shown. A successful request does not mean historical backfill is complete. Configure <code className="ui-code">API_NINJAS_KEY</code> on the server to enable this check.</p>
   </details>
  </main>
 )
}
