import { isGldMarketActive } from "./gold-intensity/math"
import { nyDateKey, nyHourMs, prevNyDateKey } from "./intelligence/nyTime"

export type VenueSource = "comex" | "gld"
export type VenuePeriod = "M5" | "M15" | "H1" | "H4"
export interface VenueBar {
  source: VenueSource
  environment: "independent"
  symbol: "GC=F" | "GLD"
  period: VenuePeriod
  ts: string
  o: number; h: number; l: number; c: number
  activity: number | null
  activity_unit: "futures_contracts" | "etf_shares"
  /** Actual elapsed bar window; GLD's final H4 window is 150 minutes. */
  duration_minutes: number
  partial: boolean
  /** COMEX GC inferred front delivery month (YYYY-MM); comex rows only. */
  contract_month?: string | null
  /** True on the first bar of a new inferred contract month (roll switch). */
  is_roll?: boolean
  /** Derivation method for contract_month; never implies exchange prints. */
  roll_source?: string | null
}

export const GC_ROLL_SOURCE = "inferred_calendar" as const
const GC_DELIVERY_MONTHS = [2, 4, 6, 8, 10, 12]

/**
 * Infer the COMEX GC front delivery month (YYYY-MM) for a bar timestamp.
 * GC delivery months are Feb/Apr/Jun/Aug/Oct/Dec; the front contract is the
 * current delivery month until its first notice date (first business day of
 * the delivery month), then the next delivery month. Yahoo's GC=F continuous
 * series rolls by volume, which can precede first notice by a few days, so
 * this is a calendar inference (roll_source=inferred_calendar), not an exact
 * per-contract print. Mirrors the SQL backfill in migration 20261226120000.
 */
export function inferGcContractMonth(ms: number): string {
  const date = new Date(ms)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  let deliveryYear = year
  let deliveryMonth: number
  if (GC_DELIVERY_MONTHS.includes(month)) {
    const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
    const firstBusinessDay = firstDow === 6 ? 3 : firstDow === 0 ? 2 : 1
    if (day < firstBusinessDay) {
      deliveryMonth = month
    } else if (month === 12) {
      deliveryMonth = 2
      deliveryYear = year + 1
    } else {
      deliveryMonth = month + 2
    }
  } else {
    let candidate = month + 1
    if (candidate % 2 === 1) candidate += 1
    if (candidate > 12) {
      deliveryMonth = 2
      deliveryYear = year + 1
    } else {
      deliveryMonth = candidate
    }
  }
  return `${deliveryYear}-${String(deliveryMonth).padStart(2, "0")}`
}

/** Stamp inferred contract month + within-batch roll switches on comex bars (input must be ts-sorted). */
export function stampGcContractMonths(bars: VenueBar[]): VenueBar[] {
  let prev: string | null = null
  return bars.map((bar) => {
    if (bar.source !== "comex") return { ...bar, contract_month: null, is_roll: false, roll_source: null }
    const contractMonth = inferGcContractMonth(Date.parse(bar.ts))
    const isRoll = prev !== null && contractMonth !== prev
    prev = contractMonth
    return { ...bar, contract_month: contractMonth, is_roll: isRoll, roll_source: GC_ROLL_SOURCE }
  })
}
export const PERIOD_MINUTES: Record<Exclude<VenuePeriod,"H4">,number> = {M5:5,M15:15,H1:60}
export const YAHOO_LOOKBACK_DAYS: Record<Exclude<VenuePeriod,"H4">,number> = {M5:60,M15:60,H1:729}
const NY_CLOSE_MINUTES = 16*60

/** Parse Yahoo's chart response without replacing nulls with zero or accepting forming bars.
 * Input period must match the request; rows retain independent source identity. */
export function parseYahooVenue(payload:unknown,source:VenueSource,period:Exclude<VenuePeriod,"H4">,nowMs:number):VenueBar[] {
  const result=(payload as any)?.chart?.result?.[0]
  const times=result?.timestamp, quote=result?.indicators?.quote?.[0]
  if(!Array.isArray(times)||!quote)return []
  const length=PERIOD_MINUTES[period]
  const rows=new Map<string,VenueBar>()
  for(let i=0;i<times.length;i++){
    const ms=Number(times[i])*1000
    if(!Number.isFinite(ms)||ms<=0)continue
    const {open,high,low,close,volume}=quote
    const o=Number(open?.[i]),h=Number(high?.[i]),l=Number(low?.[i]),c=Number(close?.[i])
    if([open?.[i],high?.[i],low?.[i],close?.[i]].some(v=>v==null) ||
       ![o,h,l,c].every(v=>Number.isFinite(v)&&v>0) || h<Math.max(o,c,l) || l>Math.min(o,c,h))continue
    const ts=new Date(ms).toISOString()
    if(source==="gld"&&!isGldMarketActive(ms))continue
    // GLD Yahoo H1 starts 09:30 NY and the last 15:30 bar is 30m.
    const nyHour=Number(new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour:"2-digit",hourCycle:"h23"}).format(ms))
    const nyMinute=Number(new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",minute:"2-digit"}).format(ms))
    const left=NY_CLOSE_MINUTES-(nyHour*60+nyMinute)
    const duration=source==="gld"?Math.min(length,left):length
    if(duration<=0||ms+duration*60_000>nowMs)continue
    const activity=typeof volume?.[i]==="number"&&Number.isSafeInteger(volume[i])&&volume[i]>=0?volume[i]:null
    rows.set(ts,{source,environment:"independent",symbol:source==="comex"?"GC=F":"GLD",period,ts,o,h,l,c,activity,activity_unit:source==="comex"?"futures_contracts":"etf_shares",duration_minutes:duration,partial:duration<length})
  }
  return stampGcContractMonths([...rows.values()].sort((a,b)=>a.ts.localeCompare(b.ts)))
}

/** GC futures daily session rolls at 17:00 NY, H4 blocks thereafter. */
export function gcH4Start(ms:number):number {
  const date=nyDateKey(ms)
  const tradingDate=ms<nyHourMs(date,17)?prevNyDateKey(date):date
  const start=nyHourMs(tradingDate,17)
  return start+Math.floor((ms-start)/(4*3_600_000))*4*3_600_000
}
/** Build GC H4 only when all four consecutive H1 candles exist. No synthetic gaps. */
export function buildGcH4(h1:VenueBar[],nowMs:number):VenueBar[] {
  const groups=new Map<number,VenueBar[]>()
  for(const b of h1.filter(b=>b.source==="comex"&&b.period==="H1")){
    const ms=Date.parse(b.ts),start=gcH4Start(ms)
    if(ms+3_600_000>nowMs)continue
    groups.set(start,[...(groups.get(start)??[]),b])
  }
  return [...groups].sort(([a],[b])=>a-b).flatMap(([start,bars])=>{
    bars.sort((a,b)=>a.ts.localeCompare(b.ts))
    if(bars.length!==4 || bars.some((b,i)=>Date.parse(b.ts)!==start+i*3_600_000))return []
    return [aggregateH4(bars,start,240,false)]
  })
}
/** GLD H4 windows: 09:30–13:30 (240m), 13:30–16:00 (150m). */
export function buildGldH4(h1:VenueBar[],nowMs:number):VenueBar[] {
  const groups=new Map<string,VenueBar[]>()
  for(const b of h1.filter(b=>b.source==="gld"&&b.period==="H1")){
    const ms=Date.parse(b.ts)
    if(!isGldMarketActive(ms)||ms+b.duration_minutes*60_000>nowMs)continue
    const day=nyDateKey(ms),open=nyHourMs(day,9)+30*60_000
    const slot=ms<open+4*3_600_000?open:open+4*3_600_000
    const key=new Date(slot).toISOString()
    groups.set(key,[...(groups.get(key)??[]),b])
  }
  return [...groups].sort(([a],[b])=>a.localeCompare(b)).flatMap(([key,bars])=>{
    const start=Date.parse(key),duration=Date.parse(bars[0].ts)===start&&bars.length===4?240:150
    const needed=duration===240?4:3
    bars.sort((a,b)=>a.ts.localeCompare(b.ts))
    if(bars.length!==needed || bars.some((b,i)=>Date.parse(b.ts)!==start+i*3_600_000))return []
    if(duration===150 && bars.at(-1)?.duration_minutes!==30)return []
    return [aggregateH4(bars,start,duration,duration<240)]
  })
}
function aggregateH4(bars:VenueBar[],start:number,duration:number,partial:boolean):VenueBar {
  return {...bars[0],period:"H4",ts:new Date(start).toISOString(),o:bars[0].o,h:Math.max(...bars.map(b=>b.h)),l:Math.min(...bars.map(b=>b.l)),c:bars.at(-1)!.c,
    activity:bars.every(b=>b.activity!==null)?bars.reduce((n,b)=>n+b.activity!,0):null,duration_minutes:duration,partial}
}
/** Explicit USD ounces units, never convert GLD shares without a dated ratio. */
export function comexFuturesOz(contracts:number|null):number|null {return contracts==null?null:contracts*100}
export function estimatedGldOz(shares:number|null,datedOzPerShare:number|null):number|null {return shares==null||datedOzPerShare==null?null:shares*datedOzPerShare}
