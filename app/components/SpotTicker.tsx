"use client"

import { useEffect, useState } from "react"

export default function SpotTicker({
  latest,
  prev,
  time,
}: {
  latest: number | null
  prev: number | null
  time: string | null
}) {
  const [flash, setFlash] = useState<"up" | "down" | null>(null)

  useEffect(() => {
    if (latest == null || prev == null || latest === prev) return
    setFlash(latest > prev ? "up" : "down")
    const t = setTimeout(() => setFlash(null), 1200)
    return () => clearTimeout(t)
  }, [latest, prev])

  if (latest == null) {
    return (
      <div className="spot-ticker" aria-label="XAU/USD chart candle price">
        <span className="spot-label">XAU/USD · CHART</span>
        <span className="spot-price">— —</span>
      </div>
    )
  }

  const delta = prev == null ? 0 : latest - prev
  const pct = prev == null || prev === 0 ? 0 : (delta / prev) * 100
  const up = delta >= 0

  return (
    <div className="spot-ticker" data-dir={up ? "up" : "down"} data-flash={flash ?? ""} aria-label="XAU/USD chart candle price">
      <span className="spot-label">XAU/USD · CHART</span>
      <span className="spot-price">${latest.toFixed(2)}</span>
      <span className={`spot-delta ${up ? "up" : "down"}`}>
        {up ? "▲" : "▼"} {Math.abs(delta).toFixed(2)} ({Math.abs(pct).toFixed(2)}%)
      </span>
      {time ? <span className="spot-sync" title={time}>{time}</span> : null}
    </div>
  )
}
