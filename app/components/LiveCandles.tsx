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

// One 1h and one 4h history request cost two Twelve Data credits per cycle.
// 60s keeps display history fresh while staying well inside provider minute budgets.
const REFRESH_MS = 60_000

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

  // Pick up fresh server-rendered history when router.refresh() reloads it.
  useEffect(() => {
    setData(initialData)
  }, [initialData])

  useEffect(() => {
    let active = true
    const refreshIntervals = async (targets: readonly LiveCandleInterval[]) => {
      if (!targets.length) return
      const rows = await Promise.all(targets.map((interval) => fetchLiveCandle(interval)))
      if (!active) return
      setData((previous) => {
        const next: LiveCandleMap = { ...previous }
        targets.forEach((interval, index) => {
          next[interval] = rows[index]
        })
        return next
      })
    }

    // Server render already fetched these histories moments ago; only fetch on
    // mount what the server could not supply instead of doubling provider calls.
    const missing = LIVE_CANDLE_INTERVALS.filter((interval) => !initialData[interval])
    void refreshIntervals(missing)

    const timer = window.setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return
      void refreshIntervals(LIVE_CANDLE_INTERVALS)
    }, REFRESH_MS)
    return () => {
      active = false
      window.clearInterval(timer)
    }
    // Mount once; fresh server payloads arrive through the initialData effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return <LiveCandleContext.Provider value={{ data }}>{children}</LiveCandleContext.Provider>
}
