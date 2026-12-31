"use client"
import { useEffect, useMemo, useState } from "react"
import Link from "next/link"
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
  const confirmed=signal.state==="confirmed"&&!closed

  const ladder = [
    { step: "01", label: "4H direction", state: signal.fourHour.direction, detail: `${signal.fourHour.reason} · ${h4.length} stored H4 bars`, count: h4.length },
    { step: "02", label: "1H setup", state: signal.oneHour.direction, detail: `${signal.oneHour.reason} · ${h1.length} H1 bars`, count: h1.length },
    { step: "03", label: "15M closed entry", state: signal.trigger ?? "no closed trigger", detail: `${m15.length} bars · ${marketSessions(now).join(" + ")}`, count: m15.length },
  ]

  return (
    <main id="main-content" className="ui-shell intel-shell">
      <header className="intel-header">
        <div>
          <p className="ui-eyebrow">In development · No order execution · No verified performance</p>
          <h1>XAUUSD Intelligence</h1>
          <p className="ui-note">Main signals: 4H direction → 1H setup → 15M closed entry, at any market-open time. PO3 is separate and optional.</p>
        </div>
        <div className="intel-header-actions">
          <span className={`ui-badge ${confirmed ? "ui-badge-ok" : "ui-badge-warn"}`}>{confirmed ? "VALID SETUP" : "NO VALID SETUP"}</span>
          <Link href="/gold-intensity" className="ui-btn ui-btn-primary">Open 4-venue activity</Link>
        </div>
      </header>

      {/* Operational status strip — not a decorative card grid */}
      <section className="ui-panel intel-status-strip" aria-label="Feed status">
        <div className="intel-status-item">
          <span className="intel-status-label">CLOSED-CANDLE PRICE</span>
          <strong className="intel-status-value">{fmt(latest?.c)}</strong>
          <small>cTrader broker XAU/USD · {environment === "demo" ? "DEMO — not live verified" : "Environment inferred from authenticated sync metadata"}</small>
        </div>
        <div className="intel-status-item">
          <span className="intel-status-label">MARKET &amp; FEED</span>
          <strong className="intel-status-value" aria-live="polite">{closed ? "Market closed" : diagnostic.dataQuality}</strong>
          <small>Realtime: {connection} · M1 tick activity {latest?.volume ?? "unavailable"} (not contracts)</small>
        </div>
        <div className="intel-status-item">
          <span className="intel-status-label">TIMESTAMPS</span>
          <strong className="intel-status-value">{stamp(diagnostic.sourceTimestamp)}</strong>
          <small>Last DB fetch/sync: {stamp(diagnostic.lastSyncTimestamp)} · UTC &amp; EAT (UTC+3), H4 rolls 17:00 New York</small>
        </div>
      </section>

      <section className="intel-main-grid" aria-labelledby="intel-signal-heading">
        <div className="ui-panel intel-ladder">
          <h2 id="intel-signal-heading">Main signal ladder · 4H → 1H → 15M</h2>
          <ol className="intel-ladder-list">
            {ladder.map((rung) => (
              <li key={rung.step} className="intel-ladder-row">
                <span className="intel-ladder-step">{rung.step}</span>
                <div className="intel-ladder-copy">
                  <strong>{rung.label}</strong>
                  <span>{rung.detail}</span>
                </div>
                <span className={`ui-badge ${rung.count >= 30 ? "ui-badge-ok" : "ui-badge-warn"}`}>{rung.state}</span>
              </li>
            ))}
          </ol>
          <p className="ui-note intel-reasons">{signal.reasons.join(" ")}</p>
          {historyError ? <p className="intel-warning" role="alert">{historyError}</p> : null}
        </div>

        <div className="ui-panel intel-plan">
          <h2>15M entry · 1H/4H liquidity targets</h2>
          <dl className="intel-kv">
            <div><dt>Confirmation</dt><dd>{stamp(signal.confirmedAt)}</dd></div>
            <div><dt>Entry zone</dt><dd>{fmt(signal.entry?.low)} – {fmt(signal.entry?.high)}</dd></div>
            <div><dt>Structure stop</dt><dd>{fmt(signal.stop)}</dd></div>
            {signal.targets.map((t, i) => (
              <div key={i}><dt>TP{i + 1}</dt><dd>{fmt(t?.price)} {t ? `(${t.source}, ${t.rr.toFixed(2)}R)` : "— unsupported"}</dd></div>
            ))}
          </dl>
          <p className="ui-note">No quote means no live entry or target plan.</p>
          <h3 className="intel-subhead">Optional · 10 AM New York PO3</h3>
          <dl className="intel-kv">
            <div><dt>Phase</dt><dd>{po3.phase} · event {stamp(po3.eventTime)}</dd></div>
            <div><dt>Relation to 4H/1H</dt><dd>{alignment && po3.sweep ? ((po3.sweep.direction === "below") === (signal.fourHour.direction === "bullish") ? "ALIGNED" : "COUNTER-TREND") : "UNDETERMINED"}</dd></div>
            <div><dt>Range</dt><dd>{fmt(po3.accumulationRange?.low)} – {fmt(po3.accumulationRange?.high)}</dd></div>
            <div><dt>Sweep</dt><dd>{po3.sweep?.direction ?? "none"}</dd></div>
          </dl>
          <p className="ui-note">PO3 never gates the main signal. PO3 performance must be measured separately.</p>
        </div>
      </section>

      <section className="ui-panel intel-caution" aria-labelledby="intel-caution-heading">
        <h2 id="intel-caution-heading">Source-separated activity warnings</h2>
        <p className="ui-note">cTrader ticks, COMEX contracts, GLD shares and LBMA auction benchmarks are not interchangeable. Scheduled alerts and Telegram delivery require an approved migration, historical baselines, server-side credentials and a configured scheduler. No alerts are claimed active.</p>
        <p className="ui-note">Bid/ask: unavailable — live trigger blocked. Holiday hours vary by broker; Christmas closure requires broker confirmation.</p>
      </section>
    </main>
  )
}
