/**
 * Client-side cTrader XAUUSD feed: history reads + Supabase Realtime
 * subscription on public.xauusd_candles (published to supabase_realtime in
 * migration 20261224000015). Reads go through the anon client — RLS grants
 * select-only access to this cached market data.
 *
 * The minute sync writes only rows that changed, so UPDATE events carry the
 * final close of a minute bar while INSERT events introduce a new bar.
 */

import { getAnonClient } from "./supabase"

export interface XauusdCandleRow {
  ts: string
  o: number
  h: number
  l: number
  c: number
  volume: number | null
  fetched_at?: string
}

export type XauusdCandleEventType = "INSERT" | "UPDATE"

export interface XauusdCandleEvent {
  type: XauusdCandleEventType
  row: XauusdCandleRow
}

export type XauusdFeedStatus = "connecting" | "live" | "offline"

/** Latest `limit` cTrader M1 candles, oldest-first (chart order). */
export async function fetchXauusdCandles(limit = 400): Promise<XauusdCandleRow[]> {
  const client = getAnonClient()
  if (!client) return []
  const { data, error } = await client
    .from("xauusd_candles")
    .select("ts,o,h,l,c,volume,fetched_at")
    .order("ts", { ascending: false })
    .limit(limit)
  if (error || !data) return []
  return (data as XauusdCandleRow[]).slice().reverse()
}

/**
 * Subscribe to live cTrader candle writes. Returns an unsubscribe function.
 * `onStatus` reports the channel lifecycle for a live/offline badge.
 */
export function subscribeXauusdCandles(
  onEvent: (event: XauusdCandleEvent) => void,
  onStatus?: (status: XauusdFeedStatus) => void,
): () => void {
  const client = getAnonClient()
  if (!client) {
    onStatus?.("offline")
    return () => {}
  }

  onStatus?.("connecting")
  const channel = client
    .channel("xauusd-candles")
    .on(
      "postgres_changes",
      { event: "*", schema: "public", table: "xauusd_candles" },
      (payload) => {
        const eventType = payload.eventType
        const row = payload.new as XauusdCandleRow | null
        if (!row || typeof row.ts !== "string") return
        if (eventType !== "INSERT" && eventType !== "UPDATE") return
        onEvent({ type: eventType, row })
      },
    )
    .subscribe((status) => {
      if (status === "SUBSCRIBED") onStatus?.("live")
      else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
        onStatus?.("offline")
      } else {
        onStatus?.("connecting")
      }
    })

  return () => {
    void client.removeChannel(channel)
  }
}
