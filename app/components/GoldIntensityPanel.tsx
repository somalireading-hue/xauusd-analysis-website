"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"
import {
  formatEatTime,
  formatUtcTime,
  isLondonNyOverlap,
} from "@/lib/gold-intensity/math"
import type { GoldIntensityLatestResponse, GoldVenueBarRow } from "@/lib/gold-intensity/types"
import GoldIntensityCharts from "./GoldIntensityCharts"
import StatusBanner from "./StatusBanner"

export interface GoldIntensityPanelProps {
  initialData: GoldIntensityLatestResponse
  adminConfigured: boolean
  defaultExpanded?: boolean
  standalone?: boolean
}

function fmtPrice(v: number | null | undefined): string {
  return v != null && Number.isFinite(v) ? `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : "—"
}

function fmtBasis(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  const sign = v >= 0 ? "+" : ""
  return `${sign}$${v.toFixed(2)}/oz`
}

function fmtOz(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 0 })} oz`
}

function fmtOzPerMin(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })} oz/min`
}

function fmtTicksPerMin(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—"
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })} ticks/min`
}

function fmtRatio(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "WARM-UP"
  return `${v.toFixed(2)}×`
}

function fmtAvgSize(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "n/a"
  return `${v.toLocaleString("en-US", { maximumFractionDigits: 1 })} oz`
}

function lbmaLabel(win: GoldVenueBarRow["lbma_window"]): string {
  if (win === "AM") return "AM FIX"
  if (win === "PM") return "PM FIX"
  return "NONE"
}

function regimeClass(regime: GoldVenueBarRow["regime"]): string {
  if (regime === "ACCUMULATION") return "gi-regime-acc"
  if (regime === "MANIPULATION") return "gi-regime-manip"
  if (regime === "DISTRIBUTION") return "gi-regime-dist"
  return "gi-regime-neutral"
}

export default function GoldIntensityPanel({
  initialData,
  adminConfigured,
  defaultExpanded = false,
  standalone = false,
}: GoldIntensityPanelProps) {
  const [expanded, setExpanded] = useState(standalone || defaultExpanded)
  const [data, setData] = useState<GoldIntensityLatestResponse>(initialData)
  const [hoveredTs, setHoveredTs] = useState<string | null>(null)
  const [pinnedTs, setPinnedTs] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [syncFeedback, setSyncFeedback] = useState<{ kind: "ok" | "warn" | "error"; text: string } | null>(null)

  const bars = data.bars
  const latest = data.latest ?? (bars.length > 0 ? bars[bars.length - 1] : null)

  const activeBar = useMemo(() => {
    const target = hoveredTs ?? pinnedTs
    if (target) {
      const found = bars.find((b) => b.bucket_ts === target)
      if (found) return found
    }
    return latest
  }, [bars, hoveredTs, pinnedTs, latest])

  const recentTableBars = useMemo(() => [...bars].reverse().slice(0, 24), [bars])
  const latestOverlap = latest ? isLondonNyOverlap(latest.bucket_ts) : false
  const activeOverlap = activeBar ? isLondonNyOverlap(activeBar.bucket_ts) : false

  // Data-coverage summary so feed gaps are obvious at a glance instead of
  // showing as unexplained "—" values scattered through every bar.
  const coverage = useMemo(() => {
    let spot = 0
    let futures = 0
    let gld = 0
    for (const b of bars) {
      if (b.spot_close != null) spot += 1
      if (b.futures_close != null) futures += 1
      if (b.gld_close != null) gld += 1
    }
    return { spot, futures, gld, total: bars.length }
  }, [bars])
  const spotGap = coverage.total > 0 && coverage.spot === 0 && coverage.futures > 0
  const rmWarmingUp = latest != null && latest.futures_rel_intensity == null
  const activeTimeLabel = activeBar
    ? `${formatUtcTime(activeBar.bucket_ts)} · ${formatEatTime(activeBar.bucket_ts)}`
    : "—"

  async function handleSyncNow() {
    if (syncing) return
    setSyncing(true)
    setSyncFeedback(null)
    try {
      const res = await fetchWithStrategyAdmin("/api/gold-intensity/sync", {
        method: "POST",
      })
      const body = await res.json().catch(() => null)
      if (!res.ok || !body?.ok) {
        setSyncFeedback({
          kind: "error",
          text: body?.error ? String(body.error).slice(0, 180) : `Sync failed (HTTP ${res.status})`,
        })
        return
      }
      const warnings = Array.isArray(body.warnings) && body.warnings.length > 0 ? ` · ${body.warnings.length} warning(s)` : ""
      const pruneNote = body.pruneRan ? ` · pruned ${body.pruned ?? 0}` : ""
      setSyncFeedback({
        kind: warnings ? "warn" : "ok",
        text: `Synced ${body.upserted ?? 0} bar(s)${pruneNote}${warnings}`,
      })

      // Reload strictly from the CDN-cached Supabase read endpoint.
      const latestRes = await fetch("/api/gold-intensity/latest?limit=120", { cache: "no-store" })
      const latestJson = await latestRes.json().catch(() => null)
      if (latestRes.ok && latestJson && Array.isArray(latestJson.bars)) {
        setData(latestJson as GoldIntensityLatestResponse)
      }
    } catch (err) {
      setSyncFeedback({
        kind: err instanceof AdminKeyCancelledError ? "warn" : "error",
        text: err instanceof Error ? err.message.slice(0, 180) : "Sync request failed",
      })
    } finally {
      setSyncing(false)
    }
  }

  return (
    <section className="gi-panel" id="gold-intensity" aria-label="4-Venue Gold Volume and Trading Intensity">
      <div className="gi-head">
        <div className="gi-title-wrap">
          <span className="gi-kicker">4-VENUE MICROSTRUCTURE · DT = 5 MIN · GLD {data.gldOzPerShare.toFixed(4)} OZ/SH</span>
          {standalone ? (
            <h1>Gold Volume &amp; Trading Intensity Engine</h1>
          ) : (
            <h2>Gold Volume &amp; Trading Intensity Engine</h2>
          )}
          <p className="gi-sub">
            Source-separated activity: <strong>COMEX GC</strong> contracts × 100 = futures troy ounces; <strong>Spot XAU/USD</strong> quote ticks (not traded ounces); <strong>GLD ETF</strong> shares and estimated ounces per share (regular New York hours only); <strong>LBMA AM/PM</strong> benchmark auction context, no volume without a real source. Times displayed in <strong>UTC</strong> and <strong>EAT (UTC+3)</strong>.
          </p>
        </div>

        <div className="gi-head-actions">
          <button
            type="button"
            className="gi-sync-btn"
            onClick={handleSyncNow}
            disabled={syncing || !adminConfigured}
            title={adminConfigured ? "Runs authenticated server-side ingestion proxy (CRON_SECRET never exposed)" : "Set STRATEGY_ADMIN_KEY to enable manual sync"}
          >
            {syncing ? "Syncing…" : "Sync now"}
          </button>
          {!standalone ? (
            <>
              <Link href="/gold-intensity" className="gi-page-link">Full view ↗</Link>
              <button
                type="button"
                className="engine-collapse-btn gi-collapse-btn"
                aria-expanded={expanded}
                onClick={() => setExpanded((v) => !v)}
              >
                <span>{expanded ? "Hide Intensity" : "Show Intensity"}</span>
                <span className="collapse-chevron" aria-hidden="true" />
              </button>
            </>
          ) : null}
        </div>
      </div>

      {/* Top Strip: always visible summary */}
      <div className="gi-top-strip">
        <div className="gi-kpi">
          <span>SPOT XAU/USD</span>
          <strong>{fmtPrice(latest?.spot_close)}</strong>
          {latest?.spot_close != null ? (
            <small>cTrader 5m close · {formatUtcTime(latest.bucket_ts)}</small>
          ) : null}
        </div>
        <div className="gi-kpi">
          <span>COMEX FUTURES (GC)</span>
          <strong>{fmtPrice(latest?.futures_close)}</strong>
        </div>
        <div className="gi-kpi">
          <span>BASIS ($/OZ)</span>
          <strong>{fmtBasis(latest?.basis_usd)}</strong>
          {latest?.basis_delta != null ? (
            <small className={latest.basis_delta >= 0 ? "gi-up" : "gi-down"}>
              Δ {latest.basis_delta >= 0 ? "+" : ""}{latest.basis_delta.toFixed(2)}
            </small>
          ) : null}
        </div>
        <div className="gi-kpi">
          <span>GLD STATUS</span>
          <em className={`gi-badge ${latest?.gld_active ? "gi-badge-active" : "gi-badge-closed"}`}>
            {latest?.gld_active ? "ACTIVE" : "CLOSED - EXCLUDED"}
          </em>
        </div>
        <div className="gi-kpi">
          <span>LBMA WINDOW</span>
          <em className={`gi-badge ${latest?.lbma_window ? "gi-badge-lbma" : "gi-badge-none"}`}>
            {lbmaLabel(latest?.lbma_window ?? null)}
          </em>
        </div>
        <div className="gi-kpi">
          <span>REGIME</span>
          <em className={`gi-regime-pill ${regimeClass(latest?.regime ?? "NEUTRAL")}`}>
            {latest?.regime ?? "NEUTRAL"}
          </em>
        </div>
      </div>

      <div className="gi-clock-bar">
        {latest ? (
          <span>
            <strong>Data through:</strong> {formatUtcTime(latest.bucket_ts)} · {formatEatTime(latest.bucket_ts)}
            <small> (forming 5m bar held back)</small>
          </span>
        ) : (
          <span>
            <strong>Data through:</strong> —
          </span>
        )}
        <span className={`gi-overlap-pill ${latestOverlap ? "is-active" : ""}`}>
          {latestOverlap ? "● LONDON/NY OVERLAP ACTIVE" : "○ LONDON/NY OVERLAP"} · 07:30–09:30 NY (DST-aware)
        </span>
      </div>

      {coverage.total > 0 ? (
        <div className="gi-coverage-bar" role="status">
          <span>
            <strong>Coverage:</strong> Spot {coverage.spot.toLocaleString("en-US")} · GC futures{" "}
            {coverage.futures.toLocaleString("en-US")} · GLD {coverage.gld.toLocaleString("en-US")} of{" "}
            {coverage.total.toLocaleString("en-US")} bars
          </span>
          {spotGap ? (
            <em className="gi-coverage-warn">Spot feed gap — basis hidden until cTrader M5 syncs</em>
          ) : rmWarmingUp ? (
            <em className="gi-coverage-note">R_m warming up — needs ≥5 prior trading days per 5-min slot</em>
          ) : null}
        </div>
      ) : null}

      {syncFeedback ? (
        <div className={`gi-feedback gi-feedback-${syncFeedback.kind}`} role={syncFeedback.kind === "error" ? "alert" : "status"} aria-live={syncFeedback.kind === "error" ? "assertive" : "polite"}>
          {syncFeedback.text}
        </div>
      ) : null}

      {!adminConfigured ? (
        <details className="gi-admin-note">
          <summary>Manual sync is restricted to administrators</summary>
          <p>Automated ingestion runs on schedule. For manual sync, configure <code>STRATEGY_ADMIN_KEY</code> on the server (the server-side proxy keeps <code>CRON_SECRET</code> out of browsers) and call <code>POST /api/gold-intensity/ingest</code>.</p>
        </details>
      ) : null}

      {data.error ? (
        <StatusBanner
          title="Venue activity data is temporarily unavailable"
          message="No volume or intensity figures are shown until the data source responds. Nothing is estimated from a different feed."
          detail={data.error}
          retryHref="/gold-intensity"
          retryLabel="Reload data"
        />
      ) : null}

      {expanded ? (
        <div className="gi-body">
          {/* Synchronized 3-Metric Readout Cards */}
          <div className="gi-readout-head">
            <span>
              {activeBar ? (
                <>
                  SELECTED BAR · <strong>{formatUtcTime(activeBar.bucket_ts)}</strong> · <strong>{formatEatTime(activeBar.bucket_ts)}</strong>
                  {activeOverlap ? <em className="gi-mini-overlap">07:30–09:30 NY OVERLAP</em> : null}
                  {activeBar.lbma_window ? <em className="gi-mini-lbma">{lbmaLabel(activeBar.lbma_window)}</em> : null}
                </>
              ) : (
                "NO BAR SELECTED"
              )}
            </span>
            {pinnedTs ? (
              <button type="button" className="gi-clear-pin" onClick={() => setPinnedTs(null)}>
                Reset to latest
              </button>
            ) : bars.length > 0 ? (
              <small>Hover chart or tap any bar card below to inspect synchronized readouts</small>
            ) : (
              <small>Waiting for 5-minute venue bars</small>
            )}
          </div>

          <div className="gi-readout-grid">
            <article className="gi-readout-card">
              <div className="gi-card-tag">01 · NORMALIZED VOLUME (V_m)</div>
              <div className="gi-card-time">{activeTimeLabel}</div>
              <div className="gi-metric-row">
                <span>COMEX GC</span>
                <strong>{fmtOz(activeBar?.futures_vol_oz)}</strong>
              </div>
              <div className="gi-metric-row">
                <span>GLD ETF</span>
                <strong>
                  {activeBar?.gld_active ? fmtOz(activeBar.gld_vol_oz) : "CLOSED - EXCLUDED"}
                </strong>
              </div>
              <div className="gi-metric-row">
                <span>Spot Tick Activity</span>
                <strong>{activeBar?.spot_tick_count != null ? `${activeBar.spot_tick_count.toLocaleString("en-US")} ticks` : "—"}</strong>
              </div>
            </article>

            <article className="gi-readout-card">
              <div className="gi-card-tag">02 · TRADING INTENSITY (I_m &amp; R_m)</div>
              <div className="gi-card-time">{activeTimeLabel}</div>
              <div className="gi-metric-row">
                <span>Futures I_m</span>
                <strong>{fmtOzPerMin(activeBar?.futures_intensity)}</strong>
              </div>
              <div className="gi-metric-row">
                <span>Futures R_m (20d slot)</span>
                <strong className={activeBar?.futures_rel_intensity != null && activeBar.futures_rel_intensity >= 1.5 ? "gi-up" : ""}>
                  {fmtRatio(activeBar?.futures_rel_intensity)}
                </strong>
              </div>
              <div className="gi-metric-row">
                <span>Spot Tick Freq</span>
                <strong>
                  {activeBar?.spot_tick_intensity != null
                    ? `${fmtTicksPerMin(activeBar.spot_tick_intensity)} (${fmtRatio(activeBar.spot_rel_intensity)})`
                    : "—"}
                </strong>
              </div>
              <div className="gi-metric-row">
                <span>GLD R_m (20d slot)</span>
                <strong>
                  {activeBar?.gld_active ? fmtRatio(activeBar.gld_rel_intensity) : "EXCLUDED"}
                </strong>
              </div>
            </article>

            <article className="gi-readout-card">
              <div className="gi-card-tag">03 · ESTIMATED TRADE SIZE (avgSizeOz)</div>
              <div className="gi-card-time">{activeTimeLabel}</div>
              <div className="gi-size-hero">
                <strong>{activeBar?.avg_size_oz != null ? fmtAvgSize(activeBar.avg_size_oz) : "Unavailable"}</strong>
                <em className={`gi-size-badge ${activeBar?.size_mode === "EXACT_PRINT" ? "is-exact" : "is-proxy"}`}>
                  {activeBar?.size_mode ?? "UNAVAILABLE"}
                </em>
              </div>
              {activeBar?.avg_size_oz == null ? (
                <p className="gi-size-note">
                  Yahoo GC=F bars publish volume, not trade count — average trade size needs a feed with
                  per-bar trade counts. Nothing is estimated in its place.
                </p>
              ) : null}
              <div className="gi-metric-row">
                <span>Spot Avg Size</span>
                <strong>N/A (undisclosed)</strong>
              </div>
              <div className="gi-metric-row">
                <span>Regime / Basis</span>
                <strong className="gi-inline-pills">
                  <em className={`gi-regime-pill ${regimeClass(activeBar?.regime ?? "NEUTRAL")}`}>
                    {activeBar?.regime ?? "NEUTRAL"}
                  </em>
                  <span>{fmtBasis(activeBar?.basis_usd)}</span>
                </strong>
              </div>
            </article>
          </div>

          <GoldIntensityCharts
            bars={bars}
            selectedBucketTs={activeBar?.bucket_ts ?? null}
            onSelectBucketTs={setHoveredTs}
          />

          {/* Recent bars as readable cards — stacks on phone widths instead of
              forcing an 8-column table to overflow horizontally. */}
          {recentTableBars.length > 0 ? (
            <div className="gi-bar-list" aria-label="Recent 5-minute bars, newest first">
              {recentTableBars.map((row) => {
                const overlap = isLondonNyOverlap(row.bucket_ts)
                const selected = activeBar?.bucket_ts === row.bucket_ts
                const basisTone = row.basis_usd == null ? "" : row.basis_usd >= 0 ? "gi-up" : "gi-down"
                return (
                  <article
                    key={row.bucket_ts}
                    className={`gi-bar-card ${overlap ? "is-overlap" : ""} ${selected ? "is-selected" : ""}`}
                    onClick={() => setPinnedTs(row.bucket_ts)}
                  >
                    <header className="gi-bar-card-head">
                      <div className="gi-bar-time">
                        <strong>{formatUtcTime(row.bucket_ts)}</strong>
                        <small>
                          {formatEatTime(row.bucket_ts)}
                          {overlap ? " · OVERLAP" : ""}
                        </small>
                      </div>
                      <em className={`gi-regime-pill ${regimeClass(row.regime)}`}>{row.regime}</em>
                    </header>

                    <dl className="gi-bar-metrics">
                      <div>
                        <dt>Spot</dt>
                        <dd>{fmtPrice(row.spot_close)}</dd>
                      </div>
                      <div>
                        <dt>GC futures</dt>
                        <dd>{fmtPrice(row.futures_close)}</dd>
                      </div>
                      <div>
                        <dt>Basis</dt>
                        <dd className={basisTone}>{fmtBasis(row.basis_usd)}</dd>
                      </div>
                      <div>
                        <dt>Avg trade size</dt>
                        <dd>{fmtAvgSize(row.avg_size_oz)}</dd>
                      </div>
                      <div>
                        <dt>GC volume</dt>
                        <dd>{fmtOz(row.futures_vol_oz)}</dd>
                      </div>
                      <div>
                        <dt>GLD volume</dt>
                        <dd>{row.gld_active ? (row.gld_vol_oz != null ? fmtOz(row.gld_vol_oz) : "no data") : "Closed"}</dd>
                      </div>
                      <div>
                        <dt>GC intensity</dt>
                        <dd>{fmtOzPerMin(row.futures_intensity)}</dd>
                      </div>
                      <div>
                        <dt>GC vs 20d slot</dt>
                        <dd>{row.futures_rel_intensity != null ? fmtRatio(row.futures_rel_intensity) : "warming up"}</dd>
                      </div>
                    </dl>

                    {row.lbma_window || !row.gld_active ? (
                      <footer className="gi-bar-card-foot">
                        {row.lbma_window ? (
                          <em className="gi-badge gi-badge-lbma">{lbmaLabel(row.lbma_window)}</em>
                        ) : null}
                        {!row.gld_active ? (
                          <em className="gi-badge gi-badge-closed">GLD CLOSED · EXCLUDED</em>
                        ) : null}
                      </footer>
                    ) : null}
                  </article>
                )
              })}
            </div>
          ) : null}

          <details className="gi-foot">
            <summary>Data sources &amp; retention</summary>
            <p>Read path queries Supabase only (CDN cache <code>s-maxage=60, stale-while-revalidate=120</code>). R_m stays <code>null</code> (WARM-UP) until ≥ 5 prior trading-day samples exist for that UTC 5-minute clock slot. Retention guardrail: <code>prune_gold_venue_bars_5m()</code> drops rows older than 35 days daily at 00:00–00:09 UTC.</p>
          </details>
        </div>
      ) : null}
    </section>
  )
}
