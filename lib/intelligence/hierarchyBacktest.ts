import type { OhlcBar } from "../indicators"
import { evaluateHierarchy } from "./hierarchy"
import { marketSessions } from "./sessions"

export interface HistoricalTrade {
  decidedAt: number
  session: string[]
  direction: "bullish" | "bearish"
  spreadAssumption: number
  entry: number
  stop: number
  tp: (number | null)[]
  hit: boolean[]
  stopped: boolean
  realizedR: number
  mfe: number
  mae: number
}
export interface HistoricalSummary {
  evaluated: number
  signals: number
  tpHitRate: (number | null)[]
  stopRate: number | null
  averageR: number | null
  maxDrawdownR: number | null
  meanMfe: number | null
  meanMae: number | null
}
export interface HistoricalReport {
  label: "BACKTEST — ASSUMED SPREAD, NOT LIVE"
  spread: number
  trainEnd: number
  testStart: number
  testEnd: number
  training: HistoricalSummary
  untouchedTest: HistoricalSummary
  testBySession: Record<string, HistoricalSummary>
  trades: HistoricalTrade[]
  limitations: string[]
}
const summary=(trades: HistoricalTrade[], evaluated:number):HistoricalSummary=>{
  const n=trades.length
  let equity=0,peak=0,drawdown=0
  for(const t of trades){equity+=t.realizedR;peak=Math.max(peak,equity);drawdown=Math.max(drawdown,peak-equity)}
  return {evaluated,signals:n,tpHitRate:[0,1,2].map(i=>n?trades.filter(t=>t.hit[i]).length/n:null),stopRate:n?trades.filter(t=>t.stopped).length/n:null,averageR:n?trades.reduce((sum,t)=>sum+t.realizedR,0)/n:null,maxDrawdownR:n?drawdown:null,meanMfe:n?trades.reduce((sum,t)=>sum+t.mfe,0)/n:null,meanMae:n?trades.reduce((sum,t)=>sum+t.mae,0)/n:null}
}
/** Fixed chronological 70/30 split; no fitting or threshold optimization.
 * Decisions see only candles closed at decision time. Entry price is the
 * historical close +/- HALF an assumed spread, explicitly NOT a real quote.
 * Same-bar ambiguity is conservatively stop-first. No signal persistence. */
export function replayHierarchy(h4:OhlcBar[],h1:OhlcBar[],m15:OhlcBar[], spread:number,split=.7):HistoricalReport {
  if (!(spread>=0 && spread<=.5) || !(split>.5 && split<.9)) throw new Error("Invalid spread/split")
  const sorted=[...m15].sort((a,b)=>a.time-b.time)
  const cutoff=Math.floor(sorted.length*split)
  const trainEnd=sorted[cutoff-1]?.time+900 || 0
  const testStart=sorted[cutoff]?.time+900 || 0
  const trades:HistoricalTrade[]=[]
  let trainEvaluated=0,testEvaluated=0
  for(let i=64;i<sorted.length-1;i++){
    const now=sorted[i].time+900
    // Purge the final 8h before the split: training outcomes must never
    // observe candles from the untouched test period.
    if (i<cutoff && now+8*3600>testStart) continue
    if (i<cutoff) trainEvaluated++;else testEvaluated++
    const prefix15=sorted.slice(Math.max(0,i-128),i+1)
    const prefix1=h1.filter(b=>b.time+3600<=now).slice(-160)
    const prefix4=h4.filter(b=>b.time+14400<=now).slice(-80)
    const mid=sorted[i].close
    const quote={bid:mid-spread/2,ask:mid+spread/2,time:now}
    const result=evaluateHierarchy(prefix1,prefix15,now,quote,.5,prefix4)
    if(result.state!=="confirmed" || !result.entry || result.stop==null || (result.direction!=="bullish" && result.direction!=="bearish")) continue
    const bullish=result.direction==="bullish"
    const entry=bullish?result.entry.high:result.entry.low
    const risk=Math.abs(entry-result.stop)
    if(risk<=0)continue
    const tp=result.targets.map(t=>t?.price??null)
    const hit=[false,false,false]
    let stopped=false,exit=entry,mfe=0,mae=0
    const until=Math.min(sorted.length,i+1+32) // max 8h
    for(let j=i+1;j<until;j++){
      const bar=sorted[j]
      if(bar.time>sorted[i].time+8*3600)break
      const favorable=bullish?bar.high-entry:entry-bar.low
      const adverse=bullish?entry-bar.low:bar.high-entry
      mfe=Math.max(mfe,favorable);mae=Math.max(mae,adverse)
      if(bullish?bar.low<=result.stop:bar.high>=result.stop){stopped=true;exit=result.stop;break}
      tp.forEach((p,k)=>{if(p!=null && (bullish?bar.high>=p:bar.low<=p))hit[k]=true})
      if(hit[0] && tp[0]!=null){exit=tp[0];break}
      exit=bar.close
    }
    const pnl=bullish?exit-entry:entry-exit
    trades.push({decidedAt:now,session:marketSessions(now*1000),direction:result.direction,spreadAssumption:spread,entry,stop:result.stop,tp,hit,stopped,realizedR:pnl/risk,mfe,mae})
  }
  const train=trades.filter(t=>t.decidedAt<=trainEnd)
  const test=trades.filter(t=>t.decidedAt>=testStart)
  const testBySession:Record<string,HistoricalSummary>={}
  for(const label of ["Asia","London","New York","Other open hours"]){
    testBySession[label]=summary(test.filter(t=>t.session.includes(label)),testEvaluated)
  }
  return {label:"BACKTEST — ASSUMED SPREAD, NOT LIVE",spread,trainEnd,testStart,testEnd:(sorted.at(-1)?.time ?? -900)+900,training:summary(train,trainEvaluated),untouchedTest:summary(test,testEvaluated),testBySession,trades,
    limitations:["No historical bid/ask; midpoint and spread are assumed, not observed.","Intrabar stop and TP order is unknown: stop first.","No fitting is performed; the training period is descriptive, not a calibrated model.","Closed M15 OHLC only; liquidity may differ by broker.","Unfilled retests, execution slippage and overnight financing are not modelled."]}
}
