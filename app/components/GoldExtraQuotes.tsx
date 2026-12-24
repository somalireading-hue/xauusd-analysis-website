"use client"

import { useEffect, useState } from "react"
import { utcClock } from "./CurrentQuotes"
import {
  normalizeMarketExtras,
  type MarketBenchmarkQuote,
  type MarketEtfQuote,
  type MarketExtrasPayload,
} from "@/lib/marketExtrasModel"

const REFRESH_MS = 120_000

function money(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function shortDate(dateStr: string): string {
  const ms = Date.parse(`${dateStr}T00:00:00Z`)
  if (!Number.isFinite(ms)) return dateStr
  return new Date(ms).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  })
}

export function BenchmarkQuoteCard({ quote }: { quote: MarketBenchmarkQuote }) {
  const unavailable = quote.price === null
  return (
    <article
      className={`current-quote gold-quote-benchmark${unavailable ? " is-unavailable" : ""}`}
      data-symbol="LBMA"
      aria-label="LBMA Gold Price benchmark"
    >
      <div className="current-quote-top">
        <span>BENCHMARK</span>
        <span>LBMA</span>
      </div>
      <div className="current-quote-value">{unavailable ? "UNAVAILABLE" : money(quote.price as number)}</div>
      <div className="current-quote-provider">{unavailable ? "LBMA Gold Price (IBA)" : quote.sessionLabel ?? "LBMA fix"}</div>

      {!unavailable ? (
        <div className="gold-am-pm-pair">
          {quote.amPrice !== null ? <span>AM {money(quote.amPrice)}</span> : null}
          {quote.pmPrice !== null ? <span>PM {money(quote.pmPrice)}</span> : null}
          <span className="gold-unit-tag">USD/oz</span>
        </div>
      ) : null}

      <div className="current-quote-status">
        {unavailable ? (
          <span>{quote.error ?? "LBMA benchmark unavailable"}</span>
        ) : (
          <>
            <span>DAILY BENCHMARK · NOT A LIVE TICK</span>
          </>
        )}
      </div>

      <div
        className="current-quote-time"
        title={`LBMA ${quote.session ?? ""} fix via World Gold Council (fix date ${quote.fixDate ?? "unknown"}). Published daily with LBMA public delay.`}
      >
        {quote.fixDate ? `FIX DATE ${shortDate(quote.fixDate)}` : `CHECKED ${utcClock(quote.checkedAt)}`}
        {quote.fixDate ? ` · CHECKED ${utcClock(quote.checkedAt)}` : ""}
      </div>
      <div className="gold-source-caption">Via World Gold Council · LBMA / ICE (IBA)</div>
    </article>
  )
}

export function EtfQuoteCard({ quote }: { quote: MarketEtfQuote }) {
  const unavailable = quote.price === null
  return (
    <article
      className={`current-quote gold-quote-etf${unavailable ? " is-unavailable" : ""}`}
      data-symbol="GLD"
      aria-label="GLD gold ETF price"
    >
      <div className="current-quote-top">
        <span>GOLD ETF</span>
        <span>{quote.symbol}</span>
      </div>
      <div className="current-quote-value">{unavailable ? "UNAVAILABLE" : money(quote.price as number)}</div>
      <div className="current-quote-provider">{quote.name}</div>

      {!unavailable ? (
        <div className="gold-am-pm-pair">
          <span className="gold-unit-tag is-etf">PER SHARE · NOT PER OZ</span>
        </div>
      ) : null}

      <div className="current-quote-status">
        {unavailable ? (
          <span>{quote.error ?? "GLD quote unavailable"}</span>
        ) : (
          <>
            <span>{quote.marketState ? `MARKET ${quote.marketState}` : "USD/SHARE"}</span>
            {quote.delayMinutes !== null && quote.delayMinutes > 0 ? <span>{quote.delayMinutes}M DELAY</span> : null}
          </>
        )}
      </div>

      <div
        className="current-quote-time"
        title={quote.quotedAt ? `Yahoo Finance quote timestamp: ${quote.quotedAt}` : "Yahoo Finance quote timestamp not supplied"}
      >
        CHECKED {utcClock(quote.checkedAt)}
        {quote.quotedAt ? ` · QUOTE ${utcClock(quote.quotedAt)}` : ""}
      </div>
      <div className="gold-source-caption">Yahoo Finance · {quote.venue ?? "NYSE Arca"}</div>
    </article>
  )
}

export function GoldExtraQuotesView({
  data,
  refreshFailed,
}: {
  data: MarketExtrasPayload
  refreshFailed: boolean
}) {
  return (
    <section className="current-quotes gold-extra-quotes" aria-label="Benchmark and ETF gold prices">
      <div className="current-quotes-head">
        <span>BENCHMARK &amp; ETF</span>
        <span role="status">
          {refreshFailed ? "REFRESH FAILED · LAST CHECK SHOWN" : "SPOT · FUTURES · BENCHMARK · ETF"}
        </span>
      </div>
      <div className="current-quotes-grid">
        <BenchmarkQuoteCard quote={data.benchmark} />
        <EtfQuoteCard quote={data.etf} />
      </div>
      <p className="gold-four-note">
        Now all 4 are real prices: <strong>Spot</strong> (XAU/USD) &amp; <strong>Futures</strong> (GC=F) above, plus <strong>Benchmark</strong> (LBMA Gold Price AM/PM, USD/oz — published twice daily by LBMA/ICE with a public delay, not tick-by-tick) and <strong>ETF</strong> (GLD share price in USD per share — 1 share is roughly 0.09 troy oz of gold after fund fees, so GLD trading near 1/10 of XAU/USD is normal, not a gap). Yahoo ETF quotes can be delayed or paused at the last trade — compare <strong>QUOTE</strong> vs <strong>CHECKED</strong> on the GLD card.
      </p>
    </section>
  )
}

export default function GoldExtraQuotes({ initialData }: { initialData: MarketExtrasPayload }) {
  const [data, setData] = useState(initialData)
  const [refreshFailed, setRefreshFailed] = useState(!initialData.ok)

  useEffect(() => setData(initialData), [initialData])

  useEffect(() => {
    let active = true
    const refresh = async (force = false) => {
      if (!force && typeof document !== "undefined" && document.visibilityState === "hidden") return
      try {
        const response = await fetch("/api/market-extras", { cache: "no-store" })
        if (!response.ok) throw new Error("refresh failed")
        const next = normalizeMarketExtras(await response.json())
        if (!active) return
        setData(next)
        setRefreshFailed(false)
      } catch {
        if (active) setRefreshFailed(true)
      }
    }

    if (!initialData.ok) void refresh(true)
    const timer = window.setInterval(() => void refresh(false), REFRESH_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  return <GoldExtraQuotesView data={data} refreshFailed={refreshFailed} />
}
