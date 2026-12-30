import { LineStyle } from "lightweight-charts"
import { useState } from "react"

import CandleChart, {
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
import { LabelInfoTriggerButton } from "@/app/components/LabelInfoPopup"
import { PO3_CHART_LABEL_GUIDE, type LabelGuideKey } from "@/lib/chartLabelGlossary"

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
  "bias-conflict": "BIAS CONFLICT",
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
  result: PowerOf3Result
  /** Interval used by the rest of the dashboard; preserved by the settings form. */
  selectedInterval: string
  settingsError?: string | null
  /** Fresh provider display context; omitted for standalone cached-result tests. */
  liveHistory?: {
    fetchedAt: string
    truncated: boolean
    hasForming: boolean
  }
  /** Show a cached snapshot as history while current live PO3 is unavailable. */
  historicalOnly?: boolean
  /** Explanation for the current-unavailable banner in historical mode. */
  unavailableReason?: string | null
  /** Initial expanded state; panels start collapsed by default. */
  defaultExpanded?: boolean
}

export default function PowerOf3Panel({
  result,
  selectedInterval,
  settingsError,
  liveHistory,
  historicalOnly = false,
  unavailableReason,
  defaultExpanded = false,
}: Props) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const { settings } = result
  const chartData = tailBars(result.candles, 180)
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
        session.manipulation?.extremeTime,
        session.manipulation?.reclaimTime,
        session.pendingManipulation?.time,
        session.trade?.time,
        session.distribution?.time,
      ].filter((time): time is number => typeof time === "number" && time > 0)
      return session.openTime <= lastTime && Math.max(...times) >= firstTime
    })
    .slice(-8)

  // Session eligibility, not array position in the visible chart tail, chooses
  // the card. Future/weekend cache groups never reach result.sessions.
  const latestSession = result.sessions[result.sessions.length - 1] ?? visibleSessions[visibleSessions.length - 1] ?? null
  const levelSession = latestSession?.trade ? latestSession : null
  // Keep the chart readable: the table retains the wider history, while the
  // chart focuses on the four most recent sessions instead of eight.
  const chartSessions = visibleSessions.slice(-4)
  // Priority follows the sessions actually visible in the chart tail. Using the
  // full result here can hide every label when the latest result is off-canvas.
  const recentLabelSessions = chartSessions.slice(-2)
  const chartTradeSession = [...chartSessions].reverse().find((session) => session.trade) ?? null
  const chartTrade = chartTradeSession?.trade ?? null
  let currentLabelsVisible = false
  let currentLabelPriority = 1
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
    markers.set(marker.time, {
      ...marker,
      // Keep every marker's text candidate. The shared collision layout hides
      // only labels that cannot fit instead of deleting older sessions up front.
      text: marker.text,
      labelPriority: priority + currentLabelPriority,
    })
    markerPriority.set(marker.time, priority)
  }

  const addTrendLine = (line: TrendLineSpec) => {
    if (![line.fromTime, line.fromPrice, line.toTime, line.toPrice].every(Number.isFinite)) return
    if (line.toTime <= line.fromTime) return
    const label = line.label
    trendLines.push({
      ...line,
      label,
      ...(label ? {
        labelOpacity: currentLabelsVisible ? 1 : 0.45,
        labelPriority: currentLabelPriority,
      } : {}),
    })
  }

  for (const session of chartSessions) {
    const recentIndex = recentLabelSessions.findIndex((item) => item.key === session.key)
    currentLabelsVisible = recentIndex >= 0
    currentLabelPriority = recentIndex >= 0 ? 100 - recentIndex * 10 : 1
    const bullish = session.bias === "bullish"
    const biasColor = bullish ? "#2dd4bf" : "#fb7185"
    const accumulation = session.accumulation
    const manipulation = session.manipulation
    const pendingManipulation = session.pendingManipulation
    const chartManipulation = manipulation ?? pendingManipulation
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
        labelPriority: currentLabelPriority,
        color: trade ? "#f5c542" : "#64748b",
        dashed: true,
        width: trade ? 1.4 : 1,
      })
    }

    if (accumulation) {
      zones.push({
        from: accumulation.startTime,
        to: Math.min(lastTime, chartManipulation?.time ?? accumulation.endTime + intervalSeconds),
        top: accumulation.high,
        bottom: accumulation.low,
        color: "rgba(96, 165, 250, 0.20)",
        layers: 1,
        guideKey: "po3-a",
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
        label: `A high ${money(accumulation.high)}`,
      })
      addTrendLine({
        fromTime: accumulation.startTime,
        fromPrice: accumulation.low,
        toTime: Math.min(lastTime, accumulation.endTime + intervalSeconds),
        toPrice: accumulation.low,
        color: "rgba(96, 165, 250, 0.65)",
        dashed: true,
        label: `A low ${money(accumulation.low)}`,
      })
    }

    addTrendLine({
      fromTime: session.openTime,
      fromPrice: session.openPrice,
      toTime: Math.min(lastTime, session.entryWindowTime ?? lastTime),
      toPrice: session.openPrice,
      color: "rgba(148, 163, 184, 0.48)",
      dashed: true,
      label: `O ${money(session.openPrice)}`,
    })

    if (chartManipulation) {
      const pending = !manipulation
      addMarker(
        {
          time: chartManipulation.time,
          position: "inBar",
          shape: "circle",
          color: pending ? "#94a3b8" : "#f59e0b",
          text: `${pending ? "M?" : "M"} · ${bullish ? "L" : "H"}`,
          size: 0.95,
        },
        pending ? 45 : 65,
      )
      addTrendLine({
        fromTime: session.openTime,
        fromPrice: session.openPrice,
        toTime: chartManipulation.extremeTime,
        toPrice: chartManipulation.price,
        color: pending ? "#94a3b8" : "#f59e0b",
        dashed: true,
        width: 1.5,
        label: `${pending ? "M?" : "M"} ${money(chartManipulation.sweepPrice)}`,
      })
    }

    if (manipulation && pendingManipulation && pendingManipulation.time !== manipulation.time) {
      addMarker(
        {
          time: pendingManipulation.time,
          position: "inBar",
          shape: "circle",
          color: "#94a3b8",
          text: "M?",
          size: 0.95,
        },
        45,
      )
    }

    const pendingReclaim = manipulation?.pendingReclaim ?? pendingManipulation?.pendingReclaim
    const reclaim = manipulation?.reclaimTime != null
      ? { time: manipulation.reclaimTime, price: manipulation.reclaimPrice, pending: false }
      : pendingReclaim
        ? { time: pendingReclaim.time, price: pendingReclaim.price, pending: true }
        : null
    if (reclaim) {
      addMarker(
        {
          time: reclaim.time,
          position: bullish ? "aboveBar" : "belowBar",
          shape: "square",
          color: reclaim.pending ? "#94a3b8" : "#f5c542",
          text: reclaim.pending ? "R?" : "R",
          size: 0.75,
        },
        50,
      )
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
          fromTime: manipulation.extremeTime,
          fromPrice: manipulation.price,
          toTime: trade.time,
          toPrice: trade.price,
          color: biasColor,
          dashed: true,
          width: 2,
        })
      }

      if (isLatestLevels) {
        // Keep the numeric axis tags as well as the chart-side readout. The
        // shared chart still avoids drawing a duplicate last-price tag.
        priceLines.push(
          {
            price: trade.price,
            color: biasColor,
            lineStyle: LineStyle.Solid,
            title: bullish ? "PO3 LONG" : "PO3 SHORT",
            axisLabelVisible: true,
          },
          { price: trade.stop, color: "#ff5f7e", lineStyle: LineStyle.Dashed, title: "PO3 STOP", axisLabelVisible: true },
        )
        if (trade.target != null) {
          priceLines.push({
            price: trade.target,
            color: "#f5c542",
            lineStyle: LineStyle.Dotted,
            title: "RANGE TARGET",
            axisLabelVisible: true,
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
          label: `${bullish ? "LONG" : "SHORT"} ${money(trade.price)}`,
        })
        addTrendLine({
          fromTime: trade.time,
          fromPrice: trade.stop,
          toTime: lineEnd,
          toPrice: trade.stop,
          color: "#ff5f7e",
          dashed: true,
          label: `STOP ${money(trade.stop)}`,
        })
        if (trade.target != null) {
          addTrendLine({
            fromTime: trade.time,
            fromPrice: trade.target,
            toTime: lineEnd,
            toPrice: trade.target,
            color: "#f5c542",
            dashed: true,
            label: `TARGET ${money(trade.target)}`,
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
        label: `D ${money(distribution.price)}`,
      })
    }
  }

  const phaseVisual = (kind: "A" | "M" | "D") => {
    const status = latestSession?.phases[kind].status
    if (status === "confirmed" || status === "reclaimed") return "done"
    if (status === "bias-conflict") return "conflict"
    if (status === "active" || status === "awaiting-reclaim") return "active"
    return "idle"
  }

  // Historical mode keeps recent sessions even when they fall outside the
  // chart tail, so previous opens and confirmed entries remain inspectable.
  const tableSessions = (historicalOnly ? [...result.sessions] : [...visibleSessions])
    .reverse()
    .slice(0, historicalOnly ? 8 : 6)
  const intervalLabel = result.intervalMinutes === 60 ? "1H" : `${result.intervalMinutes}M`
  const snapshotLabel = formatPo3Time(result.asOf / 1000, "UTC")
  const latestManipulation = latestSession?.manipulation ?? latestSession?.pendingManipulation ?? null
  const latestPendingReclaim = latestSession?.manipulation?.pendingReclaim ?? latestSession?.pendingManipulation?.pendingReclaim ?? null

  return (
    <section className={`pane po3-panel${historicalOnly ? " po3-historical" : ""}`} id="power-of-3" aria-labelledby="po3-title">
      <div className="pane-head po3-head">
        <span className="pane-tag">PO3</span>
        <h2 className="pane-title" id="po3-title">10 AM Power of 3 · Trade Map</h2>
        <span className="pane-hint">O &gt; L &gt; H · O &gt; H &gt; L</span>
        <span className="po3-engine-badge">{historicalOnly
          ? `HISTORICAL ${intervalLabel} CACHE · ${result.tradeCount} MARKED`
          : `${liveHistory ? "LIVE " : ""}${intervalLabel} ENGINE · ${result.tradeCount} MARKED`}</span>
        <button
          type="button"
          className="engine-collapse-btn po3-collapse-btn"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span className="collapse-chevron" aria-hidden="true" />
          {expanded ? "Hide Power of 3" : "Show Power of 3"}
        </button>
      </div>

      {expanded ? (
      <>
      <details className="po3-fold po3-settings-fold">
        <summary>Session &amp; rule settings · {settings.timeZone} · open {String(settings.sessionOpenHour).padStart(2, "0")}:00 · entry {String(settings.entryHour).padStart(2, "0")}:00</summary>
      <form className="po3-controls" method="get" action="/">
        <input type="hidden" name="interval" value={selectedInterval} />
        <input type="hidden" name="tab" value="po3" />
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
      </details>

      {settingsError ? <div className="po3-settings-error" role="alert">{settingsError}. Invalid values were replaced with safe defaults.</div> : null}

      <div className="po3-analysis-context" role="status">
        <span>
          <strong>{historicalOnly
            ? "HISTORICAL CACHED SUPABASE SNAPSHOT"
            : liveHistory ? "LIVE CTRADER SPOT HISTORY" : "CLOSED-CANDLE ENGINE"}</strong>
          {" · "}snapshot {snapshotLabel} UTC{liveHistory ? ` · fetched ${formatPo3Time(Date.parse(liveHistory.fetchedAt) / 1000, "UTC")} UTC` : ""}
        </span>
        <span>
          {historicalOnly
            ? "Cached phase and entry records from the snapshot. Any forming or pending values are stale snapshot state, not current confirmations. Current PO3 is unavailable until fresh validated provider history is available."
            : liveHistory
              ? "Validated provider candles drive this display. A forming bar is pending/display only and can never confirm an entry, stop, target, signal, backtest, paper position, or trade."
              : "Live forming bars are separate. A new entry requires a closed candle and a fresh engine result; historical entries below are records, not live orders."}
        </span>
      </div>
      {historicalOnly ? (
        <div className="po3-settings-error po3-historical-warning" role="status">
          <strong>CURRENT PO3 UNAVAILABLE</strong>
          <span>{unavailableReason ?? "Live provider history is unavailable."}</span>
          <span>Below is a cached snapshot. Confirmed phases and entries are historical records; any pending values are stale and are not current signals or orders.</span>
        </div>
      ) : null}
      {liveHistory?.truncated ? (
        <div className="po3-live-notice" role="status">
          Provider history has a break (market closure such as a weekend, or missing bars); PO3 uses only the latest contiguous segment after the break. Missing or insufficient history is shown as unavailable rather than filled from the old cache.
        </div>
      ) : null}
      {liveHistory?.hasForming ? (
        <div className="po3-live-notice" role="status">
          FORMING BAR · PENDING/DISPLAY ONLY · no forming candle can confirm a PO3 entry or official result.
        </div>
      ) : null}

      <div className="po3-body">
        <div className="po3-chart-wrap">
          <CandleChart
            title="Power of 3 — accumulation, manipulation and marked entries"
            data={chartData}
            liveCandleInterval={historicalOnly ? undefined : "1h"}
            markers={[...markers.values()].sort((a, b) => a.time - b.time)}
            zones={zones}
            trendLines={trendLines}
            verticalLines={verticalLines}
            lines={priceLines}
            theme={PO3_THEME}
            height={250}
            lastValueVisible={false}
            candleRangeOnly
            labelGuide={PO3_CHART_LABEL_GUIDE}
          />
          {chartTrade && chartTradeSession ? (
            <div className={`po3-chart-trade ${chartTrade.direction}`} role="group" aria-label="Latest visible PO3 entry details">
              <div className="po3-chart-trade-title">
                <strong>{chartTrade.direction === "bullish" ? "LONG" : "SHORT"}</strong>
                <span>{chartTradeSession.key} · {clock(chartTrade.time, settings.timeZone)} · latest visible closed-candle record</span>
              </div>
              <dl className="po3-level-grid">
                <div><dt>Entry</dt><dd>{money(chartTrade.price)}</dd></div>
                <div><dt>Stop</dt><dd>{money(chartTrade.stop)}</dd></div>
                <div><dt>Range target</dt><dd>{money(chartTrade.target)}</dd></div>
                <div><dt>Risk distance / oz</dt><dd>{money(chartTrade.risk)}</dd></div>
              </dl>
            </div>
          ) : null}
          <div className="po3-chart-legend" role="group" aria-label="Power of 3 chart legend">
            <span className="po3-chart-legend-context">
              {historicalOnly
                ? "Historical cached snapshot"
                : liveHistory
                  ? "Live cTrader spot history"
                  : "Closed-candle engine"}{" · "}
              {intervalLabel} · {settings.timeZone} · snapshot {snapshotLabel} UTC
            </span>
            <span><i className="legend-o" aria-hidden="true" />O · session open</span>
            <span><i className="legend-a" aria-hidden="true" />A · accumulation</span>
            <span><i className="legend-m" aria-hidden="true" />M / M? · sweep / pending</span>
            <span><i className="legend-r" aria-hidden="true" />R / R? · reclaim / pending</span>
            <span><i className="legend-d" aria-hidden="true" />D · distribution</span>
            <span><i className="legend-entry" aria-hidden="true" />LONG / SHORT · entry</span>
            <span><i className="legend-entry-line" aria-hidden="true" />Entry / D path</span>
            <span><i className="legend-entry-time" aria-hidden="true" />Entry gate</span>
            <span><i className="legend-stop" aria-hidden="true" />Sweep stop</span>
            <span><i className="legend-target" aria-hidden="true" />Range target</span>
          </div>
        </div>

        <aside className="po3-side">
          <div className="po3-state-card">
            <div className="po3-card-title">
              <span>{historicalOnly ? "HISTORICAL SESSION" : "LATEST SESSION"}</span>
              <strong>{latestSession?.key ?? "—"}</strong>
            </div>
            {latestSession ? (
              <>
                <div className="po3-bias-line">
                  <LabelInfoTriggerButton labelKey="po3-bias" label={latestSession.bias.toUpperCase()} context={`Bias badge: ${latestSession.bias.toUpperCase()}`} className={`po3-bias label-tap-chip ${latestSession.bias}`} />
                  <LabelInfoTriggerButton labelKey="po3-status" label={STATUS_LABELS[latestSession.status]} context={`Status badge: ${STATUS_LABELS[latestSession.status]}`} className={`po3-status label-tap-chip status-${latestSession.status}`} />
                </div>
                <div className={`po3-path ${latestSession.bias}`}>{latestSession.expectedPath.replace(/→/g, ">")}</div>
                <div className="po3-phases">
                  {(["A", "M", "D"] as const).map((kind) => {
                    const state = latestSession.phases[kind]
                    return (
                      <div key={kind} className={`po3-phase phase-${phaseVisual(kind)}`} title={state.reason}>
                        <LabelInfoTriggerButton
                          labelKey={kind === "A" ? "po3-a" : kind === "M" ? "po3-m" : "po3-d"}
                          label={kind}
                          context={`Phase ${kind} (${kind === "A" ? "Accumulation" : kind === "M" ? "Manipulation" : "Distribution"}): ${state.status.replace(/-/g, " ")}`}
                          className="po3-phase-letter label-tap-letter"
                        />
                        <span>{kind === "A" ? "Accum." : kind === "M" ? "Manip." : "Distrib."}</span>
                        <small>{state.status.replace(/-/g, " ")}</small>
                      </div>
                    )
                  })}
                </div>
                <p className="po3-reason">{latestSession.reason}</p>
                <dl className="po3-facts">
                  <div><dt><LabelInfoTriggerButton labelKey="po3-open" label="Open" context={`Session open price: ${money(latestSession.openPrice)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{money(latestSession.openPrice)} · {clock(latestSession.openTime, settings.timeZone)}</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-candles" label="Candles" context={`${latestSession.closedCandleCount} closed · ${latestSession.formingCandleCount} forming`} className="label-tap-btn po3-dt-btn" /></dt><dd>{latestSession.closedCandleCount} closed · {latestSession.formingCandleCount} forming</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-candles" label={historicalOnly ? "Cached snapshot" : "Data snapshot"} context={`Snapshot reference time: ${formatPo3Time(result.asOf / 1000, settings.timeZone)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{formatPo3Time(result.asOf / 1000, settings.timeZone)}</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-a" label="A range" context={latestSession.accumulation ? `A range ${money(latestSession.accumulation.low)} – ${money(latestSession.accumulation.high)}` : "A range not confirmed yet"} className="label-tap-btn po3-dt-btn" /></dt><dd>{latestSession.accumulation ? `${money(latestSession.accumulation.low)} – ${money(latestSession.accumulation.high)}` : "Not confirmed"}</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-m" label="M sweep" context={latestManipulation ? `${latestSession.manipulation ? "Confirmed" : "PENDING"} M sweep ${money(latestManipulation.sweepPrice)}` : "No M sweep recorded"} className="label-tap-btn po3-dt-btn" /></dt><dd>{latestManipulation ? `${money(latestManipulation.sweepPrice)} · ${clock(latestManipulation.time, settings.timeZone)}${latestSession.manipulation ? "" : " · pending"}` : "Not set"}</dd></div>
                  {latestSession.manipulation && latestSession.pendingManipulation ? <div><dt><LabelInfoTriggerButton labelKey="po3-m" label="Forming sweep" context="A forming candle made a further sweep wick — PENDING, never confirms M on its own" className="label-tap-btn po3-dt-btn" /></dt><dd>{`${money(latestSession.pendingManipulation.sweepPrice)} · ${clock(latestSession.pendingManipulation.time, settings.timeZone)} · pending`}</dd></div> : null}
                  <div><dt><LabelInfoTriggerButton labelKey="po3-r" label="Reclaim" context={latestSession.manipulation?.reclaimTime != null ? `Confirmed reclaim at ${money(latestSession.manipulation.reclaimPrice)}` : "Reclaim not confirmed on a closed candle yet"} className="label-tap-btn po3-dt-btn" /></dt><dd>{latestSession.manipulation?.reclaimTime != null ? `${money(latestSession.manipulation.reclaimPrice)} · ${clock(latestSession.manipulation.reclaimTime, settings.timeZone)}` : latestPendingReclaim ? `${money(latestPendingReclaim.price)} · forming / pending` : latestSession.manipulation ? `Awaiting close · ${money(latestSession.manipulation.reclaimLevel)}` : "Not evaluated"}</dd></div>
                  {latestSession.manipulation && latestSession.manipulation.extremeTime !== latestSession.manipulation.time ? <div><dt><LabelInfoTriggerButton labelKey="po3-m" label="Sweep extreme" context={`Furthest wick of manipulation: ${money(latestSession.manipulation.price)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{`${money(latestSession.manipulation.price)} · ${clock(latestSession.manipulation.extremeTime, settings.timeZone)}`}</dd></div> : null}
                  <div><dt><LabelInfoTriggerButton labelKey="po3-stop" label="Sweep stop" context={`Sweep stop level: ${money(latestSession.manipulation?.stop)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{money(latestSession.manipulation?.stop)}</dd></div>
                  {!latestSession.conflicts.length ? <div><dt><LabelInfoTriggerButton labelKey="po3-bias" label="Bias conflicts" context="No counter-bias conflicts recorded in this session" className="label-tap-btn po3-dt-btn" /></dt><dd>None</dd></div> : null}
                </dl>
                {latestSession.conflicts.length ? (
                  <details className="po3-conflict">
                    <summary>{latestSession.conflicts.length} bias conflict{latestSession.conflicts.length === 1 ? "" : "s"} · inspect</summary>
                    <p role="status">{latestSession.conflicts[latestSession.conflicts.length - 1].reason}</p>
                  </details>
                ) : null}
              </>
            ) : (
              <p className="po3-reason">{historicalOnly
                ? "No complete session open is present in the cached snapshot. Current PO3 remains unavailable."
                : liveHistory
                  ? "No complete session open is present in the validated provider history. Current PO3 is unavailable."
                  : "No complete session open is present in the cached 1H candles. Run a scan to populate the chart."}</p>
            )}
          </div>

          <div className={`po3-trade-card ${levelSession?.trade?.direction ?? "empty"}`}>
            <div className="po3-card-title">
              <span>{historicalOnly
                ? levelSession ? "PREVIOUS CLOSED-CANDLE ENTRY" : "HISTORICAL PO3 STATUS"
                : levelSession ? "LATEST CLOSED-CANDLE ENTRY" : "CURRENT PO3 STATUS"}</span>
              <strong>{levelSession?.key ?? latestSession?.key ?? "—"}</strong>
            </div>
            {levelSession?.trade ? (
              <>
                <div className="po3-trade-direction">
                  <strong className="po3-direction-label">
                    <i className={`po3-direction-icon ${levelSession.trade.direction}`} aria-hidden="true" />
                    {levelSession.trade.direction === "bullish" ? "LONG" : "SHORT"}
                  </strong>
                  <span>{clock(levelSession.trade.time, settings.timeZone)}</span>
                </div>
                <dl className="po3-level-grid">
                  <div><dt><LabelInfoTriggerButton labelKey="po3-entry" label="Entry" context={`Entry price ${money(levelSession.trade.price)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{money(levelSession.trade.price)}</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-stop" label="Stop" context={`Sweep stop ${money(levelSession.trade.stop)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{money(levelSession.trade.stop)}</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-target" label="Range target" context={`Range target ${money(levelSession.trade.target)}`} className="label-tap-btn po3-dt-btn" /></dt><dd>{money(levelSession.trade.target)}</dd></div>
                  <div><dt><LabelInfoTriggerButton labelKey="po3-risk" label="Risk" context={`Entry-to-stop distance $${money(levelSession.trade.risk)} per oz`} className="label-tap-btn po3-dt-btn" /></dt><dd>{money(levelSession.trade.risk)}</dd></div>
                </dl>
                <p className="po3-signal-note">
                  Recorded {formatPo3Time(levelSession.trade.signalTime, settings.timeZone)} · {levelSession.trade.entryType === "entry-window-open" ? "entry-window open" : "next-candle open"}. {historicalOnly
                    ? "Historical closed-candle record; not a current entry, signal, or live order."
                    : liveHistory
                      ? "Confirmed from a fully elapsed closed candle; research signal only, not a live order."
                      : "Historical reference only; not a current entry or live order."}
                </p>
              </>
            ) : (
              <p className="po3-reason">{historicalOnly
                ? "No entry was confirmed in this historical session."
                : liveHistory
                  ? "No entry is confirmed in the current provider-history session."
                  : "No entry is marked in the latest cached session."} {latestSession?.manipulation ? "M/reclaim state is shown above; the sweep stop is not an entry order." : "M and reclaim must be confirmed before a next-open entry can be marked."} {historicalOnly ? "Cached pending values are stale and are not current." : "Live forming conditions remain pending."}</p>
            )}
          </div>
        </aside>
      </div>

      {historicalOnly ? (
      <details className="po3-fold po3-history-fold">
        <summary>Previous session opens &amp; entries (historical record)</summary>
        <div className="po3-history-records" aria-label="Previous session opens and entries">
          <div className="po3-history-records-head">
            <strong>PREVIOUS SESSION OPENS &amp; ENTRIES</strong>
            <span>Cached snapshot · newest first · pending values are stale</span>
          </div>
          {tableSessions.length ? tableSessions.map((session) => {
            const trade = session.trade
            return (
              <article className="po3-history-record" key={session.key}>
                <div className="po3-history-record-head">
                  <strong>{session.key}</strong>
                  <span className={`po3-table-status status-${session.status}`}>{STATUS_LABELS[session.status]}</span>
                </div>
                <dl>
                  <div><dt>Session open</dt><dd>{money(session.openPrice)} · {clock(session.openTime, settings.timeZone)}</dd></div>
                  <div><dt>Confirmed entry</dt><dd className={trade?.direction ?? ""}>{trade ? `${trade.direction === "bullish" ? "LONG" : "SHORT"} ${money(trade.price)} · ${clock(trade.time, settings.timeZone)}` : "No confirmed entry"}</dd></div>
                  <div><dt>Phases A / M / D</dt><dd>A {session.phases.A.status.replace(/-/g, " ")} · M {session.phases.M.status.replace(/-/g, " ")} · D {session.phases.D.status.replace(/-/g, " ")}</dd></div>
                </dl>
              </article>
            )
          }) : <p className="po3-reason">No complete cached sessions are available.</p>}
        </div>
      </details>
      ) : (
      <details className="po3-fold po3-table-fold">
        <summary>Session history table · {tableSessions.length} sessions in visible cache</summary>
      <div className="po3-table-wrap">
        <table className="po3-session-table">
          <thead><tr><th>Session</th><th>Bias</th><th>Accumulation</th><th>Manipulation</th><th>Reclaim</th><th>Entry</th><th>Sweep stop</th><th>State</th></tr></thead>
          <tbody>
            {tableSessions.map((session) => {
              const manipulation = session.manipulation ?? session.pendingManipulation
              return (
                <tr key={session.key}>
                  <td>{session.key}</td>
                  <td className={session.bias}>{session.bias === "waiting" ? "—" : session.bias.toUpperCase()}</td>
                  <td>{session.accumulation ? `${money(session.accumulation.low)} – ${money(session.accumulation.high)}` : "Not confirmed"}</td>
                  <td>{manipulation ? `${money(manipulation.sweepPrice)} · ${clock(manipulation.time, settings.timeZone)}${session.manipulation ? "" : " · pending"}` : session.conflicts.length ? "Bias conflict" : "Not set"}</td>
                  <td>{session.manipulation?.reclaimTime != null ? `${money(session.manipulation.reclaimPrice)} · ${clock(session.manipulation.reclaimTime, settings.timeZone)}` : session.manipulation ? "Awaiting close" : session.pendingManipulation?.pendingReclaim ? "Forming / pending" : "—"}</td>
                  <td className={session.trade?.direction ?? ""}>
                    {session.trade ? `${session.trade.direction === "bullish" ? "LONG" : "SHORT"} ${money(session.trade.price)} · ${clock(session.trade.time, settings.timeZone)}` : "No entry"}
                  </td>
                  <td>{money(session.manipulation?.stop)}</td>
                  <td><span className={`po3-table-status status-${session.status}`}>{STATUS_LABELS[session.status]}</span></td>
                </tr>
              )
            })}
            {!tableSessions.length ? <tr><td colSpan={8} className="po3-table-empty">No complete sessions in the visible cache window.</td></tr> : null}
          </tbody>
        </table>
      </div>
      </details>
      )}

      <div className="pane-foot po3-foot">
        <strong>Rules:</strong> {settings.biasBars}-candle opening drive from {String(settings.sessionOpenHour).padStart(2, "0")}:00 sets bias · {settings.accumulationBars} closed overlapping bars, width {settings.minAccumulationAtr}–{settings.maxAccumulationAtr}×ATR(14), no missing candles · first expected-side wick break records M immediately · reclaim is separate · {String(settings.entryHour).padStart(2, "0")}:00 gates entry only · stop = sweep extreme ± {settings.stopBufferAtr}×ATR.
        <span>{historicalOnly
          ? "Cached historical records only; current PO3 is unavailable. Forming candles cannot confirm any phase, entry, signal, backtest, position, or trade."
          : "Closed-candle signals and next-open entries. Forming sweeps/reclaims are pending. Counter-bias breaks are conflicts, not entries. Labels are limited to the latest two sessions; older labels and collisions are collapsed. Rules-based historical markers, not orders or profitability claims."}</span>
      </div>
      </>
      ) : null}
    </section>
  )
}
