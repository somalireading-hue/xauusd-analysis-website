"use client"

import { useEffect, useState } from "react"
import type { LiveCandleInterval } from "@/lib/liveCandleModel"
import {
  formingPo3Preview,
  formingPriceAlerts,
  formingPreviewContext,
  formingStructureRead,
  selectFormingCandle,
} from "@/lib/formingSignals"
import { utcDateTime, type OhlcBar } from "@/lib/indicators"
import type { PowerOf3Options } from "@/lib/powerOf3"
import { useOptionalLiveCandleState } from "./LiveCandles"

function money(value: number | null | undefined, digits = 2): string {
  return value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits)
}

function relation(value: number, reference: number | null | undefined): string {
  if (reference == null || !Number.isFinite(reference)) return "—"
  return value > reference ? "above" : value < reference ? "below" : "at"
}

interface Props {
  interval: LiveCandleInterval
  closedCandles: OhlcBar[]
  po3ClosedCandles: OhlcBar[]
  po3Options?: PowerOf3Options
}

/** A read-only forming-candle preview; official panels below remain unchanged. */
export default function FormingCandlePanel({
  interval,
  closedCandles,
  po3ClosedCandles,
  po3Options,
}: Props) {
  const liveState = useOptionalLiveCandleState()
  const [now, setNow] = useState(() => Date.now())
  const payload = liveState?.data[interval]
  const po3Payload = liveState?.data["1h"]
  const provisional = payload?.provisional

  useEffect(() => {
    const update = () => setNow(Date.now())
    update()
    const timer = window.setInterval(update, 30_000)
    return () => window.clearInterval(timer)
  }, [interval, payload, po3Payload])

  // The provider payload is independently validated. A stale cached closed
  // history must not hide a valid live price or its service-side analysis.
  const cachedSelection = selectFormingCandle(payload, interval, closedCandles, now)
  const candle = payload?.ok ? payload.candle : null
  const priceAlerts = formingPriceAlerts(closedCandles, cachedSelection.candle, now)
  const priceContext = formingPreviewContext(closedCandles, cachedSelection.candle, now)
  const po3Selection = selectFormingCandle(po3Payload, "1h", po3ClosedCandles, now)
  const po3Context = formingPreviewContext(po3ClosedCandles, po3Selection.candle, now)
  const po3 = formingPo3Preview(po3ClosedCandles, po3Selection.candle, po3Options, now)
  const unavailable = !liveState
    ? "Live candle provider is unavailable"
    : !payload
      ? "Loading forming candle"
      : payload?.error ?? "Forming candle unavailable"
  const analysisUnavailable = provisional?.error ??
    (!provisional ? "Loading provisional engine analysis" : "Provisional analysis unavailable")

  const indicators = provisional?.ok ? provisional.indicators : null
  const structure = formingStructureRead(candle?.close, indicators?.ema20, indicators?.ema50)
  const cachedThroughSeconds = closedCandles.reduce(
    (latest, bar) => Number.isFinite(bar.time) && bar.time > 0 ? Math.max(latest, bar.time) : latest,
    0,
  )
  const cachedThrough = cachedThroughSeconds > 0
    ? new Date(cachedThroughSeconds * 1000).toISOString()
    : null
  const intervalSeconds = interval === "1h" ? 3_600 : 14_400
  const cacheGapSeconds = candle && cachedThroughSeconds > 0
    ? Math.floor(Date.parse(candle.time) / 1000) - cachedThroughSeconds
    : null
  const cacheGapBars = cacheGapSeconds == null ? null : Math.round(cacheGapSeconds / intervalSeconds)
  const cacheDisconnected = cacheGapBars != null && cacheGapBars !== 1

  return (
    <section className="forming-panel" aria-labelledby="forming-panel-title">
      <div className="forming-panel-head">
        <div>
          <span className="forming-kicker">FORMING CANDLE · {interval.toUpperCase()}</span>
          <h2 id="forming-panel-title">Provisional live preview</h2>
        </div>
        <span className="forming-status">PROVISIONAL · NOT AN OFFICIAL SIGNAL</span>
      </div>
      <p className="forming-notice">
        Prices and engine output may change until this candle closes. This read-only preview is
        separate from scans, saved signals, strategy setups, backtests, and paper positions. An
        official result requires a closed candle and a still-valid result from the existing
        closed-candle analysis.
      </p>

      {!candle ? (
        <div className="forming-empty" role="status">
          <strong>No current forming candle for provisional analysis</strong>
          <span>{unavailable}</span>
          <span>Cached closed-candle panels remain separate and unchanged.</span>
        </div>
      ) : (
        <>
          <div className="forming-price-row">
            <div>
              <span>XAU/USD SPOT · TWELVE DATA</span>
              <strong>${money(candle.close)}</strong>
            </div>
            <div className="forming-ohlc">
              <span>O {money(candle.open)}</span>
              <span>H {money(candle.high)}</span>
              <span>L {money(candle.low)}</span>
              <span>C {money(candle.close)}</span>
            </div>
            <div className="forming-times">
              <span>BAR OPEN {utcDateTime(candle.time)}</span>
              <span>FETCHED {utcDateTime(payload?.fetchedAt)}</span>
              <span>CHECKED {utcDateTime(candle.checkedAt)}</span>
            </div>
          </div>

          <div className="forming-market-read" data-tone={structure.tone}>
            <div className="forming-read-copy">
              <span>PROVISIONAL MARKET READ · NOT AN ENTRY SIGNAL</span>
              <strong>{structure.title}</strong>
              <p>{structure.detail}</p>
            </div>
            <dl className="forming-read-facts">
              <div><dt>PRICE / EMA20</dt><dd>{relation(candle.close, indicators?.ema20)}</dd></div>
              <div><dt>PRICE / EMA50</dt><dd>{relation(candle.close, indicators?.ema50)}</dd></div>
              <div><dt>CACHE THROUGH</dt><dd>{cachedThrough ? utcDateTime(cachedThrough) : "—"}</dd></div>
            </dl>
          </div>
          {cacheDisconnected ? (
            <p className="forming-cache-warning" role="status">
              Cached closed history ends {cachedThrough ? utcDateTime(cachedThrough) : "unknown"}; the live bar is {cacheGapBars} intervals later.
              Supplemental cached-history previews are disabled, while the independent provider read remains provisional. Official panels are unchanged.
            </p>
          ) : null}

          <div className="forming-indicator-grid" aria-label="Provisional forming-candle indicators">
            {[
              { label: "EMA20", value: money(provisional?.ok ? provisional.indicators?.ema20 : null) },
              { label: "EMA50", value: money(provisional?.ok ? provisional.indicators?.ema50 : null) },
              { label: "RSI(14)", value: money(provisional?.ok ? provisional.indicators?.rsi : null, 1) },
              { label: "ATR(14)", value: money(provisional?.ok ? provisional.indicators?.atr : null) },
            ].map((item) => (
              <div key={item.label} className="forming-indicator">
                <span>{item.label} · P?</span>
                <strong>{item.value}</strong>
              </div>
            ))}
          </div>
          {provisional?.ok && provisional.indicators ? (
            <p className="forming-note">
              Engine indicators use {provisional.closedCandleCount} contiguous closed candles plus
              this forming bar{provisional.historyTruncated ? "; older provider history gaps were excluded" : ""}.
              All values are provisional and may be revised.
            </p>
          ) : (
            <p className="forming-note" role="status">{analysisUnavailable}</p>
          )}

          <div className="forming-preview-grid">
            <div className="forming-preview-card forming-signals-card">
              <h3>PROVISIONAL ENGINE ROWS · NOT OFFICIAL SIGNALS</h3>
              {provisional?.ok && provisional.provisionalSignals.length ? (
                <ul className="forming-signal-list">
                  {provisional.provisionalSignals.map((signal) => (
                    <li key={signal.type}>
                      <div>
                        <strong>P? {signal.type}</strong>
                        <span>{signal.direction ?? "direction unresolved"}</span>
                      </div>
                      <p>{signal.message}</p>
                      <small>
                        {signal.agreement ? "3/3 directional agreement · pending close" : "Presence/conditions only · pending close"}
                        {" · "}{utcDateTime(signal.event_time)}
                      </small>
                    </li>
                  ))}
                </ul>
              ) : provisional?.ok ? (
                <p>No current provisional SCAN/SWEEP/SIGNAL row. This is not an official NO TRADE result.</p>
              ) : (
                <p>{analysisUnavailable}</p>
              )}
              <p className="forming-note">These rows are never inserted into SignalLog or any persistence table.</p>
            </div>

            <div className="forming-preview-card">
              <h3>1H PO3 · PENDING CONDITIONS</h3>
              {!po3Context.available ? (
                <p role="status">{po3Context.reason}</p>
              ) : po3 ? (
                <>
                  {po3.manipulation ? (
                    <p>
                      <strong>P? M · {money(po3.manipulation.sweepPrice, 5)}</strong>
                      {" "}forming sweep; reclaim level {money(po3.manipulation.reclaimLevel, 5)}. Pending its close.
                    </p>
                  ) : null}
                  {po3.reclaim ? (
                    <p>
                      <strong>P? RECLAIM · {money(po3.reclaim.price, 5)}</strong>
                      {" "}at level {money(po3.reclaim.level, 5)}. Pending its close.
                    </p>
                  ) : null}
                  <p className="forming-note">{po3.reason}</p>
                </>
              ) : (
                <p>No pending PO3 M/reclaim condition in the current 1H forming bar. Confirmed PO3 levels remain in the official panel below.</p>
              )}
              {po3Context.historyTruncated ? <p className="forming-note">{po3Context.reason}</p> : null}
              <p className="forming-note">No entry, stop, target, distribution, or official PO3 signal is created here.</p>
            </div>

            <div className="forming-preview-card">
              <h3>PRICE-ONLY CONDITIONS · NOT SIGNALS</h3>
              {!priceContext.available ? (
                <p role="status">{priceContext.reason}</p>
              ) : priceAlerts.length ? (
                <ul>
                  {priceAlerts.map((alert) => (
                    <li key={`${alert.time}-${alert.kind}`}>
                      <strong>{alert.label}</strong> {alert.reason}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No provisional high/low/range break. This is not an official NO TRADE signal.</p>
              )}
              {priceContext.historyTruncated ? <p className="forming-note">{priceContext.reason}</p> : null}
            </div>
          </div>
        </>
      )}

      <div className="forming-official-note">
        Official SCAN/SWEEP/SIGNAL rows and trade plans below remain closed-candle only.
        A provisional condition is never promoted or persisted by this panel; a later
        closed-candle analysis must still confirm it.
      </div>
    </section>
  )
}
