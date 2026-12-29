"use client"

import { useEffect } from "react"

const KEY = "xauusd-build-id"

/**
 * Reloads the tab once when a new deployment takes over.
 *
 * Next ships content-hashed chunks, so a *reload* always lands on the new
 * build — but a tab that is never reloaded keeps executing the old bundle.
 * This watches the deployment id and does that reload for the user.
 */
export default function BuildGuard({ build }: { build: string }) {
  useEffect(() => {
    if (!build || build === "local") return
    let stopped = false

    const current = () => {
      try {
        return window.sessionStorage.getItem(KEY)
      } catch {
        return null
      }
    }
    const remember = (id: string) => {
      try {
        window.sessionStorage.setItem(KEY, id)
      } catch {
        // private mode: fall back to reload-on-next-visit behaviour only
      }
    }

    if (!current()) remember(build)

    const check = async () => {
      try {
        const res = await fetch("/api/build-id", { cache: "no-store" })
        if (!res.ok) return
        const payload = (await res.json()) as { id?: unknown }
        const id = typeof payload.id === "string" ? payload.id : null
        if (!id || stopped || id === current()) return
        remember(id)
        window.location.reload()
      } catch {
        // offline or mid-deploy: try again on the next tick
      }
    }

    const timer = window.setInterval(() => void check(), 120_000)
    const onFocus = () => void check()
    window.addEventListener("focus", onFocus)
    document.addEventListener("visibilitychange", onFocus)
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.removeEventListener("focus", onFocus)
      document.removeEventListener("visibilitychange", onFocus)
    }
  }, [build])

  return null
}
