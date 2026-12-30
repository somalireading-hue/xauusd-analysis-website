"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import {
  normalizeCurrentQuotes,
  type CurrentQuote,
  type CurrentQuotesPayload,
} from "@/lib/quoteModel"
import { utcDateTime } from "@/lib/quoteTimes"

const REFRESH_MS = 60_000

export interface CurrentQuoteState {
  data: CurrentQuotesPayload
  refreshFailed: boolean
}

const CurrentQuoteContext = createContext<CurrentQuoteState | null>(null)

/** Optional so standalone charts and the ticker can also be tested/rendered. */
export function useOptionalCurrentQuoteState(): CurrentQuoteState | null {
  return useContext(CurrentQuoteContext)
}

export function utcClock(value: string): string {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return "TIME UNKNOWN"
  const hours = String(date.getUTCHours()).padStart(2, "0")
  const minutes = String(date.getUTCMinutes()).padStart(2, "0")
  const seconds = String(date.getUTCSeconds()).padStart(2, "0")
  return `${hours}:${minutes}:${seconds} UTC`
}

interface QuoteTimeDetailsProps {
  checkedAt: string
  priceAt?: string | null
  priceLabel?: string
  priceText?: string
  unavailable?: boolean
  priceTitle?: string
}

/** Keep retrieval and provider price time visibly separate on every card. */
export function QuoteTimeDetails({
  checkedAt,
  priceAt = null,
  priceLabel = "PRICE TIME",
  priceText,
  unavailable = false,
  priceTitle,
}: QuoteTimeDetailsProps) {
  const resolvedPriceText = unavailable
    ? "UNAVAILABLE"
    : priceText ?? (priceAt ? utcDateTime(priceAt) : "NOT SUPPLIED")
  return (
    <div className="current-quote-time quote-time-details">
      <div>
        <span className="quote-time-label">FETCHED LAST</span>
        <time dateTime={checkedAt}>{utcDateTime(checkedAt)}</time>
      </div>
      <div title={priceTitle}>
        <span className="quote-time-label">{priceLabel}</span>
        {!unavailable && priceAt
          ? <time dateTime={priceAt}>{resolvedPriceText}</time>
          : <span className="quote-time-unknown">{resolvedPriceText}</span>}
      </div>
    </div>
  )
}

function priceLabel(quote: CurrentQuote): string {
  if (quote.price === null) return "UNAVAILABLE"
  return `$${quote.price.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`
}

function QuoteCard({ quote }: { quote: CurrentQuote }) {
  const label = quote.kind === "spot" ? "GOLD PRICE" : "GOLD FUTURES"
  const unavailable = quote.price === null
  return (
    <article
      className={`current-quote current-quote-${quote.kind}${unavailable ? " is-unavailable" : ""}`}
      data-symbol={quote.symbol}
      aria-label={`${label} ${quote.symbol}`}
    >
      <div className="current-quote-top">
        <span>{label}</span>
        <span>{quote.symbol}</span>
      </div>
      <div className="current-quote-value">{priceLabel(quote)}</div>
      <div className="current-quote-provider">{quote.contract ?? quote.provider}</div>
      <div className="current-quote-status">
        {unavailable ? (
          <span>{quote.error ?? "Current price unavailable"}</span>
        ) : (
          <>
            <span>{quote.marketState ? `MARKET ${quote.marketState}` : "LATEST AVAILABLE"}</span>
            {quote.delayMinutes !== null && quote.delayMinutes > 0 ? (
              <span>{quote.delayMinutes}M DELAY</span>
            ) : null}
          </>
        )}
      </div>
      <QuoteTimeDetails
        checkedAt={quote.checkedAt}
        priceAt={quote.quotedAt}
        unavailable={unavailable}
        priceTitle={quote.quotedAt ? `Provider quote time: ${quote.quotedAt}` : "Provider quote time not supplied"}
      />
    </article>
  )
}

export function useCurrentQuotes(initialData: CurrentQuotesPayload) {
  const [data, setData] = useState(initialData)
  const [refreshFailed, setRefreshFailed] = useState(false)

  useEffect(() => setData(initialData), [initialData])

  useEffect(() => {
    let active = true
    const refresh = async (force = true) => {
      if (!force && typeof document !== "undefined" && document.visibilityState === "hidden") return
      try {
        const response = await fetch("/api/quotes", { cache: "no-store" })
        if (!response.ok) throw new Error("quote refresh failed")
        const next = normalizeCurrentQuotes(await response.json())
        if (!active) return
        setData(next)
        setRefreshFailed(false)
      } catch {
        if (active) setRefreshFailed(true)
      }
    }

    // SSR already supplied fresh quotes; re-fetching immediately doubled the
    // Twelve Data credit spend and produced a seconds-apart price delta.
    if (!initialData.quotes.length) void refresh()
    const timer = window.setInterval(() => void refresh(false), REFRESH_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  return { data, refreshFailed }
}

/** One quote refresh cycle shared by the header, ticker, and spot charts. */
export function CurrentQuoteProvider({
  initialData,
  children,
}: {
  initialData: CurrentQuotesPayload
  children: ReactNode
}) {
  const state = useCurrentQuotes(initialData)
  return <CurrentQuoteContext.Provider value={state}>{children}</CurrentQuoteContext.Provider>
}

export function CurrentQuotesView({ data, refreshFailed }: { data: CurrentQuotesPayload; refreshFailed: boolean }) {
  return (
    <section className="current-quotes" aria-label="Current gold prices">
      <div className="current-quotes-head">
        <span>CURRENT GOLD PRICES</span>
        <span role="status">
          {refreshFailed ? "REFRESH FAILED · LAST CHECK SHOWN" : "LIVE QUOTES · CLOSED-CANDLE ANALYSIS"}
        </span>
      </div>
      <div className="current-quotes-grid">
        {data.quotes.map((quote) => <QuoteCard key={quote.kind} quote={quote} />)}
      </div>
    </section>
  )
}

export default function CurrentQuotes({ initialData }: { initialData: CurrentQuotesPayload }) {
  const { data, refreshFailed } = useCurrentQuotes(initialData)
  return <CurrentQuotesView data={data} refreshFailed={refreshFailed} />
}
