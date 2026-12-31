"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"
import { buildScanFeedback, type ScanFeedbackSummary } from "@/lib/runFeedback"

const NOTE_CLASSES: Record<ScanFeedbackSummary["kind"], string> = {
  ok: "run-scan-ok",
  skipped: "run-scan-skip",
  error: "run-scan-error",
}

/** Status note for manual scans; rendered outside the button's flex row so it wraps on its own line on phones. */
export function ScanFeedbackNote({ feedback }: { feedback: ScanFeedbackSummary }) {
  return (
    <span
      className={`${NOTE_CLASSES[feedback.kind]} run-scan-feedback`}
      role={feedback.kind === "error" ? "alert" : "status"}
      title={feedback.details}
    >
      {feedback.message}
    </span>
  )
}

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
      if (resp.status === 401) {
        // Wrong key: say so plainly. The cached key was already discarded by
        // fetchWithStrategyAdmin, so the next press asks again. The key
        // itself is never stored beyond this tab's memory or shown anywhere.
        setFeedback({
          kind: "error",
          message: "Admin key incorrect — scan not run. Press Run spot scan and enter the correct key.",
        })
      } else if (resp.status === 503) {
        setFeedback({
          kind: "error",
          message: "Manual scans are not enabled on the server (admin key not configured).",
        })
      } else {
        setFeedback(buildScanFeedback(resp.ok, resp.status, data))
      }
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

  const busyLabel = busy ? "Scanning…" : "Run spot scan"

  return (
    <>
      <div className="run-scan">
        <button
          type="button"
          onClick={run}
          disabled={busy || !adminConfigured}
          aria-label="Run XAU/USD spot scan now"
          title={adminConfigured ? "Run a verified XAU/USD spot scan (20s cooldown)" : "Manual scans are restricted to administrators (STRATEGY_ADMIN_KEY on the server)"}
        >
          {busyLabel}
        </button>
        <span className="run-scan-note">
          {adminConfigured ? "XAU/USD spot only · 1H/4H · 20s cooldown" : "Manual scans restricted to administrators"}
        </span>
      </div>
      {feedback ? <ScanFeedbackNote feedback={feedback} /> : null}
    </>
  )
}
