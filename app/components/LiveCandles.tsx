"use client"

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react"
import {
  LIVE_CANDLE_INTERVALS,
  normalizeLiveCandle,
  unavailableLiveCandle,
  type LiveCandleInterval,
  type LiveCandleMap,
  type LiveCandlePayload,
} from "@/lib/liveCandleModel"

const REFRESH_MS = 30_000

export interface LiveCandleState {
  data: LiveCandleMap
}

const LiveCandleContext = createContext<LiveCandleState | null>(null)

export function useOptionalLiveCandleState(): LiveCandleState | null {
  return useContext(LiveCandleContext)
}

async function fetchLiveCandle(
  interval: LiveCandleInterval,
): Promise<LiveCandlePayload> {
  try {
    // Charts and PO3 need validated history, never provisional engine output.
    const query = new URLSearchParams({ interval, history: "1" })
    const response = await fetch(`/api/live-candle?${query}`, { cache: "no-store" })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return normalizeLiveCandle(await response.json(), interval)
  } catch {
    // Never keep showing an old forming candle as though it were still live.
    return unavailableLiveCandle(interval, "Live candle refresh failed")
  }
}

/** One shared read-only poller; official persistence never consumes it. */
export function LiveCandleProvider({
  initialData = {},
  children,
}: {
  initialData?: LiveCandleMap
  children: ReactNode
}) {
  const [data, setData] = useState<LiveCandleMap>(initialData)

  useEffect(() => {
    let active = true
    const refresh = async () => {
      const rows = await Promise.all(LIVE_CANDLE_INTERVALS.map((interval) =>
        fetchLiveCandle(interval),
      ))
      if (!active) return
      setData({
        "1h": rows[0],
        "4h": rows[1],
      })
    }

    void refresh()
    const timer = window.setInterval(refresh, REFRESH_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [])

  return <LiveCandleContext.Provider value={{ data }}>{children}</LiveCandleContext.Provider>
}
