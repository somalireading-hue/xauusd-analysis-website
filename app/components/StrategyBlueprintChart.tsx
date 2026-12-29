"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import type { StrategyH1Bar, StrategyH1Series } from "@/lib/strategyH1"

const HOUR_SECONDS = 3600

type FilterMode = "all" | "entries" | "skipped"

interface ComputedCandle {
  i: number
  ts: string
  t: string
  o: number
  h: number
  l: number
  c: number
  minutes: number
  derived: boolean
  forming: boolean
  sma50: number | null
  sma200: number | null
  atr14: number | null
  marker?: {
    type: "long" | "short" | "skip"
    label: string
    reason: string
    sl?: number
    tp?: number
    entry?: number
  }
}

const W = 760
const H = 600
const PAD_L = 8
const PAD_R = 52
const PAD_T = 26
const PAD_B = 34
const VISIBLE_BARS = 36
const POLL_MS = 20_000

function fmtUtcLabel(iso: string) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(11, 16)
  return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")} ${String(
    d.getUTCHours(),
  ).padStart(2, "0")}:00`
}

function fmtClock(iso: string | null) {
  if (!iso) return "—"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "—"
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")} ${String(
    d.getUTCHours(),
  ).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`
}

/** Signals are evaluated ONLY on fully closed H1 bars — never on the forming one. */
function computeSignals(raw: StrategyH1Bar[]): ComputedCandle[] {
  const enriched: ComputedCandle[] = raw.map((bar, idx) => {
    const sma50 =
      idx >= 50 ? raw.slice(idx - 50, idx).reduce((s, b) => s + b.c, 0) / 50 : null
    const sma200 =
      idx >= 200 ? raw.slice(idx - 200, idx).reduce((s, b) => s + b.c, 0) / 200 : null
    const atr14 =
      idx >= 14 ? raw.slice(idx - 14, idx).reduce((s, b) => s + (b.h - b.l), 0) / 14 : null

    let marker: ComputedCandle["marker"]
    if (idx >= 200 && sma50 != null && sma200 != null && atr14 != null && atr14 > 0) {
      const sma50Prev5 = raw.slice(idx - 55, idx - 5).reduce((s, b) => s + b.c, 0) / 50
      const prev10 = raw.slice(idx - 10, idx)
      const hi10 = Math.max(...prev10.map((b) => b.h))
      const lo10 = Math.min(...prev10.map((b) => b.l))
      const brokeHi = bar.c > hi10
      const brokeLo = bar.c < lo10
      const upSpread = sma50 - sma200 > 0.5 * atr14
      const dnSpread = sma200 - sma50 > 0.5 * atr14
      const rising = sma50 > sma50Prev5
      const falling = sma50 < sma50Prev5

      if (brokeHi && upSpread && rising) {
        marker = {
          type: "long",
          label: "BUY",
          entry: Number((bar.c + 0).toFixed(2)),
          reason: `LONG: SMA50 ${sma50.toFixed(1)} > SMA200 ${sma200.toFixed(1)} by >0.5×ATR14 (${atr14.toFixed(
            1,
          )}), SMA50 rising, close ${bar.c.toFixed(2)} > 10-bar high ${hi10.toFixed(2)}. Enter next H1 open, SL ${
            (bar.c - 1.5 * atr14).toFixed(2)
          }, TP ${(bar.c + 3 * atr14).toFixed(2)}.`,
          sl: Number((bar.c - 1.5 * atr14).toFixed(2)),
          tp: Number((bar.c + 3.0 * atr14).toFixed(2)),
        }
      } else if (brokeLo && dnSpread && falling) {
        marker = {
          type: "short",
          label: "SELL",
          entry: Number(bar.c.toFixed(2)),
          reason: `SHORT: SMA50 ${sma50.toFixed(1)} < SMA200 ${sma200.toFixed(1)} by >0.5×ATR14 (${atr14.toFixed(
            1,
          )}), SMA50 falling, close ${bar.c.toFixed(2)} < 10-bar low ${lo10.toFixed(2)}. Enter next H1 open, SL ${
            (bar.c + 1.5 * atr14).toFixed(2)
          }, TP ${(bar.c - 3 * atr14).toFixed(2)}.`,
          sl: Number((bar.c + 1.5 * atr14).toFixed(2)),
          tp: Number((bar.c - 3.0 * atr14).toFixed(2)),
        }
      } else if (brokeHi || brokeLo) {
        marker = {
          type: "skip",
          label: "SKIP",
          reason: `10-bar breakout (${brokeHi ? `> ${hi10.toFixed(2)}` : `< ${lo10.toFixed(2)}`}) filtered out: ${
            !upSpread && !dnSpread
              ? `SMA50/SMA200 spread ${Math.abs(sma50 - sma200).toFixed(1)} < 0.5×ATR14 ${(0.5 * atr14).toFixed(
                  1,
                )} (chop).`
              : brokeHi
                ? "SMA50 not rising (or below SMA200)."
                : "SMA50 not falling (or above SMA200)."
          }`,
        }
      }
    }

    return {
      i: 0,
      ts: bar.ts,
      t: fmtUtcLabel(bar.ts),
      o: bar.o,
      h: bar.h,
      l: bar.l,
      c: bar.c,
      minutes: bar.minutes,
      derived: bar.derived,
      forming: false,
      sma50,
      sma200,
      atr14,
      marker,
    }
  })

  return enriched.slice(-VISIBLE_BARS).map((c, idx) => ({ ...c, i: idx }))
}

export default function StrategyBlueprintChart({ series }: { series: StrategyH1Series }) {
  const [data, setData] = useState<StrategyH1Series>(series)
  const [filter, setFilter] = useState<FilterMode>("all")
  const [selectedIdx, setSelectedIdx] = useState<number | null>(null)
  const [nowMs, setNowMs] = useState<number>(() => series.builtAtMs || Date.now())
  const [refreshing, setRefreshing] = useState(false)
  const [lastFetchMs, setLastFetchMs] = useState<number>(() => series.builtAtMs || Date.now())
  const inFlight = useRef(false)

  const refresh = useCallback(async () => {
    if (inFlight.current) return
    inFlight.current = true
    setRefreshing(true)
    try {
      const res = await fetch("/api/strategy-blueprint/series", { cache: "no-store" })
      if (res.ok) {
        const next = (await res.json()) as StrategyH1Series
        if (Array.isArray(next.closed)) {
          setData(next)
          setLastFetchMs(Date.now())
        }
      }
    } catch {
      // Keep the last good series on screen; the footer reports staleness.
    } finally {
      inFlight.current = false
      setRefreshing(false)
    }
  }, [])

  // Real clock, not a decorative countdown.
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  // Poll the live series; browsers throttle hidden tabs, so resume on focus.
  useEffect(() => {
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      void refresh()
    }, POLL_MS)
    const onFocus = () => void refresh()
    window.addEventListener("focus", onFocus)
    document.addEventListener("visibilitychange", onFocus)
    return () => {
      clearInterval(id)
      window.removeEventListener("focus", onFocus)
      document.removeEventListener("visibilitychange", onFocus)
    }
  }, [refresh])

  const secondsToHourClose = HOUR_SECONDS - (Math.floor(nowMs / 1000) % HOUR_SECONDS)
  const hourKey = Math.floor(nowMs / (HOUR_SECONDS * 1000))

  // Fetch the instant a new H1 bar closes so the chart never lags an hour.
  useEffect(() => {
    void refresh()
  }, [hourKey, refresh])

  const closedCandles = useMemo(() => computeSignals(data.closed), [data.closed])

  const candles = useMemo<ComputedCandle[]>(() => {
    if (!data.forming) return closedCandles
    const f = data.forming
    const nextIdx = closedCandles.length ? closedCandles[closedCandles.length - 1].i + 1 : 0
    return [
      ...closedCandles,
      {
        i: nextIdx,
        ts: f.ts,
        t: fmtUtcLabel(f.ts),
        o: f.o,
        h: f.h,
        l: f.l,
        c: f.c,
        minutes: f.minutes,
        derived: f.derived,
        forming: true,
        sma50: null,
        sma200: null,
        atr14: null,
        marker: undefined,
      },
    ]
  }, [closedCandles, data.forming])

  const lastClosed = closedCandles.length ? closedCandles[closedCandles.length - 1] : null
  const lastEntryBar = useMemo(
    () => [...closedCandles].reverse().find((c) => c.marker) ?? null,
    [closedCandles],
  )
  /** Only an entry on the freshest closed bar is still actionable. */
  const signalBar =
    lastClosed &&
    lastClosed.marker &&
    (lastClosed.marker.type === "long" || lastClosed.marker.type === "short")
      ? lastClosed
      : null

  const selected =
    selectedIdx != null && candles[selectedIdx] ? candles[selectedIdx] : lastEntryBar ?? lastClosed

  if (!candles.length) {
    return (
      <section className="mb-8 rounded-2xl border border-[#ff2a6d]/40 bg-[#0f1420] p-5 text-sm">
        <p className="font-mono text-xs font-bold uppercase text-[#ff2a6d]">Live Feed Unavailable</p>
        <p className="mt-1 text-[#cbd5e1]">
          No closed cTrader XAU/USD H1 bars came back from Supabase
          {data.health.sourceError ? ` (${data.health.sourceError})` : ""}. No sample or fabricated candles are shown —
          the chart resumes as soon as the M1 feed writes again.
        </p>
      </section>
    )
  }

  const latest = candles[candles.length - 1]
  const prices = candles.flatMap((d) => [d.h, d.l, d.sma50 ?? d.h, d.sma200 ?? d.h])
  const minP = Math.min(...prices) - 3
  const maxP = Math.max(...prices) + 3
  const rangeP = Math.max(1, maxP - minP)

  const plotW = W - PAD_L - PAD_R
  const plotH = H - PAD_T - PAD_B
  const stepX = plotW / candles.length
  const candleW = Math.max(4, stepX * 0.56)
  const cx = (i: number) => PAD_L + i * stepX + stepX / 2
  const cy = (p: number) => PAD_T + plotH - ((p - minP) / rangeP) * plotH

  const gridLevels = Array.from({ length: 5 }, (_, k) => minP + (rangeP * k) / 4)

  const linePath = (fn: (d: ComputedCandle) => number | null) => {
    let started = false
    return candles
      .map((d) => {
        const val = fn(d)
        if (val == null) return ""
        const cmd = started ? "L" : "M"
        started = true
        return `${cmd} ${cx(d.i).toFixed(1)} ${cy(val).toFixed(1)}`
      })
      .join(" ")
  }

  const markers = candles.filter((d) => {
    if (!d.marker) return false
    if (filter === "entries") return d.marker.type === "long" || d.marker.type === "short"
    if (filter === "skipped") return d.marker.type === "skip"
    return true
  })

  const activeBox =
    selected?.marker && selected.marker.sl != null && selected.marker.tp != null
      ? {
          x: cx(selected.i),
          w: Math.min(stepX * 6, W - PAD_R - cx(selected.i)),
          entry: selected.c,
          sl: selected.marker.sl,
          tp: selected.marker.tp,
        }
      : null

  const mins = String(Math.floor(secondsToHourClose / 60)).padStart(2, "0")
  const secs = String(secondsToHourClose % 60).padStart(2, "0")

  // Actionable only while the bar right after the signal is actually running:
  // a Friday-close signal is not "available now" on Monday morning.
  const nextBarIsRunning = Boolean(
    signalBar &&
      data.forming &&
      Math.round((Date.parse(data.forming.ts) - Date.parse(signalBar.ts)) / 1000) === HOUR_SECONDS,
  )
  const signalFresh = Boolean(signalBar && nextBarIsRunning)
  const tickAgeSec = data.health.lastTickAt
    ? Math.max(0, Math.round((nowMs - Date.parse(data.health.lastTickAt)) / 1000))
    : null
  const dataGaps = data.health.gaps.filter((g) => g.kind === "data")
  const feedStale = tickAgeSec != null && tickAgeSec > 180

  return (
    <section className="-mx-4 mb-8 rounded-none border-y border-[#1e293b] bg-gradient-to-b from-[#0f1623] to-[#0b0e14] py-4 shadow-2xl sm:mx-0 sm:rounded-2xl sm:border sm:p-5">
      <div className="mb-3 flex flex-col gap-3 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-0">
        <div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-[#2dd4bf]">
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                feedStale ? "bg-[#f5c542]" : "animate-pulse bg-[#2dd4bf]"
              } shadow-[0_0_8px_currentColor]`}
            />
            LIVE · cTrader XAUUSD H1 · {fmtClock(latest.ts)} UTC · ${latest.c.toFixed(2)}
            {latest.forming ? " (forming)" : ""}
          </div>
          <h2 className="mt-0.5 text-base font-bold text-white sm:text-lg">
            Brk10_Slope_Spread_2R — Live Signal Map
          </h2>
        </div>

        <div className="flex gap-1.5 font-mono text-[11px]">
          {(
            [
              { id: "all", label: "All Signals" },
              { id: "entries", label: "Entries Only" },
              { id: "skipped", label: "Skipped Only" },
            ] as const
          ).map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => setFilter(b.id)}
              className={`rounded-lg border px-2.5 py-1.5 font-semibold transition ${
                filter === b.id
                  ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff]"
                  : "border-[#263449] bg-[#121826] text-[#8fa0b8] hover:text-white"
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live signal banner — evaluated on the last CLOSED bar only */}
      <div
        className={`mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 font-mono text-xs transition ${
          signalFresh
            ? signalBar?.marker?.type === "long"
              ? "border-[#2dd4bf]/60 bg-[#2dd4bf]/10 text-[#2dd4bf]"
              : "border-[#ff2a6d]/60 bg-[#ff2a6d]/10 text-[#ff2a6d]"
            : "border-[#263449] bg-[#121826] text-[#94a3b8]"
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              signalFresh
                ? signalBar?.marker?.type === "long"
                  ? "animate-pulse bg-[#2dd4bf]"
                  : "animate-pulse bg-[#ff2a6d]"
                : "bg-[#64748b]"
            }`}
          />
          <span className="font-bold tracking-wide">
            {signalFresh && signalBar
              ? `SIGNAL NOW AVAILABLE · ${signalBar.marker?.label} @ $${signalBar.c.toFixed(2)} · enter at next H1 open`
              : lastEntryBar
                ? `LAST SIGNAL · ${lastEntryBar.marker?.label} @ $${lastEntryBar.c.toFixed(2)} (${lastEntryBar.t} UTC)`
                : "NO ACTIVE ENTRY · WAIT FOR NEXT BAR"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="text-[10px] uppercase tracking-wider text-[#64748b]">next H1 close</span>
          <span className="rounded-md border border-current/30 bg-[#0b0e14]/70 px-2 py-0.5 text-[11px] font-bold tabular-nums">
            {mins}:{secs}
          </span>
        </div>
      </div>

      {/* Data-health strip — honest about what the candles are */}
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 font-mono text-[10px] text-[#64748b]">
        <span className="text-[#2dd4bf]">
          {data.health.closedBars} closed H1 · {data.health.storedBars} stored · {data.health.derivedBars} rolled up
          from M1
        </span>
        <span>forming {data.health.formingMinutes}/60 min</span>
        <span className={feedStale ? "text-[#f5c542]" : ""}>
          last tick {tickAgeSec == null ? "—" : tickAgeSec < 120 ? `${tickAgeSec}s ago` : `${Math.round(tickAgeSec / 60)}m ago`}
        </span>
        <span className={refreshing ? "text-[#00f0ff]" : ""}>
          {refreshing ? "refreshing…" : `synced ${Math.max(0, Math.round((nowMs - lastFetchMs) / 1000))}s ago`}
        </span>
        {dataGaps.length > 0 && (
          <span className="text-[#ff2a6d]">
            {dataGaps.length} real data gap{dataGaps.length > 1 ? "s" : ""} (latest{" "}
            {fmtClock(dataGaps[dataGaps.length - 1].from)} → {fmtClock(dataGaps[dataGaps.length - 1].to)})
          </span>
        )}
        {data.health.sourceError && <span className="text-[#ff2a6d]">{data.health.sourceError}</span>}
      </div>

      <div className="overflow-x-auto border-y border-[#1e293b] bg-[#080b10] sm:rounded-xl sm:border">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full min-w-[340px] select-none"
          role="img"
          aria-label="Live cTrader XAUUSD H1 candlestick chart"
        >
          <defs>
            <linearGradient id="tpGradLive" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0.06" />
            </linearGradient>
            <linearGradient id="slGradLive" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff2a6d" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#ff2a6d" stopOpacity="0.28" />
            </linearGradient>
          </defs>

          {gridLevels.map((lvl, idx) => (
            <g key={idx}>
              <line x1={PAD_L} y1={cy(lvl)} x2={W - PAD_R} y2={cy(lvl)} stroke="#162030" strokeWidth="1" />
              <text x={W - PAD_R + 5} y={cy(lvl) + 3} fill="#64748b" fontSize="9.5" fontFamily="monospace">
                {lvl.toFixed(0)}
              </text>
            </g>
          ))}

          {activeBox && activeBox.w > 0 && (
            <g>
              <rect
                x={activeBox.x}
                y={Math.min(cy(activeBox.entry), cy(activeBox.tp))}
                width={activeBox.w}
                height={Math.abs(cy(activeBox.tp) - cy(activeBox.entry))}
                fill="url(#tpGradLive)"
                stroke="#2dd4bf"
                strokeOpacity="0.55"
                strokeWidth="1"
              />
              <rect
                x={activeBox.x}
                y={Math.min(cy(activeBox.entry), cy(activeBox.sl))}
                width={activeBox.w}
                height={Math.abs(cy(activeBox.sl) - cy(activeBox.entry))}
                fill="url(#slGradLive)"
                stroke="#ff2a6d"
                strokeOpacity="0.55"
                strokeWidth="1"
              />
            </g>
          )}

          <path d={linePath((d) => d.sma200)} fill="none" stroke="#f5c542" strokeWidth="1.5" strokeDasharray="6 4" opacity="0.9" />
          <path d={linePath((d) => d.sma50)} fill="none" stroke="#00f0ff" strokeWidth="2" />

          {candles.map((d) => {
            const bull = d.c >= d.o
            const col = d.forming ? "#8fa0b8" : bull ? "#2dd4bf" : "#ff2a6d"
            const top = cy(Math.max(d.o, d.c))
            const bot = cy(Math.min(d.o, d.c))
            const bodyH = Math.max(2, bot - top)
            const x = cx(d.i)
            return (
              <g key={d.ts} opacity={d.forming ? 0.85 : 1}>
                <line
                  x1={x}
                  y1={cy(d.h)}
                  x2={x}
                  y2={cy(d.l)}
                  stroke={col}
                  strokeWidth="1.3"
                  strokeDasharray={d.forming ? "3 2" : undefined}
                />
                <rect
                  x={x - candleW / 2}
                  y={top}
                  width={candleW}
                  height={bodyH}
                  fill={d.forming ? "transparent" : bull ? col : "#080b10"}
                  stroke={col}
                  strokeWidth="1.2"
                  strokeDasharray={d.forming ? "3 2" : undefined}
                  rx="1"
                />
                {d.forming && (
                  <text x={x} y={PAD_T - 8} textAnchor="middle" fill="#8fa0b8" fontSize="8" fontFamily="monospace">
                    LIVE
                  </text>
                )}
              </g>
            )
          })}

          {candles
            .filter((_, i) => i % 6 === 0)
            .map((d) => (
              <text
                key={d.ts}
                x={cx(d.i)}
                y={H - 8}
                textAnchor="middle"
                fill="#475569"
                fontSize="8.5"
                fontFamily="monospace"
              >
                {d.t}
              </text>
            ))}

          {markers.map((d) => {
            const m = d.marker!
            const x = cx(d.i)
            const isSel = selected?.i === d.i
            const isTop = m.type === "short" || m.type === "skip"
            const y = isTop ? cy(d.h) - 16 : cy(d.l) + 16
            const color = m.type === "long" ? "#2dd4bf" : m.type === "short" ? "#ff2a6d" : "#94a3b8"
            const pillW = m.type === "skip" ? 32 : 28

            return (
              <g key={d.ts} onClick={() => setSelectedIdx(d.i)} className="cursor-pointer">
                <rect
                  x={x - pillW / 2}
                  y={y - 8}
                  width={pillW}
                  height={14}
                  rx="3"
                  fill={isSel ? color : "#0f1420"}
                  stroke={color}
                  strokeWidth={isSel ? 1.8 : 1.2}
                />
                <text
                  x={x}
                  y={y + 2}
                  textAnchor="middle"
                  fill={isSel ? "#080b10" : color}
                  fontSize="8"
                  fontWeight="bold"
                  fontFamily="monospace"
                >
                  {m.label}
                </text>
              </g>
            )
          })}
        </svg>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 px-1 font-mono text-[11px] text-[#94a3b8]">
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-[#00f0ff]" />
          SMA50
        </span>
        <span className="flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded border-t-2 border-dashed border-[#f5c542]" />
          SMA200
        </span>
        <span className="text-[#2dd4bf]">■ BUY</span>
        <span className="text-[#ff2a6d]">■ SELL</span>
        <span className="text-[#94a3b8]">■ SKIP</span>
        <span className="text-[#64748b]">┆ forming bar (no signal until it closes)</span>
      </div>

      {selected?.marker && (
        <div className="mt-3 rounded-xl border border-[#263449] bg-[#121826]/90 p-3.5 text-xs">
          <div className="flex items-center justify-between gap-2 font-mono">
            <span
              className={
                selected.marker.type === "long"
                  ? "font-bold text-[#2dd4bf]"
                  : selected.marker.type === "short"
                    ? "font-bold text-[#ff2a6d]"
                    : "font-bold text-[#94a3b8]"
              }
            >
              {selected.marker.label} · {selected.t} UTC · Close ${selected.c.toFixed(2)}
              {selected.derived ? " · M1 rollup" : ""}
            </span>
            <span className="text-[10px] text-[#64748b]">{selected.minutes}/60 min</span>
          </div>
          <p className="mt-1.5 leading-relaxed text-[#e2e8f0]">{selected.marker.reason}</p>
        </div>
      )}

      {selected && !selected.marker && (
        <div className="mt-3 rounded-xl border border-[#263449] bg-[#121826]/90 p-3.5 text-xs font-mono text-[#94a3b8]">
          {selected.t} UTC · O {selected.o.toFixed(2)} H {selected.h.toFixed(2)} L {selected.l.toFixed(2)} C{" "}
          {selected.c.toFixed(2)} · {selected.minutes}/60 min
          {selected.forming ? " · forming (not tradeable until the hour closes)" : ""}
        </div>
      )}
    </section>
  )
}
