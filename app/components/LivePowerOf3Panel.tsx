"use client"

import PowerOf3Panel from "@/app/components/PowerOf3Panel"
import { useOptionalLiveCandleState } from "@/app/components/LiveCandles"
import { analyzeLivePowerOf3 } from "@/lib/livePo3"
import { formatPo3Time, type PowerOf3Options, type PowerOf3Result } from "@/lib/powerOf3"

interface Props {
  /** Cached closed-candle result, shown only as an explicitly historical fallback. */
  fallbackResult: PowerOf3Result
  options: PowerOf3Options
  selectedInterval: string
  settingsError?: string | null
  /** Initial expanded state forwarded to PowerOf3Panel (collapsed by default). */
  defaultExpanded?: boolean
}

function UnavailablePo3({
  error,
  fallbackResult,
}: {
  error: string
  fallbackResult: PowerOf3Result
}) {
  const cachedThrough = fallbackResult.candles[fallbackResult.candles.length - 1]?.time ?? null
  return (
    <section className="pane po3-panel" id="power-of-3" aria-labelledby="po3-title">
      <div className="pane-head po3-head">
        <span className="pane-tag">PO3</span>
        <h2 className="pane-title" id="po3-title">10 AM Power of 3 · Trade Map</h2>
        <span className="po3-engine-badge">LIVE HISTORY REQUIRED</span>
      </div>
      <div className="po3-analysis-context" role="status" aria-live="polite">
        <span><strong>PO3 UNAVAILABLE · TWELVE DATA SPOT HISTORY</strong></span>
        <span>{error}</span>
      </div>
      <div className="po3-state-card">
        <div className="po3-card-title"><span>CURRENT PO3 STATUS</span><strong>—</strong></div>
        <p className="po3-reason">
          No current PO3 phase, entry, stop, target, signal, backtest, paper position, or trade is shown.
          A cached scan is not promoted to a live result.
        </p>
        {cachedThrough ? (
          <p className="po3-reason">
            Cached display data ends {formatPo3Time(cachedThrough, "UTC")} UTC; it is retained only as an explicit stale reference.
          </p>
        ) : null}
      </div>
    </section>
  )
}

/** Use fresh provider history, or show clearly labeled cached history without promoting it. */
export default function LivePowerOf3Panel({
  fallbackResult,
  options,
  selectedInterval,
  settingsError,
  defaultExpanded = false,
}: Props) {
  const liveState = useOptionalLiveCandleState()
  const analysis = analyzeLivePowerOf3(liveState?.data["1h"], options)
  if (!analysis.result) {
    const error = analysis.error ?? "Live PO3 history unavailable"
    if (!fallbackResult.candles.length && !fallbackResult.sessions.length) {
      return <UnavailablePo3 error={error} fallbackResult={fallbackResult} />
    }
    return (
      <PowerOf3Panel
        result={fallbackResult}
        selectedInterval={selectedInterval}
        settingsError={settingsError}
        historicalOnly
        unavailableReason={error}
        defaultExpanded={defaultExpanded}
      />
    )
  }
  return (
    <PowerOf3Panel
      result={analysis.result}
      selectedInterval={selectedInterval}
      settingsError={settingsError}
      liveHistory={{
        fetchedAt: analysis.fetchedAt,
        truncated: analysis.truncated,
        hasForming: analysis.hasForming,
      }}
      defaultExpanded={defaultExpanded}
    />
  )
}
