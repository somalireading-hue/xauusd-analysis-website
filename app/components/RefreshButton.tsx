"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"

type ScanFeedback = { kind: "running" | "ok" | "skipped" | "error"; message: string }

export default function RefreshButton({ interval }: { interval: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null)

  async function run() {
    if (busy) return
    setBusy(true)
    setFeedback(null)
    try {
      const resp = await fetch("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
      const data = await resp.json().catch(() => null)

      const intervals: any[] = Array.isArray(data?.intervals) ? data.intervals : []
      const errors = intervals.filter((r) => r?.error).map((r) => r.error as string)
      const allOk = intervals.length > 0 && intervals.every((r) => r?.status === "ok")
      const allSkipped = intervals.length > 0 && intervals.every((r) => r?.status === "skipped")
      const err = errors[0] ?? data?.error ?? data?.note

      if (allOk) {
        setFeedback({ kind: "ok", message: "✓ rescanned" })
      } else if (allSkipped) {
        // Honest: the user pressed Run scan but the data was still fresh —
        // never claim it refreshed when nothing was fetched.
        setFeedback({ kind: "skipped", message: "Already fresh — data recent" })
      } else if (err) {
        setFeedback({ kind: "error", message: String(err).slice(0, 240) })
      } else {
        setFeedback({ kind: "error", message: `scan failed (HTTP ${resp.status})` })
      }
    } catch (e) {
      setFeedback({ kind: "error", message: String(e).slice(0, 240) })
    } finally {
      setBusy(false)
      // Re-read the Supabase cache so freshly-written rows (or the freshest
      // existing ones) appear on screen.
      router.refresh()
    }
  }

  const busyLabel = busy ? "Scanning…" : "Run scan"
  const noteClass =
    feedback?.kind === "ok" ? "run-scan-ok" : feedback?.kind === "skipped" ? "run-scan-skip" : "run-scan-error"

  return (
    <div className="run-scan">
      <button type="button" onClick={run} disabled={busy} aria-label="Run scan now">
        {busyLabel}
      </button>
      {feedback ? (
        <span className={noteClass} role={feedback.kind === "error" ? "alert" : undefined}>
          {feedback.message}
        </span>
      ) : null}
      <span className="run-scan-note">{interval} · scans both 1H/4H · 20s cooldown</span>
    </div>
  )
}
