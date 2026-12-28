"use client"

import { useState } from "react"

type FilterMode = "all" | "entries" | "skipped"

interface Candle {
  i: number
  t: string
  o: number
  h: number
  l: number
  c: number
  sma50: number
  sma200: number
  marker?: {
    type: "long" | "short" | "skip"
    label: string
    reason: string
    sl?: number
    tp?: number
  }
}

const CANDLES: Candle[] = [
  { i: 0, t: "01:00", o: 2641, h: 2645, l: 2639, c: 2643, sma50: 2641.2, sma200: 2641.8 },
  { i: 1, t: "02:00", o: 2643, h: 2647, l: 2641, c: 2646, sma50: 2641.6, sma200: 2641.8 },
  { i: 2, t: "03:00", o: 2646, h: 2648, l: 2641, c: 2642, sma50: 2641.7, sma200: 2641.7 },
  {
    i: 3, t: "04:00", o: 2642, h: 2653, l: 2641, c: 2651, sma50: 2642.1, sma200: 2641.6,
    marker: {
      type: "skip",
      label: "SKIP",
      reason: "Broke 10-bar high, but SMA50 & SMA200 are flat (< 0.5×ATR14 apart). Chop filter blocked entry.",
    },
  },
  { i: 4, t: "05:00", o: 2651, h: 2652, l: 2642, c: 2644, sma50: 2642.3, sma200: 2641.6 },
  { i: 5, t: "06:00", o: 2644, h: 2645, l: 2638, c: 2640, sma50: 2642.1, sma200: 2641.5 },
  {
    i: 6, t: "07:00", o: 2640, h: 2641, l: 2632, c: 2634, sma50: 2641.4, sma200: 2641.4,
    marker: {
      type: "skip",
      label: "SKIP",
      reason: "Broke 10-bar low, but zero trend separation. Avoids getting whipped out in range.",
    },
  },
  { i: 7, t: "08:00", o: 2634, h: 2643, l: 2633, c: 2642, sma50: 2642.0, sma200: 2641.4 },
  { i: 8, t: "09:00", o: 2642, h: 2651, l: 2641, c: 2650, sma50: 2644.8, sma200: 2641.6 },
  { i: 9, t: "10:00", o: 2650, h: 2657, l: 2648, c: 2656, sma50: 2648.6, sma200: 2642.1 },
  {
    i: 10, t: "11:00", o: 2656, h: 2665, l: 2655, c: 2663, sma50: 2653.4, sma200: 2643.0,
    marker: {
      type: "long",
      label: "BUY",
      reason: "ALL 3 RULES PASS: SMA50 > SMA200 (+0.5×ATR14), rising slope, close > 10-bar high. Enter next open.",
      sl: 2652,
      tp: 2685,
    },
  },
  { i: 11, t: "12:00", o: 2663, h: 2671, l: 2661, c: 2669, sma50: 2657.6, sma200: 2644.2 },
  { i: 12, t: "13:00", o: 2669, h: 2678, l: 2667, c: 2676, sma50: 2662.0, sma200: 2645.7 },
  { i: 13, t: "14:00", o: 2676, h: 2685, l: 2674, c: 2683, sma50: 2666.2, sma200: 2647.5 },
  { i: 14, t: "15:00", o: 2683, h: 2684, l: 2675, c: 2678, sma50: 2669.0, sma200: 2649.4 },
  {
    i: 15, t: "16:00", o: 2678, h: 2689, l: 2677, c: 2687, sma50: 2672.5, sma200: 2651.5,
    marker: {
      type: "long",
      label: "BUY",
      reason: "Trend continuation LONG: strong spread & rising SMA50. Target 2.0R above next open.",
      sl: 2676,
      tp: 2709,
    },
  },
  { i: 16, t: "17:00", o: 2687, h: 2697, l: 2686, c: 2695, sma50: 2676.0, sma200: 2653.8 },
  { i: 17, t: "18:00", o: 2695, h: 2696, l: 2687, c: 2689, sma50: 2677.2, sma200: 2656.0 },
  { i: 18, t: "19:00", o: 2689, h: 2690, l: 2677, c: 2679, sma50: 2675.0, sma200: 2658.2 },
  {
    i: 19, t: "20:00", o: 2679, h: 2680, l: 2667, c: 2669, sma50: 2671.5, sma200: 2660.2,
    marker: {
      type: "skip",
      label: "SKIP",
      reason: "Price broke low, but SMA50 is still above SMA200 — counter-trend shorts are blocked.",
    },
  },
  { i: 20, t: "21:00", o: 2669, h: 2670, l: 2658, c: 2660, sma50: 2665.2, sma200: 2661.5 },
  { i: 21, t: "22:00", o: 2660, h: 2662, l: 2652, c: 2654, sma50: 2659.0, sma200: 2661.8 },
  { i: 22, t: "23:00", o: 2654, h: 2656, l: 2644, c: 2646, sma50: 2652.0, sma200: 2661.0 },
  {
    i: 23, t: "00:00", o: 2646, h: 2648, l: 2635, c: 2637, sma50: 2645.2, sma200: 2659.6,
    marker: {
      type: "short",
      label: "SELL",
      reason: "ALL 3 RULES PASS: SMA50 < SMA200 (-0.5×ATR14), falling slope, close < 10-bar low. Enter next open.",
      sl: 2649,
      tp: 2613,
    },
  },
  { i: 24, t: "01:00", o: 2637, h: 2638, l: 2627, c: 2629, sma50: 2640.0, sma200: 2657.6 },
  { i: 25, t: "02:00", o: 2629, h: 2631, l: 2620, c: 2623, sma50: 2635.2, sma200: 2655.2 },
]

const W = 760
const H = 310
const PAD_L = 16
const PAD_R = 46
const PAD_T = 22
const PAD_B = 28
const MIN_P = 2610
const MAX_P = 2712

const plotW = W - PAD_L - PAD_R
const plotH = H - PAD_T - PAD_B
const stepX = plotW / CANDLES.length
const candleW = Math.max(8, stepX * 0.56)

function cx(i: number) {
  return PAD_L + i * stepX + stepX / 2
}

function cy(p: number) {
  return PAD_T + plotH - ((p - MIN_P) / (MAX_P - MIN_P)) * plotH
}

function linePath(fn: (d: Candle) => number) {
  return CANDLES.map((d, idx) => `${idx === 0 ? "M" : "L"} ${cx(d.i).toFixed(1)} ${cy(fn(d)).toFixed(1)}`).join(" ")
}

export default function StrategyBlueprintChart() {
  const [filter, setFilter] = useState<FilterMode>("all")
  const [selected, setSelected] = useState<Candle>(CANDLES[10])
  const [secondsLeft, setSecondsLeft] = useState(300) // 5:00 signal timeout window

  useEffect(() => {
    if (secondsLeft <= 0) return
    const id = setInterval(() => {
      setSecondsLeft((s) => (s > 0 ? s - 1 : 0))
    }, 1000)
    return () => clearInterval(id)
  }, [secondsLeft])

  const mins = String(Math.floor(secondsLeft / 60)).padStart(2, "0")
  const secs = String(secondsLeft % 60).padStart(2, "0")
  const isEntrySignal =
    selected?.marker?.type === "long" || selected?.marker?.type === "short"
  const isSignalLive = isEntrySignal && secondsLeft > 0

  const markers = CANDLES.filter((d) => {
    if (!d.marker) return false
    if (filter === "entries") return d.marker.type === "long" || d.marker.type === "short"
    if (filter === "skipped") return d.marker.type === "skip"
    return true
  })

  const activeBox =
    selected?.marker && selected.marker.sl != null && selected.marker.tp != null
      ? {
          x: cx(selected.i),
          w: stepX * 4.5,
          entry: selected.c,
          sl: selected.marker.sl,
          tp: selected.marker.tp,
          isLong: selected.marker.type === "long",
        }
      : null

  return (
    <section className="mb-8 rounded-2xl border border-[#1e293b] bg-gradient-to-b from-[#0f1623] to-[#0b0e14] p-4 shadow-2xl sm:p-5">
      {/* Header */}
      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-[#00f0ff]">
            <span className="h-1.5 w-1.5 rounded-full bg-[#00f0ff] shadow-[0_0_8px_#00f0ff]" />
            XAU/USD · H1 · Brk10_Slope_Spread_2R
          </div>
          <h2 className="mt-0.5 text-base font-bold text-white sm:text-lg">
            Entry vs. Skip Signal Map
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
                  ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff] shadow-[0_0_12px_rgba(0,240,255,0.2)]"
                  : "border-[#263449] bg-[#121826] text-[#8fa0b8] hover:text-white"
              }`}
            >
              {b.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Signal Availability Banner + Countdown Timeout */}
      <div
        className={`mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 font-mono text-xs transition ${
          isSignalLive
            ? selected.marker?.type === "long"
              ? "border-[#2dd4bf]/60 bg-[#2dd4bf]/10 text-[#2dd4bf]"
              : "border-[#ff2a6d]/60 bg-[#ff2a6d]/10 text-[#ff2a6d]"
            : "border-[#263449] bg-[#121826] text-[#94a3b8]"
        }`}
      >
        <div className="flex items-center gap-2">
          <span
            className={`h-2 w-2 rounded-full ${
              isSignalLive
                ? selected.marker?.type === "long"
                  ? "animate-pulse bg-[#2dd4bf] shadow-[0_0_8px_#2dd4bf]"
                  : "animate-pulse bg-[#ff2a6d] shadow-[0_0_8px_#ff2a6d]"
                : "bg-[#64748b]"
            }`}
          />
          <span className="font-bold tracking-wide">
            {isSignalLive
              ? `SIGNAL NOW AVAILABLE · ${selected.marker?.label} @ $${selected.c}`
              : secondsLeft === 0
                ? "SIGNAL EXPIRED · WAIT FOR NEXT BAR"
                : "NO ACTIVE SIGNAL · FILTERED (SKIP)"}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <span className="rounded-md border border-current/30 bg-[#0b0e14]/70 px-2 py-0.5 text-[11px] font-bold">
            {mins}:{secs}
          </span>
          {secondsLeft === 0 && (
            <button
              type="button"
              onClick={() => setSecondsLeft(300)}
              className="rounded-md border border-[#00f0ff]/50 bg-[#00f0ff]/10 px-2 py-0.5 text-[10px] font-semibold text-[#00f0ff] hover:bg-[#00f0ff]/20"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Candlestick SVG Canvas */}
      <div className="overflow-x-auto rounded-xl border border-[#1e293b] bg-[#080b10]">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full min-w-[340px] select-none"
          role="img"
          aria-label="H1 XAU/USD candlestick chart showing Brk10_Slope_Spread_2R valid entries and skipped breakouts"
        >
          <defs>
            <linearGradient id="tpGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#2dd4bf" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#2dd4bf" stopOpacity="0.06" />
            </linearGradient>
            <linearGradient id="slGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#ff2a6d" stopOpacity="0.06" />
              <stop offset="100%" stopColor="#ff2a6d" stopOpacity="0.28" />
            </linearGradient>
            <filter id="glowCyan" x="-20%" y="-20%" width="140%" height="140%">
              <feGaussianBlur stdDeviation="2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Price grid + right axis */}
          {[2620, 2640, 2660, 2680, 2700].map((lvl) => (
            <g key={lvl}>
              <line
                x1={PAD_L}
                y1={cy(lvl)}
                x2={W - PAD_R}
                y2={cy(lvl)}
                stroke="#162030"
                strokeWidth="1"
              />
              <text
                x={W - PAD_R + 6}
                y={cy(lvl) + 3}
                fill="#64748b"
                fontSize="10"
                fontFamily="monospace"
              >
                {lvl}
              </text>
            </g>
          ))}

          {/* Active SL/TP Risk-Reward Box */}
          {activeBox && (
            <g>
              <rect
                x={activeBox.x}
                y={Math.min(cy(activeBox.entry), cy(activeBox.tp))}
                width={activeBox.w}
                height={Math.abs(cy(activeBox.tp) - cy(activeBox.entry))}
                fill="url(#tpGrad)"
                stroke="#2dd4bf"
                strokeOpacity="0.55"
                strokeWidth="1"
                rx="2"
              />
              <rect
                x={activeBox.x}
                y={Math.min(cy(activeBox.entry), cy(activeBox.sl))}
                width={activeBox.w}
                height={Math.abs(cy(activeBox.sl) - cy(activeBox.entry))}
                fill="url(#slGrad)"
                stroke="#ff2a6d"
                strokeOpacity="0.55"
                strokeWidth="1"
                rx="2"
              />
              <text
                x={activeBox.x + activeBox.w - 4}
                y={cy(activeBox.tp) + (activeBox.isLong ? 11 : -4)}
                textAnchor="end"
                fill="#2dd4bf"
                fontSize="9"
                fontWeight="bold"
                fontFamily="monospace"
              >
                TP 2R ({activeBox.tp})
              </text>
              <text
                x={activeBox.x + activeBox.w - 4}
                y={cy(activeBox.sl) + (activeBox.isLong ? -4 : 11)}
                textAnchor="end"
                fill="#ff2a6d"
                fontSize="9"
                fontWeight="bold"
                fontFamily="monospace"
              >
                SL 1R ({activeBox.sl})
              </text>
            </g>
          )}

          {/* SMA200 (Gold dashed) */}
          <path
            d={linePath((d) => d.sma200)}
            fill="none"
            stroke="#f5c542"
            strokeWidth="1.6"
            strokeDasharray="6 4"
            opacity="0.9"
          />
          {/* SMA50 (Cyan glow) */}
          <path
            d={linePath((d) => d.sma50)}
            fill="none"
            stroke="#00f0ff"
            strokeWidth="2"
            filter="url(#glowCyan)"
          />

          {/* Candlesticks */}
          {CANDLES.map((d) => {
            const bull = d.c >= d.o
            const col = bull ? "#2dd4bf" : "#ff2a6d"
            const top = cy(Math.max(d.o, d.c))
            const bot = cy(Math.min(d.o, d.c))
            const bodyH = Math.max(2, bot - top)
            const x = cx(d.i)
            const isSel = selected.i === d.i
            return (
              <g key={d.i} opacity={isSel ? 1 : 0.92}>
                <line x1={x} y1={cy(d.h)} x2={x} y2={cy(d.l)} stroke={col} strokeWidth="1.4" />
                <rect
                  x={x - candleW / 2}
                  y={top}
                  width={candleW}
                  height={bodyH}
                  fill={bull ? col : "#080b10"}
                  stroke={col}
                  strokeWidth="1.3"
                  rx="1.5"
                />
              </g>
            )
          })}

          {/* Time axis labels */}
          {CANDLES.filter((_, i) => i % 5 === 0).map((d) => (
            <text
              key={d.i}
              x={cx(d.i)}
              y={H - 8}
              textAnchor="middle"
              fill="#475569"
              fontSize="9"
              fontFamily="monospace"
            >
              {d.t}
            </text>
          ))}

          {/* Interactive Signal Pills */}
          {markers.map((d) => {
            const m = d.marker!
            const x = cx(d.i)
            const isSel = selected.i === d.i
            const isTop = m.type === "short" || m.type === "skip"
            const y = isTop ? cy(d.h) - 18 : cy(d.l) + 18
            const color = m.type === "long" ? "#2dd4bf" : m.type === "short" ? "#ff2a6d" : "#94a3b8"
            const pillW = m.type === "skip" ? 38 : 34

            return (
              <g key={d.i} onClick={() => setSelected(d)} className="cursor-pointer">
                <line
                  x1={x}
                  y1={isTop ? cy(d.h) - 2 : cy(d.l) + 2}
                  x2={x}
                  y2={isTop ? y + 7 : y - 7}
                  stroke={color}
                  strokeWidth="1"
                  strokeDasharray="2 2"
                />
                <rect
                  x={x - pillW / 2}
                  y={y - 9}
                  width={pillW}
                  height={16}
                  rx="4"
                  fill={isSel ? color : "#0f1420"}
                  stroke={color}
                  strokeWidth={isSel ? 2 : 1.3}
                />
                <text
                  x={x}
                  y={y + 2.5}
                  textAnchor="middle"
                  fill={isSel ? "#080b10" : color}
                  fontSize="9"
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

      {/* Clean Legend */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] text-[#94a3b8]">
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded bg-[#00f0ff]" />SMA50</span>
        <span className="flex items-center gap-1.5"><span className="h-0.5 w-4 rounded border-t-2 border-dashed border-[#f5c542]" />SMA200</span>
        <span className="text-[#2dd4bf]">■ BUY (2R Box)</span>
        <span className="text-[#ff2a6d]">■ SELL (2R Box)</span>
        <span className="text-[#94a3b8]">■ SKIP (Filtered Out)</span>
      </div>

      {/* Tap Detail Card */}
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
              {selected.marker.label} · {selected.t} UTC · Close ${selected.c}
            </span>
            <span className="text-[10px] text-[#64748b]">Tap any pill</span>
          </div>
          <p className="mt-1.5 leading-relaxed text-[#e2e8f0]">{selected.marker.reason}</p>
        </div>
      )}
    </section>
  )
}
