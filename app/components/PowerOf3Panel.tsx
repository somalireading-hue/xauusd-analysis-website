import { LineStyle } from "lightweight-charts"

import CandleChart, {
  type ChartCandle,
  type ChartMarker,
  type ChartPriceLine,
  type ChartTheme,
  type ChartVerticalLine,
  type TrendLineSpec,
  type ZoneSpec,
} from "@/app/components/CandleChart"
import { tailBars } from "@/lib/indicators"
import {
  formatPo3Time,
  PO3_TIMEZONES,
  type PowerOf3Result,
  type PowerOf3Session,
} from "@/lib/powerOf3"

const PO3_THEME: ChartTheme = {
  background: { type: "solid", color: "#070b14" },
  textColor: "#8fa0b8",
  gridColor: "rgba(148, 163, 184, 0.065)",
  borderColor: "#1b2636",
  crosshairColor: "rgba(245, 197, 66, 0.32)",
  upColor: "#2dd4bf",
  downColor: "#fb7185",
  upBorder: "#0f9488",
  downBorder: "#be1239",
  upWick: "#2dd4bf",
  downWick: "#fb7185",
  priceLineColor: "#f5c542",
}

const TIMEZONE_LABELS: Record<string, string> = {
  UTC: "UTC",
  "America/New_York": "New York (DST)",
  "Africa/Nairobi": "Nairobi (UTC+3)",
  "Europe/London": "London (DST)",
}

const STATUS_LABELS: Record<PowerOf3Session["status"], string> = {
  waiting: "WAITING",
  watching: "WATCHING",
  ready: "SETUP READY",
  entered: "ENTRY MARKED",
  distributing: "D CONFIRMED",
  invalidated: "INVALIDATED",
  "no-trade": "NO TRADE",
}

function money(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "—" : value.toFixed(2)
}

function clock(time: number | null | undefined, timeZone: string): string {
  if (!time) return "—"
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(time * 1000))
  } catch {
    return "—"
  }
}

function hourOptions() {
  return Array.from({ length: 24 }, (_, hour) => (
    <option key={hour} value={hour}>
      {String(hour).padStart(2, "0")}:00
    </option>
  ))
}

interface Props {
  candles: ChartCandle[]
  result: PowerOf3Result
  /** Interval used by the rest of the dashboard; preserved by the settings form. */
  selectedInterval: string
  settingsError?: string | null
}

export default function PowerOf3Panel({ candles, result, selectedInterval, settingsError }: Props) {
  const { settings } = result
  const chartData = tailBars(candles, 180)
  const firstTime = chartData[0]?.time ?? 0
  const lastTime = chartData[chartData.length - 1]?.time ?? 0
  const intervalSeconds = Math.max(60, result.intervalMinutes * 60)

  const visibleSessions = result.sessions
    .filter((session) => {
      const times = [
        session.openTime,
        session.entryWindowTime,
        session.accumulation?.startTime,
        session.accumulation?.endTime,
        session.manipulation?.time,
        session.trade?.time,
        session.distribution?.time,
      ].filter((time): time is number => typeof time === "number" && time > 0)
      return session.openTime <= lastTime && Math.max(...times) >= firstTime
    })
    .slice(-8)

  const latestSession = visibleSessions[visibleSessions.length - 1] ?? result.sessions[result.sessions.length - 1] ?? null
  const latestTradeSession = [...visibleSessions].reverse().find((session) => session.trade) ?? null
  const levelSession = latestSession?.trade ? latestSession : latestTradeSession
  const markers = new Map<number, ChartMarker>()
  const markerPriority = new Map<number, number>()
  const zones: ZoneSpec[] = []
  const trendLines: TrendLineSpec[] = []
  const verticalLines: ChartVerticalLine[] = []
  const priceLines: ChartPriceLine[] = []

  const addMarker = (marker: ChartMarker, priority: number) => {
    if (marker.time < firstTime || marker.time > lastTime) return
    const currentPriority = markerPriority.get(marker.time) ?? -1
    if (priority < currentPriority) return
    markers.set(marker.time, marker)
    markerPriority.set(marker.time, priority)
  }

  const addTrendLine = (line: TrendLineSpec) => {
    if (![line.fromTime, line.fromPrice, line.toTime, line.toPrice].every(Number.isFinite)) return
    if (line.toTime <= line.fromTime) return
    trendLines.push(line)
  }

  for (const session of visibleSessions) {
    const bullish = session.bias === "bullish"
    const biasColor = bullish ? "#2dd4bf" : "#fb7185"
    const accumulation = session.accumulation
    const manipulation = session.manipulation
    const trade = session.trade
    const distribution = session.distribution

    addMarker(
      {
        time: session.openTime,
        position: "belowBar",
        shape: "circle",
        color: "#94a3b8",
        text: "O",
        size: 0.7,
      },
      10,
    )

    if (session.entryWindowTime) {
      verticalLines.push({
        time: session.entryWindowTime,
        title: `${String(settings.entryHour).padStart(2, "0")}:00`,
        color: trade ? "#f5c542" : "#64748b",
        dashed: true,
        width: trade ? 1.4 : 1,
      })
    }

    if (accumulation) {
      zones.push({
        from: accumulation.startTime,
        to: Math.min(lastTime, manipulation?.time ?? accumulation.endTime + intervalSeconds),
        top: accumulation.high,
        bottom: accumulation.low,
        color: "rgba(96, 165, 250, 0.20)",
        layers: 1,
      })
      addMarker(
        {
          time: accumulation.startTime,
          position: "belowBar",
          shape: "square",
          color: "#60a5fa",
          text: "A",
          size: 0.8,
        },
        20,
      )
      addTrendLine({
        fromTime: accumulation.startTime,
        fromPrice: accumulation.high,
        toTime: Math.min(lastTime, accumulation.endTime + intervalSeconds),
        toPrice: accumulation.high,
        color: "rgba(96, 165, 250, 0.65)",
        dashed: true,
        label: "A HIGH",
      })
      addTrendLine({
        fromTime: accumulation.startTime,
        fromPrice: accumulation.low,
        toTime: Math.min(lastTime, accumulation.endTime + intervalSeconds),
        toPrice: accumulation.low,
        color: "rgba(96, 165, 250, 0.65)",
        dashed: true,
        label: "A LOW",
      })
    }

    addTrendLine({
      fromTime: session.openTime,
      fromPrice: session.openPrice,
      toTime: Math.min(lastTime, session.entryWindowTime ?? lastTime),
      toPrice: session.openPrice,
      color: "rgba(148, 163, 184, 0.48)",
      dashed: true,
      label: "OPEN",
    })

    if (manipulation) {
      addMarker(
        {
          time: manipulation.time,
          position: bullish ? "belowBar" : "aboveBar",
          shape: "circle",
          color: "#f59e0b",
          text: bullish ? "M · L" : "M · H",
          size: 0.95,
        },
        50,
      )
      addTrendLine({
        fromTime: session.openTime,
        fromPrice: session.openPrice,
        toTime: manipulation.time,
        toPrice: manipulation.price,
        color: "#f59e0b",
        dashed: true,
        width: 1.5,
        label: bullish ? "O → L" : "O → H",
      })
    }

    if (trade) {
      const isLatestLevels = levelSession?.key === session.key
      const entryText = `${bullish ? "LONG" : "SHORT"}${distribution?.time === trade.time ? " · D" : ""}`
      addMarker(
        {
          time: trade.time,
          position: bullish ? "belowBar" : "aboveBar",
          shape: bullish ? "arrowUp" : "arrowDown",
          color: biasColor,
          text: entryText,
          size: 1.25,
        },
        100,
      )

      if (manipulation) {
        addTrendLine({
          fromTime: manipulation.time,
          fromPrice: manipulation.price,
          toTime: trade.time,
          toPrice: trade.price,
          color: biasColor,
          dashed: true,
          width: 2,
          label: bullish ? "L → H" : "H → L",
        })
      }

      if (isLatestLevels) {
        priceLines.push(
          {
            price: trade.price,
            color: biasColor,
            lineStyle: LineStyle.Solid,
            title: bullish ? "PO3 LONG" : "PO3 SHORT",
          },
          { price: trade.stop, color: "#ff5f7e", lineStyle: LineStyle.Dashed, title: "PO3 STOP" },
        )
        if (trade.target != null) {
          priceLines.push({
            price: trade.target,
            color: "#f5c542",
            lineStyle: LineStyle.Dotted,
            title: "RANGE TARGET",
          })
        }
      } else {
        const lineEnd = Math.min(lastTime, trade.time + intervalSeconds * 6)
        addTrendLine({
          fromTime: trade.time,
          fromPrice: trade.price,
          toTime: lineEnd,
          toPrice: trade.price,
          color: biasColor,
          dashed: false,
          width: 1.5,
          label: "ENTRY",
        })
        addTrendLine({
          fromTime: trade.time,
          fromPrice: trade.stop,
          toTime: lineEnd,
          toPrice: trade.stop,
          color: "#ff5f7e",
          dashed: true,
          label: "STOP",
        })
        if (trade.target != null) {
          addTrendLine({
            fromTime: trade.time,
            fromPrice: trade.target,
            toTime: lineEnd,
            toPrice: trade.target,
            color: "#f5c542",
            dashed: true,
            label: "TARGET",
          })
        }
      }
    }

    if (distribution && distribution.time !== trade?.time) {
      addMarker(
        {
          time: distribution.time,
          position: bullish ? "aboveBar" : "belowBar",
          shape: "circle",
          color: biasColor,
          text: "D",
          size: 0.9,
        },
        60,
      )
    }
    if (distribution && trade && distribution.time > trade.time) {
      addTrendLine({
        fromTime: trade.time,
        fromPrice: trade.price,
        toTime: distribution.time,
        toPrice: distribution.price,
        color: biasColor,
        dashed: false,
        width: 2,
        label: "D",
      })
    }
  }

  const phase = (kind: "A" | "M" | "D") => {
    if (!latestSession) return "idle"
    if (kind === "A") return latestSession.accumulation ? "done" : latestSession.bias === "waiting" || latestSession.bias === "neutral" ? "idle" : "active"
    if (kind === "M") return latestSession.manipulation ? "done" : latestSession.accumulation ? "active" : "idle"
    return latestSession.distribution ? "done" : latestSession.trade ? "active" : "idle"
  }

  const tableSessions = [...visibleSessions].reverse().slice(0, 6)
  const intervalLabel = result.intervalMinutes === 60 ? "1H" : `${result.intervalMinutes}M`

  return (
    <section className="pane po3-panel" id="power-of-3" aria-labelledby="po3-title">
      <div className="pane-head po3-head">
        <span className="pane-tag">PO3</span>
        <h2 className="pane-title" id="po3-title">10 AM Power of 3 · Trade Map</h2>
        <span className="pane-hint">O → L → H · O → H → L</span>
        <span className="po3-engine-badge">{intervalLabel} ENGINE · {result.tradeCount} MARKED</span>
      </div>

      <form className="po3-controls" method="get" action="/">
        <input type="hidden" name="interval" value={selectedInterval} />
        <label>
          <span>Timezone</span>
          <select name="po3tz" defaultValue={settings.timeZone}>
            {PO3_TIMEZONES.map((zone) => <option key={zone} value={zone}>{TIMEZONE_LABELS[zone] ?? zone}</option>)}
          </select>
        </label>
        <label>
          <span>Session open</span>
          <select name="po3open" defaultValue={settings.sessionOpenHour}>{hourOptions()}</select>
        </label>
        <label>
          <span>Entry window</span>
          <select name="po3entry" defaultValue={settings.entryHour}>{hourOptions()}</select>
        </label>
        <label className="po3-number-label">
          <span>Bias candles</span>
          <input type="number" name="po3bias" min={1} max={8} defaultValue={settings.biasBars} />
        </label>
        <label className="po3-number-label">
          <span>Accum. candles</span>
          <input type="number" name="po3acc" min={3} max={10} defaultValue={settings.accumulationBars} />
        </label>
        <button type="submit">Apply rules</button>
      </form>

      {settingsError ? <div className="po3-settings-error" role="alert">{settingsError}. Invalid values were replaced with safe defaults.</div> : null}

      <div className="po3-body">
        <div className="po3-chart-wrap">
          <CandleChart
            title="Power of 3 — accumulation, manipulation and marked entries"
            data={chartData}
            markers={[...markers.values()].sort((a, b) => a.time - b.time)}
            zones={zones}
            trendLines={trendLines}
            verticalLines={verticalLines}
            lines={priceLines}
            theme={PO3_THEME}
            height={420}
          />
          <div className="po3-chart-legend" aria-label="Chart marker legend">
            <span><i className="legend-o" />O open</span>
            <span><i className="legend-a" />A accumulation</span>
            <span><i className="legend-m" />M manipulation</span>
            <span><i className="legend-entry" />▲▼ entry</span>
            <span><i className="legend-d" />D distribution</span>
          </div>
        </div>

        <aside className="po3-side">
          <div className="po3-state-card">
            <div className="po3-card-title">
              <span>LATEST SESSION</span>
              <strong>{latestSession?.key ?? "—"}</strong>
            </div>
            {latestSession ? (
              <>
                <div className="po3-bias-line">
                  <span className={`po3-bias ${latestSession.bias}`}>{latestSession.bias.toUpperCase()}</span>
                  <span className={`po3-status status-${latestSession.status}`}>{STATUS_LABELS[latestSession.status]}</span>
                </div>
                <div className={`po3-path ${latestSession.bias}`}>{latestSession.expectedPath}</div>
                <div className="po3-phases">
                  {(["A", "M", "D"] as const).map((kind) => (
                    <div key={kind} className={`po3-phase phase-${phase(kind)}`}>
                      <i>{kind}</i>
                      <span>{kind === "A" ? "Accum." : kind === "M" ? "Manip." : "Distrib."}</span>
                    </div>
                  ))}
                </div>
                <p className="po3-reason">{latestSession.reason}</p>
                <dl className="po3-facts">
                  <div><dt>Open</dt><dd>{money(latestSession.openPrice)} · {clock(latestSession.openTime, settings.timeZone)}</dd></div>
                  <div><dt>Range</dt><dd>{latestSession.accumulation ? `${money(latestSession.accumulation.low)} – ${money(latestSession.accumulation.high)}` : "—"}</dd></div>
                  <div><dt>Sweep</dt><dd>{latestSession.manipulation ? `${money(latestSession.manipulation.price)} · ${clock(latestSession.manipulation.time, settings.timeZone)}` : "—"}</dd></div>
                </dl>
              </>
            ) : (
              <p className="po3-reason">No complete session open is present in the cached 1H candles. Run a scan to populate the chart.</p>
            )}
          </div>

          <div className={`po3-trade-card ${levelSession?.trade?.direction ?? "empty"}`}>
            <div className="po3-card-title">
              <span>{levelSession?.key === latestSession?.key ? "TRADE LEVELS" : "LAST MARKED TRADE"}</span>
              <strong>{levelSession?.key ?? "—"}</strong>
            </div>
            {levelSession?.trade ? (
              <>
                <div className="po3-trade-direction">
                  {levelSession.trade.direction === "bullish" ? "▲ LONG" : "▼ SHORT"}
                  <span>{clock(levelSession.trade.time, settings.timeZone)}</span>
                </div>
                <dl className="po3-level-grid">
                  <div><dt>Entry</dt><dd>{money(levelSession.trade.price)}</dd></div>
                  <div><dt>Stop</dt><dd>{money(levelSession.trade.stop)}</dd></div>
                  <div><dt>Range target</dt><dd>{money(levelSession.trade.target)}</dd></div>
                  <div><dt>Risk</dt><dd>{money(levelSession.trade.risk)}</dd></div>
                </dl>
                <p className="po3-signal-note">
                  Signal known {formatPo3Time(levelSession.trade.signalTime, settings.timeZone)} · {levelSession.trade.entryType === "entry-window-open" ? "entry-window open" : "next-candle open"}
                </p>
              </>
            ) : (
              <p className="po3-reason">No entry marked yet. A sweep without a reclaim is not a trade.</p>
            )}
          </div>
        </aside>
      </div>

      <div className="po3-table-wrap">
        <table className="po3-session-table">
          <thead><tr><th>Session</th><th>Bias</th><th>Accumulation</th><th>Manipulation</th><th>Entry</th><th>Stop</th><th>State</th></tr></thead>
          <tbody>
            {tableSessions.map((session) => (
              <tr key={session.key}>
                <td>{session.key}</td>
                <td className={session.bias}>{session.bias === "waiting" ? "—" : session.bias.toUpperCase()}</td>
                <td>{session.accumulation ? `${money(session.accumulation.low)} – ${money(session.accumulation.high)}` : "—"}</td>
                <td>{session.manipulation ? `${money(session.manipulation.price)} · ${clock(session.manipulation.time, settings.timeZone)}` : "—"}</td>
                <td className={session.trade?.direction ?? ""}>
                  {session.trade ? `${session.trade.direction === "bullish" ? "LONG" : "SHORT"} ${money(session.trade.price)} · ${clock(session.trade.time, settings.timeZone)}` : "—"}
                </td>
                <td>{money(session.trade?.stop)}</td>
                <td><span className={`po3-table-status status-${session.status}`}>{STATUS_LABELS[session.status]}</span></td>
              </tr>
            ))}
            {!tableSessions.length ? <tr><td colSpan={7} className="po3-table-empty">No complete sessions in the visible cache window.</td></tr> : null}
          </tbody>
        </table>
      </div>

      <div className="pane-foot po3-foot">
        <strong>Rules:</strong> {settings.biasBars}-candle opening drive sets bias · {settings.accumulationBars}-bar overlapping range ≤ {settings.maxAccumulationAtr}×ATR · bullish sweeps below range/open and reclaims; bearish does the reverse · no entry before {String(settings.entryHour).padStart(2, "0")}:00 {settings.timeZone} · stop = sweep extreme ± {settings.stopBufferAtr}×ATR.
        <span>Closed-candle signals, next-open entries. A/M are price-action proxies; markers are historical rules, not orders, win/loss results or a profitability claim.</span>
      </div>
    </section>
  )
}
