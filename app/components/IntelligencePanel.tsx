"use client"

import { useEffect, useMemo, useState } from "react"
import { fetchXauusdCandles, subscribeXauusdCandles, type XauusdCandleRow } from "@/lib/ctraderFeed"
import { analyzeXauusd } from "@/lib/intelligence/analysis"
import type { SourceEnvironment } from "@/lib/intelligence/types"

const fmt = (n: number | null | undefined) => n == null ? "Unavailable" : n.toFixed(2)
const stamp = (n: number | null | undefined) => n == null ? "Unavailable" : new Date(n * 1000).toLocaleString()

export default function IntelligencePanel({ environment }: { environment: SourceEnvironment }) {
  const [bars, setBars] = useState<XauusdCandleRow[]>([])
  const [now, setNow] = useState(() => Date.now())
  const [connection, setConnection] = useState("connecting")
  useEffect(() => {
    let active = true
    const load = async () => { const next = await fetchXauusdCandles(1200); if (active) setBars(next) }
    void load()
    const unsubscribe = subscribeXauusdCandles(({ row }) => {
      setBars((previous) => {
        const next = new Map(previous.map((bar) => [bar.ts, bar]))
        next.set(row.ts, row)
        return [...next.values()].sort((a, b) => a.ts.localeCompare(b.ts)).slice(-1200)
      })
      setNow(Date.now())
    }, setConnection)
    const timer = setInterval(() => { setNow(Date.now()); void load() }, 60_000)
    return () => { active = false; unsubscribe(); clearInterval(timer) }
  }, [])
  const latest = bars.at(-1)
  const result = useMemo(() => analyzeXauusd({
    m1: bars, environment, nowMs: now,
    lastSyncAt: latest?.fetched_at ?? null,
    // Historical trendbars do not carry live bid/ask. Never invent quotes.
    bid: null, ask: null,
  }), [bars, environment, now, latest?.fetched_at])
  const { bias15m: bias, po3, confirmation5m: confirmation, targets } = result
  return <main className="ops-shell mx-auto max-w-6xl space-y-6 p-6 text-slate-100">
    <header className="space-y-2">
      <p className="text-xs uppercase tracking-widest text-amber-400">In development · Experimental decision support · No order execution</p>
      <h1 className="text-3xl font-bold">XAUUSD Intelligence</h1>
      <p className="text-sm text-slate-400">Separate research page. Existing cTrader chart and four-venue dashboard are unchanged. No performance claim is made.</p>
    </header>
    <section className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
      <Card title="Primary market · cTrader broker XAUUSD"><p className="text-2xl font-semibold">{fmt(latest?.c)}</p><p>M1 · {environment.toUpperCase()} {environment === "demo" && "(not live-verified)"}</p><p>Bid / ask / spread: unavailable (quotes not stored)</p><p>Tick volume: {latest?.volume ?? "unavailable"} broker ticks, not contracts or ounces</p></Card>
      <Card title="Feed health"><p className="text-lg font-semibold">{result.dataQuality}</p><p>Realtime channel: {connection}</p><p>Last actual bar: {stamp(result.sourceTimestamp)}</p><p>Last successful sync: {stamp(result.lastSyncTimestamp)}</p><p>{result.biasCandleCount} completed M15 · {result.confirmationCandleCount} completed M5</p></Card>
      <Card title="15-minute direction"><p className="text-xl font-semibold">{bias.direction}</p><p>Model confluence score (not probability): {bias.score ?? "unavailable"}/100</p><p>Prior NY session H/L: {fmt(bias.prevSessionHigh)} / {fmt(bias.prevSessionLow)}</p><p>Prior UTC day H/L: {fmt(bias.prevDayHigh)} / {fmt(bias.prevDayLow)}</p></Card>
      <Card title="10 AM New York PO3"><p className="text-lg font-semibold">{po3.phase}</p><p>Event: {stamp(po3.eventTime)} (America/New_York, DST-safe)</p><p>NY midnight M15 opening reference: {fmt(po3.openingReference)}</p><p>Accumulation: {fmt(po3.accumulationRange?.low)} – {fmt(po3.accumulationRange?.high)}</p><p>Sweep: {po3.sweep ? `${po3.sweep.direction} at ${fmt(po3.sweep.price)} · ${po3.sweep.reclaimed ? "reclaimed" : "not reclaimed"}` : "unavailable"}</p></Card>
    </section>
    <section className="grid gap-4 md:grid-cols-2">
      <Card title="5-minute confirmation & lifecycle"><p className="text-lg font-semibold">{confirmation.state === "entry-trigger-confirmed" ? "ENTRY TRIGGER CONFIRMED" : "NO VALID SETUP"}</p><p>State: {confirmation.state} · ID: {confirmation.signalId ?? "none"}</p><p>Confirmed: {stamp(confirmation.confirmationTime)} · Expiry: {stamp(result.signalExpiry)}</p><ul className="mt-2 list-disc pl-5">{confirmation.conditions.map((c) => <li key={c.id}>{c.status}: {c.label} — {c.detail}</li>)}</ul></Card>
      <Card title="Entry, invalidation & dynamic targets"><p>Entry zone: {fmt(targets.entryZone?.low)} – {fmt(targets.entryZone?.high)}</p><p>Stop / invalidation: {fmt(targets.stopLoss)}</p><p>TP1: {fmt(targets.tp1?.price)} · R: {targets.riskReward.tp1?.toFixed(2) ?? "—"}</p><p>TP2: {fmt(targets.tp2?.price)} · R: {targets.riskReward.tp2?.toFixed(2) ?? "—"}</p><p>TP3: {fmt(targets.tp3?.price)} · R: {targets.riskReward.tp3?.toFixed(2) ?? "—"}</p><p>Exhaustion: {targets.exhaustion} (does not guarantee reversal)</p><p>{targets.invalidationReason}</p></Card>
    </section>
    <Card title="Evidence & source separation"><p>Bias: {bias.reasons.join(" ") || "No directional evidence."}</p><p>Conflicts: {bias.conflictingEvidence.join(" ") || "None identified."}</p><p>PO3: {po3.reasons.join(" ")}</p><p>Transition: {confirmation.transitionReasons.join(" ")}</p><p className="mt-3 text-amber-300">COMEX GC=F (futures contracts), GLD (ETF shares), and LBMA (auction benchmark) remain independent on the <a className="underline" href="/gold-intensity">four-venue page</a>. Broker tick activity is not exchange volume; GC and broker XAUUSD are different instruments. No fallback candles are mixed into this analysis.</p><p className="mt-2">Calculation: {result.calculationVersion} · {result.reasonCodes.join(" · ")}</p></Card>
    <p className="text-sm text-slate-400">This in-development page is informational only. Live-account verification, historical performance, and bid/ask quote availability are incomplete. When evidence is insufficient, NO VALID SETUP is the correct result.</p>
  </main>
}
function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return <div className="rounded-xl border border-slate-700 bg-slate-900/80 p-5 text-sm leading-7 text-slate-300"><h2 className="mb-2 text-base font-semibold text-white">{title}</h2>{children}</div>
}
