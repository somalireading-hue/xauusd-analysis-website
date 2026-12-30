import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { renderToStaticMarkup } from "react-dom/server"
import type { ReactElement } from "react"

import GoldFuturesExplainer from "../app/components/GoldFuturesExplainer"
import { CurrentQuoteProvider } from "../app/components/CurrentQuotes"
import { LabelGlossaryProvider, LabelInfoCard, LabelInfoTriggerButton } from "../app/components/LabelInfoPopup"
import { getLabelGuide } from "../lib/chartLabelGlossary"
import type { CurrentQuote, CurrentQuotesPayload } from "../lib/quoteModel"

function text(html: string): string {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim()
}

function quotesPayload(spotPrice: number | null, futuresPrice: number | null, extraFut: Partial<CurrentQuote> = {}): CurrentQuotesPayload {
  const checkedAt = "2026-12-24T20:51:20.000Z"
  return {
    ok: true,
    fetchedAt: checkedAt,
    quotes: [
      {
        kind: "spot",
        symbol: "XAU/USD",
        price: spotPrice,
        currency: "USD",
        provider: "Twelve Data",
        contract: null,
        marketState: null,
        quotedAt: null,
        checkedAt,
        delayMinutes: null,
        error: spotPrice == null ? "unavailable" : null,
      },
      {
        kind: "futures",
        symbol: "GC=F",
        price: futuresPrice,
        currency: "USD",
        provider: "Yahoo Finance",
        contract: "Gold Feb 27",
        marketState: "REGULAR",
        quotedAt: futuresPrice != null ? "2026-12-24T20:46:00.000Z" : null,
        checkedAt,
        delayMinutes: futuresPrice != null ? 10 : null,
        error: futuresPrice == null ? "unavailable" : null,
        ...extraFut,
      },
    ],
  }
}

function renderWithQuotes(el: ReactElement, payload: CurrentQuotesPayload): string {
  return renderToStaticMarkup(
    <LabelGlossaryProvider>
      <CurrentQuoteProvider initialData={payload}>{el}</CurrentQuoteProvider>
    </LabelGlossaryProvider>,
  )
}

test("sources explainer includes all 4 points, 3 mismatch reasons, and full provenance of every quote on the site", () => {
  const html = renderToStaticMarkup(
    <LabelGlossaryProvider>
      <GoldFuturesExplainer variant="sources" />
    </LabelGlossaryProvider>,
  )
  const plain = text(html)

  // Point 1: price discovery
  assert.match(plain, /1\. Futures lead fast moves \(price discovery\)/)
  assert.ok(plain.includes("U.S. inflation report") && plain.includes("Federal Reserve decision"))
  assert.ok(plain.includes("GCG27") && plain.includes("$3,651.50") && plain.includes("$3,638.13"))
  assert.ok(plain.includes("visible order books") && plain.includes("Seconds later"))

  // Point 2: financing cost / basis / arbitrage
  assert.match(plain, /2\. Spot and futures stay linked by financing cost/)
  assert.ok(plain.includes("$13.37/oz"))
  assert.ok(plain.includes("interest rates, storage, and insurance"))
  assert.ok(plain.includes("$25") && plain.includes("buy spot gold") && plain.includes("sell the futures contract"))
  assert.ok(plain.includes("risk-free profit") && plain.includes("gap shrinks back"))

  // Point 3: GLD & authorized participants
  assert.match(plain, /3\. ETFs follow spot, and big ETF flows push spot back/)
  assert.ok(plain.includes("GLD ($332.44)"))
  assert.ok(plain.includes("authorized participants"))
  assert.ok(plain.includes("create new shares and buy physical bullion in the spot market"))
  assert.ok(plain.includes("Heavy GLD selling does the reverse"))

  // Point 4: LBMA benchmark
  assert.match(plain, /4\. The London benchmark reflects the market, then settles big orders/)
  assert.ok(plain.includes("LBMA Gold Price (~$3,643.00 AM fix)"))
  assert.ok(plain.includes("mines, refineries, and central banks"))

  // Why Their Numbers Still Don't Match Exactly + 3 bullets
  assert.ok(plain.includes("Why Their Numbers Still Don't Match Exactly"))
  assert.ok(plain.includes("Normal gap (interest and storage):"))
  assert.ok(plain.includes("contango") && plain.includes("$3,991.40 for Oct 2028"))
  assert.ok(plain.includes("Market hours and thin sessions:"))
  assert.ok(plain.includes("GLD stops printing live trades") && plain.includes("Christmas Eve"))
  assert.ok(plain.includes("Tariff or vault bottlenecks:"))
  assert.ok(plain.includes("between London and New York") && plain.includes("metal flows catch up"))

  // Where futures / spot on THIS site come from + contract name explanation
  assert.ok(plain.includes("Twelve Data") && plain.includes("Yahoo Finance") && plain.includes("yfinance"))
  assert.ok(plain.includes("Gold Feb 27"))
  assert.ok(plain.includes("G = February") && plain.includes("rolling") && plain.includes("GC=F"))
  assert.ok(plain.includes("Supabase") && plain.includes("Strategy Lab"))
})

test("explainer separates real fetched price cards from worked-example paragraph numbers and Oct 2028", () => {
  const html = renderToStaticMarkup(<GoldFuturesExplainer variant="sources" />)
  const plain = text(html)
  assert.ok(plain.includes("Real price cards above vs. worked examples below:"))
  assert.ok(plain.includes("worked example prices for the story, not numbers read off the cards above"))
  assert.ok(plain.includes("published daily with delay, not real-time ticks"))
  assert.ok(plain.includes("does not") && plain.includes("deferred futures curves for months like Oct 2028 ($3,991.40 is example-only)"))
  assert.ok(plain.includes("The $332.44 in this paragraph is an example figure"))
  assert.ok(plain.includes("World Gold Council Goldhub"))
  assert.ok(plain.includes("SPDR Gold Shares"))
  assert.ok(plain.includes("USD per share"))
})

test("live basis strip uses real CurrentQuote prices and timestamps (never example numbers or candle fallbacks)", () => {
  // Matches the screenshot pattern: spot $3,636.50 vs futures $3,646.70 ($10.20 gap, QUOTE ~2h before CHECKED).
  const html = renderWithQuotes(
    <GoldFuturesExplainer variant="sources" />,
    quotesPayload(3636.5, 3646.7, { quotedAt: "2026-12-24T18:44:57.000Z", delayMinutes: null }),
  )
  const plain = text(html)
  assert.ok(plain.includes("Spot XAU/USD · Twelve Data"))
  assert.ok(plain.includes("Futures GC=F (Gold Feb 27) · Yahoo Finance"))
  assert.ok(plain.includes("Live gap (futures − spot):"))
  assert.ok(plain.includes("+$10.20/oz"))
  assert.ok(plain.includes("contango (futures above spot)"))
  assert.ok(plain.includes("126 min")) // 20:51:20 - 18:44:57 = 126m 23s rounded = 126m
  assert.ok(plain.includes("18:44:57 UTC"))

  // Backwardation: futures below spot
  const back = text(renderWithQuotes(
    <GoldFuturesExplainer variant="sources" />,
    quotesPayload(3645, 3635, { quotedAt: "2026-12-24T20:50:00.000Z", delayMinutes: 0 }),
  ))
  assert.ok(back.includes("−$10.00/oz") || back.includes("-$10.00/oz"))
  assert.ok(back.includes("backwardation (futures below spot)"))

  // Null futures price never fabricates a live gap (even though example numbers exist elsewhere in the explainer).
  const nullHtml = renderWithQuotes(
    <GoldFuturesExplainer variant="sources" />,
    quotesPayload(3638.13, null),
  )
  const gfLiveBox = nullHtml.slice(nullHtml.indexOf('data-testid="gf-live-basis"'), nullHtml.indexOf("Where each gold number"))
  const nullBoxText = text(gfLiveBox)
  assert.ok(nullBoxText.includes("Live futures − spot gap unavailable"))
  assert.ok(!nullBoxText.includes("3651.50") && !nullBoxText.includes("$3,651.50"))
  assert.ok(!nullBoxText.includes("$13.37"))
})

test("Strategy Lab renders a compact collapsed futures explainer fold, and sources variant renders open by default", () => {
  const labFoldHtml = renderToStaticMarkup(<GoldFuturesExplainer variant="lab" />)
  assert.equal((labFoldHtml.match(/<details[^>]*gf-explainer-fold/g) ?? []).length, 1)
  const detailsTag = labFoldHtml.slice(labFoldHtml.indexOf("<details"), labFoldHtml.indexOf(">", labFoldHtml.indexOf("<details")))
  assert.ok(!detailsTag.includes(" open"), "lab fold starts collapsed so Strategy Lab stays compact")
  assert.ok(text(labFoldHtml).includes("Gold futures sources & why GC=F, XAU/USD spot, GLD and LBMA prices differ"))

  // The Strategy Lab is spot-only by spec: the futures explainer no longer
  // mounts there (it still renders in the page sources variant below).
  const strategySrc = readFileSync("app/components/StrategyLab.tsx", "utf8")
  assert.ok(!strategySrc.includes("GoldFuturesExplainer"), "StrategyLab is spot-only — no futures explainer fold")

  const srcHtml = renderToStaticMarkup(<GoldFuturesExplainer />)
  assert.ok(srcHtml.includes('aria-label="Gold futures sources and why prices differ"'))
  assert.ok(text(srcHtml).includes("1. Futures lead fast moves"))
})

test("fut-price-gap glossary entry and trigger chip render cleanly", () => {
  const entry = getLabelGuide("fut-price-gap")
  assert.ok(entry, "fut-price-gap guide entry registered")
  assert.ok(entry!.title.length > 2 && entry!.meaning.length >= 2 && entry!.onThisChart.length >= 3)

  const chipHtml = renderToStaticMarkup(
    <LabelGlossaryProvider>
      <LabelInfoTriggerButton labelKey="fut-price-gap" label="Why prices differ?" className="gf-quick-chip" />
    </LabelGlossaryProvider>,
  )
  assert.ok(chipHtml.includes('data-label-key="fut-price-gap"'))
  assert.ok(chipHtml.includes('class="gf-quick-chip"'))
  assert.ok(text(chipHtml).includes("Why prices differ?"))

  const cardHtml = renderToStaticMarkup(
    <LabelInfoCard selection={{ key: "fut-price-gap" }} onClose={() => {}} onSelectRelated={() => {}} />,
  )
  assert.ok(text(cardHtml).includes(entry!.title))
})

test("app/page.tsx places the explainer directly under LivePrices (CURRENT GOLD PRICES) inside Feed & source status and adds chip next to FuturesFeedBadge", () => {
  const pageSrc = readFileSync("app/page.tsx", "utf8")
  const feedStart = pageSrc.indexOf("feedBadgesSlot={")
  const feedEnd = pageSrc.indexOf("statusDetailsSlot={", feedStart)
  assert.ok(feedStart > 0 && feedEnd > feedStart)
  const feedBlock = pageSrc.slice(feedStart, feedEnd)
  assert.ok(feedBlock.indexOf("<FuturesFeedBadge") < feedBlock.indexOf('labelKey="fut-price-gap"'))
  assert.ok(feedBlock.indexOf('labelKey="fut-price-gap"') < feedBlock.indexOf("<ScanMeta"))

  const liveSlotIdx = pageSrc.indexOf("livePricesSlot={")
  assert.ok(liveSlotIdx > feedStart && liveSlotIdx < feedEnd)
  const liveBlock = pageSrc.slice(liveSlotIdx, feedEnd)
  assert.ok(liveBlock.indexOf("<LivePrices initialData={currentQuotes} />") < liveBlock.indexOf("<GoldExtraQuotes initialData={marketExtras} />"))
  assert.ok(liveBlock.indexOf("<GoldExtraQuotes initialData={marketExtras} />") < liveBlock.indexOf('<GoldFuturesExplainer variant="sources" />'))
})
