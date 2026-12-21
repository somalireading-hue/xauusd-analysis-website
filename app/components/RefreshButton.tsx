"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"
import { buildScanFeedback, type ScanFeedbackSummary } from "@/lib/runFeedback"

export default function RefreshButton({ interval, adminConfigured }: { interval: string; adminConfigured: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<ScanFeedbackSummary | null>(null)

  async function run() {
    if (busy) return
    setBusy(true)
    setFeedback(null)
    try {
      const resp = await fetchWithStrategyAdmin("/api/scan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ force: true }),
      })
      const data = await resp.json().catch(() => null)
      setFeedback(buildScanFeedback(resp.ok, resp.status, data))
    } catch (e) {
      setFeedback({
        kind: e instanceof AdminKeyCancelledError ? "skipped" : "error",
        message: e instanceof AdminKeyCancelledError ? e.message : String(e).slice(0, 240),
      })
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
      <button type="button" onClick={run} disabled={busy || !adminConfigured} aria-label="Run scan now">
        {busyLabel}
      </button>
      {feedback ? (
        <span className={noteClass} role={feedback.kind === "error" ? "alert" : undefined} title={feedback.details}>
          {feedback.message}
        </span>
      ) : null}
      <span className="run-scan-note">
        {adminConfigured ? "GC=F + XAU/USD · 1H/4H · admin key · 20s cooldown" : "Set STRATEGY_ADMIN_KEY to enable manual scans"}
      </span>
    </div>
  )
}
