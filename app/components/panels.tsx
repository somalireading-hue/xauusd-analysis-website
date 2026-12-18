import type { DashboardData, IndicatorSummary, SignalRow } from "@/lib/types"

function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—"
  try {
    const d = new Date(iso)
    return d.toUTCString().replace("GMT", "UTC")
  } catch {
    return iso
  }
}

export function HudTable({ summary }: { summary: IndicatorSummary }) {
  const rows = [
    { label: "Flow", value: summary.flow, hint: "net directional movement" },
    { label: "Struct", value: summary.struct, hint: "latest BOS/CHOCH structure" },
    { label: "Wave", value: summary.wave, hint: "wave direction" },
    { label: "Liquid", value: summary.liquid, hint: "recent liquidity-zone density" },
    { label: "Diverg", value: summary.divergent, hint: "price vs RSI divergence" },
  ]

  return (
    <div className="hud-table" role="table" aria-label="Holographic Microstructure summary">
      <div className="hud-title">Microstructure Summary</div>
      <table>
        <tbody>
          {rows.map((r) => (
            <tr key={r.label}>
              <td className="hud-label">{r.label}</td>
              <td className="hud-value" data-state={r.value}>
                {r.value}
              </td>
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
  const statusClass = status === "ok" ? "ok" : status === "error" ? "bad" : "warn"
  return (
    <div className="status-bar">
      <span className="status-dot" data-status={status} />
      <span className="status-label">{status === "ok" ? "Scan healthy" : status === "error" ? "Scan failed" : "No scan yet"}</span>
      <span className="status-meta">
        {run ? `last run ${fmtTime(run.created_at)} · ${run.data_rows ?? 0} rows · ${run.source ?? "yfinance"}` : "never ran"}
      </span>
      {run?.error ? <span className="status-error" title={run.error}>⚠ {run.error}</span> : null}
    </div>
  )
}

export function SignalFeed({ signals }: { signals: SignalRow[] }) {
  if (!signals.length) {
    return <p className="empty-note">No signals recorded yet — the scanner will log SCAN / SWEEP / SIGNAL events here.</p>
  }

  return (
    <ul className="signal-feed">
      {signals.map((s, i) => {
        const confluence = s.confluence?.scan && s.confluence?.sweep && s.confluence?.signal
        return (
          <li
            key={s.id ?? i}
            className={`signal-item signal-${s.type.toLowerCase()} ${confluence ? "confluence" : ""}`}
          >
            <span className="signal-type">{s.type}</span>
            {confluence ? <span className="signal-badge">3-way</span> : null}
            <span className="signal-message">{s.message}</span>
            <span className="signal-meta">
              {s.direction ? `${s.direction} · ` : ""}{fmtTime(s.time)}
            </span>
          </li>
        )
      })}
    </ul>
  )
}

export function WaveStatus({ data }: { data: DashboardData }) {
  const scan = data.scan
  const momentum = scan?.momentum
  const exhaustion = scan?.exhaustion
  const waveDir = scan?.wave_direction
  const rsi = momentum?.rsi
  const trend = scan?.exhaustion?.trend

  return (
    <div className="wave-status">
      <div className="wave-row">
        <span className="wave-label">Wave</span>
        <span className="wave-value" data-dir={waveDir?.toUpperCase() === "BULL" ? "bull" : waveDir?.toUpperCase() === "BEAR" ? "bear" : "neutral"}>
          {waveDir ? waveDir.toUpperCase() : "NEUTRAL"}
        </span>
      </div>
      <div className="wave-row">
        <span className="wave-label">Momentum</span>
        <span className="wave-value">{momentum?.state ?? "—"}</span>
      </div>
      <div className="wave-row">
        <span className="wave-label">RSI (14)</span>
        <span className="wave-value">{rsi == null ? "—" : rsi.toFixed(1)}</span>
      </div>
      <div className="wave-row">
        <span className="wave-label">Exhaustion</span>
        <span className="wave-value" data-state={exhaustion?.exhausted ? "exhausted" : "intact"}>
          {exhaustion?.exhausted ? "⚠ exhausted" : "intact"}
        </span>
      </div>
      {exhaustion?.reason ? <p className="wave-reason">{exhaustion.reason}</p> : null}
    </div>
  )
}

export function LiqSummary({ data }: { data: DashboardData }) {
  const latest = data.liquidity[0]
  const swept = data.liquidity.filter((l) => l.swept).length
  return (
    <div className="liq-summary">
      <div className="wave-row">
        <span className="wave-label">Zones</span>
        <span className="wave-value">{data.liquidity.length}</span>
      </div>
      <div className="wave-row">
        <span className="wave-label">Swept</span>
        <span className="wave-value">{swept}</span>
      </div>
      <div className="wave-row">
        <span className="wave-label">Newest zone</span>
        <span className="wave-value">{latest ? `${latest.direction} @ ${latest.level.toFixed(2)}` : "—"}</span>
      </div>
      <div className="wave-row">
        <span className="wave-label">PDH</span>
        <span className="wave-value">{data.orderBlocks.length ? "see chart lines" : "—"}</span>
      </div>
    </div>
  )
}
