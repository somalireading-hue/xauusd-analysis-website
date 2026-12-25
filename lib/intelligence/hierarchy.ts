import type { OhlcBar } from "../indicators"
import { wilderAtrSeries } from "../indicators"
import { nyDateKey, nyHourMs, prevNyDateKey } from "./nyTime"

export type Direction = "bullish" | "bearish" | "neutral" | "insufficient"
export interface Trend { direction: Direction; reason: string; high: number | null; low: number | null; atr: number | null }
export interface HierarchySignal {
  state: "no-valid-setup" | "watching" | "confirmed"
  direction: Direction
  fourHour: Trend
  oneHour: Trend
  trigger: "sweep-reclaim" | "break-retest" | null
  confirmedAt: number | null
  entry: { low: number; high: number } | null
  stop: number | null
  targets: ({ price: number; source: string; rr: number } | null)[]
  reasons: string[]
}

/** NY trading day rolls at 17:00 America/New_York; DST transitions are IANA-based. */
export function tradingDayKey(timeSeconds: number): string {
  const ms = timeSeconds * 1000
  const today = nyDateKey(ms)
  return ms < nyHourMs(today, 17) ? prevNyDateKey(today) : today
}

/** Four-hour blocks start at 17:00 NY and reset at the next NY 17:00. */
export function h4BucketStart(timeSeconds: number): number {
  const day = tradingDayKey(timeSeconds)
  const start = nyHourMs(day, 17)
  return Math.floor((start + Math.floor((timeSeconds * 1000 - start) / 14_400_000) * 14_400_000) / 1000)
}

/** Only full four-H1 blocks; never synthesize a missing hour or forming H4. */
export function buildNyH4(h1: OhlcBar[], nowSeconds: number): OhlcBar[] {
  const groups = new Map<number, OhlcBar[]>()
  for (const bar of [...h1].sort((a,b) => a.time - b.time)) {
    if (bar.time + 3600 > nowSeconds) continue
    const key = h4BucketStart(bar.time)
    groups.set(key, [...(groups.get(key) ?? []), bar])
  }
  return [...groups].sort(([a],[b]) => a-b).flatMap(([start, bars]) => {
    if (bars.length !== 4 || bars.some((b,i) => b.time !== start + i*3600)) return []
    return [{time:start,open:bars[0].open,high:Math.max(...bars.map(b=>b.high)),low:Math.min(...bars.map(b=>b.low)),close:bars[3].close}]
  })
}

/** Causal structure: last two *confirmed* fractal pivots (right-side bars closed). */
export function trend(bars: OhlcBar[], minBars = 30): Trend {
  const empty = (reason:string):Trend => ({direction:"insufficient",reason,high:null,low:null,atr:null})
  if (bars.length < minBars) return empty(`Need ${minBars} closed candles; have ${bars.length}.`)
  const atr = wilderAtrSeries(bars,14).at(-1)
  if (!atr || !Number.isFinite(atr)) return empty("ATR unavailable")
  const highs:number[] = [], lows:number[] = []
  for (let i=2;i<bars.length-2;i++) {
    if (bars.slice(i-2,i+3).every((b,j) => j===2 || bars[i].high > b.high)) highs.push(bars[i].high)
    if (bars.slice(i-2,i+3).every((b,j) => j===2 || bars[i].low < b.low)) lows.push(bars[i].low)
  }
  if (highs.length<2 || lows.length<2) return empty("Not enough confirmed swings")
  const high=highs.at(-1)!,low=lows.at(-1)!
  const rising=high>highs.at(-2)! && low>lows.at(-2)!
  const falling=high<highs.at(-2)! && low<lows.at(-2)!
  const close=bars.at(-1)!.close
  if (rising && close>=low) return {direction:"bullish",reason:close>high?"Higher swings and bullish BOS":"Higher highs and higher lows",high,low,atr}
  if (falling && close<=high) return {direction:"bearish",reason:close<low?"Lower swings and bearish BOS":"Lower highs and lower lows",high,low,atr}
  return {direction:"neutral",reason:"Conflicted structure or change of character; wait for alignment",high,low,atr}
}

/** 4H direction → 1H setup → 15M closed-candle entry, independent of PO3 and time of day. */
export function evaluateHierarchy(h1: OhlcBar[], m15: OhlcBar[], nowSeconds: number, quote?: {bid:number;ask:number;time:number}, maxSpread=.5, storedH4?: OhlcBar[]): HierarchySignal {
  // Production uses stored NY-17:00 H4, source-separated from H1. The H1
  // aggregator remains only a read-only audit/reference, never a fallback.
  const h4 = storedH4 === undefined ? buildNyH4(h1,nowSeconds) : storedH4.filter(b=>b.time+14400<=nowSeconds)
  const fourHour=trend(h4), oneHour=trend(h1.filter(b=>b.time+3600<=nowSeconds))
  const base:HierarchySignal={state:"no-valid-setup",direction:"insufficient",fourHour,oneHour,trigger:null,confirmedAt:null,entry:null,stop:null,targets:[null,null,null],reasons:[]}
  if (fourHour.direction === "insufficient" || oneHour.direction === "insufficient" || fourHour.direction === "neutral" || oneHour.direction === "neutral" || fourHour.direction !== oneHour.direction) {
    return {...base,reasons:[`No alignment: 4H ${fourHour.direction}, 1H ${oneHour.direction}.`]}
  }
  const direction=fourHour.direction
  // Do not turn an old historical setup into a new signal just because a
  // fresh quote arrived after a feed outage. H1 and M15 must both be recent.
  const lastH1=h1.filter(b=>b.time+3600<=nowSeconds).at(-1)
  if (!lastH1 || nowSeconds-(lastH1.time+3600)>7200) return {...base,direction,reasons:["H1 feed is stale; no valid setup."]}
  const closed=m15.filter(b=>b.time+900<=nowSeconds)
  if (closed.length && nowSeconds-(closed.at(-1)!.time+900)>1800) return {...base,direction,reasons:["M15 feed is stale; no valid setup."]}
  if (closed.length<16) return {...base,direction,reasons:["Need 16 closed M15 candles for entry and ATR."]}
  const atr=wilderAtrSeries(closed,14).at(-1)
  if (!atr || !Number.isFinite(atr)) return {...base,direction,reasons:["M15 ATR unavailable."]}
  const last=closed.at(-1)!, prior=closed.at(-2)!, earlier=closed.slice(-10,-2)
  const low=Math.min(...earlier.map(b=>b.low)), high=Math.max(...earlier.map(b=>b.high))
  const up=direction==="bullish"
  // Sweep and reclaim: prior closed candle takes previous range edge; latest closed
  // candle reclaims it with directional body displacement.
  const sweep=up ? prior.low<low && last.close>low : prior.high>high && last.close<high
  // Break and retest: prior closed beyond structure, latest touches and closes
  // back in trend direction. No future bar can validate the trigger.
  const retest=up ? prior.close>high && last.low<=high && last.close>high : prior.close<low && last.high>=low && last.close<low
  const displacement=up ? last.close-last.open>=.5*atr : last.open-last.close>=.5*atr
  if ((!sweep&&!retest)||!displacement) return {...base,state:"watching",direction,reasons:["Awaiting closed M15 sweep/reclaim or break/retest with displacement."]}
  const confirmedAt=last.time+900
  if (!quote || quote.time>nowSeconds || nowSeconds-quote.time>120 || quote.ask<quote.bid || quote.ask-quote.bid>maxSpread) return {...base,state:"watching",direction,reasons:["Trigger observed, but fresh bid/ask with acceptable spread is required."]}
  const structure=up ? Math.min(prior.low,last.low,oneHour.low!) : Math.max(prior.high,last.high,oneHour.high!)
  const stop=structure+(up?-1:1)*.25*atr
  const entry=up ? {low:Math.min(last.close,quote.ask),high:Math.max(last.close,quote.ask)} : {low:Math.min(last.close,quote.bid),high:Math.max(last.close,quote.bid)}
  const reference=up?entry.high:entry.low, risk=Math.abs(reference-stop)
  if (risk<=0 || (up && stop>=reference) || (!up&&stop<=reference)) return {...base,direction,reasons:["Invalid structure stop."]}
  const levels=[{price:up?oneHour.high!:oneHour.low!,source:"1H swing"},{price:up?fourHour.high!:fourHour.low!,source:"4H swing"}]
    .filter(x=>Number.isFinite(x.price) && (up?x.price>reference:x.price<reference))
    .sort((a,b)=>up?a.price-b.price:b.price-a.price)
    .filter((x,i,a)=>i===0||Math.abs(x.price-a[i-1].price)>.01)
  const targets=Array.from({length:3},(_,i)=>levels[i]?{...levels[i],rr:Math.abs(levels[i].price-reference)/risk}:null)
  return {state:"confirmed",direction,fourHour,oneHour,trigger:sweep?"sweep-reclaim":"break-retest",confirmedAt,entry,stop,targets,reasons:[`Closed M15 ${sweep?"sweep and reclaim":"break and retest"}; 4H/1H aligned; fresh quote.`]}
}
