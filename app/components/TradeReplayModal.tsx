"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"

import { CINEMA_SECONDS, T, buildScene, type Scene } from "@/lib/replayScene"
import { H, W, prepare, renderCinema, stageFor, type Frame } from "@/lib/replayCinema"
import { formatUsd, scaleOutReplayDecor, type ReplayBar, type ReplayPayload, type ReplayTrade } from "@/lib/replayModel"

const CARD_TIME = T.hold

interface Props {
  trade: ReplayTrade
  onClose: () => void
}

/** Never print "0.0 MB" for a file that is a few kilobytes — say what it is. */
function sizeLabel(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 kB"
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} kB`
}

/**
 * Read the metadata back out of the recorded blob. If the browser cannot open
 * the file it just wrote, or it has no duration, the "download" is a dud and we
 * say so instead of reporting a size and calling it done.
 */
interface VideoProbe {
  duration: number
  width: number
  height: number
  played: boolean
}

/**
 * Read the recorded blob back through a real video element. Metadata alone is
 * not enough: a zero-byte or unplayable MediaRecorder result must not become a
 * download that looks successful. Muted, detached playback is allowed by
 * browsers without requiring the user to click again.
 */
function probeVideo(blob: Blob): Promise<VideoProbe | null> {
  return new Promise((resolve) => {
    if (typeof document === "undefined") {
      resolve(null)
      return
    }
    const url = URL.createObjectURL(blob)
    const video = document.createElement("video")
    let settled = false
    let started = false
    let meta: VideoProbe = { duration: 0, width: 0, height: 0, played: false }
    const finish = (value: VideoProbe | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      URL.revokeObjectURL(url)
      video.onloadedmetadata = null
      video.onloadeddata = null
      video.oncanplay = null
      video.onplaying = null
      video.ontimeupdate = null
      video.onerror = null
      video.removeAttribute("src")
      resolve(value)
    }
    const readMeta = () => {
      meta = {
        duration: Number.isFinite(video.duration) ? video.duration : 0,
        width: video.videoWidth,
        height: video.videoHeight,
        played: meta.played,
      }
    }
    const start = () => {
      if (started || settled) return
      started = true
      readMeta()
      video.onplaying = () => {
        readMeta()
        finish({ ...meta, played: true })
      }
      const attempt = video.play()
      if (attempt) attempt.catch(() => finish(null))
    }
    const timer = setTimeout(() => finish(null), 8_000)
    video.preload = "auto"
    video.muted = true
    video.playsInline = true
    video.onloadedmetadata = readMeta
    video.onloadeddata = () => {
      readMeta()
      if (video.readyState >= 2) start()
    }
    video.oncanplay = start
    video.ontimeupdate = readMeta
    video.onerror = () => finish(null)
    video.src = url
  })
}
export default function TradeReplayModal({ trade, onClose }: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const frameRef = useRef<Frame | null>(null)
  const rafRef = useRef<number | null>(null)
  const posRef = useRef(0)
  const lastPaintRef = useRef(-1)
  const playingRef = useRef(true)
  const audioRef = useRef<AudioContext | null>(null)
  const recorderRef = useRef<MediaRecorder | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const chunksRef = useRef<Blob[]>([])
  const closedRef = useRef(false)
  const downloadingRef = useRef(false)
  const lastCueRef = useRef(-1)

  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [source, setSource] = useState("")
  const [resolution, setResolution] = useState(trade.interval)
  const [playing, setPlaying] = useState(true)
  const [deciseconds, setDeciseconds] = useState(0)
  const [mode, setMode] = useState<"cinematic" | "card">("cinematic")
  const [audioOn, setAudioOn] = useState(false)
  const [recording, setRecording] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

  const stake = useMemo(() => {
    if (trade.stakeUsd && Number.isFinite(trade.stakeUsd) && trade.stakeUsd > 0) return trade.stakeUsd
    if (trade.quantity && trade.entryPrice && trade.stopPrice) return Math.abs(trade.entryPrice - trade.stopPrice) * trade.quantity
    return 100
  }, [trade.entryPrice, trade.quantity, trade.stakeUsd, trade.stopPrice])

  const quantity = useMemo(() => {
    if (trade.quantity && trade.quantity > 0) return trade.quantity
    if (trade.entryPrice && trade.stopPrice) return stake / Math.max(Math.abs(trade.entryPrice - trade.stopPrice), 1e-9)
    return 1
  }, [stake, trade.entryPrice, trade.quantity, trade.stopPrice])

  const entryMs = trade.entryTime ? Date.parse(trade.entryTime) : trade.signalTime ? Date.parse(trade.signalTime) : null
  const exitMs = trade.exitTime ? Date.parse(trade.exitTime) : null

  /* --------------------------------- load -------------------------------- */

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
        const payload = (await res.json()) as ReplayPayload & { resolution?: string }
        if (!res.ok || !payload.ok) throw new Error(payload.error || `Replay feed failed (HTTP ${res.status})`)
        const bars = (payload.bars ?? []) as ReplayBar[]
        if (!bars.length) throw new Error("No closed candles inside this trade's window")

        const anchor = entryMs ?? bars[0].t
        let entryIndex = bars.findIndex((bar) => bar.t >= anchor)
        if (entryIndex < 0) entryIndex = bars.length - 1

        const decor = scaleOutReplayDecor(trade)
        const indexAtTime = (iso: string | null | undefined): number => {
          if (!iso) return bars.length - 1
          const ms = Date.parse(iso)
          if (!Number.isFinite(ms)) return bars.length - 1
          const found = bars.findIndex((bar) => bar.t >= ms)
          return found < 0 ? bars.length - 1 : found
        }
        const scene: Scene = buildScene({
          levelSegments: decor.segments.map((seg) => ({
            kind: seg.kind,
            price: seg.price,
            fromIndex: indexAtTime(seg.fromTime),
            toIndex: Math.max(indexAtTime(seg.fromTime), indexAtTime(seg.toTime)),
          })),
          legMarkers: decor.markers.map((marker) => ({
            index: indexAtTime(marker.time),
            price: marker.price,
            label: marker.label,
          })),
          symbol: trade.displaySymbol,
          accountLabel: trade.accountLabel,
          interval: trade.interval,
          resolution: payload.resolution ?? trade.interval,
          direction: trade.direction,
          bars,
          entryIndex,
          entryPrice: trade.entryPrice ?? bars[entryIndex].o,
          entryTimeMs: entryMs,
          stopPrice: trade.stopPrice,
          targetPrice: trade.targetPrice,
          quantity,
          stakeUsd: stake,
          status: trade.status,
          exitTimeMs: exitMs,
          exitPrice: trade.status === "closed" ? (trade.exitPrice ?? trade.markPrice) : null,
          exitReason: trade.exitReason ?? null,
          pnl: trade.pnl,
          pnlR: trade.pnlR,
          markPrice: trade.markPrice,
          callout: `${trade.strategyName} · ${trade.direction === "bullish" ? "long" : "short"}`,
          // Visibility gate only: the cinema computes bubble text from the
          // playhead (live R until exit, final R after) — never the outcome early.
          update: trade.pnlR != null ? "live" : null,
        })

        // Camera density follows the stage the canvas actually occupies:
        // wide desktop boxes show ~30-50 candles, tall phone boxes fewer.
        const box = canvasRef.current?.getBoundingClientRect()
        const stage = box && box.width > 0 && box.height > 0 ? stageFor(box.width, box.height) : undefined
        frameRef.current = prepare(scene, stage)
        setResolution(payload.resolution ?? trade.interval)
        setSource(payload.source ?? "unknown")
        setNotes(payload.notes ?? [])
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

  /* -------------------------------- render ------------------------------- */

  /**
   * Paint one frame.
   *
   * The canvas bitmap is sized to its CSS box (not to a fixed 1080×1920), and
   * the stage height follows the box, so the art fills the whole area between
   * the header and the controls instead of letterboxing or being squashed.
   * Exports still render the true 9:16 stage.
   */
  const paint = useCallback((t: number) => {
    const canvas = canvasRef.current
    const frame = frameRef.current
    if (!canvas || !frame) return
    const ctx = canvas.getContext("2d")
    if (!ctx) return
    const box = canvas.getBoundingClientRect()
    const boxW = Math.max(1, box.width)
    const boxH = Math.max(1, box.height)
    const dpr = Math.min(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, 3)
    const pxW = Math.max(1, Math.round(boxW * dpr))
    const pxH = Math.max(1, Math.round(boxH * dpr))
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW
      canvas.height = pxH
    }
    const stage = stageFor(boxW, boxH)
    // stageFor preserves the box ratio, so these scales are equal up to pixel
    // rounding. The tiny centring offset only absorbs that rounding.
    const scale = Math.min(pxW / stage.w, pxH / stage.h)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = "#050807"
    ctx.fillRect(0, 0, pxW, pxH)
    ctx.setTransform(scale, 0, 0, scale, (pxW - stage.w * scale) / 2, (pxH - stage.h * scale) / 2)
    renderCinema(ctx, frame, t, stage)
  }, [])

  const step = useCallback((now: number) => {
    const dt = Math.min(0.1, (now - lastPaintRef.current) / 1000)
    lastPaintRef.current = now
    if (playingRef.current) {
      posRef.current = Math.min(CINEMA_SECONDS, posRef.current + dt)
      const dec = Math.round(posRef.current * 10)
      if (dec !== Math.round((posRef.current - dt) * 10)) setDeciseconds(dec)
      cueAudio(posRef.current)
      if (posRef.current >= CINEMA_SECONDS) {
        playingRef.current = false
        setPlaying(false)
      }
    }
    paint(posRef.current)
    if (rafRef.current != null) rafRef.current = requestAnimationFrame(step)
  }, [paint])

  const startLoop = useCallback(() => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    lastPaintRef.current = performance.now()
    rafRef.current = requestAnimationFrame(step)
  }, [step])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(() => paint(mode === "card" ? CARD_TIME : posRef.current))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [mode, paint])

  useEffect(() => {
    if (loading || error) return
    if (mode === "card") {
      posRef.current = CARD_TIME
      setDeciseconds(Math.round(CARD_TIME * 10))
      paint(CARD_TIME)
      return
    }
    posRef.current = 0
    setDeciseconds(0)
    playingRef.current = true
    setPlaying(true)
    startLoop()
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error, mode])

  /* --------------------------------- audio ------------------------------- */

  const cueAudio = useCallback((t: number) => {
    const audio = audioRef.current
    if (!audio || Math.abs(t - lastCueRef.current) < 0.001) return
    const cues = [4.9, 5.6, 9.6, 16.6, 18.5, 19.0]
    const near = cues.findIndex((cue) => t >= cue && t < cue + 0.08)
    if (near >= 0 && near !== lastCueRef.current) {
      lastCueRef.current = near
      const osc = audio.createOscillator()
      const gain = audio.createGain()
      osc.type = near >= 4 ? "triangle" : "sine"
      osc.frequency.value = [220, 520, 340, 180, 660, 90][near] ?? 300
      gain.gain.setValueAtTime(0.0001, audio.currentTime)
      gain.gain.exponentialRampToValueAtTime(0.06, audio.currentTime + 0.01)
      gain.gain.exponentialRampToValueAtTime(0.0001, audio.currentTime + 0.18)
      osc.connect(gain).connect(audio.destination)
      osc.start()
      osc.stop(audio.currentTime + 0.2)
    }
  }, [])

  const toggleAudio = useCallback(async () => {
    if (audioOn) {
      await audioRef.current?.close().catch(() => undefined)
      audioRef.current = null
      setAudioOn(false)
      return
    }
    try {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!Ctor) {
        setStatus("Audio is not supported in this browser")
        return
      }
      const ctx = new Ctor()
      await ctx.resume().catch(() => undefined)
      audioRef.current = ctx
      setAudioOn(true)
      setStatus("Cue audio on")
    } catch {
      setStatus("Audio could not start")
    }
  }, [audioOn])

  /* -------------------------------- controls ----------------------------- */

  const restart = useCallback(() => {
    if (downloadingRef.current) return
    if (mode === "card") {
      setMode("cinematic")
      return
    }
    posRef.current = 0
    lastCueRef.current = -1
    setDeciseconds(0)
    playingRef.current = true
    setPlaying(true)
    if (rafRef.current == null) startLoop()
    paint(0)
  }, [mode, paint, startLoop])

  const togglePlay = useCallback(() => {
    if (downloadingRef.current || mode === "card") return
    if (playingRef.current) {
      playingRef.current = false
      setPlaying(false)
      return
    }
    if (posRef.current >= CINEMA_SECONDS) posRef.current = 0
    playingRef.current = true
    setPlaying(true)
    if (rafRef.current == null) startLoop()
  }, [mode, startLoop])

  /* -------------------------------- export ------------------------------- */

  const download = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = filename
    document.body.appendChild(anchor)
    anchor.click()
    document.body.removeChild(anchor)
    setTimeout(() => URL.revokeObjectURL(url), 4_000)
  }, [])

  const baseName = `replay-${trade.accountLabel}-${(trade.entryTime ?? "trade").slice(0, 10)}`

  const exportPng = useCallback(() => {
    const frame = frameRef.current
    if (!frame) return
    // Render the poster at the real 9:16 stage, independent of the on-screen box.
    const off = document.createElement("canvas")
    off.width = W
    off.height = H
    const ctx = off.getContext("2d")
    if (!ctx) {
      setStatus("PNG export failed")
      return
    }
    renderCinema(ctx, frame, CARD_TIME)
    off.toBlob((blob) => {
      if (!blob) {
        setStatus("PNG export failed")
        return
      }
      download(blob, `${baseName}.png`)
      setStatus(`Card PNG saved · ${sizeLabel(blob.size)} · ${W}×${H}`)
    }, "image/png")
  }, [baseName, download])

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
      const recorder = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 12_000_000 })
      recorderRef.current = recorder
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) chunksRef.current.push(event.data)
      }
      recorder.onstop = () => {
        stream.getTracks().forEach((track) => track.stop())
        streamRef.current = null
        if (closedRef.current) {
          chunksRef.current = []
          downloadingRef.current = false
          setRecording(false)
          return
        }
        void (async () => {
          const finish = () => {
            downloadingRef.current = false
            setRecording(false)
          }
          try {
            const blob = new Blob(chunksRef.current, { type: mime })
            chunksRef.current = []
            const ext = mime.includes("mp4") ? "mp4" : "webm"
            // A recorder that produced nothing useful must not report a size and
            // look like success: check the file the browser just wrote.
            const meta = await probeVideo(blob)
            if (closedRef.current) {
              finish()
              return
            }
            const usable = blob.size > 24_000 && meta != null && meta.played && meta.width > 0 && meta.height > 0
            if (!usable) {
              finish()
              setStatus(
                meta == null
                  ? `Recording could not be played back (${sizeLabel(blob.size)}) — saved the card PNG instead`
                  : `Recording came back ${sizeLabel(blob.size)} but did not play — saved the card PNG instead`,
              )
              exportPng()
              return
            }
            download(blob, `${baseName}.${ext}`)
            finish()
            const duration = meta.duration > 0.5 ? ` · ${meta.duration.toFixed(1)} s` : ""
            setStatus(`Saved ${ext.toUpperCase()} · ${sizeLabel(blob.size)} · ${meta.width}×${meta.height}${duration} · playback verified`)
          } catch {
            finish()
            setStatus("Recording could not be verified — saved the card PNG instead")
            exportPng()
          }
        })()
      }
      posRef.current = 0
      lastCueRef.current = -1
      playingRef.current = true
      setPlaying(true)
      if (rafRef.current == null) startLoop()
      // Timeslice: hand over chunks as they are produced, so a dropped final
      // flush cannot leave an empty file behind.
      recorder.start(250)
      setRecording(true)
      setStatus("Recording the cinematic…")
      setTimeout(() => {
        if (recorder.state !== "inactive") recorder.stop()
      }, CINEMA_SECONDS * 1000 + 500)
    } catch {
      const active = recorderRef.current
      if (active && active.state !== "inactive") {
        active.onstop = null
        active.ondataavailable = null
        try {
          active.stop()
        } catch {
          // The recorder may already have failed.
        }
      }
      streamRef.current?.getTracks().forEach((track) => track.stop())
      streamRef.current = null
      setRecording(false)
      downloadingRef.current = false
      setStatus("Recording failed — saved the card PNG instead")
      exportPng()
    }
  }, [baseName, download, exportPng, recording, startLoop])

  /* ------------------------------ modal shell ---------------------------- */

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose()
      if (event.key === " ") {
        event.preventDefault()
        togglePlay()
      }
    }
    window.addEventListener("keydown", onKey)
    const previous = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => {
      window.removeEventListener("keydown", onKey)
      document.body.style.overflow = previous
    }
  }, [onClose, togglePlay])

  useEffect(
    () => () => {
      closedRef.current = true
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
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

  const progress = mode === "card" ? 1 : Math.min(1, deciseconds / (CINEMA_SECONDS * 10))

  return (
    <div
      className="fixed inset-0 z-[120] flex flex-col bg-[#050807]/97 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-label={`Trade replay for ${trade.accountLabel} ${trade.strategyName}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !recording) onClose()
      }}
    >
      <div className="flex items-center justify-between gap-3 px-3 py-2 font-mono text-[11px] uppercase tracking-widest text-[#7b8a9d]">
        <span className="truncate">
          REPLAY · {trade.accountLabel} · {trade.displaySymbol} · {resolution.toUpperCase()} ·{" "}
          {mode === "card" ? "CARD" : playing ? "PLAYING" : "PAUSED"}
        </span>
        <button
          type="button"
          onClick={onClose}
          className="rounded-md border border-[#1e293b] bg-[#0f1420] px-3 py-1.5 text-[11px] font-bold text-[#cbd5e1] hover:border-[#2EF58A]/60 hover:text-white"
        >
          CLOSE
        </button>
      </div>

      <div className="relative min-h-0 w-full flex-1 overflow-hidden">
        <div className="absolute inset-0">
          <canvas ref={canvasRef} className="block h-full w-full bg-[#050807]" />
          {loading ? (
            <div className="absolute inset-0 flex items-center justify-center font-mono text-xs uppercase tracking-widest text-[#2EF58A]">
              Loading candles…
            </div>
          ) : null}
          {error ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-xl bg-[#050807]/94 px-6 text-center">
              <p className="font-mono text-[11px] font-bold uppercase tracking-widest text-[#FF4D64]">Replay unavailable</p>
              <p className="font-mono text-[11px] leading-relaxed text-[#cbd5e1]">{error}</p>
              <p className="font-mono text-[11px] text-[#7b8a9d]">No candles are invented to fill the gap.</p>
            </div>
          ) : null}
          {recording ? (
            <div className="absolute left-3 top-3 flex items-center gap-2 rounded-md bg-[#050807]/85 px-2 py-1 font-mono text-[11px] font-bold uppercase tracking-widest text-[#FF4D64]">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#FF4D64]" /> REC
            </div>
          ) : null}
        </div>
      </div>

      <div className="border-t border-[#1e293b] bg-[#080b10]/95 px-2 py-2">
        <div className="mx-auto flex max-w-3xl flex-col gap-1.5">
          <div className="h-1 w-full overflow-hidden rounded-full bg-[#12202c]">
            <div className="h-full rounded-full bg-gradient-to-r from-[#2EF58A] to-[#00f0ff]" style={{ width: `${Math.round(progress * 100)}%` }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider">
              <button type="button" onClick={restart} disabled={loading || Boolean(error) || recording} className="rounded-md border border-[#263449] bg-[#121826] px-2 py-1 text-[#cbd5e1] hover:border-[#2EF58A]/60 hover:text-white disabled:opacity-40">
                ⟲ Restart
              </button>
              <button type="button" onClick={togglePlay} disabled={loading || Boolean(error) || mode === "card" || recording} className="rounded-md border border-[#263449] bg-[#121826] px-2 py-1 text-[#cbd5e1] hover:border-[#2EF58A]/60 hover:text-white disabled:opacity-40">
                {playing ? "❚❚ Pause" : "▶ Play"}
              </button>
              <button type="button" onClick={() => void toggleAudio()} aria-pressed={audioOn} className={`rounded-md border px-2 py-1 ${audioOn ? "border-[#2EF58A]/60 bg-[#2EF58A]/10 text-[#2EF58A]" : "border-[#263449] bg-[#121826] text-[#7b8a9d] hover:text-white"}`}>
                {audioOn ? "🔊 Audio" : "🔇 Audio"}
              </button>
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[11px] font-bold uppercase tracking-wider">
              <div className="flex overflow-hidden rounded-md border border-[#263449]">
                {(["cinematic", "card"] as const).map((option) => (
                  <button
                    key={option}
                    type="button"
                    onClick={() => setMode(option)}
                    disabled={recording}
                    className={`px-2 py-1 ${mode === option ? "bg-[#2EF58A]/15 text-[#2EF58A]" : "bg-[#121826] text-[#7b8a9d] hover:text-white"}`}
                  >
                    {option === "cinematic" ? "Cinematic" : "Card"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void (mode === "card" ? exportPng() : exportVideo())}
                disabled={loading || Boolean(error) || recording}
                className="rounded-md border border-[#2EF58A]/50 bg-[#2EF58A]/10 px-2 py-1 text-[#2EF58A] hover:bg-[#2EF58A]/20 disabled:opacity-40"
              >
                ⤓ {mode === "card" ? "PNG" : recording ? "Recording…" : "Download"}
              </button>
            </div>
          </div>
          {notes.length ? (
            <div className="flex flex-col gap-0.5" aria-label="Replay data notes">
              {notes.map((note, index) => (
                <p
                  key={index}
                  className={`font-mono text-[9.5px] leading-relaxed ${
                    /no longer|instead|refus|shifted|unshifted/i.test(note)
                      ? "text-amber-300"
                      : "text-[#8fa0b8]"
                  }`}
                >
                  {note}
                </p>
              ))}
            </div>
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 font-mono text-[9.5px] uppercase tracking-wider text-[#94a3b8]">
            <span className="truncate">
              {trade.strategyName} · {trade.direction === "bullish" ? "LONG" : "SHORT"} ·{" "}
              {trade.entryPrice != null ? `entry ${trade.entryPrice.toFixed(2)}` : "no entry"} · risk {formatUsd(stake, { digits: 0 })}
            </span>
            <span className="truncate">{status ?? notes[0] ?? `source ${source || "…"}`}</span>
          </div>
          {trade.exitMode === "scale_out" ? (
            <p className="text-center font-mono text-[9.5px] leading-relaxed text-[#7dd3a8]" aria-label="Scale-out legs">
              Scale-out: {(trade.legs ?? []).map((leg) => `L${leg.leg} ${Math.round(leg.fraction * 100)}% @ ${leg.exitPrice.toFixed(2)} (${leg.pnlR >= 0 ? "+" : "−"}${Math.abs(leg.pnlR).toFixed(2)}R ${leg.exitReason})`).join(" · ") || "no legs filled yet"}
              {(trade.stopAdjustments ?? []).length ? ` · SL→ ${(trade.stopAdjustments ?? []).map((adj) => adj.toPrice.toFixed(2)).join(" → ")}` : ""}
            </p>
          ) : null}
          <p className="text-center font-mono text-[9px] leading-relaxed text-[#94a3b8]">
            Sizing: risk = 1% of equity ÷ (1.5×ATR stop distance + exit-slippage buffer). R is measured on the planned stop distance, so slipped fills can land slightly beyond ±1R / ±2R.
          </p>
        </div>
      </div>
    </div>
  )
}
