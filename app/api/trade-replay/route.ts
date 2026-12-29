import { NextResponse } from "next/server"

import { readCtraderSpotClosedBars } from "@/lib/ctraderSpot"
import { readFuturesCandles } from "@/lib/candle-store"
import { getAnonClient } from "@/lib/supabase"
import { intervalMsOf, replayIntervalOf, type ReplayBar } from "@/lib/replayModel"

/**
 * GET /api/trade-replay?symbol=GC=F&interval=1h&entry=…&exit=…
 *
 * Cached closed candles for one trade replay window. Read-only, anon client,
 * no-store: a cached candle feed in a "replay" is a fake replay.
 *
 * Honesty rules:
 *  - Only CLOSED cached bars are returned (the store's validator drops the
 *    forming bar), so the replay can never draw a future candle.
 *  - If the requested feed has no rows in the window we fall back to the other
 *    XAU/USD feed and SAY SO in `notes` — spot and futures prices differ, and a
 *    silent swap would make a futures P&L look wrong on a spot chart.
 *  - Missing timestamps are passed through untouched; the client reports gaps.
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

const DATA_LIMIT = 1000
const MAX_WINDOW_BARS = 400
const LEAD_BARS = 30

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

function parseMs(value: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

interface LoadedFeed {
  bars: ReplayBar[]
  source: string
  symbol: string
  note: string | null
}

async function loadFutures(supabase: any, symbol: string, interval: string): Promise<LoadedFeed> {
  const read = await readFuturesCandles(supabase, symbol, interval, Date.now(), DATA_LIMIT)
  const bars = (read.candles ?? [])
    .map((candle) => ({
      t: Date.parse(String(candle.time)),
      o: Number(candle.open),
      h: Number(candle.high),
      l: Number(candle.low),
      c: Number(candle.close),
    }))
    .filter((bar) => Number.isFinite(bar.t))
  return { bars, source: "futures", symbol, note: read.error }
}

async function loadSpot(supabase: any, interval: "1h" | "4h"): Promise<LoadedFeed> {
  const read = await readCtraderSpotClosedBars(supabase, interval, Date.now(), DATA_LIMIT)
  const bars = (read.bars ?? []).map((bar) => ({
    t: bar.time * 1000,
    o: Number(bar.open),
    h: Number(bar.high),
    l: Number(bar.low),
    c: Number(bar.close),
  }))
  return {
    bars,
    source: `ctrader:${read.environment ?? "unknown"}`,
    symbol: "XAU/USD",
    note: read.error,
  }
}

export async function GET(request: Request) {
  const supabase = getAnonClient()
  if (!supabase) return json({ ok: false, error: "Supabase is not configured" }, 500)

  const url = new URL(request.url)
  const symbol = (url.searchParams.get("symbol") || "GC=F").trim()
  const requestedInterval = url.searchParams.get("interval")
  const interval = replayIntervalOf(requestedInterval)
  if (!interval) {
    // Silently serving 1H bars for a 5m trade would draw candles that never
    // existed around that trade's entry — refuse instead of faking the window.
    return json(
      {
        ok: false,
        error: `Unsupported replay interval "${requestedInterval}" — the replay only draws closed 1H and 4H bars.`,
        interval: null,
      },
      400,
    )
  }
  const entryMs = parseMs(url.searchParams.get("entry"))
  const exitMs = parseMs(url.searchParams.get("exit"))
  const intervalMs = intervalMsOf(interval)

  const notes: string[] = []
  let feed: LoadedFeed | null = null

  if (symbol !== "XAU/USD") {
    const futures = await loadFutures(supabase, symbol, interval)
    if (futures.bars.length) feed = futures
    else if (futures.note) notes.push(`futures cache: ${futures.note}`)
  }

  if (!feed) {
    const spot = await loadSpot(supabase, interval)
    if (spot.bars.length) {
      feed = spot
      if (symbol !== "XAU/USD") {
        notes.push(
          `No ${symbol} ${interval.toUpperCase()} bars cached for this trade — replaying XAU/USD spot instead. Levels are the trade's own; the spot basis can differ.`,
        )
      }
    } else if (spot.note) {
      notes.push(`spot feed: ${spot.note}`)
    }
  }

  if (!feed || !feed.bars.length) {
    return json(
      {
        ok: false,
        error: "No cached candles for this trade window",
        notes,
        interval,
        intervalMs,
      },
      200,
    )
  }

  const sorted = feed.bars.sort((a, b) => a.t - b.t)
  const lastMs = sorted[sorted.length - 1].t
  const anchorEntry = entryMs ?? sorted[0].t
  const anchorExit = Math.min(exitMs ?? lastMs, lastMs)
  const fromMs = anchorEntry - LEAD_BARS * intervalMs
  const toMs = anchorExit + 2 * intervalMs

  let window = sorted.filter((bar) => bar.t >= fromMs && bar.t <= toMs)
  if (!window.length) {
    // The trade predates the cached window: return the tail so the modal can
    // say so honestly instead of drawing nothing.
    window = sorted.slice(-Math.min(MAX_WINDOW_BARS, 80))
    notes.push("The trade's window is no longer in the cached candles; showing the most recent bars instead.")
  }
  if (window.length > MAX_WINDOW_BARS) window = window.slice(-MAX_WINDOW_BARS)

  return json({
    ok: true,
    symbol: feed.symbol,
    source: feed.source,
    interval,
    intervalMs,
    fromMs: window[0].t,
    toMs: window[window.length - 1].t,
    bars: window,
    notes: [...notes, ...(feed.note ? [`feed: ${feed.note}`] : [])],
  })
}
