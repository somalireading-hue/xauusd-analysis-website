"use client"

import { useState, type ReactNode } from "react"
import { useOptionalCurrentQuoteState, utcClock } from "@/app/components/CurrentQuotes"

export interface GoldFuturesExplainerProps {
  /** "sources" renders open inside Feed & source status; "lab" renders as a fold inside Strategy Lab. */
  variant?: "sources" | "lab"
  defaultOpen?: boolean
}

function money(value: number): string {
  return `$${value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

function LiveBasisStrip() {
  const shared = useOptionalCurrentQuoteState()
  const quotes = shared?.data.quotes ?? []
  // Provider-agnostic spot lookup: the spot quote can come from Twelve Data
  // or from the fresher cTrader database tail; filtering to one name made
  // this box declare the price unavailable while the card above showed it.
  const spot = quotes.find((q) => q.kind === "spot" && q.symbol === "XAU/USD")
  const fut = quotes.find((q) => q.kind === "futures" && q.symbol === "GC=F")

  const hasBoth = spot?.price != null && Number.isFinite(spot.price) && spot.price > 0
    && fut?.price != null && Number.isFinite(fut.price) && fut.price > 0

  let ageMinutes: number | null = null
  if (fut?.quotedAt && fut.checkedAt) {
    const qTime = Date.parse(fut.quotedAt)
    const cTime = Date.parse(fut.checkedAt)
    if (Number.isFinite(qTime) && Number.isFinite(cTime) && cTime >= qTime) {
      ageMinutes = Math.round((cTime - qTime) / 60000)
    }
  }

  return (
    <div className="gf-live-box" data-testid="gf-live-basis">
      <div className="gf-live-head">Live comparison from the two feeds above right now</div>
      <div className="gf-live-pair">
        <div>
          <span>Spot XAU/USD · {spot?.provider ?? "Twelve Data"}</span>
          <strong>{spot?.price != null ? money(spot.price) : "—"}</strong>
        </div>
        <div>
          <span>Futures {fut?.symbol ?? "GC=F"}{fut?.contract ? ` (${fut.contract})` : ""} · Yahoo Finance</span>
          <strong>{fut?.price != null ? money(fut.price) : "—"}</strong>
        </div>
      </div>
      {hasBoth && spot?.price != null && fut?.price != null ? (() => {
        const rawGap = fut.price - spot.price
        const gap = Math.abs(rawGap) < 0.005 ? 0 : rawGap
        const absGap = Math.abs(gap)
        const pct = spot.price > 0 ? (absGap / spot.price) * 100 : 0
        const regime = gap > 0 ? "contango (futures above spot)" : gap < 0 ? "backwardation (futures below spot)" : "flat (futures equal spot)"
        const sign = gap > 0 ? "+" : gap < 0 ? "−" : ""
        return (
          <p className="gf-live-gap">
            Live gap (futures − spot): <strong>{`${sign}$${absGap.toFixed(2)}/oz`}</strong>
            {` (${sign}${pct.toFixed(2)}%)`} — <span>{regime}</span>
          </p>
        )
      })() : (
        <p className="gf-live-gap">Live futures − spot gap unavailable — one of the two feeds has no valid current price right now (never filled in from candles).</p>
      )}
      {fut?.quotedAt || fut?.delayMinutes != null ? (
        <p className="gf-live-time">
          {fut.quotedAt ? `Futures last-trade time (PRICE TIME): ${utcClock(fut.quotedAt)}.` : ""}
          {ageMinutes != null && ageMinutes >= 5
            ? ` That PRICE TIME stamp is about ${ageMinutes} min before its FETCHED LAST time — common with exchange delays, session breaks or holiday early closes like Christmas Eve.`
            : ""}
          {fut.delayMinutes != null && fut.delayMinutes > 0 ? ` Yahoo reports a ${fut.delayMinutes}-minute exchange delay.` : ""}
          {" "}Spot `/price` only gives our fetch time (FETCHED LAST), not an exchange tick timestamp.
        </p>
      ) : null}
    </div>
  )
}

function Body(): ReactNode {
  return (
    <div className="gf-explainer-body">
      <LiveBasisStrip />

      <div className="gf-sources-block">
        <h4>Where each gold number on this site comes from</h4>
        <ul className="gf-source-list">
          <li>
            <strong>XAU/USD spot</strong> (live gold price card, spot charts, PO3, Module 2): live price from <b>Twelve Data</b>, or from the fresher <b>cTrader database tail</b> when that is more recent; candles/charts <b>cTrader API via database history</b>.
            {" "}The `GOLD PRICE` card shows whichever of Twelve Data&apos;s price endpoint or the cTrader database tail was fetched most recently (the card names its source); spot candles, charts, PO3 and Module 2 bars come from cTrader history stored in Supabase (Edge-synced from the cTrader Open API).
          </li>
          <li>
            <strong>GC=F live futures card</strong> (`GOLD FUTURES` above, currently labelled <b>Gold Feb 27</b>): <b>Yahoo Finance</b> COMEX gold futures (verified CME/COMEX instrument).
            {" "}<code>GCG27</code> is the CME exchange symbol for that same February 2027 gold contract (<code>GC</code> = gold, <code>G</code> = February, <code>27</code> = 2027). Yahoo writes it as <code>Gold Feb 27</code> and tracks it under rolling ticker <code>GC=F</code>, which moves to the next active month when front-month contracts roll.
          </li>
          <li>
            <strong>LBMA Gold Price benchmark card</strong> (the <b>BENCHMARK</b> card above, <code>LBMA</code>): official London Gold Price <b>AM</b> (10:30 London) and <b>PM</b> (15:00 London) auctions in USD per troy ounce, from <b>World Gold Council Goldhub</b> (benchmark owned by LBMA, administered by ICE Benchmark Administration / IBA). Published daily with LBMA&apos;s public release delay — <b>not a live tick</b>, and its date is the auction fix date.
          </li>
          <li>
            <strong>GLD ETF card</strong> (the <b>GOLD ETF</b> card above, <code>GLD</code>): <b>Yahoo Finance</b> quote for <code>GLD</code> (<b>SPDR Gold Shares</b> on NYSE Arca, verified ETF instrument — uses Yahoo&apos;s regularMarketPrice, never a candle close). Priced in <b>USD per share</b> (about 0.09 troy oz of gold per share after fund expenses — roughly 1/11 of spot XAU/USD, not 1 oz).
          </li>
          <li>
            <strong>GC=F Futures badge and Strategy Lab backtests / paper accounts</strong>: <b>GC=F candles via yfinance</b> (Yahoo Finance), fetched by the Python service and stored in Supabase (<code>source: futures</code>, <code>provider: yfinance</code>) — completely separate from Twelve Data spot scans.
          </li>
        </ul>
        <p className="gf-not-live-note">
          <strong>Real price cards above vs. worked examples below:</strong> The 4 price cards above are <strong>real fetched prices</strong> (Spot XAU/USD and Futures GC=F from live quote feeds, GLD share price from Yahoo Finance, and the LBMA AM/PM benchmark via World Gold Council — published daily with delay, not real-time ticks). The specific prices written inside the 4 explanation paragraphs below (GCG27 $3,651.50, spot $3,638.13, GLD $332.44, LBMA ~$3,643.00 and Oct 2028 $3,991.40) are <strong>worked example prices for the story, not numbers read off the cards above</strong>. Also, this site fetches front-month GC=F only — it does <strong>not</strong> fetch deferred futures curves for months like Oct 2028 ($3,991.40 is example-only).
        </p>
      </div>

      <h3 className="gf-section-title">Why futures move first and how they stay tied to spot</h3>
      <ol className="gf-points">
        <li className="gf-point">
          <h4>1. Futures lead fast moves (price discovery)</h4>
          <p>When big news hits—like a U.S. inflation report or a Federal Reserve decision—large funds often trade COMEX futures (GCG27 at $3,651.50) first because they sit on one central exchange with visible order books. Seconds later, bank desks adjust spot (XAU/USD at $3,638.13) so they do not get picked off at stale prices.</p>
          <small className="gf-mini-tip">On this site that is why GC=F candles (Strategy Lab) and XAU/USD spot candles (main charts) can look slightly out of step right around CPI or FOMC releases.</small>
        </li>
        <li className="gf-point">
          <h4>2. Spot and futures stay linked by financing cost</h4>
          <p>The gap between spot ($3,638.13) and Feb 2027 futures ($3,651.50) is $13.37/oz. That gap reflects interest rates, storage, and insurance until delivery. If futures jump to $25 above spot without interest rates changing, a bank can buy spot gold, sell the futures contract, store the bar, and lock in a nearly risk-free profit—pushing spot up and futures down until the gap shrinks back.</p>
          <small className="gf-mini-tip">This price gap is called the basis (futures minus spot). For the live gap between the two prices currently on this page, use the live box at the top of this card — not the $13.37 example.</small>
        </li>
        <li className="gf-point">
          <h4>3. ETFs follow spot, and big ETF flows push spot back</h4>
          <p>During stock market hours, specialized firms called authorized participants keep GLD ($332.44) tied to the gold held in its vaults. When everyday and institutional buyers pile into GLD and push its share price above its gold value, those firms create new shares and buy physical bullion in the spot market—which directly lifts XAU/USD. Heavy GLD selling does the reverse.</p>
          <small className="gf-mini-tip">GLD is a stock-market ETF (NYSE Arca, regular US stock hours 09:30–16:00 New York), priced per share (roughly 0.09 troy oz of gold per share after fund fees — about 1/11 of spot gold, not 1 oz). The $332.44 in this paragraph is an example figure — the GOLD ETF GLD card above has Yahoo Finance&apos;s latest quote from our server.</small>
        </li>
        <li className="gf-point">
          <h4>4. The London benchmark reflects the market, then settles big orders</h4>
          <p>The LBMA Gold Price (~$3,643.00 AM fix) starts from current spot trading, then matches huge buy and sell orders from mines, refineries, and central banks. If a giant buyer or seller shows up inside that auction, it can briefly nudge spot and futures toward the clearing price while the auction runs.</p>
          <small className="gf-mini-tip">Small timing detail: the LBMA Gold Price benchmark runs as twice-daily auctions at 10:30 (AM) and 15:00 (PM) London time on London business days (administered by ICE Benchmark Administration) — ~$3,643.00 here is an example figure, and XAU/USD spot keeps trading OTC between auctions. For the latest published AM and PM fix prices, look at the LBMA BENCHMARK card above (released on LBMA&apos;s delayed public schedule).</small>
        </li>
      </ol>

      <div className="gf-mismatch-block">
        <h3 className="gf-section-title">Why Their Numbers Still Don&apos;t Match Exactly</h3>
        <ul className="gf-mismatch-list">
          <li>
            <strong>Normal gap (interest and storage):</strong> Futures sit above spot in contango (climbing to $3,991.40 for Oct 2028) even when nobody disagrees on today&apos;s value.
            <small className="gf-mini-tip">Futures further out in time carry more months of interest and storage. (If futures instead sit below spot, that is called backwardation.) Oct 2028 ($3,991.40) is an illustrative curve example — our live futures card only tracks front-month GC=F.</small>
          </li>
          <li>
            <strong>Market hours and thin sessions:</strong> When stock exchanges close, GLD stops printing live trades while spot and futures keep moving. On thin sessions like Christmas Eve, wider spreads can also stretch the gap between quotes for a few minutes.
            <small className="gf-mini-tip">Also check PRICE TIME vs FETCHED LAST on the futures card above: Yahoo&apos;s futures quote can be delayed or paused at the last trade when COMEX is on its daily 17:00–18:00 New York maintenance break or an early holiday close (like Christmas Eve), while spot still updates.</small>
          </li>
          <li>
            <strong>Tariff or vault bottlenecks:</strong> If moving physical bars between London and New York gets slower or more expensive, COMEX futures can trade further above London spot until metal flows catch up.
          </li>
        </ul>
      </div>
    </div>
  )
}

export default function GoldFuturesExplainer({ variant = "sources", defaultOpen }: GoldFuturesExplainerProps) {
  const isLab = variant === "lab"
  const [open, setOpen] = useState(defaultOpen ?? !isLab)

  if (!isLab) {
    return (
      <section className="gf-explainer gf-explainer-open" aria-label="Gold futures sources and why prices differ">
        <h3 className="gf-main-title">Gold Futures Sources &amp; Why Prices Differ (GC=F vs XAU/USD, GLD, LBMA)</h3>
        <Body />
      </section>
    )
  }

  return (
    <details
      className={`gf-explainer gf-explainer-fold${open ? " is-open" : ""}`}
      open={open}
      onToggle={(e) => {
        const next = e.currentTarget.open
        setOpen((prev) => (prev === next ? prev : next))
      }}
    >
      <summary>Gold futures sources &amp; why GC=F, XAU/USD spot, GLD and LBMA prices differ</summary>
      {open ? <Body /> : null}
    </details>
  )
}
