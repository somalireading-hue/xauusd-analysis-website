"use client"

import { useEffect, useState } from "react"

export default function SpotTicker({
  latest,
  prev,
  time,
  live = false,
  unavailableReason = null,
}: {
  latest: number | null
  prev: number | null
  time: string | null
  live?: boolean
  unavailableReason?: string | null
}) {
  const [flash, setFlash] = useState<"up" | "down" | null>(null)
  const label = live ? "XAU/USD · LIVE" : "XAU/USD · CHART"
  const ariaLabel = live ? "XAU/USD current price" : "XAU/USD chart candle price"

  useEffect(() => {
    if (latest == null || prev == null || latest === prev) return
    setFlash(latest > prev ? "up" : "down")
    const t = setTimeout(() => setFlash(null), 1200)
    return () => clearTimeout(t)
  }, [latest, prev])

  if (latest == null) {
    const status = unavailableReason ?? time
    return (
      <div className="spot-ticker" aria-label={ariaLabel}>
        <span className="spot-label">{label}</span>
        <span className="spot-price">— —</span>
        {status ? <span className="spot-sync">{status}</span> : null}
      </div>
    )
  }

  const delta = prev == null ? 0 : latest - prev
  const pct = prev == null || prev === 0 ? 0 : (delta / prev) * 100
  const up = delta >= 0
  const formatted = latest.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })

  return (
    <div className="spot-ticker" data-dir={up ? "up" : "down"} data-flash={flash ?? ""} aria-label={ariaLabel}>
      <span className="spot-label">{label}</span>
      <span className="spot-price">${formatted}</span>
      <span className={`spot-delta ${up ? "up" : "down"}`}>
        {up ? "▲" : "▼"} {Math.abs(delta).toFixed(2)} ({Math.abs(pct).toFixed(2)}%)
      </span>
      {time ? <span className="spot-sync" title={time}>{time}</span> : null}
    </div>
  )
}
