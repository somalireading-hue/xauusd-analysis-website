"use client"

import Link from "next/link"
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from "react"

import { useOptionalCurrentQuoteState, utcClock } from "@/app/components/CurrentQuotes"
import SpotTicker from "@/app/components/SpotTicker"

export type DeskTabId = "charts" | "po3" | "m2" | "fpt" | "lab"
export type DeskChartSubId = "hms" | "liquidity" | "waves" | "signals"

const MAIN_TABS: Array<{ id: DeskTabId; label: string; hint: string }> = [
  { id: "charts", label: "Charts", hint: "4 views" },
  { id: "po3", label: "Power of 3", hint: "1H" },
  { id: "m2", label: "Module 2", hint: "5m" },
  { id: "fpt", label: "FPT · Fair Price Theory", hint: "18:00/20:00 NY" },
  { id: "lab", label: "Strategy Lab", hint: "Backtests" },
]

const CHART_SUBS: Array<{ id: DeskChartSubId; label: string; short: string; paneClass: string }> = [
  { id: "hms", label: "Microstructure", short: "Structure", paneClass: "hms" },
  { id: "liquidity", label: "Liquidity", short: "Liquidity", paneClass: "liq" },
  { id: "waves", label: "Waves", short: "Waves", paneClass: "waves" },
  { id: "signals", label: "Signals", short: "Signals", paneClass: "signals" },
]

const VALID_TABS: DeskTabId[] = ["charts", "po3", "m2", "fpt", "lab"]
const VALID_SUBS: DeskChartSubId[] = ["hms", "liquidity", "waves", "signals"]

/** Compact live spot ticker in the sticky header — shares CurrentQuoteProvider's single poll cycle. */
function HeaderSpotTicker() {
  const shared = useOptionalCurrentQuoteState()
  const previousSpot = useRef<number | null>(null)

  const data = shared?.data
  const refreshFailed = shared?.refreshFailed ?? false
  // Server preference order wins (cTrader database tail first when fresh,
  // Twelve Data fallback). Never filter by one provider name: doing so made
  // this ticker permanently unavailable after the cTrader-primary switch.
  const spot = data?.quotes.find((quote) => quote.kind === "spot" && quote.symbol === "XAU/USD")
  const latest = spot?.price ?? null

  useEffect(() => {
    previousSpot.current = latest
  }, [latest])

  const time = spot
    ? `CHECKED ${utcClock(spot.checkedAt)} UTC · ${spot.provider}`
    : refreshFailed
      ? "REFRESH FAILED"
      : null
  const unavailableReason = latest == null
    ? spot?.error ?? (refreshFailed ? "Quote refresh failed" : "Current price unavailable")
    : null

  return (
    <div className="desk-header-ticker">
      <SpotTicker
        latest={latest}
        prev={previousSpot.current}
        time={time}
        live
        unavailableReason={unavailableReason}
      />
    </div>
  )
}

export interface DeskShellProps {
  interval: "1h" | "4h"
  initialTab: DeskTabId
  initialSub: DeskChartSubId
  intervalHrefs: { "1h": string; "4h": string }
  refreshSlot: ReactNode
  feedBadgesSlot: ReactNode
  livePricesSlot: ReactNode
  statusDetailsSlot: ReactNode
  setupBannerSlot: ReactNode
  errorBannerSlot: ReactNode
  riskSlot: ReactNode
  hmsPane: ReactNode
  liqPane: ReactNode
  wavesPane: ReactNode
  signalsPane: ReactNode
  po3Slot: ReactNode
  m2Slot: ReactNode
  fptSlot: ReactNode
  strategyLabSlot: ReactNode
}

function tabFromHash(hash: string): { tab?: DeskTabId; sub?: DeskChartSubId } {
  const clean = hash.replace(/^#/, "")
  if (clean === "strategy-lab") return { tab: "lab" }
  if (clean === "power-of-3") return { tab: "po3" }
  if (clean === "inside-the-circle-module-2") return { tab: "m2" }
  if (clean === "fair-price-theory") return { tab: "fpt" }
  if (clean === "hms" || clean === "liquidity" || clean === "waves" || clean === "signals") {
    return { tab: "charts", sub: clean }
  }
  return {}
}

function scrollToElementId(id: string) {
  if (typeof window === "undefined" || !id) return
  let attempts = 0
  const tick = () => {
    const el = document.getElementById(id)
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" })
      return
    }
    attempts += 1
    if (attempts < 8) window.setTimeout(tick, 80)
  }
  window.setTimeout(tick, 50)
}

export default function DeskShell(props: DeskShellProps) {
  const {
    interval,
    initialTab,
    initialSub,
    intervalHrefs,
    refreshSlot,
    feedBadgesSlot,
    livePricesSlot,
    statusDetailsSlot,
    setupBannerSlot,
    errorBannerSlot,
    riskSlot,
    hmsPane,
    liqPane,
    wavesPane,
    signalsPane,
    po3Slot,
    m2Slot,
    fptSlot,
    strategyLabSlot,
  } = props

  const [activeTab, setActiveTab] = useState<DeskTabId>(initialTab)
  const [activeSub, setActiveSub] = useState<DeskChartSubId>(initialSub)
  // Mount-on-first-visit, then keep mounted with `hidden` so charts & backtests stay alive.
  const [visitedTabs, setVisitedTabs] = useState<ReadonlySet<DeskTabId>>(() => new Set([initialTab]))

  const visitTab = useCallback((id: DeskTabId) => {
    setVisitedTabs((prev) => {
      if (prev.has(id)) return prev
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }, [])

  const syncUrl = useCallback((tab: DeskTabId, hashId?: string) => {
    if (typeof window === "undefined") return
    try {
      const url = new URL(window.location.href)
      if (tab === "charts") url.searchParams.delete("tab")
      else url.searchParams.set("tab", tab)
      url.hash = hashId ? `#${hashId}` : ""
      window.history.replaceState(window.history.state, "", url.toString())
    } catch {
      // URL sync is best-effort only — never break tab interaction on restricted origins.
    }
  }, [])

  const selectMainTab = useCallback(
    (id: DeskTabId, opts?: { updateUrl?: boolean; scrollToTop?: boolean }) => {
      setActiveTab(id)
      visitTab(id)
      if (opts?.updateUrl !== false) syncUrl(id)
      if (opts?.scrollToTop !== false && typeof window !== "undefined") {
        window.scrollTo({ top: 0, behavior: "smooth" })
      }
    },
    [syncUrl, visitTab],
  )

  const selectSub = useCallback(
    (id: DeskChartSubId, opts?: { updateUrl?: boolean }) => {
      setActiveSub(id)
      if (activeTab !== "charts") setActiveTab("charts")
      visitTab("charts")
      if (opts?.updateUrl !== false) syncUrl("charts", id)
    },
    [activeTab, syncUrl, visitTab],
  )

  // Handle initial location hash (e.g. user opened /#strategy-lab) and browser hashchange/back.
  useEffect(() => {
    const applyHash = () => {
      const hashId = window.location.hash.replace(/^#/, "")
      const mapped = tabFromHash(window.location.hash)
      if (mapped.tab) {
        setActiveTab(mapped.tab)
        visitTab(mapped.tab)
      }
      if (mapped.sub) setActiveSub(mapped.sub)
      if (hashId && tabFromHash(hashId).tab) scrollToElementId(hashId)
    }
    applyHash()
    window.addEventListener("hashchange", applyHash)
    window.addEventListener("popstate", applyHash)
    return () => {
      window.removeEventListener("hashchange", applyHash)
      window.removeEventListener("popstate", applyHash)
    }
  }, [visitTab])

  // Delegated link handling so anchors from RiskMap, footers, or external links activate hidden tabs.
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const el = e.target as Element | null
      if (!el || typeof el.closest !== "function") return
      const a = el.closest("a[href]") as HTMLAnchorElement | null
      if (!a) return
      const href = a.getAttribute("href") ?? ""
      // Only handle pure in-page anchors on this page.
      const hashIndex = href.indexOf("#")
      if (hashIndex < 0) return
      const pathPart = href.slice(0, hashIndex)
      if (pathPart !== "" && pathPart !== "/" && !pathPart.endsWith(window.location.pathname)) return
      const id = href.slice(hashIndex + 1)
      if (!id) return

      if (id === "strategy-lab") {
        e.preventDefault()
        setActiveTab("lab")
        visitTab("lab")
        syncUrl("lab", "strategy-lab")
        scrollToElementId("strategy-lab")
        return
      }
      if (id === "power-of-3") {
        e.preventDefault()
        selectMainTab("po3")
        scrollToElementId("power-of-3")
        return
      }
      if (id === "inside-the-circle-module-2") {
        e.preventDefault()
        selectMainTab("m2")
        scrollToElementId("inside-the-circle-module-2")
        return
      }
      if (id === "fair-price-theory") {
        e.preventDefault()
        selectMainTab("fpt")
        scrollToElementId("fair-price-theory")
        return
      }
      if (id === "hms" || id === "liquidity" || id === "waves" || id === "signals") {
        e.preventDefault()
        setActiveTab("charts")
        visitTab("charts")
        setActiveSub(id)
        syncUrl("charts", id)
        scrollToElementId(id)
      }
    }
    document.addEventListener("click", onDocClick)
    return () => document.removeEventListener("click", onDocClick)
  }, [selectMainTab, syncUrl, visitTab])

  const handleTablistKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return
    e.preventDefault()
    const idx = MAIN_TABS.findIndex((t) => t.id === activeTab)
    let nextIdx = idx
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % MAIN_TABS.length
    if (e.key === "ArrowLeft") nextIdx = (idx - 1 + MAIN_TABS.length) % MAIN_TABS.length
    if (e.key === "Home") nextIdx = 0
    if (e.key === "End") nextIdx = MAIN_TABS.length - 1
    const next = MAIN_TABS[nextIdx].id
    selectMainTab(next)
    document.getElementById(`desk-tab-btn-${next}`)?.focus()
  }

  const handleSublistKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "Home" && e.key !== "End") return
    e.preventDefault()
    const idx = CHART_SUBS.findIndex((s) => s.id === activeSub)
    let nextIdx = idx
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % CHART_SUBS.length
    if (e.key === "ArrowLeft") nextIdx = (idx - 1 + CHART_SUBS.length) % CHART_SUBS.length
    if (e.key === "Home") nextIdx = 0
    if (e.key === "End") nextIdx = CHART_SUBS.length - 1
    const next = CHART_SUBS[nextIdx].id
    selectSub(next, { updateUrl: false })
    document.getElementById(`desk-sub-btn-${next}`)?.focus()
  }

  const subSlotById: Record<DeskChartSubId, ReactNode> = {
    hms: hmsPane,
    liquidity: liqPane,
    waves: wavesPane,
    signals: signalsPane,
  }

  const deskNavHint =
    activeTab === "charts"
      ? "Tap any label, side stat, marker or legend chip to explain it"
      : activeTab === "po3"
        ? "Power of 3 on 1H candles · tap O, A, M, R, D, entry, stop or bias for plain-English help"
        : activeTab === "m2"
          ? "Module 2 on closed 5m spot candles · NY time · Borama clocks shown · tap labels for help"
          : activeTab === "fpt"
            ? "FPT — 18:00/20:00 NY fair-price references · simulated research signals only · no live orders"
            : "Strategy Lab — hypothetical 9-account backtests & paper journal"

  return (
    <div className="desk-shell">
      {/* Compact sticky top bar — brand, live spot quote, interval & refresh */}
      <header className="desk-topbar">
        <div className="desk-topbar-main">
          <div className="brand desk-brand">
            <span className="brand-mark" aria-hidden="true" />
            <div>
              <h1>XAU/USD <span>Desk</span></h1>
            </div>
          </div>

          <HeaderSpotTicker />

          <div className="desk-topbar-actions">
            <nav className="interval-toggle" aria-label="Chart timeframe">
              <Link href={intervalHrefs["1h"]} scroll={false} className={interval === "1h" ? "active" : ""}>1H</Link>
              <Link href={intervalHrefs["4h"]} scroll={false} className={interval === "4h" ? "active" : ""}>4H</Link>
            </nav>
            {refreshSlot}
          </div>
        </div>

        {/* Main tabs — always sticky right under compact header */}
        <div className="desk-tabs" role="tablist" aria-label="Desk sections" onKeyDown={handleTablistKeyDown}>
          {MAIN_TABS.map((t) => {
            const selected = activeTab === t.id
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                id={`desk-tab-btn-${t.id}`}
                aria-selected={selected}
                aria-controls={`desk-panel-${t.id}`}
                className={`desk-tab-btn ${selected ? "is-active" : ""}`}
                onClick={() => selectMainTab(t.id)}
              >
                <span className="desk-tab-label">{t.label}</span>
                <span className="desk-tab-hint">{t.hint}</span>
              </button>
            )
          })}
        </div>
      </header>

      {/* Slim honesty strip — always visible on every tab */}
      <div className="desk-live-hint" role="note">
        <span>{deskNavHint}</span>
        <details className="desk-status-details">
          <summary>Feed &amp; source status</summary>
          <div className="desk-status-body">
            <div className="desk-feed-badges">{feedBadgesSlot}</div>
            <div className="desk-live-prices-details">{livePricesSlot}</div>
            <div className="desk-status-banners">{statusDetailsSlot}</div>
          </div>
          </details>
      </div>

      {setupBannerSlot}
      {errorBannerSlot}

      {/* ---------------- TAB 1: CHARTS ---------------- */}
      <div
        className="desk-tab-panel"
        id="desk-panel-charts"
        role="tabpanel"
        aria-labelledby="desk-tab-btn-charts"
        hidden={activeTab !== "charts"}
      >
        {visitedTabs.has("charts") ? (
          <>
            <div className="desk-subtabs" role="tablist" aria-label="Chart views" onKeyDown={handleSublistKeyDown}>
              {CHART_SUBS.map((s) => {
                const selected = activeSub === s.id
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="tab"
                    id={`desk-sub-btn-${s.id}`}
                    aria-selected={selected}
                    aria-controls={`desk-subpanel-${s.id}`}
                    className={`desk-subtab-btn ${selected ? "is-active" : ""}`}
                    onClick={() => selectSub(s.id, { updateUrl: false })}
                  >
                    <span className="desk-sub-full">{s.label}</span>
                    <span className="desk-sub-short">{s.short}</span>
                  </button>
                )
              })}
            </div>

            {VALID_SUBS.map((subId) => (
              <div
                key={subId}
                className="desk-subpanel-wrap"
                id={`desk-subpanel-${subId}`}
                role="tabpanel"
                aria-labelledby={`desk-sub-btn-${subId}`}
                hidden={activeSub !== subId}
              >
                {subSlotById[subId]}
              </div>
            ))}

            <section className="desk-risk-section" aria-label="Volatility and risk reference">
              <div className="desk-section-caption">
                <span>Risk reference strip</span>
                <a href="#strategy-lab" className="desk-inline-link">Open Strategy Lab</a>
              </div>
              {riskSlot}
            </section>
          </>
        ) : null}
      </div>

      {/* ---------------- TAB 2: POWER OF 3 ---------------- */}
      <div
        className="desk-tab-panel desk-po3-panel"
        id="desk-panel-po3"
        role="tabpanel"
        aria-labelledby="desk-tab-btn-po3"
        hidden={activeTab !== "po3"}
      >
        {visitedTabs.has("po3") ? po3Slot : null}
      </div>

      {/* ---------------- TAB 3: MODULE 2 ---------------- */}
      <div
        className="desk-tab-panel desk-m2-panel"
        id="desk-panel-m2"
        role="tabpanel"
        aria-labelledby="desk-tab-btn-m2"
        hidden={activeTab !== "m2"}
      >
        {visitedTabs.has("m2") ? m2Slot : null}
      </div>

      {/* ---------------- TAB 4: FPT · FAIR PRICE THEORY ---------------- */}
      <div
        className="desk-tab-panel desk-fpt-panel"
        id="desk-panel-fpt"
        role="tabpanel"
        aria-labelledby="desk-tab-btn-fpt"
        hidden={activeTab !== "fpt"}
      >
        {visitedTabs.has("fpt") ? fptSlot : null}
      </div>

      {/* ---------------- TAB 5: STRATEGY LAB ---------------- */}
      <div
        className="desk-tab-panel desk-lab-panel"
        id="desk-panel-lab"
        role="tabpanel"
        aria-labelledby="desk-tab-btn-lab"
        hidden={activeTab !== "lab"}
      >
        {visitedTabs.has("lab") ? (
          <div className="desk-strategy-lab-anchor">
            {strategyLabSlot}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export { VALID_TABS, VALID_SUBS }
