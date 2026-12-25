"use client"
import { useEffect, useMemo, useState } from "react"
import { fetchXauusdCandles, subscribeXauusdCandles, type XauusdCandleRow } from "@/lib/ctraderFeed"
import { analyzeXauusd } from "@/lib/intelligence/analysis"
import { computePo3 } from "@/lib/intelligence/po3"
import { evaluateHierarchy, type HierarchySignal } from "@/lib/intelligence/hierarchy"
import { isSpotMarketClosed } from "@/lib/intelligence/dataQuality"
import { marketSessions, timesUtcEat } from "@/lib/intelligence/sessions"
import type { OhlcBar } from "@/lib/indicators"
import type { SourceEnvironment } from "@/lib/intelligence/types"
import { getAnonClient } from "@/lib/supabase"

const fmt = (n: number | null | undefined) => n == null ? "Unavailable" : n.toFixed(2)
const stamp = (n: number | null | undefined) => n == null ? "Unavailable" : timesUtcEat(n)
const card = "rounded-xl border border-slate-700 bg-slate-900/80 p-5 text-sm leading-7 text-slate-300"

export default function IntelligencePanel({ environment }: { environment: SourceEnvironment }) {
  const [bars,setBars]=useState<XauusdCandleRow[]>([])
  const [h1,setH1]=useState<OhlcBar[]>([])
  const [h4,setH4]=useState<OhlcBar[]>([])
  const [historyError,setHistoryError]=useState<string|null>(null)
  const [m15,setM15]=useState<OhlcBar[]>([])
  const [now,setNow]=useState(()=>Date.now())
  const [connection,setConnection]=useState("connecting")
  useEffect(()=>{
    let active=true
    const load=async()=>{
      const next=await fetchXauusdCandles(1200)
      if (active) setBars(next)
      const db=getAnonClient()
      if (!db) return
      // Source+environment-separated history; never fill gaps from other feeds.
      for (const [period,set] of [["H4",setH4],["H1",setH1],["M15",setM15]] as const) {
        const {data,error}=await db.from("xauusd_analysis_candles").select("ts,o,h,l,c").eq("source","ctrader").eq("environment",environment).eq("period",period).order("ts",{ascending:false}).limit(period==="H1"?1000:period==="H4"?200:100)
        if (active && error) setHistoryError("History read failed; no signal can be confirmed.")
        if (active && !error && data) set(data.reverse().map(b=>({time:Date.parse(b.ts)/1000,open:b.o,high:b.h,low:b.l,close:b.c})))
      }
    }
    void load()
    const unsubscribe=subscribeXauusdCandles(({row})=>{
      setBars(old=>{const map=new Map(old.map(b=>[b.ts,b]));map.set(row.ts,row);return [...map.values()].sort((a,b)=>a.ts.localeCompare(b.ts)).slice(-1200)})
      setNow(Date.now())
    },setConnection)
    const timer=setInterval(()=>{setNow(Date.now());void load()},60_000)
    return ()=>{active=false;unsubscribe();clearInterval(timer)}
  },[])
  const latest=bars.at(-1)
  const diagnostic=useMemo(()=>analyzeXauusd({m1:bars,environment,nowMs:now,lastSyncAt:latest?.fetched_at??null,bid:null,ask:null}),[bars,environment,now,latest?.fetched_at])
  const signal:HierarchySignal=useMemo(()=>evaluateHierarchy(h1,m15,now/1000,undefined,.5,h4),[h1,m15,h4,now])
  const closed=isSpotMarketClosed(now)
  const po3=useMemo(()=>computePo3(m15,{nowMs:now,biasDirection:signal.fourHour.direction,dataQuality:closed?"market-closed":"healthy"}),[m15,now,closed,signal.fourHour.direction])
  const alignment=signal.fourHour.direction===signal.oneHour.direction && ["bullish","bearish"].includes(signal.fourHour.direction)
  return <main className="ops-shell mx-auto max-w-6xl space-y-6 p-6 text-slate-100">
    <header><p className="text-xs uppercase tracking-widest text-amber-400">In development · No order execution · No verified performance</p><h1 className="text-3xl font-bold">XAUUSD Intelligence</h1><p className="text-sm text-slate-400">Main signals: 4H direction → 1H setup → 15M closed entry, at any market-open time. PO3 is separate and optional.</p></header>
    <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
      <div className={card}><h2 className="font-semibold text-white">cTrader broker XAUUSD · {environment.toUpperCase()}</h2><p className="text-2xl">{fmt(latest?.c)}</p><p>{environment==="demo"?"DEMO — not live verified":"Environment inferred from authenticated sync metadata; verify before live use."}</p><p>M1 monitoring only · broker tick activity {latest?.volume??"unavailable"}, not contracts</p><p>Bid/ask: unavailable — live trigger blocked</p></div>
      <div className={card}><h2 className="font-semibold text-white">Market & feed</h2><p className="text-lg">{closed?"Market closed — no new candles expected":diagnostic.dataQuality}</p><p>Realtime subscription: {connection} (not proof of new data)</p><p>Last actual market candle: {stamp(diagnostic.sourceTimestamp)}</p><p>Last database fetch/sync: {stamp(diagnostic.lastSyncTimestamp)}</p><p>Timestamps display both UTC and EAT (UTC+3); H4 rolls at 17:00 America/New_York.</p><p>Holiday hours vary by broker; Christmas closure requires broker confirmation.</p></div>
      <div className={card}><h2 className="font-semibold text-white">Main signal</h2><p className="text-xl font-bold">{signal.state==="confirmed"&&!closed?"CONFIRMED":"NO VALID SETUP"}</p><p>4H: {signal.fourHour.direction} ({h4.length} stored H4 bars) — {signal.fourHour.reason}</p><p>1H: {signal.oneHour.direction} ({h1.length} H1 bars) — {signal.oneHour.reason}</p><p>15M: {m15.length} bars · {signal.trigger??"no closed trigger"}</p><p>Session: {marketSessions(now).join(" + ")}</p><p>{signal.reasons.join(" ")}</p>{historyError && <p className="text-amber-400">{historyError}</p>}</div>
    </section>
    <section className="grid gap-4 md:grid-cols-2">
      <div className={card}><h2 className="font-semibold text-white">15M entry · 1H/4H liquidity targets</h2><p>Confirmation: {stamp(signal.confirmedAt)}</p><p>Entry zone: {fmt(signal.entry?.low)} – {fmt(signal.entry?.high)}</p><p>Structure stop: {fmt(signal.stop)}</p>{signal.targets.map((t,i)=><p key={i}>TP{i+1}: {fmt(t?.price)} {t?`(${t.source}, ${t.rr.toFixed(2)}R)`:"— unsupported"}</p>)}<p>No quote means no live entry or target plan.</p></div>
      <div className={card}><h2 className="font-semibold text-white">Optional · 10 AM New York PO3</h2><p>Phase: {po3.phase} · event {stamp(po3.eventTime)}</p><p>Relation to 4H/1H: {alignment && po3.sweep ? ((po3.sweep.direction==="below") === (signal.fourHour.direction==="bullish") ? "ALIGNED" : "COUNTER-TREND") : "UNDETERMINED"}</p><p>Range: {fmt(po3.accumulationRange?.low)} – {fmt(po3.accumulationRange?.high)}</p><p>Sweep: {po3.sweep?.direction??"none"}</p><p>PO3 never gates the main signal. PO3 performance must be measured separately.</p></div>
    </section>
    <div className={card}><h2 className="font-semibold text-white">Source-separated activity warnings</h2><p>cTrader ticks, COMEX contracts, GLD shares and LBMA auction benchmarks are not interchangeable. Scheduled alerts and Telegram delivery require an approved migration, historical baselines, server-side credentials and a configured scheduler. No alerts are claimed active.</p><p>Existing independent comparisons: <a className="underline" href="/gold-intensity">four-venue dashboard</a>.</p></div>
  </main>
}
