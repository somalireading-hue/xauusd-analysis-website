"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"

type ScanFeedback = { kind: "running" | "ok" | "skipped" | "error"; message: string }

export default function RefreshButton({ interval, adminConfigured }: { interval: string; adminConfigured: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<ScanFeedback | null>(null)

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

      const intervals: any[] = Array.isArray(data?.intervals) ? data.intervals : []
      const errors = intervals.filter((r) => r?.status === "error" || r?.error).map((r) => r.error as string)
      const expected = 4 // GC=F and XAU/USD, each at 1H and 4H.
      const allOk = intervals.length === expected && intervals.every((r) => r?.status === "ok")
      const allSkipped = intervals.length === expected && intervals.every((r) => r?.status === "skipped")
      const noErrors = intervals.length === expected && intervals.every((r) => r?.status === "ok" || r?.status === "skipped")
      const err = errors[0] ?? data?.error

      if (!resp.ok || !noErrors) {
        setFeedback({ kind: "error", message: String(err ?? `scan failed (HTTP ${resp.status})`).slice(0, 240) })
      } else if (allOk && intervals.some((row) => row?.confirmed)) {
        setFeedback({
          kind: "ok",
          message: intervals.map((row) => `${row.symbol ?? (row.source === "spot" ? "XAU/USD" : "GC=F")} ${row.interval}: ${row.note ?? "saved"}`).join(" · ").slice(0, 500),
        })
      } else if (allOk) {
        const inserted = intervals.reduce((sum, row) => sum + Number(row?.paper?.inserted ?? 0), 0)
        const activated = intervals.reduce((sum, row) => sum + Number(row?.paper?.activated ?? 0), 0)
        const closed = intervals.reduce((sum, row) => sum + Number(row?.paper?.closed ?? 0), 0)
        const expired = intervals.reduce((sum, row) => sum + Number(row?.paper?.expired ?? 0), 0)
        const forming = intervals.reduce((sum, row) => sum + Number(row?.paper?.excludedIncomplete ?? 0), 0)
        const journal = inserted || activated || closed || expired
          ? ` · paper +${inserted} / active ${activated} / closed ${closed} / expired ${expired}`
          : ""
        setFeedback({ kind: "ok", message: `✓ rescanned both markets and intervals${journal} · ${forming} forming row(s) excluded` })
      } else {
        const notes = intervals.map((row) => `${row.symbol ?? (row.source === "spot" ? "XAU/USD" : "GC=F")} ${row.interval}: ${row.status === "ok" ? "saved" : row.note ?? "skipped"}`).join(" · ")
        setFeedback({
          kind: "skipped",
          message: allSkipped ? `No new scan needed — ${notes}` : `Partial refresh — ${notes}`,
        })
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

  const busyLabel = busy ? "Scanning…" : "Run scan"
  const noteClass =
    feedback?.kind === "ok" ? "run-scan-ok" : feedback?.kind === "skipped" ? "run-scan-skip" : "run-scan-error"

  return (
    <div className="run-scan">
      <button type="button" onClick={run} disabled={busy || !adminConfigured} aria-label="Run scan now">
        {busyLabel}
      </button>
      {feedback ? (
        <span className={noteClass} role={feedback.kind === "error" ? "alert" : undefined}>
          {feedback.message}
        </span>
      ) : null}
      <span className="run-scan-note">
        {adminConfigured ? "GC=F + XAU/USD · 1H/4H · admin key · 20s cooldown" : "Set STRATEGY_ADMIN_KEY to enable manual scans"}
      </span>
    </div>
  )
}
