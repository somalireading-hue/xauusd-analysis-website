"use client"

import { useRouter } from "next/navigation"
import { useState } from "react"

export default function RefreshButton({ interval }: { interval: string }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [justRan, setJustRan] = useState(false)

  async function run() {
    if (busy) return
    setBusy(true)
    setError(null)
    setJustRan(false)
    try {
      const resp = await fetch("/api/scan", { method: "POST" })
      const data = await resp.json().catch(() => null)
      if (!resp.ok || !data?.ok) {
        const firstErr = data?.intervals?.find((r: any) => r?.error)?.error ?? data?.error ?? data?.note
        setError(firstErr ?? `scan failed (HTTP ${resp.status})`)
      } else {
        setJustRan(true)
      }
    } catch (e) {
      setError(String(e).slice(0, 200))
    } finally {
      setBusy(false)
      // Re-read the Supabase cache so freshly-written rows appear.
      router.refresh()
    }
  }

  return (
    <div className="run-scan">
      <button type="button" onClick={run} disabled={busy} aria-label="Run scan now">
        {busy ? "Scanning…" : "Run scan"}
      </button>
      {justRan ? <span className="run-scan-ok">✓ rescanned</span> : null}
      {error ? <span className="run-scan-error" role="alert">{error}</span> : null}
      <span className="run-scan-note">{interval} · scans both 1H/4H · 30-min guard</span>
    </div>
  )
}
