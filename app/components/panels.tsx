import type { DashboardData, IndicatorSummary, ScanRunRow, SignalRow } from "@/lib/types"
import { hhmm } from "@/lib/indicators"
import { currentStrategySetup, DEFAULT_STRATEGY_ID } from "@/lib/strategies"
import { MARKET_SOURCE, MARKET_SYMBOL, SPOT_FEED_LABEL } from "@/lib/market"
import { feedLabel } from "@/lib/feed"
import { LabelInfoTriggerButton } from "./LabelInfoPopup"
import { CONFLUENCE_LIGHT_KEYS, type LabelGuideKey } from "@/lib/chartLabelGlossary"

/** Latest signal row carrying a confluence object — any of SCAN / SWEEP / SIGNAL
 *  (the scanner stores the same {scan, sweep, signal} triple on each row). */
function latestConfluence(data: DashboardData): { row: SignalRow; c: NonNullable<SignalRow["confluence"]> } | null {
  const rows = (data.signals ?? []).filter((s) => s.confluence)
  if (!rows.length) return null
  const row = rows.reduce((best, r) => (String(r.time ?? "") > String(best.time ?? "") ? r : best), rows[0])
  return { row, c: row.confluence! }
}

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—"
  try {
    return new Date(iso).toUTCString().replace("GMT", "UTC")
  } catch {
    return iso ?? "—"
  }
}

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

/** Compact UTC stamp for row values, e.g. "23 Dec 20:00 UTC" — shows row age at a glance. */
function fmtShortUtc(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  return `${d.getUTCDate()} ${SHORT_MONTHS[d.getUTCMonth()]} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")} UTC`
}

/** MICROSTRUCTURE glassmorphic HUD — 5 color-coded rows. */
export function HudTable({ summary, rsi }: { summary: IndicatorSummary; rsi: number }) {
  const rows = [
    { label: "Flow", value: summary.flow, hint: "net 10-bar directional move" },
    { label: "Struct", value: summary.struct, hint: "latest BOS / CHoCH" },
    { label: "Wave", value: summary.wave, hint: "wave direction" },
    { label: "Liquid", value: summary.liquid, hint: "recent zones + sweeps" },
    { label: "Diverg", value: summary.divergent, hint: "price vs RSI" },
  ]
  const rsiColor = rsi >= 70 ? "#ff2a6d" : rsi <= 30 ? "#3fb68f" : "#f5c542"

  return (
    <div className="hud-glass" role="table" aria-label="Microstructure summary">
      <div className="hud-glass-title">
        <span className="hud-glass-dot" /> MICROSTRUCTURE
        <span className="hud-glass-rsi" style={{ color: rsiColor }}>RSI {rsi.toFixed(1)}</span>
      </div>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td className="hud-label">{r.label}</td>
              <td className="hud-value" data-state={r.value}>{r.value}</td>
              <td className="hud-hint">{r.hint}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function StatusBar({ data }: { data: DashboardData }) {
  const run = data.scan
  const status = run?.status ?? "unknown"
  return (
    <div className="status-bar">
      <span className="status-dot" data-status={status} />
      <span className="status-label">
        {status === "ok" ? "Scan healthy" : status === "error" ? "Scan error" : status === "skipped" ? "Scan skipped (unchanged candle/cooldown)" : "No scan yet"}
      </span>
      <span className="status-meta">
        {run ? `last run ${fmtTime(run.finished_at ?? run.created_at)} · ${run.data_rows ?? 0} rows · ${run.source ?? "yfinance"}` : "never ran"}
      </span>
      {run?.error ? <span className="status-error" title={run.error}>⚠ {run.error.slice(0, 140)}</span> : null}
    </div>
  )
}

/** Compact glass badge for the Waves pane. */
export function WaveStatus({ data }: { data: DashboardData }) {
  const scan = data.scan
  const momentum = scan?.momentum
  const exhaustion = scan?.exhaustion
  const waveDir = (scan?.wave_direction ?? "").toUpperCase()
  const rsi = momentum?.rsi ?? 50
  const state = (momentum?.state ?? "NEUTRAL").toUpperCase()
  const emaSlope = momentum?.ema20_slope ?? "flat"
  const spread = momentum?.ema_spread ?? 0

  return (
    <div className="badge-glass">
      <div className="badge-glass-title">WAVES</div>
      <div className="badge-row">
        <span className="badge-label">Wave State</span>
        <span className="badge-value" data-dir={waveDir}>{waveDir || "NEUTRAL"}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">Momentum</span>
        <span className="badge-value">{state}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">RSI (14)</span>
        <span className="badge-value">{rsi.toFixed(1)}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">EMA20 slope</span>
        <span className="badge-value">{emaSlope}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">Ema spread</span>
        <span className="badge-value">{spread.toFixed(2)}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">Exhaustion</span>
        <span className="badge-value badge-risk" data-risk={exhaustion?.exhausted ? "risk" : "safe"}>
          {exhaustion?.exhausted ? "⚠ EXHAUSTED" : "intact"}
        </span>
      </div>
      {exhaustion?.reason ? <p className="badge-reason">{exhaustion.reason}</p> : null}
    </div>
  )
}

/** Compact glass badge for the Liquidity pane. */
export function LiqSummary({ data }: { data: DashboardData }) {
  const latest = data.liquidity[0]
  const sweptCount = data.liquidity.filter((l) => l.swept).length
  const latestPdh = data.previousHighLow[0]?.previous_high ?? null
  const latestPdl = data.previousHighLow[0]?.previous_low ?? null
  const broken = (data.previousHighLow[0]?.broken_high || data.previousHighLow[0]?.broken_low) as boolean | undefined

  return (
    <div className="badge-glass badge-amber">
      <div className="badge-glass-title">LIQUIDITY</div>
      <div className="badge-row">
        <span className="badge-label">Zones</span>
        <span className="badge-value">{data.liquidity.length}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">Swept</span>
        <span className="badge-value">{sweptCount}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">Newest zone</span>
        <span className="badge-value">
          {latest ? `${latest.direction.toUpperCase()} @ ${latest.level.toFixed(2)}` : "—"}
        </span>
      </div>
      <div className="badge-row">
        <span className="badge-label">PDH</span>
        <span className="badge-value">{latestPdh != null ? latestPdh.toFixed(2) : "—"}</span>
      </div>
      <div className="badge-row">
        <span className="badge-label">PDL</span>
        <span className="badge-value">{latestPdl != null ? latestPdl.toFixed(2) : "—"}</span>
      </div>
      {broken ? <p className="badge-reason badge-warn">⚠ Previous session level broken</p> : null}
    </div>
  )
}

/** 3-way confluence status lights — [STRUCT]/[LIQ]/[WAVES]. */
export function ConfluenceLights({ data }: { data: DashboardData }) {
  const latest = latestConfluence(data)
  const structure = latest?.c?.scan ?? false
  const liquidity = latest?.c?.sweep ?? false
  const waves = latest?.c?.signal ?? false

  return (
    <div className="confluence-lights" role="group" aria-label="3-way confluence — tap a light to learn what it means">
      <LabelInfoTriggerButton
        labelKey="light-struct"
        related={[...CONFLUENCE_LIGHT_KEYS]}
        className={`light ${structure ? "is-lit" : "is-dim"}`}
        dataKind="struct"
        withDot
      />
      <LabelInfoTriggerButton
        labelKey="light-liq"
        related={[...CONFLUENCE_LIGHT_KEYS]}
        className={`light ${liquidity ? "is-lit" : "is-dim"}`}
        dataKind="liq"
        withDot
      />
      <LabelInfoTriggerButton
        labelKey="light-waves"
        related={[...CONFLUENCE_LIGHT_KEYS]}
        className={`light ${waves ? "is-lit" : "is-dim"}`}
        dataKind="waves"
        withDot
      />
    </div>
  )
}

/** Spot badge — only a verified XAU/USD spot scan earns the spot label. */
export function FeedBadge({ data }: { data: DashboardData }) {
  const source = data.scan?.source?.toLowerCase()
  const ok = data.symbol === MARKET_SYMBOL && source === MARKET_SOURCE && data.scan?.status === "ok"
  return (
    <span
      className={`feed-badge ${ok ? "is-ok" : "is-dim"}`}
      title={ok ? `verified XAU/USD spot · cTrader database history · ${feedLabel(source)}` : `spot feed unverified: ${data.scan?.source ?? "no successful spot scan"}`}
    >
      <i />
      {ok ? SPOT_FEED_LABEL : "SPOT FEED UNVERIFIED"}
    </span>
  )
}

/** Futures badge for the independent GC=F strategy snapshot. Unknown or mixed
 *  sources remain unverified and can never authorize a strategy plan. */
export function FuturesFeedBadge({ data }: { data: DashboardData }) {
  const source = data.scan?.source?.toLowerCase() ?? "unknown"
  const ok = data.symbol === "GC=F" && source === "futures" && data.scan?.status === "ok"
  return (
    <span
      className={`feed-badge ${ok ? "is-ok" : "is-dim"}`}
      title={ok ? `verified GC=F futures · ${feedLabel(source)}` : `futures feed unverified: ${data.scan?.source ?? "no successful futures scan"}`}
    >
      <i />
      {ok ? "GC=F Futures" : "FUTURES FEED UNVERIFIED"}
    </span>
  )
}

/** Header status strip: stored symbol + interval + last sync timestamp. */
export function ScanMeta({ data }: { data: DashboardData }) {
  const run = data.scan
  return (
    <div className="scan-meta">
      <span className="scan-symbol" title={run?.source ? `recorded source: ${feedLabel(run.source)}` : "no scan source"}>
        {data.symbol}
      </span>
      <span className="scan-interval">{data.interval.toUpperCase()}</span>
      <span className="scan-ts">{run ? `sync ${hhmm(run.finished_at ?? run.created_at)}` : "no sync yet"}</span>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Reference-style overlays                                            */
/* ------------------------------------------------------------------ */

import { rsiOfLast } from "@/lib/summary"

/** Small stat table — Liquidity Contour Map (top-left overlay). */
export function ContourStats({ data }: { data: DashboardData }) {
  const zones = data.liquidity
  const swept = zones.filter((l) => l.swept).length
  const unswept = zones.length - swept
  const highs = zones.filter((l) => l.direction === "high").length
  const lows = zones.filter((l) => l.direction === "low").length
  const latest = zones[0]
  const pct = zones.length ? Math.round((swept / zones.length) * 100) : 0

  const rows: Array<{ label: string; value: string; key: LabelGuideKey; context: string }> = [
    { label: "ZONES", value: String(zones.length), key: "liq-zones", context: `${zones.length} liquidity zones in the cached list` },
    { label: "HIGH / LOW", value: `${highs} / ${lows}`, key: "liq-high-low", context: `${highs} high-side zones · ${lows} low-side zones` },
    { label: "SWEPT", value: `${swept} (${pct}%)`, key: "liq-swept-count", context: `${swept} of ${zones.length} cached zones marked swept (${pct}%)` },
    { label: "UNSWEPT", value: String(unswept), key: "liq-unswept", context: `${unswept} cached zones not marked swept at scan time` },
    {
      label: "NEWEST",
      value: latest ? `${latest.direction.toUpperCase()} ${latest.level.toFixed(2)}` : "—",
      key: "liq-newest",
      context: latest ? `Newest row: ${latest.direction.toUpperCase()} at ${latest.level.toFixed(2)}` : "No liquidity zones in cache",
    },
  ]
  return (
    <div className="contour-stats">
      <div className="contour-title">LIQUIDITY CONTOUR MAP</div>
      {rows.map((r) => (
        <div key={r.label} className="contour-row">
          <LabelInfoTriggerButton labelKey={r.key} label={r.label} context={r.context} cachedSource className="label-tap-btn" />
          <span>{r.value}</span>
        </div>
      ))}
      <div className="stat-card-hint">Tap a label above for its meaning</div>
    </div>
  )
}

/** Vertical gradient legend — Liquidity Contour Map (right edge). */
export function ContourLegend({ sweptCount }: { sweptCount: number }) {
  return (
    <div className="contour-legend" role="group" aria-label="Liquidity contour glow legend — tap tag to learn what it means">
      <div className="contour-legend-bar" aria-hidden="true" />
      <div className="contour-legend-labels" aria-hidden="true">
        <span>90%</span>
        <span>65%</span>
        <span>40%</span>
        <span>15%</span>
      </div>
      <LabelInfoTriggerButton
        labelKey="liq-scale"
        label={sweptCount > 0 ? "SWEPT" : "ACTIVE"}
        context={sweptCount > 0 ? `${sweptCount} swept zone(s) in cached list → tag shows SWEPT` : "No swept zones in cached list → tag shows ACTIVE"}
        className="contour-legend-tag"
      />
    </div>
  )
}

/** Multi-timeframe trend block — Market Waves Pro (bottom-right overlay). */
export function MtfTrend({ data }: { data: DashboardData }) {
  const run: ScanRunRow | null = data.scan
  const waveDir = (run?.wave_direction ?? "").toUpperCase()
  const trend = (run?.exhaustion?.trend ?? "").toUpperCase()
  const labels = ["3M", "1M", "1H"]
  // derive per-timeframe labels from the cached state (best-effort)
  const rows = labels.map((label, i) => {
    let dir = "NEUTRAL"
    if (waveDir === "BULL" || waveDir === "BULLISH") dir = "BULL"
    if (waveDir === "BEAR" || waveDir === "BEARISH") dir = "BEAR"
    // 3M follows trend, 1M/1H follow wave direction
    if (i === 0 && trend) dir = trend === "bullish" || trend === "up" ? "BULL" : trend === "bearish" || trend === "down" ? "BEAR" : "NEUTRAL"
    return { label, dir }
  })
  return (
    <div className="mtf-trend">
      <div className="mtf-title">MTF TREND</div>
      {rows.map((r, idx) => (
        <div key={r.label} className="mtf-row">
          <LabelInfoTriggerButton
            labelKey={idx === 0 ? "mtf-3m" : "mtf-wave"}
            label={r.label}
            context={`Row ${r.label} currently shows ${r.dir} — from ${data.interval.toUpperCase()} cached scan fields, not a separate ${r.label} timeframe scan`}
            cachedSource
            className="mtf-label label-tap-btn"
          />
          <span className={`mtf-dir ${r.dir === "BULL" ? "bull" : r.dir === "BEAR" ? "bear" : "flat"}`}>
            {r.dir}
          </span>
        </div>
      ))}
      <div className="mtf-honest-note">Not separate 3M/1M/1H charts — derived from this {data.interval.toUpperCase()} scan</div>
    </div>
  )
}

/** Confluence scorecard table — Signal Engine (top-right overlay). */
export function ConfluenceTable({ data }: { data: DashboardData }) {
  const run = data.scan
  const latest = latestConfluence(data)
  const rsi = rsiOfLast(data)
  const lights = {
    scan: latest?.c?.scan ?? false,
    sweep: latest?.c?.sweep ?? false,
    signal: latest?.c?.signal ?? false,
  }
  const score = (lights.scan ? 1 : 0) + (lights.sweep ? 1 : 0) + (lights.signal ? 1 : 0)
  const emaAlign = run?.momentum?.ema_spread ?? 0
  const engaged = run?.momentum?.state ?? "NEUTRAL"
  const bosRow = data.bos[0]
  const structure = bosRow?.direction ?? "neutral"
  const structureTime = bosRow?.time ? fmtShortUtc(bosRow.time) : null
  const tradeSetup = data.symbol === "GC=F" ? currentStrategySetup(data, DEFAULT_STRATEGY_ID) : null
  const tradeDirection = tradeSetup?.direction?.toUpperCase()
  const signal = tradeSetup?.valid && tradeDirection ? `VALID · ${tradeDirection}` : data.symbol === "GC=F" ? `NO TRADE · ${score}/3` : `SPOT · ${score}/3`

  const rows: Array<{ label: string; value: string; key: LabelGuideKey; context: string }> = [
    {
      label: "EMA ALIGN",
      value: `SPREAD ${emaAlign >= 0 ? "+" : "−"}${Math.abs(emaAlign).toFixed(2)}`,
      key: "cf-ema-align",
      context: `Cached EMA20 − EMA50 spread = ${emaAlign >= 0 ? "+" : ""}${emaAlign.toFixed(2)} → ${emaAlign >= 0 ? "SPREAD +" : "SPREAD −"}`,
    },
    { label: "PRICE RSI", value: rsi.toFixed(1), key: "rsi-14", context: `RSI(14) on cached closed candles: ${rsi.toFixed(1)}` },
    { label: "MOMENTUM", value: String(engaged).toUpperCase(), key: "cf-momentum", context: `Saved scan momentum state: ${String(engaged).toUpperCase()}` },
    {
      label: "STRUCTURE",
      value: `${String(structure).replace(/^./, (c) => c.toUpperCase())}${structureTime ? ` · ${structureTime}` : ""}`,
      key: "cf-structure",
      context: `Newest cached bos row: ${String(structure)}${bosRow?.time ? ` at ${fmtTime(bosRow.time)}` : ""} — may be days old; the [STRUCT] light only counts a break within the last 20 closed bars`,
    },
    {
      label: "CONFLUENCE",
      value: score === 3 ? (tradeSetup?.valid ? "3/3 · AGREE" : "3/3 · PRESENT") : `${score}/3`,
      key: "cf-score",
      context: `Score ${score}/3 — [STRUCT] ${lights.scan ? "on" : "off"}, [LIQ] ${lights.sweep ? "on" : "off"}, [WAVES] ${lights.signal ? "on" : "off"}`,
    },
    { label: "TRADE PLAN", value: signal, key: "cf-trade-plan", context: `Currently displayed: ${signal} (symbol ${data.symbol})` },
  ]

  return (
    <div className="confluence-table">
      <div className="confluence-title">CONFLUENCE</div>
      {rows.map((r) => (
        <div key={r.label} className="confluence-row">
          <LabelInfoTriggerButton labelKey={r.key} label={r.label} context={r.context} cachedSource className="confluence-label label-tap-btn" />
          <span className="confluence-value">{r.value}</span>
        </div>
      ))}
      <div className="stat-card-hint">Tap a label to see what your numbers mean</div>
    </div>
  )
}

/** Violet MICROSTRUCTURE side panel — Holographic Microstructure (right-center overlay). */
export function MicrostructurePanel({ summary, rsi }: { summary: { flow: string; struct: string; wave: string; liquid: string; divergent: string }; rsi: number }) {
  const rows: Array<{ label: string; value: string; cls: string; key: LabelGuideKey; context: string }> = [
    {
      label: "ANCHOR FLOW",
      value: summary.flow,
      cls: summary.flow === "BULLISH" ? "bull" : summary.flow === "BEARISH" ? "bear" : "flat",
      key: "ms-anchor-flow",
      context: `Current Anchor Flow: ${summary.flow} (10-bar net price move vs average candle body)`,
    },
    {
      label: "STRUCTURE",
      value: summary.struct,
      cls: summary.struct === "TREND UP" ? "bull" : summary.struct === "TREND DOWN" ? "bear" : "flat",
      key: "ms-struct",
      context: `Current structure summary: ${summary.struct}`,
    },
    {
      label: "WAVE",
      value: summary.wave,
      cls: summary.wave === "BULL" ? "bull" : summary.wave === "BEAR" ? "bear" : "flat",
      key: "ms-wave",
      context: `Current wave summary: ${summary.wave}`,
    },
    {
      label: "LIQUIDITY",
      value: summary.liquid,
      cls: summary.liquid === "HIGH" ? "bull" : summary.liquid === "SWEPT" ? "sweep" : "flat",
      key: "ms-liquid",
      context: `Current liquidity summary: ${summary.liquid}`,
    },
    {
      label: "DIVERGENT",
      value: summary.divergent,
      cls: summary.divergent === "BULL DIV" ? "bull" : summary.divergent === "BEAR DIV" ? "bear" : "flat",
      key: "ms-divergent",
      context: `Current divergence summary: ${summary.divergent}`,
    },
  ]
  return (
    <div className="micro-panel">
      <div className="micro-title">MICROSTRUCTURE</div>
      {rows.map((r) => (
        <div key={r.label} className="micro-row">
          <span className="micro-arrow" aria-hidden="true">▶</span>
          <LabelInfoTriggerButton labelKey={r.key} label={r.label} context={r.context} cachedSource className="micro-label label-tap-btn" />
          <span className={`micro-value ${r.cls}`}>{r.value}</span>
        </div>
      ))}
      <div className="micro-rsi">
        <LabelInfoTriggerButton labelKey="rsi-14" label="RSI" context={`RSI(14) on cached closed candles: ${rsi.toFixed(1)}`} cachedSource className="label-tap-btn micro-rsi-btn" />
        {" "}
        <strong style={{ color: rsi >= 70 ? "#ff5f8a" : rsi <= 30 ? "#2dd4bf" : "#f5c542" }}>{rsi.toFixed(1)}</strong>
      </div>
      <div className="stat-card-hint">Tap a label to see how it is calculated</div>
    </div>
  )
}

/* ------------------------------------------------------------------ */
/* Risk / ATR strip                                                    */
/* ------------------------------------------------------------------ */

import type { RiskPlan } from "@/lib/risk"

/** ATR volatility is always independent of PO3. A validated GC=F strategy
 *  plan is shown only when its own authorization succeeded; legacy/spot plans
 *  never expose generic entry, stop, or target levels. */
export function RiskMap({ plan }: { plan: RiskPlan | null }) {
  if (!plan) return null
  const fmt = (value: number | null | undefined) => value == null || !Number.isFinite(value) ? "—" : value.toFixed(2)

  if (plan.valid !== true) {
    return (
      <section className="risk-strip" role="region" aria-label="ATR volatility reference, independent of PO3">
        <div className="risk-strip-head">
          <LabelInfoTriggerButton labelKey="risk-atr" label="ATR(14) volatility · not a trade signal" className="risk-kicker label-tap-btn" context={`ATR(14) = ${fmt(plan.atr)} (${fmt(plan.atrPct)}% of price)`} />
          <span className="risk-atr">{fmt(plan.atr)}</span>
          <span className="risk-atr-pct">{fmt(plan.atrPct)}% of price</span>
          <span className="risk-bias neutral">INDEPENDENT OF PO3</span>
        </div>
        <div className="risk-cells">
          <div className="risk-cell">
            <LabelInfoTriggerButton labelKey="risk-ref" label="Reference price" className="risk-label label-tap-btn" context={`Last closed price: ${fmt(plan.entry)}`} />
            <span className="risk-value">{fmt(plan.entry)}</span>
            <span className="risk-sub">last close · not an entry</span>
          </div>
          <div className="risk-cell">
            <LabelInfoTriggerButton labelKey="risk-dist" label="1.5×ATR distance" className="risk-label label-tap-btn" context={`1.5 × ATR = ${fmt(plan.risk)} (${fmt(plan.riskPct)}% of price)`} />
            <span className="risk-value">{fmt(plan.risk)}</span>
            <span className="risk-sub">{fmt(plan.riskPct)}% of price · volatility only</span>
          </div>
          <div className="risk-cell">
            <LabelInfoTriggerButton labelKey="po3-entry" label="PO3 entry / stop" className="risk-label label-tap-btn" context="PO3 entries and stops only appear in the Power of 3 panel under its own rules" />
            <span className="risk-value">PO3 panel only</span>
            <span className="risk-sub">no generic ATR entry, SL or TP</span>
          </div>
        </div>
        <p className="risk-note">
          This strip measures volatility and does not infer direction or a trade. PO3 entries require its own closed-candle M + reclaim rules and use the sweep extreme ±0.1×ATR for the stop.
          {plan.reason ? ` ${plan.reason}` : ""}
        </p>
      </section>
    )
  }

  const biasCls = plan.bias === "BEARISH" ? "bear" : plan.bias === "BULLISH" ? "bull" : "neutral"
  return (
    <section className="risk-strip" role="region" aria-label="Validated paper trade plan">
      <div className="risk-strip-head">
        <LabelInfoTriggerButton labelKey="risk-atr" label="Risk · ATR(14)" className="risk-kicker label-tap-btn" context={`ATR(14) = ${plan.atr > 0 ? plan.atr.toFixed(2) : "—"}`} />
        <span className="risk-atr">{plan.atr > 0 ? plan.atr.toFixed(2) : "—"}</span>
        <span className="risk-atr-pct">{plan.atr > 0 ? `${plan.atrPct.toFixed(2)}% of price` : "ATR unavailable"}</span>
        <span className={`risk-bias ${biasCls}`} data-bias={plan.bias}>{plan.bias}</span>
      </div>
      <div className="risk-account-line">
        Account 04 · {plan.strategyName} · {plan.confluenceScore}/3 confluence
      </div>
      {plan.entry != null ? (
        <div className="risk-cells">
          <div className="risk-cell">
            <LabelInfoTriggerButton labelKey="risk-entry" label="Entry" className="risk-label label-tap-btn" context={`Research entry reference: ${fmt(plan.entry)}`} />
            <span className="risk-value">{fmt(plan.entry)}</span>
            <span className="risk-sub">last closed price · research reference, not a fill</span>
          </div>
          <div className="risk-cell risk-cell-stop">
            <LabelInfoTriggerButton labelKey="risk-dist" label="Stop · 1.5 ATR" className="risk-label label-tap-btn" context={plan.stop ? `Stop level ${fmt(plan.stop.price)} · distance ${plan.stop.dist.toFixed(2)}` : "Stop direction unresolved"} />
            <span className="risk-value">{fmt(plan.stop?.price ?? null)}</span>
            <span className="risk-sub">{plan.stop ? `±${plan.stop.dist.toFixed(2)} (${plan.riskPct.toFixed(2)}%)` : "direction unresolved"}</span>
          </div>
          {[
            { t: "TP1", l: plan.tp1, note: "1× risk" },
            { t: "TP2", l: plan.tp2, note: "2× risk" },
            { t: "TP3", l: plan.tp3, note: "3× risk" },
          ].map(({ t, l, note }) => (
            <div key={t} className="risk-cell risk-cell-tp">
              <LabelInfoTriggerButton labelKey="risk-tp" label={t} className="risk-label label-tap-btn" context={l ? `${t} price ${fmt(l.price)} · ${note} · R:R 1:${l.rr}` : `${t} direction unresolved`} />
              <span className="risk-value">{fmt(l?.price ?? null)}</span>
              <span className="risk-sub">{l ? `${note} · R:R 1:${l.rr}` : "direction unresolved"}</span>
            </div>
          ))}
        </div>
      ) : (
        <div className="no-trade-panel" role="status">
          <strong>NO VALID TRADE</strong>
          <span>{plan.reason}</span>
          <small>ENTRY, stop and targets are hidden until Account 04 passes every rule.</small>
        </div>
      )}
      <p className="risk-note">
        Research reference only — not an order or a guarantee. Journal entries use the immediate next candle open with adverse slippage; strategy accounts use a common 2R exit.
      </p>
      <a className="strategy-lab-link" href="#strategy-lab">Compare 9 paper accounts + position history ↓</a>
    </section>
  )
}
