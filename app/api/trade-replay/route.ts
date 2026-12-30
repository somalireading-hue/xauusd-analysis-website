import { NextResponse } from "next/server"

import { readCtraderAnalysisBars, readCtraderM1Bars, readCtraderM5Bars } from "@/lib/ctraderSpot"
import { readFuturesCandles } from "@/lib/candle-store"
import { getAnonClient } from "@/lib/supabase"
import { intervalMsOf, isNativeSpotReplay, replayIntervalOf, type ReplayBar } from "@/lib/replayModel"

/**
 * GET /api/trade-replay?symbol=GC=F&interval=1h&entry=…&exit=…&resolution=1m
 *
 * Closed candles for one replay, at the finest resolution the cache actually
 * holds. Read-only, anon client, no-store: a cached feed in a "replay" is a
 * fake replay.
 *
 * Resolution ladder (never a silent upsample):
 *   1. futures at the requested resolution (1m / 5m / 15m)
 *   2. futures at the trade's own interval
 *   3. spot at the requested resolution, shifted onto the futures basis at the
 *      entry, and SAID SO in `notes`
 *   4. spot at the trade's own interval
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

const DATA_LIMIT = 2000
const MAX_WINDOW_BARS = 1500
const LEAD_BARS = 30

type Res = "1m" | "5m" | "15m"

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

function parseMs(value: string | null): number | null {
  const ms = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

function toBars(rows: Array<{ time: number | string; open: unknown; high: unknown; low: unknown; close: unknown }>, seconds: boolean): ReplayBar[] {
  return rows
    .map((row) => ({
      t: seconds ? Number(row.time) * 1000 : Date.parse(String(row.time)),
      o: Number(row.open),
      h: Number(row.high),
      l: Number(row.low),
      c: Number(row.close),
    }))
    .filter((bar) => Number.isFinite(bar.t) && [bar.o, bar.h, bar.l, bar.c].every((v) => Number.isFinite(v) && v > 0))
}

async function futuresBars(supabase: any, symbol: string, interval: string): Promise<ReplayBar[]> {
  const read = await readFuturesCandles(supabase, symbol, interval, Date.now(), DATA_LIMIT)
  return toBars((read.candles ?? []) as any[], false)
}

async function spotSubBars(supabase: any, res: Res): Promise<ReplayBar[]> {
  const now = Date.now()
  if (res === "1m") {
    const read = await readCtraderM1Bars(supabase, DATA_LIMIT)
    return toBars((read.bars ?? []) as any[], true).filter((bar) => bar.t + 60_000 <= now)
  }
  if (res === "5m") {
    const read = await readCtraderM5Bars(supabase, now, DATA_LIMIT)
    return toBars((read.bars ?? []) as any[], true)
  }
  const read = await readCtraderAnalysisBars(supabase, "M15", DATA_LIMIT)
  return toBars((read.bars ?? []) as any[], true).filter((bar) => bar.t + 900_000 <= now)
}

async function spotNativeBars(supabase: any, interval: string): Promise<ReplayBar[]> {
  const { readCtraderSpotClosedBars } = await import("@/lib/ctraderSpot")
  const read = await readCtraderSpotClosedBars(supabase, interval === "4h" ? "4h" : "1h", Date.now(), DATA_LIMIT)
  return toBars((read.bars ?? []) as any[], true)
}

/** Shift a spot series onto the futures basis measured at the entry. */
function alignToBasis(bars: ReplayBar[], offset: number): ReplayBar[] {
  if (!Number.isFinite(offset) || Math.abs(offset) < 1e-9) return bars
  return bars.map((bar) => ({ t: bar.t, o: bar.o + offset, h: bar.h + offset, l: bar.l + offset, c: bar.c + offset }))
}

function offsetAt(futures: ReplayBar[], spot: ReplayBar[], entryMs: number | null): number | null {
  if (!futures.length || !spot.length) return null
  const target = entryMs ?? futures[futures.length - 1].t
  const nearest = (series: ReplayBar[]) =>
    series.reduce((best, bar) => (Math.abs(bar.t - target) < Math.abs(best.t - target) ? bar : best), series[0])
  const f = nearest(futures)
  const s = nearest(spot)
  if (Math.abs(f.t - s.t) > 2 * 3_600_000) return null
  return f.c - s.c
}

export async function GET(request: Request) {
  const supabase = getAnonClient()
  if (!supabase) return json({ ok: false, error: "Supabase is not configured" }, 500)

  const url = new URL(request.url)
  const symbol = (url.searchParams.get("symbol") || "GC=F").trim()
  const requestedInterval = url.searchParams.get("interval")
  const interval = replayIntervalOf(requestedInterval)
  if (!interval) {
    return json(
      { ok: false, error: `Unsupported replay interval "${requestedInterval}" — the replay only draws closed 1H and 4H bars.`, interval: null },
      400,
    )
  }

  const requestedRes = (url.searchParams.get("resolution") || "").toLowerCase()
  const ladder: Res[] = interval === "4h" ? ["15m", "5m"] : ["1m", "5m"]
  const resolution: Res = (ladder as string[]).includes(requestedRes) ? (requestedRes as Res) : ladder[0]

  const entryMs = parseMs(url.searchParams.get("entry"))
  const exitMs = parseMs(url.searchParams.get("exit"))
  const intervalMs = intervalMsOf(interval)

  const notes: string[] = []
  let bars: ReplayBar[] = []
  let source = "unknown"
  let usedResolution: string = resolution

  // 1 + 2: the futures series the trade actually traded. A spot trade must
  // never read or align a GC=F series; its only evidence is native spot bars.
  const nativeSpot = isNativeSpotReplay(symbol)
  const native = nativeSpot ? [] : await futuresBars(supabase, symbol, interval)
  if (!nativeSpot) {
    const sub = await futuresBars(supabase, symbol, resolution)
    if (sub.length) {
      bars = sub
      source = `futures:${resolution}`
    } else if (native.length) {
      bars = native
      usedResolution = interval
      source = `futures:${interval}`
      notes.push(`No cached ${symbol} ${resolution} bars — replaying the trade's own ${interval.toUpperCase()} candles.`)
    }
  }

  // 3 + 4: the spot series, aligned onto the trade's basis.
  if (!bars.length) {
    const spotSub = await spotSubBars(supabase, resolution)
    if (spotSub.length) {
      bars = spotSub
      usedResolution = resolution
      source = `ctrader-spot:${resolution}`
      if (!nativeSpot && native.length) {
        const offset = offsetAt(native, spotSub, entryMs)
        if (offset != null) {
          bars = alignToBasis(spotSub, offset)
          notes.push(
            `No ${symbol} ${resolution} bars cached — drawing the cTrader spot ${resolution} path shifted onto the futures basis at the entry (${offset >= 0 ? "+" : ""}${offset.toFixed(2)}).`,
          )
        } else {
          notes.push("Spot path shown unshifted: no futures bar close enough to the entry to measure the basis.")
        }
      }
    } else {
      const spotNative = await spotNativeBars(supabase, interval)
      if (spotNative.length) {
        bars = spotNative
        usedResolution = interval
        source = `ctrader-spot:${interval}`
        notes.push(`No spot ${resolution} bars — replaying spot ${interval.toUpperCase()} candles.`)
      }
    }
  }

  if (!bars.length) {
    return json({ ok: false, error: "No cached candles for this trade window", notes, interval, intervalMs }, 200)
  }
  if (nativeSpot && source.startsWith("ctrader-spot:")) {
    notes.push("Native closed cTrader spot bars; no futures price alignment or substitution.")
  }

  const sorted = bars.slice().sort((a, b) => a.t - b.t)
  const lastMs = sorted[sorted.length - 1].t
  const anchorEntry = entryMs ?? sorted[0].t
  const anchorExit = Math.min(exitMs ?? lastMs, lastMs)
  const stepMs = usedResolution === "1m" ? 60_000 : usedResolution === "5m" ? 300_000 : usedResolution === "15m" ? 900_000 : intervalMs

  let window = sorted.filter((bar) => bar.t >= anchorEntry - LEAD_BARS * stepMs && bar.t <= anchorExit + 2 * stepMs)
  if (!window.length) {
    window = sorted.slice(-Math.min(MAX_WINDOW_BARS, 200))
    notes.push("The trade's window is no longer in the cached candles; showing the most recent bars instead.")
  }
  if (window.length > MAX_WINDOW_BARS) window = window.slice(-MAX_WINDOW_BARS)

  return json({
    ok: true,
    symbol,
    source,
    interval,
    resolution: usedResolution,
    intervalMs,
    fromMs: window[0].t,
    toMs: window[window.length - 1].t,
    bars: window,
    notes,
  })
}
