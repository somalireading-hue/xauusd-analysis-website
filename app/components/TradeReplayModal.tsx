"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import {
  PHASE_INTRO_END,
  PHASE_REVEAL_END,
  buildReplayWindow,
  clamp01,
  computeTradeMath,
  easeInOutQuad,
  finalTradeMath,
  easeOutCubic,
  formatHoldDuration,
  formatPct,
  formatUsd,
  intervalMsOf,
  phaseAt,
  phaseProgress,
  priceRange,
  revealedBars,
  type ReplayBar,
  type ReplayPayload,
  type ReplayTrade,
  type ReplayWindow,
} from "@/lib/replayModel"

/* ------------------------------------------------------------------------- */
/* Canvas constants — the internal buffer is a fixed 720×1280 (9:16) so the   */
/* export is identical on every phone. The element is DPR-scaled, never the   */
/* other way round.                                                           */
/* ------------------------------------------------------------------------- */

const W = 720
const H = 1280
const CINEMATIC_MS = 9_000
const BULL = "#22c55e"
const BEAR = "#ef4444"
const GOLD = "#f5c542"
const INK = "#e8ecf5"
const MUTED = "#7b8a9d"
const GRID = "rgba(45, 212, 191, 0.07)"

const FONT = `"JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, monospace`

interface Props {
  trade: ReplayTrade
  onClose: () => void
}

interface LoadedReplay {
  window: ReplayWindow
  notes: string[]
  source: string
  symbol: string
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function badge(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  opts: { align?: "left" | "right"; color?: string; fill?: string; size?: number; pad?: number },
) {
  const size = opts.size ?? 20
  const pad = opts.pad ?? 14
  ctx.font = `700 ${size}px ${FONT}`
  const width = ctx.measureText(text).width + pad * 2
  const height = size + pad
  const left = opts.align === "right" ? x - width : x
  ctx.fillStyle = opts.fill ?? "rgba(15, 21, 34, 0.92)"
  roundRect(ctx, left, y - height / 2, width, height, 10)
  ctx.fill()
  ctx.strokeStyle = "rgba(45, 212, 191, 0.22)"
  ctx.lineWidth = 1.5
  ctx.stroke()
  ctx.fillStyle = opts.color ?? INK
  ctx.textAlign = "left"
  ctx.textBaseline = "middle"
  ctx.fillText(text, left + pad, y + 1)
  return { width, height }
}

export default function TradeReplayModal({ trade, onClose }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const rafRef = useRef<number | null>(null)
  const startedAtRef = useRef<number>(0)
  const pausedAtRef = useRef<number>(0)
  const elapsedRef = useRef<number>(0)
  const audioRef = useRef<AudioContext | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const streamRef = useRef<MediaStream | null>(null)
  const lastTickBarRef = useRef<number>(-1)
  const progressRef = useRef<number>(0)
  const lastPctRef = useRef<number>(-1)
  const loadedRef = useRef<LoadedReplay | null>(null)
  const modeRef = useRef<"cinematic" | "card">("cinematic")
  const downloadingRef = useRef(false)
  const closedRef = useRef(false)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [source, setSource] = useState<string>("")
  const [playing, setPlaying] = useState(true)
  const [progress, setProgress] = useState(0)
  const [mode, setMode] = useState<"cinematic" | "card">("cinematic")
  const [audioOn, setAudioOn] = useState(false)
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  const accent = trade.direction === "bullish" ? BULL : BEAR

  const stake = useMemo(() => {
    if (trade.stakeUsd && Number.isFinite(trade.stakeUsd) && trade.stakeUsd > 0) return trade.stakeUsd
    if (trade.quantity && trade.entryPrice && trade.stopPrice) return Math.abs(trade.entryPrice - trade.stopPrice) * trade.quantity
    return 100
  }, [trade.quantity, trade.entryPrice, trade.stopPrice, trade.stakeUsd])

  const quantity = useMemo(() => {
    if (trade.quantity && trade.quantity > 0) return trade.quantity
    if (trade.entryPrice && trade.stopPrice) return stake / Math.max(Math.abs(trade.entryPrice - trade.stopPrice), 1e-9)
    return 1
  }, [stake, trade.entryPrice, trade.quantity, trade.stopPrice])

  const entryMs = trade.entryTime ? Date.parse(trade.entryTime) : trade.signalTime ? Date.parse(trade.signalTime) : null
  const exitMs = trade.exitTime ? Date.parse(trade.exitTime) : null
  const holdMs = entryMs ? Math.max(0, (exitMs ?? Date.now()) - entryMs) : 0
  // Stored pnl / pnl_r win; otherwise derive from the exit price, and when only
  // money is stored back the exit price out of it. Never settle on the entry.
  const finalMath = useMemo(
    () =>
      finalTradeMath({
        direction: trade.direction,
        entryPrice: trade.entryPrice,
        exitPrice: trade.exitPrice,
        markPrice: trade.markPrice,
        quantity,
        stakeUsd: stake,
        pnl: trade.pnl,
        pnlR: trade.pnlR,
        riskPerUnit: trade.entryPrice && trade.stopPrice ? Math.abs(trade.entryPrice - trade.stopPrice) : null,
      }),
    [
      quantity,
      stake,
      trade.direction,
      trade.entryPrice,
      trade.exitPrice,
      trade.markPrice,
      trade.pnl,
      trade.pnlR,
      trade.stopPrice,
    ],
  )
  const finalMark = finalMath?.markPrice ?? trade.exitPrice ?? trade.markPrice ?? trade.entryPrice ?? 0

  /* ----------------------------- data load ------------------------------ */

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({
      symbol: trade.dataSymbol,
      interval: trade.interval,
      entry: trade.entryTime ?? trade.signalTime ?? "",
      exit: trade.exitTime ?? "",
    })
    setLoading(true)
    setError(null)
    fetch(`/api/trade-replay?${params.toString()}`, { signal: controller.signal, cache: "no-store" })
      .then(async (res) => {
        const payload = (await res.json()) as ReplayPayload
        if (!res.ok || !payload.ok) throw new Error(payload.error || `Replay feed failed (HTTP ${res.status})`)
        const intervalMs = payload.intervalMs ?? intervalMsOf(trade.interval)
        const built = buildReplayWindow(payload.bars ?? [], {
          entryMs: Number.isFinite(entryMs as number) ? (entryMs as number) : null,
          exitMs: Number.isFinite(exitMs as number) ? (exitMs as number) : null,
          intervalMs,
        })
        if (!built.bars.length) throw new Error("No closed candles inside this trade's window")
        loadedRef.current = {
          window: built,
          notes: payload.notes ?? [],
          source: payload.source ?? "unknown",
          symbol: payload.symbol ?? trade.displaySymbol,
        }
        setNotes(payload.notes ?? [])
        setSource(payload.source ?? "unknown")
        setLoading(false)
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return
        setError(cause instanceof Error ? cause.message : String(cause))
        setLoading(false)
      })
    return () => controller.abort()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trade.dataSymbol, trade.interval, trade.entryTime, trade.signalTime, trade.exitTime])

  /* ----------------------------- drawing ------------------------------- */

  const drawCard = useCallback(
    (ctx: CanvasRenderingContext2D, data: LoadedReplay, p: number) => {
      const phase = phaseAt(p)
      const local = phaseProgress(p)
      const win = data.window
      const bars = win.bars
      const isProfit = (finalMath?.pnl ?? trade.pnl ?? 0) >= 0
      const accentColor = isProfit ? BULL : BEAR

      // Backdrop: obsidian + radial dot matrix
      ctx.fillStyle = "#050807"
      ctx.fillRect(0, 0, W, H)
      const glow = ctx.createRadialGradient(W / 2, H * 0.42, 40, W / 2, H * 0.42, H * 0.62)
      glow.addColorStop(0, "rgba(45, 212, 191, 0.09)")
      glow.addColorStop(1, "rgba(5, 8, 7, 0)")
      ctx.fillStyle = glow
      ctx.fillRect(0, 0, W, H)
      ctx.fillStyle = GRID
      for (let y = 24; y < H; y += 26) {
        for (let x = 24; x < W; x += 26) {
          ctx.beginPath()
          ctx.arc(x, y, 1.15, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      // Header
      badge(ctx, `${trade.accountLabel} · ${trade.displaySymbol}`, 20, 74, { size: 24, color: INK })
      badge(ctx, `${trade.interval.toUpperCase()} · ${trade.direction === "bullish" ? "LONG" : "SHORT"}`, 700, 74, {
        align: "right",
        size: 20,
        color: accent,
      })

      const chartTop = 268
      const chartBottom = 1078
      const chartLeft = 20
      const chartRight = 700

      const range = priceRange(bars, [trade.entryPrice ?? NaN, trade.stopPrice ?? NaN, trade.targetPrice ?? NaN])
      const yOf = (price: number) => chartBottom - ((price - range.min) / (range.max - range.min)) * (chartBottom - chartTop)

      // Price grid — lines only. The level pills carry the prices that matter.
      for (let i = 0; i <= 4; i += 1) {
        const price = range.min + ((range.max - range.min) * i) / 4
        const y = yOf(price)
        ctx.strokeStyle = "rgba(30, 41, 59, 0.55)"
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(chartLeft, y)
        ctx.lineTo(chartRight, y)
        ctx.stroke()
      }

      // Entry / stop / target levels
      const entryY = trade.entryPrice ? yOf(trade.entryPrice) : null
      if (trade.targetPrice) {
        const y = yOf(trade.targetPrice)
        ctx.strokeStyle = "rgba(34, 197, 94, 0.45)"
        ctx.setLineDash([10, 8])
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(chartLeft, y)
        ctx.lineTo(chartRight, y)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = "rgba(34, 197, 94, 0.85)"
        ctx.textAlign = "left"
        ctx.font = `600 17px ${FONT}`
        ctx.fillText("TP 2R", chartLeft + 6, y - 14)
      }
      if (trade.stopPrice) {
        const y = yOf(trade.stopPrice)
        ctx.strokeStyle = "rgba(239, 68, 68, 0.45)"
        ctx.setLineDash([10, 8])
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(chartLeft, y)
        ctx.lineTo(chartRight, y)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.fillStyle = "rgba(239, 68, 68, 0.85)"
        ctx.textAlign = "left"
        ctx.font = `600 17px ${FONT}`
        ctx.fillText("SL 1.5×ATR", chartLeft + 6, y + 26)
      }

      // ---- sliding viewport: newest candle on the right, history marching left ----
      const VISIBLE_BARS = 32
      const entryIdx = win.entryIndex ?? 0
      // Lead context and the entry candle are on screen from the first frame; the
      // reveal adds the bars after it.
      const revealed = Math.max(revealedBars(p, bars.length), Math.min(entryIdx + 1, bars.length))
      const whole = Math.min(bars.length - 1, Math.floor(revealed))
      const centeredStart = Math.max(0, entryIdx - Math.floor(VISIBLE_BARS / 2))
      const rightStart = Math.max(0, whole - VISIBLE_BARS + 1)
      // Intro centres the entry, then the window slides to a right-aligned chase.
      const settle = phase === "intro" ? 0 : clamp01((p - PHASE_INTRO_END) / ((PHASE_REVEAL_END - PHASE_INTRO_END) * 0.22))
      const viewStart = centeredStart + (rightStart - centeredStart) * settle
      const slot = (chartRight - chartLeft) / VISIBLE_BARS
      const bodyW = Math.max(7, Math.min(34, slot * 0.62))
      const xOf = (index: number) => chartLeft + slot * (index - viewStart + 0.5)

      // Gap markers (drawn under candles, only inside the visible, revealed span)
      for (const gap of win.gaps) {
        const gapIndex = bars.findIndex((bar) => bar.t === gap.beforeMs)
        if (gapIndex < 0 || gapIndex > whole || gapIndex < Math.floor(viewStart)) continue
        const x = xOf(gapIndex) - slot / 2
        ctx.strokeStyle = "rgba(148, 163, 184, 0.35)"
        ctx.setLineDash([4, 6])
        ctx.lineWidth = 1.5
        ctx.beginPath()
        ctx.moveTo(x, chartTop)
        ctx.lineTo(x, chartBottom)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.save()
        ctx.translate(x, chartTop + 14)
        ctx.fillStyle = "rgba(148, 163, 184, 0.75)"
        ctx.font = `600 15px ${FONT}`
        ctx.textAlign = "center"
        ctx.fillText("gap", 0, 0)
        ctx.restore()
      }

      // Candles with interpolated growth
      const fraction = revealed - whole
      bars.forEach((bar, index) => {
        if (index > whole || index < Math.floor(viewStart) - 1) return
        const grow = index < whole ? 1 : fraction
        if (grow <= 0) return
        const bull = bar.c >= bar.o
        const x = xOf(index)
        const center = yOf((bar.o + bar.c) / 2)
        const highY = center + (yOf(bar.h) - center) * grow
        const lowY = center + (yOf(bar.l) - center) * grow
        const openY = center + (yOf(bar.o) - center) * grow
        const closeY = center + (yOf(bar.c) - center) * grow
        ctx.globalAlpha = p >= PHASE_REVEAL_END ? 1 : 0.55 + 0.45 * grow
        ctx.strokeStyle = bull ? BULL : BEAR
        ctx.lineWidth = 2.5
        ctx.beginPath()
        ctx.moveTo(x, highY)
        ctx.lineTo(x, lowY)
        ctx.stroke()
        ctx.fillStyle = bull ? BULL : "#0a1512"
        const top = Math.min(openY, closeY)
        const height = Math.max(2, Math.abs(closeY - openY))
        roundRect(ctx, x - bodyW / 2, top, bodyW, height, 2)
        ctx.fill()
        ctx.strokeStyle = bull ? BULL : BEAR
        ctx.lineWidth = 1.5
        ctx.stroke()
        ctx.globalAlpha = 1
      })

      // ---- entry / exit levels: full-width lines, axis tags, bar guides ----
      const exitLevel = finalMark > 0 ? finalMark : null
      const exitY = exitLevel != null ? yOf(exitLevel) : null
      const exitVisible = win.exitIndex != null && revealed >= win.exitIndex
      const resultColor = isProfit ? BULL : BEAR

      const markBar = (index: number | null, color: string) => {
        if (index == null) return
        const x = xOf(index)
        if (x < chartLeft - 20 || x > chartRight + 20) return
        ctx.strokeStyle = color
        ctx.globalAlpha = 0.22
        ctx.setLineDash([3, 8])
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(x, chartTop)
        ctx.lineTo(x, chartBottom)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.globalAlpha = 1
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.moveTo(x, chartBottom + 6)
        ctx.lineTo(x - 7, chartBottom + 18)
        ctx.lineTo(x + 7, chartBottom + 18)
        ctx.closePath()
        ctx.fill()
      }

      markBar(win.entryIndex, accent)
      if (exitVisible) markBar(win.exitIndex, resultColor)

      if (entryY != null && entryY >= chartTop && entryY <= chartBottom) {
        ctx.strokeStyle = accent
        ctx.globalAlpha = 0.92
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(chartLeft, entryY)
        ctx.lineTo(chartRight, entryY)
        ctx.stroke()
        ctx.globalAlpha = 1
      }
      if (exitVisible && exitY != null && exitY >= chartTop && exitY <= chartBottom) {
        ctx.strokeStyle = resultColor
        ctx.globalAlpha = 0.92
        ctx.setLineDash([9, 7])
        ctx.lineWidth = 2
        ctx.beginPath()
        ctx.moveTo(chartLeft, exitY)
        ctx.lineTo(chartRight, exitY)
        ctx.stroke()
        ctx.setLineDash([])
        ctx.globalAlpha = 1
      }

      // Level pills pinned to the left edge: "we entered here / left here".
      const clampTagY = (y: number) => Math.min(chartBottom - 26, Math.max(chartTop + 26, y))
      const axisTag = (y: number, cap: string, price: number, fill: string) => {
        const text = `${cap} ${price.toFixed(2)}`
        ctx.font = `700 19px ${FONT}`
        const tagW = ctx.measureText(text).width + 26
        const tagH = 38
        const x = chartLeft + 6
        ctx.globalAlpha = 0.94
        roundRect(ctx, x, y - tagH / 2, tagW, tagH, 8)
        ctx.fillStyle = fill
        ctx.fill()
        ctx.globalAlpha = 1
        ctx.fillStyle = "#050807"
        ctx.textAlign = "left"
        ctx.textBaseline = "middle"
        ctx.fillText(text, x + 13, y + 1)
        ctx.textBaseline = "alphabetic"
      }
      const entryTagY = entryY != null ? clampTagY(entryY) : null
      let exitTagY: number | null = null
      if (exitY != null) {
        exitTagY = clampTagY(exitY)
        if (entryY != null && entryTagY != null && Math.abs(exitTagY - entryTagY) < 50) {
          exitTagY = clampTagY(entryTagY + (exitY >= entryY ? 50 : -50))
        }
      }
      const drawLevelTags = () => {
        if (entryTagY != null) axisTag(entryTagY, "ENTRY", trade.entryPrice ?? 0, accent)
        if (exitVisible && exitTagY != null && exitLevel != null) {
          axisTag(exitTagY, trade.status === "open" ? "MARK" : "EXIT", exitLevel, resultColor)
        }
      }
      drawLevelTags()

      // Phase 1: pulsing rings on the entry candle, BUY/SELL pill, stake label
      if (phase === "intro" && win.entryIndex != null && entryY != null) {
        const x = xOf(win.entryIndex)
        const pulse = 1 - Math.pow(1 - local, 2)
        for (let ring = 0; ring < 3; ring += 1) {
          const offset = (ring + pulse) / 3
          const radius = 30 + offset * 200
          const alpha = 0.55 * (1 - offset)
          if (alpha <= 0.02) continue
          ctx.strokeStyle = accent
          ctx.globalAlpha = alpha
          ctx.lineWidth = 3 - ring * 0.6
          ctx.beginPath()
          ctx.arc(x, entryY, radius, 0, Math.PI * 2)
          ctx.stroke()
        }
        ctx.globalAlpha = 1
        ctx.fillStyle = accent
        ctx.beginPath()
        ctx.arc(x, entryY, 7, 0, Math.PI * 2)
        ctx.fill()
        badge(ctx, trade.direction === "bullish" ? "BUY" : "SELL", x, entryY - 128, {
          align: "left",
          color: "#050807",
          fill: accent,
          size: 30,
          pad: 20,
        })
        const stakeLabel = `RISK ${formatUsd(stake, { digits: 0 })} · ${quantity.toFixed(2)} XAU`
        ctx.font = `600 18px ${FONT}`
        ctx.fillStyle = MUTED
        ctx.textAlign = "center"
        ctx.fillText(stakeLabel, x, entryY - 176)
      }

      // Live P&L readout (top-right). Nothing before the entry: an unrealised
      // number on candles that predate the trade would be an invented claim.
      const entryRevealed = phase !== "intro" && whole >= entryIdx
      const liveBar = bars[Math.max(entryIdx, Math.min(whole, bars.length - 1))]
      const livePrice = phase === "outro" ? finalMark : liveBar ? liveBar.c : trade.entryPrice ?? 0
      const liveMath =
        phase === "outro"
          ? finalMath
          : computeTradeMath({
              direction: trade.direction,
              entryPrice: trade.entryPrice ?? Number.NaN,
              markPrice: livePrice,
              quantity,
              stakeUsd: stake,
              riskPerUnit: trade.entryPrice && trade.stopPrice ? Math.abs(trade.entryPrice - trade.stopPrice) : null,
            })
      const livePnl = liveMath?.pnl ?? 0
      ctx.textAlign = "right"
      ctx.textBaseline = "alphabetic"
      ctx.font = `700 15px ${FONT}`
      ctx.fillStyle = MUTED
      ctx.fillText(entryRevealed ? "LIVE PNL" : "AWAITING ENTRY", 700, 132)
      ctx.font = `700 52px ${FONT}`
      if (entryRevealed) {
        ctx.fillStyle = livePnl >= 0 ? BULL : BEAR
        ctx.fillText(formatUsd(livePnl, { sign: true }), 700, 188)
      } else {
        ctx.fillStyle = "rgba(123, 138, 157, 0.5)"
        ctx.fillText("—", 700, 188)
      }

      ctx.font = `600 15px ${FONT}`
      ctx.fillStyle = MUTED
      ctx.fillText("RISK / INVESTED", 700, 232)
      ctx.font = `700 24px ${FONT}`
      ctx.fillStyle = INK
      ctx.fillText(`${formatUsd(stake, { digits: 0 })}`, 700, 264)

      // Floating return badge near the newest candle
      if (phase !== "intro" && entryRevealed && liveMath) {
        const badgeText =
          liveMath.rMultiple != null ? `${liveMath.rMultiple >= 0 ? "+" : "−"}${Math.abs(liveMath.rMultiple).toFixed(2)}R` : `${liveMath.multiple.toFixed(2)}x`
        const x = Math.min(chartRight - 60, Math.max(chartLeft + 70, xOf(Math.max(0, Math.floor(revealed) - 1))))
        badge(ctx, badgeText, x, Math.max(chartTop + 40, yOf(livePrice) - 46), {
          align: "left",
          color: liveMath.pnl >= 0 ? BULL : BEAR,
          size: 22,
        })
      }

      // Elapsed hold + source line
      ctx.textAlign = "left"
      ctx.textBaseline = "alphabetic"
      ctx.font = `600 17px ${FONT}`
      ctx.fillStyle = MUTED
      ctx.fillText(`HOLD ${formatHoldDuration(holdMs)}`, chartLeft, chartBottom + 46)
      ctx.textAlign = "right"
      ctx.fillText(`${data.source} · ${bars.length} bars`, chartRight, chartBottom + 46)

      const showResult = exitVisible || p >= PHASE_REVEAL_END
      if (trade.entryPrice && showResult) {
        ctx.textAlign = "left"
        ctx.font = `700 17px ${FONT}`
        ctx.fillStyle = accent
        const entryTxt = `ENTRY ${trade.entryPrice.toFixed(2)}`
        ctx.fillText(entryTxt, chartLeft, chartBottom + 78)
        const wEntry = ctx.measureText(entryTxt).width
        ctx.fillStyle = MUTED
        ctx.font = `600 17px ${FONT}`
        ctx.fillText("→", chartLeft + wEntry + 12, chartBottom + 78)
        ctx.fillStyle = resultColor
        ctx.font = `700 17px ${FONT}`
        const exitTxt = `${trade.status === "open" ? "MARK" : "EXIT"} ${(exitLevel ?? trade.entryPrice).toFixed(2)}`
        ctx.fillText(exitTxt, chartLeft + wEntry + 40, chartBottom + 78)
        const exitEnd = chartLeft + wEntry + 40 + ctx.measureText(exitTxt).width
        if (!win.contiguous) {
          ctx.textAlign = "left"
          ctx.font = `600 15px ${FONT}`
          ctx.fillStyle = "rgba(245, 197, 66, 0.85)"
          ctx.fillText(`${win.gaps.length} gap${win.gaps.length > 1 ? "s" : ""} skipped`, exitEnd + 22, chartBottom + 78)
        }
      } else if (!win.contiguous) {
        ctx.textAlign = "left"
        ctx.font = `600 15px ${FONT}`
        ctx.fillStyle = "rgba(245, 197, 66, 0.85)"
        ctx.fillText(`${win.gaps.length} gap${win.gaps.length > 1 ? "s" : ""} skipped`, chartLeft, chartBottom + 78)
      }

      // Phase 3: dim + final readout
      if (phase === "outro") {
        const t = easeOutCubic(local)
        ctx.fillStyle = `rgba(5, 8, 7, ${0.72 * t})`
        ctx.fillRect(0, 0, W, H)
        // Re-state entry and exit over the dim: the summary frame must say where
        // the trade started and finished without the reader hunting for it.
        ctx.globalAlpha = 1
        if (entryY != null && entryY >= chartTop && entryY <= chartBottom) {
          ctx.strokeStyle = accent
          ctx.lineWidth = 1.5
          ctx.beginPath()
          ctx.moveTo(chartLeft, entryY)
          ctx.lineTo(chartRight, entryY)
          ctx.stroke()
        }
        if (exitVisible && exitY != null && exitLevel != null && exitY >= chartTop && exitY <= chartBottom) {
          ctx.strokeStyle = resultColor
          ctx.setLineDash([9, 7])
          ctx.lineWidth = 1.5
          ctx.beginPath()
          ctx.moveTo(chartLeft, exitY)
          ctx.lineTo(chartRight, exitY)
          ctx.stroke()
          ctx.setLineDash([])
        }
        drawLevelTags()
        ctx.globalAlpha = t
        const centerY = 520
        ctx.textAlign = "center"
        ctx.font = `700 32px ${FONT}`
        ctx.fillStyle = isProfit ? BULL : BEAR
        ctx.fillText(isProfit ? "PROFIT" : "LOSS", W / 2, centerY)
        const scale = 0.9 + 0.1 * t
        ctx.save()
        ctx.translate(W / 2, centerY + 116)
        ctx.scale(scale, scale)
        ctx.font = `700 104px ${FONT}`
        ctx.fillStyle = INK
        ctx.fillText(formatUsd(finalMath?.pnl ?? trade.pnl ?? 0, { sign: true, digits: 2 }), 0, 0)
        ctx.restore()

        const pctText = formatPct(finalMath?.pct ?? 0, { sign: true })
        ctx.font = `700 30px ${FONT}`
        const pillW = ctx.measureText(pctText).width + 56
        ctx.fillStyle = isProfit ? "rgba(34, 197, 94, 0.16)" : "rgba(239, 68, 68, 0.16)"
        roundRect(ctx, W / 2 - pillW / 2, centerY + 158, pillW, 60, 30)
        ctx.fill()
        ctx.strokeStyle = accentColor
        ctx.lineWidth = 2
        ctx.stroke()
        ctx.fillStyle = accentColor
        ctx.fillText(pctText, W / 2, centerY + 198)

        ctx.font = `600 22px ${FONT}`
        ctx.fillStyle = MUTED
        const rText = finalMath?.rMultiple != null ? ` · ${finalMath.rMultiple.toFixed(2)}R` : ""
        ctx.fillText(
          `${trade.accountLabel} · ${trade.strategyName}${rText}`,
          W / 2,
          centerY + 268,
        )
        ctx.font = `500 19px ${FONT}`
        ctx.fillText(
          `${trade.status === "closed" ? "Closed" : "Open"} · hold ${formatHoldDuration(holdMs)} · ${formatUsd(stake, { digits: 0 })} risked`,
          W / 2,
          centerY + 302,
        )
        if (trade.entryPrice) {
          ctx.font = `700 20px ${FONT}`
          ctx.fillStyle = accent
          const entryLabel = `ENTRY ${trade.entryPrice.toFixed(2)}`
          const exitLabel = `${trade.status === "open" ? "MARK" : "EXIT"} ${(exitLevel ?? trade.entryPrice).toFixed(2)}`
          ctx.textAlign = "right"
          ctx.fillText(entryLabel, W / 2 - 26, centerY + 352)
          ctx.textAlign = "center"
          ctx.fillStyle = MUTED
          ctx.fillText("→", W / 2, centerY + 352)
          ctx.textAlign = "left"
          ctx.fillStyle = resultColor
          ctx.fillText(exitLabel, W / 2 + 26, centerY + 352)
        }
        ctx.globalAlpha = 1
      }

      // Footer mark
      ctx.textAlign = "center"
      ctx.font = `600 15px ${FONT}`
      ctx.fillStyle = "rgba(123, 138, 157, 0.5)"
      ctx.fillText("XAU/USD DESK · HYPOTHETICAL PAPER REPLAY", W / 2, H - 44)
    },
    [finalMark, finalMath, holdMs, quantity, stake, trade, accent],
  )

  const render = useCallback(() => {
    const canvas = canvasRef.current
    const data = loadedRef.current
    if (!canvas || !data) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const dpr = Math.min(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, 3)
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr)
      canvas.height = Math.round(H * dpr)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    drawCard(ctx, data, progressRef.current)
  }, [drawCard])

  /* ----------------------------- playback ------------------------------ */

  const tick = useCallback(() => {
    const elapsed = performance.now() - startedAtRef.current
    const p = clamp01(elapsed / CINEMATIC_MS)
    progressRef.current = p
    // The canvas is drawn every frame, but React only needs whole percentages:
    // re-rendering this modal 60x/s made a mid-range phone drop frames.
    const pct = Math.round(p * 100)
    if (pct !== lastPctRef.current) {
      lastPctRef.current = pct
      setProgress(p)
    }
    render()

    // soft tick on each newly revealed candle, only when audio is enabled
    if (audioRef.current && p >= PHASE_INTRO_END && p < PHASE_REVEAL_END) {
      const data = loadedRef.current
      if (data) {
        const index = Math.floor(revealedBars(p, data.window.bars.length))
        if (index > lastTickBarRef.current) {
          lastTickBarRef.current = index
          const audio = audioRef.current
          const osc = audio.createOscillator()
          const gain = audio.createGain()
          osc.type = "sine"
          osc.frequency.value = 640 + Math.min(index, 30) * 14
          gain.gain.setValueAtTime(0.0001, audio.currentTime)
          gain.gain.exponentialRampToValueAtTime(0.05, audio.currentTime + 0.01)
          gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.09)
          osc.connect(gain).connect(audio.destination)
          osc.start()
          osc.stop(audio.currentTime + 0.1)
        }
      }
    }

    if (p < 1) {
      rafRef.current = requestAnimationFrame(tick)
    } else {
      rafRef.current = null
      setPlaying(false)
    }
  }, [render])

  const start = useCallback(() => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current)
    progressRef.current = 0
    lastPctRef.current = 0
    setProgress(0)
    lastTickBarRef.current = -1
    setPlaying(true)
    startedAtRef.current = performance.now()
    rafRef.current = requestAnimationFrame(tick)
  }, [tick])

  // Kick off playback once the data lands (cinematic) or draw one card frame.
  useEffect(() => {
    if (loading || error) return
    if (modeRef.current === "card") {
      progressRef.current = 1
      setProgress(1)
      setPlaying(false)
      render()
      return
    }
    start()
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, mode])

  const togglePlay = useCallback(() => {
    if (mode === "card") return
    if (playing) {
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
      pausedAtRef.current = performance.now()
      elapsedRef.current = progressRef.current * CINEMATIC_MS
      setPlaying(false)
    } else {
      const elapsed = progressRef.current * CINEMATIC_MS
      startedAtRef.current = performance.now() - elapsed
      setPlaying(true)
      rafRef.current = requestAnimationFrame(tick)
    }
  }, [mode, playing, tick])

  /* ------------------------------ audio -------------------------------- */

  const toggleAudio = useCallback(async () => {
    if (audioOn) {
      await audioRef.current?.close().catch(() => undefined)
      audioRef.current = null
      setAudioOn(false)
      return
    }
    try {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtor) {
        setStatus("Audio is not supported in this browser")
        return
      }
      const ctx = new AudioCtor()
      await ctx.resume().catch(() => undefined)
      audioRef.current = ctx
      setAudioOn(true)
      setStatus("Tick audio on")
    } catch {
      setStatus("Audio could not start")
    }
  }, [audioOn])

  /* ----------------------------- export -------------------------------- */

  const downloadBlob = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 4_000)
  }, [])

  const exportPng = useCallback(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    progressRef.current = 1
    render()
    canvas.toBlob((blob) => {
      if (!blob) {
        setStatus("PNG export failed")
        return
      }
      const name = `replay-${trade.accountLabel}-${(trade.entryTime ?? "trade").slice(0, 10)}.png`
      downloadBlob(blob, name)
      setStatus("Card PNG saved")
    }, "image/png")
  }, [downloadBlob, render, trade.accountLabel, trade.entryTime])

  const exportVideo = useCallback(async () => {
    const canvas = canvasRef.current
    if (!canvas) return
    if (recording || downloadingRef.current) return
    if (typeof MediaRecorder === "undefined" || !canvas.captureStream) {
      setStatus("Video capture is not supported here — saved the card PNG instead")
      exportPng()
      return
    }
    const mime = ["video/mp4;codecs=avc1.42E01E", "video/mp4", "video/webm;codecs=vp9", "video/webm"].find((type) =>
      MediaRecorder.isTypeSupported(type),
    )
    if (!mime) {
      setStatus("No supported video format — saved the card PNG instead")
      exportPng()
      return
    }
    downloadingRef.current = true
    chunksRef.current = []
    try {
      const stream = canvas.captureStream(30)
      streamRef.current = stream
      const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 8_000_000 })
      recorderRef.current = recorder
      recorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data)
      }
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        // Closing the modal mid-take must not drop a truncated file on the user.
        if (closedRef.current) {
          chunksRef.current = []
          downloadingRef.current = false
          return
        }
        const blob = new Blob(chunksRef.current, { type: mime })
        const ext = mime.includes("mp4") ? "mp4" : "webm"
        downloadBlob(blob, `replay-${trade.accountLabel}-${(trade.entryTime ?? "trade").slice(0, 10)}.${ext}`)
        setRecording(false)
        downloadingRef.current = false
        setStatus(`Saved ${ext.toUpperCase()} · ${(blob.size / 1_048_576).toFixed(1)} MB`)
      }
      setMode("cinematic")
      modeRef.current = "cinematic"
      start()
      recorder.start()
      setRecording(true)
      setStatus("Recording the cinematic…")
      setTimeout(() => {
        if (recorder.state !== "inactive") recorder.stop()
      }, CINEMATIC_MS + 600)
    } catch {
      setRecording(false)
      downloadingRef.current = false
      setStatus("Recording failed")
    }
  }, [downloadBlob, exportPng, recording, start, trade.accountLabel, trade.entryTime])

  /* --------------------------- modal plumbing -------------------------- */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
      if (event.key === " ") {
        event.preventDefault()
        togglePlay()
      }
    }
    window.addEventListener("keydown", onKey)
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = previousOverflow
    }
  }, [onClose, togglePlay])

  // Single cleanup point for rAF, audio and recorder tracks.
  useEffect(
    () => () => {
      closedRef.current = true
      if (rafRef.current) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
      const recorder = recorderRef.current
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.stop()
        } catch {
          // already stopped
        }
      }
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      void audioRef.current?.close().catch(() => undefined)
      audioRef.current = null
    },
    [],
  )

  const switchMode = useCallback(
    (next: "cinematic" | "card") => {
      if (recording) return
      setMode(next)
      modeRef.current = next
      if (next === "card") {
        if (rafRef.current) cancelAnimationFrame(rafRef.current)
        rafRef.current = null
        setPlaying(false)
        progressRef.current = 1
        lastPctRef.current = 100
        setProgress(1)
        render()
      } else {
        start()
      }
    },
    [recording, render, start],
  )

  const phaseLabel = useMemo(() => {
    const phase = phaseAt(progress)
    if (loading) return "LOADING"
    if (mode === "card") return "CARD"
    return phase === "intro" ? "INTRO" : phase === "reveal" ? "REPLAY" : "SETTLED"
  }, [loading, mode, progress])

  return (
    <div
      className="fixed inset-0 z-[120] flex flex-col bg-[#050807]/95 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Trade replay for ${trade.accountLabel} ${trade.strategyName}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !recording) onClose()
      }}
    >
      <div className="flex items-center justify-between gap-3 px-3 py-2 font-mono text-[11px] uppercase tracking-widest text-[#7b8a9d]">
        <span className="truncate">
          REPLAY · {trade.accountLabel} · {trade.displaySymbol} · {trade.interval.toUpperCase()} · {phaseLabel}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-[#1e293b] bg-[#0f1420] px-3 py-1.5 text-[11px] font-bold text-[#cbd5e1] hover:border-[#00f0ff]/60 hover:text-white"
          autoFocus
        >
          CLOSE
        </button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center">
        <div className="relative h-full max-h-full" style={{ aspectRatio: "9 / 16" }}>
          <canvas
            ref={canvasRef}
            className="h-full w-full rounded-xl border border-[#1e293b] bg-[#050807] shadow-[0_0_60px_rgba(34,197,94,0.08)]"
            style={{ aspectRatio: "9 / 16" }}
          />
          {loading ? (
            <div className="absolute inset-0 flex items-center justify-center font-mono text-xs uppercase tracking-widest text-[#00f0ff]">
              Loading cached candles…
            </div>
          ) : null}
          {error ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-[#050807]/92 px-6 text-center">
              <p className="font-mono text-[11px] font-bold uppercase tracking-widest text-[#ff2a6d]">Replay unavailable</p>
              <p className="font-mono text-[11px] leading-relaxed text-[#cbd5e1]">{error}</p>
              <p className="font-mono text-[10px] text-[#7b8a9d]">No candles are invented to fill the gap.</p>
            </div>
          ) : null}
          {recording ? (
            <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md bg-[#050807]/85 px-2 py-1 font-mono text-[10px] font-bold uppercase tracking-widest text-[#ff2a6d]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#ff2a6d]" /> REC
            </div>
          ) : null}
        </div>
      </div>

      <div className="border-t border-[#1e293b] bg-[#080b10]/95 px-2 py-2">
        <div className="mx-auto flex max-w-3xl flex-col gap-2">
          <div className="h-1 w-full overflow-hidden rounded-full bg-[#12202c]">
            <div
              className="h-full rounded-full bg-gradient-to-r from-[#22c55e] to-[#00f0ff] transition-[width] duration-150"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider">
              <button
                type="button"
                onClick={() => (mode === "card" ? switchMode("cinematic") : start())}
                disabled={loading || Boolean(error)}
                className="rounded-md border border-[#263449] bg-[#121826] px-2 py-1 text-[#cbd5e1] hover:border-[#00f0ff]/60 hover:text-white disabled:opacity-40"
              >
                ⟲ Restart
              </button>
              <button
                type="button"
                onClick={togglePlay}
                disabled={loading || Boolean(error) || mode === "card"}
                className="rounded-md border border-[#263449] bg-[#121826] px-2 py-1 text-[#cbd5e1] hover:border-[#00f0ff]/60 hover:text-white disabled:opacity-40"
              >
                {playing ? "❚❚ Pause" : "▶ Play"}
              </button>
              <button
                type="button"
                onClick={() => void toggleAudio()}
                className={`rounded-md border px-2 py-1 ${
                  audioOn
                    ? "border-[#22c55e]/60 bg-[#22c55e]/10 text-[#22c55e]"
                    : "border-[#263449] bg-[#121826] text-[#7b8a9d] hover:text-white"
                }`}
                aria-pressed={audioOn}
              >
                {audioOn ? "🔊 Audio" : "🔇 Audio"}
              </button>
            </div>

            <div className="flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-wider">
              <div className="flex overflow-hidden rounded-md border border-[#263449]">
                {(["cinematic", "card"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => switchMode(option)}
                    disabled={recording}
                    className={`px-2 py-1 ${
                      mode === option ? "bg-[#00f0ff]/15 text-[#00f0ff]" : "bg-[#121826] text-[#7b8a9d] hover:text-white"
                    }`}
                  >
                    {option === "cinematic" ? "Cinematic" : "Card"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void (mode === "card" ? exportPng() : exportVideo())}
                disabled={loading || Boolean(error) || recording}
                className="rounded-md border border-[#00f0ff]/50 bg-[#00f0ff]/10 px-2 py-1 text-[#00f0ff] hover:bg-[#00f0ff]/20 disabled:opacity-40"
              >
                ⤓ {mode === "card" ? "PNG" : recording ? "Recording…" : "Download"}
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[9.5px] uppercase tracking-wider text-[#5b6b82]">
            <span className="truncate">
              {trade.strategyName} · {trade.direction === "bullish" ? "LONG" : "SHORT"} · {trade.status === "closed" ? "closed" : "open"} ·{" "}
              {trade.entryPrice != null ? `entry ${trade.entryPrice.toFixed(2)}` : "no entry"} · risk {formatUsd(stake, { digits: 0 })}
            </span>
            <span className="truncate">{status ?? notes[0] ?? `source ${source || "…"}`}</span>
          </div>
        </div>
      </div>
    </div>
  )
}
