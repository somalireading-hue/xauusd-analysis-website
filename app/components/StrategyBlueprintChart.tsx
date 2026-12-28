"use client"

import { useState } from "react"

type FilterMode = "all" | "entries" | "skipped"

interface Point {
  x: number
  price: number
  sma50: number
  sma200: number
  marker?: {
    type: "long" | "short" | "skip"
    label: string
    reason: string
  }
}

// Illustrative H1 XAU/USD sequence showing the exact visual difference between
// accepted Brk10_Slope_Spread_2R entries and filtered-out (skipped) breakouts.
const SAMPLE_POINTS: Point[] = [
  { x: 0, price: 2642, sma50: 2640, sma200: 2641 },
  { x: 1, price: 2646, sma50: 2641, sma200: 2641 },
  { x: 2, price: 2643, sma50: 2641, sma200: 2641 },
  {
    x: 3,
    price: 2651,
    sma50: 2642,
    sma200: 2641,
    marker: {
      type: "skip",
      label: "SKIP",
      reason: "10-bar breakout, but SMA50 & SMA200 are too close (< 0.5×ATR14).",
    },
  },
  { x: 4, price: 2644, sma50: 2642, sma200: 2641 },
  { x: 5, price: 2640, sma50: 2642, sma200: 2641 },
  {
    x: 6,
    price: 2634,
    sma50: 2641,
    sma200: 2641,
    marker: {
      type: "skip",
      label: "SKIP",
      reason: "Breakdown in chop — no trend separation.",
    },
  },
  { x: 7, price: 2641, sma50: 2642, sma200: 2641 },
  { x: 8, price: 2649, sma50: 2645, sma200: 2641 },
  { x: 9, price: 2655, sma50: 2649, sma200: 2642 },
  {
    x: 10,
    price: 2662,
    sma50: 2654,
    sma200: 2643,
    marker: {
      type: "long",
      label: "BUY",
      reason: "Valid LONG: SMA50 > SMA200 (+0.5×ATR), rising slope, close > 10-bar high.",
    },
  },
  { x: 11, price: 2668, sma50: 2658, sma200: 2645 },
  { x: 12, price: 2675, sma50: 2663, sma200: 2647 },
  { x: 13, price: 2681, sma50: 2667, sma200: 2649 },
  { x: 14, price: 2676, sma50: 2669, sma200: 2652 },
  {
    x: 15,
    price: 2684,
    sma50: 2672,
    sma200: 2654,
    marker: {
      type: "long",
      label: "BUY",
      reason: "Valid LONG continuation (enter next bar open; SL 1.5×ATR, TP 3.0×ATR).",
    },
  },
  { x: 16, price: 2692, sma50: 2676, sma200: 2657 },
  { x: 17, price: 2688, sma50: 2677, sma200: 2660 },
  { x: 18, price: 2679, sma50: 2675, sma200: 2662 },
  {
    x: 19,
    price: 2670,
    sma50: 2672,
    sma200: 2664,
    marker: {
      type: "skip",
      label: "SKIP",
      reason: "Price broke low, but SMA50 is still above SMA200 — no short allowed.",
    },
  },
  { x: 20, price: 2662, sma50: 2666, sma200: 2665 },
  { x: 21, price: 2655, sma50: 2660, sma200: 2665 },
  { x: 22, price: 2647, sma50: 2653, sma200: 2664 },
  {
    x: 23,
    price: 2638,
    sma50: 2646,
    sma200: 2662,
    marker: {
      type: "short",
      label: "SELL",
      reason: "Valid SHORT: SMA50 < SMA200 (-0.5×ATR), falling slope, close < 10-bar low.",
    },
  },
  { x: 24, price: 2631, sma50: 2641, sma200: 2659 },
  { x: 25, price: 2624, sma50: 2636, sma200: 2656 },
]

const W = 720
const H = 260
const PAD_X = 24
const PAD_Y = 26
const MIN_P = 2618
const MAX_P = 2698

function toX(idx: number) {
  return PAD_X + (idx / (SAMPLE_POINTS.length - 1)) * (W - PAD_X * 2)
}

function toY(price: number) {
  return H - PAD_Y - ((price - MIN_P) / (MAX_P - MIN_P)) * (H - PAD_Y * 2)
}

function buildPath(getter: (p: Point) => number) {
  return SAMPLE_POINTS.map((p, i) => `${i === 0 ? "M" : "L"} ${toX(p.x).toFixed(1)} ${toY(getter(p)).toFixed(1)}`).join(" ")
}

export default function StrategyBlueprintChart() {
  const [filter, setFilter] = useState<FilterMode>("all")
  const [selected, setSelected] = useState<Point | null>(
    SAMPLE_POINTS.find((p) => p.marker?.type === "long") ?? null
  )

  const visibleMarkers = SAMPLE_POINTS.filter((p) => {
    if (!p.marker) return false
    if (filter === "entries") return p.marker.type === "long" || p.marker.type === "short"
    if (filter === "skipped") return p.marker.type === "skip"
    return true
  })

  return (
    <section className="mb-8 rounded-xl border border-[#1e293b] bg-[#0f1420] p-4 sm:p-5">
      <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-white sm:text-lg">
            Where You Enter vs. Where You Skip (H1 Example)
          </h2>
          <p className="text-xs text-[#8fa0b8]">
            Tap any marker on your phone to see why <strong className="text-white">Brk10_Slope_Spread_2R</strong> entered or skipped.
          </p>
        </div>

        <div className="flex gap-1.5 font-mono text-[11px]">
          {(
            [
              { id: "all", label: "All" },
              { id: "entries", label: "Entries" },
              { id: "skipped", label: "Skipped" },
            ] as const
          ).map((btn) => (
            <button
              key={btn.id}
              type="button"
              onClick={() => setFilter(btn.id)}
              className={`rounded-lg border px-2.5 py-1.5 font-semibold transition ${
                filter === btn.id
                  ? "border-[#00f0ff] bg-[#00f0ff]/15 text-[#00f0ff]"
                  : "border-[#263449] bg-[#121826] text-[#8fa0b8]"
              }`}
            >
              {btn.label}
            </button>
          ))}
        </div>
      </div>

      {/* Responsive SVG Chart */}
      <div className="overflow-x-auto rounded-lg border border-[#1e293b] bg-[#0b0e14] p-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="h-auto w-full min-w-[320px] select-none"
          role="img"
          aria-label="Illustrative H1 XAU/USD chart showing valid entries versus skipped breakouts"
        >
          {/* Horizontal grid */}
          {[2625, 2645, 2665, 2685].map((lvl) => (
            <g key={lvl}>
              <line
                x1={PAD_X}
                y1={toY(lvl)}
                x2={W - PAD_X}
                y2={toY(lvl)}
                stroke="#1e293b"
                strokeDasharray="3 4"
                strokeWidth="1"
              />
              <text
                x={W - PAD_X + 2}
                y={toY(lvl) + 3}
                fill="#5b6b82"
                fontSize="9"
                fontFamily="monospace"
              >
                {lvl}
              </text>
            </g>
          ))}

          {/* SMA200 */}
          <path d={buildPath((p) => p.sma200)} fill="none" stroke="#f5c542" strokeWidth="1.6" strokeDasharray="5 3" />
          {/* SMA50 */}
          <path d={buildPath((p) => p.sma50)} fill="none" stroke="#00f0ff" strokeWidth="1.8" />
          {/* Price */}
          <path d={buildPath((p) => p.price)} fill="none" stroke="#e2e8f0" strokeWidth="2.2" strokeLinejoin="round" />

          {/* Markers */}
          {visibleMarkers.map((p) => {
            const cx = toX(p.x)
            const cy = toY(p.price)
            const type = p.marker!.type
            const isSel = selected?.x === p.x
            const color = type === "long" ? "#2dd4bf" : type === "short" ? "#ff2a6d" : "#8fa0b8"
            const yOffset = type === "short" ? -16 : 16

            return (
              <g
                key={p.x}
                onClick={() => setSelected(p)}
                className="cursor-pointer"
              >
                <circle
                  cx={cx}
                  cy={cy}
                  r={isSel ? 8 : 5}
                  fill={color}
                  fillOpacity={isSel ? 0.35 : 0.2}
                  stroke={color}
                  strokeWidth={isSel ? 2 : 1.5}
                />
                <text
                  x={cx}
                  y={cy + yOffset}
                  textAnchor="middle"
                  fill={color}
                  fontSize="10"
                  fontWeight="bold"
                  fontFamily="monospace"
                >
                  {type === "long" ? "▲ BUY" : type === "short" ? "▼ SELL" : "✕ SKIP"}
                </text>
              </g>
            )
          })}
        </svg>
      </div>

      {/* Legend */}
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono text-[11px] text-[#8fa0b8]">
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-[#e2e8f0]" />Price</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-[#00f0ff]" />SMA50</span>
        <span className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-full bg-[#f5c542]" />SMA200</span>
        <span className="text-[#2dd4bf]">▲ BUY = Enter Long</span>
        <span className="text-[#ff2a6d]">▼ SELL = Enter Short</span>
        <span className="text-[#8fa0b8]">✕ SKIP = No Trade</span>
      </div>

      {/* Tap detail box (great for mobile) */}
      {selected?.marker && (
        <div className="mt-3 rounded-lg border border-[#263449] bg-[#121826] p-3 text-xs">
          <div className="flex items-center justify-between gap-2 font-mono">
            <span
              className={
                selected.marker.type === "long"
                  ? "font-bold text-[#2dd4bf]"
                  : selected.marker.type === "short"
                    ? "font-bold text-[#ff2a6d]"
                    : "font-bold text-[#8fa0b8]"
              }
            >
              {selected.marker.label} @ ${selected.price.toFixed(0)}
            </span>
            <span className="text-[#5b6b82]">Tap any dot to inspect</span>
          </div>
          <p className="mt-1 text-[#cbd5e1]">{selected.marker.reason}</p>
        </div>
      )}
    </section>
  )
}
