import { NextResponse } from "next/server"

import { readCtraderAnalysisBars, readCtraderM1Bars, readCtraderM5Bars } from "@/lib/ctraderSpot"
import { readFuturesCandles } from "@/lib/candle-store"
import { getAnonClient } from "@/lib/supabase"
import {
  intervalMsOf,
  isNativeSpotReplay,
  replayIntervalOf,
  seriesCoversWindow,
  seriesRangeLabel,
  type ReplayBar,
} from "@/lib/replayModel"

/**
 * GET /api/trade-replay?symbol=GC=F&interval=1h&entry=…&exit=…&resolution=1m
 *
 * Closed candles for one replay, at the finest resolution whose series
 * actually COVERS the trade's window [entry, exit]. Read-only, anon client,
 * no-store: a cached feed in a "replay" is a fake replay.
 *
 * Coverage rule (the fix for the "giant candle" bug): a series is eligible
 * only when it contains the entry bar (and the exit bar for a closed trade).
 * The finest cache is trusted by COVERAGE, not mere availability — the 1m
 * cache starts 2026-12-24 18:35, so a Dec-23 spot trade must fall through to
 * its native 1H series. If no series covers the window the route REFUSES
 * with the ranges it tried; it never substitutes the most recent bars.
 *
 * Ladder (never a silent upsample):
 *   1. the trade's own instrument at sub-hourly resolutions, finest first
 *      (1m / 5m / 15m for 1H trades), but ONLY while the trade window stays
 *      readable (<= 260 bars): a 13-hour trade at 1m is ~800 one-minute
 *      candles the cinema flashes past, and its exit minute towers over the
 *      zoomed view like a giant candle. Coarser covering series win instead.
 *   2. the trade's own instrument at the trade's interval
 *   3. spot at a readable sub-hourly resolution, shifted onto the futures
 *      basis at the entry (futures trades only), and SAID SO in `notes`
 *   4. spot at the trade's own interval
 * A native spot trade never reads or aligns a GC=F series.
 */

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 30

const DATA_LIMIT = 2000
const MAX_WINDOW_BARS = 1500
/** Readable-window cap for sub-hourly series (see ladder step 1 above). */
const MAX_SUB_BARS = 260
const LEAD_BARS = 30

type Res = "1m" | "5m" | "15m"

function json(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

function parseMs(value: string | null): number | null {
  const ms = value ? Date.parse(value) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

function iso(ms: number | null): string {
  return ms == null ? "—" : new Date(ms).toISOString().slice(0, 16).replace("T", " ")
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
  const fineness: Res[] = interval === "4h" ? ["5m", "15m"] : ["1m", "5m", "15m"]
  const resolution: Res = (fineness as string[]).includes(requestedRes) ? (requestedRes as Res) : fineness[0]
  // Preferred resolution first, then the rest of the ladder finest→coarsest.
  const candidates: Res[] = [...new Set([resolution, ...fineness])]

  const entryMs = parseMs(url.searchParams.get("entry"))
  const exitMs = parseMs(url.searchParams.get("exit"))
  const intervalMs = intervalMsOf(interval)
  const stepFor = (res: string): number =>
    res === "1m" ? 60_000 : res === "5m" ? 300_000 : res === "15m" ? 900_000 : intervalMs

  const sortedOf = (bars: ReplayBar[]): ReplayBar[] => bars.slice().sort((a, b) => a.t - b.t)
  const covers = (bars: ReplayBar[], res: string): boolean =>
    seriesCoversWindow(sortedOf(bars), entryMs, exitMs, stepFor(res))
  /** Bars the replay window would contain at this resolution. */
  const windowCount = (bars: ReplayBar[], res: string): number => {
    const sorted = sortedOf(bars)
    if (!sorted.length) return 0
    const stepMs = stepFor(res)
    const lo = (entryMs ?? sorted[0].t) - LEAD_BARS * stepMs
    const hi = Math.min(exitMs ?? sorted[sorted.length - 1].t, sorted[sorted.length - 1].t) + 2 * stepMs
    return sorted.filter((bar) => bar.t >= lo && bar.t <= hi).length
  }
  /** A sub-hourly series is replayable only if it covers AND stays readable. */
  const usableSub = (bars: ReplayBar[], res: string): boolean =>
    covers(bars, res) && windowCount(bars, res) <= MAX_SUB_BARS

  const notes: string[] = []
  const tried: string[] = []
  let bars: ReplayBar[] = []
  let source = "unknown"
  let usedResolution: string = resolution
  let chosen = false

  const refusal = () =>
    json(
      {
        ok: false,
        error:
          `No cached candle series covers this trade's window (entry ${iso(entryMs)} → exit ${exitMs == null ? "open / latest bar" : iso(exitMs)} UTC). ` +
          `Tried: ${tried.join("; ") || "nothing available"}. ` +
          `The replay refuses to substitute bars from another window.`,
        notes,
        interval,
        intervalMs,
      },
      200,
    )

  // A spot trade must never read or align a GC=F series; its only evidence
  // is native spot bars (steps 3–4 below). Futures trades walk the ladder.
  const nativeSpot = isNativeSpotReplay(symbol)
  let nativeFutures: ReplayBar[] | null = null
  const getNativeFutures = async (): Promise<ReplayBar[]> => {
    if (nativeFutures == null) nativeFutures = await futuresBars(supabase, symbol, interval)
    return nativeFutures
  }

  // 1 + 2: the futures series the trade actually traded — finest covering
  // resolution first, but only while the window stays readable.
  if (!nativeSpot) {
    for (const res of candidates) {
      const sub = await futuresBars(supabase, symbol, res)
      tried.push(`futures ${res}: ${seriesRangeLabel(sortedOf(sub))}`)
      if (usableSub(sub, res)) {
        bars = sub
        usedResolution = res
        source = `futures:${res}`
        chosen = true
        break
      }
      if (covers(sub, res)) {
        tried.push(`futures ${res}: covers but ${windowCount(sub, res)} bars in window — too fine to replay readably`)
      }
    }
    if (!chosen) {
      const nat = await getNativeFutures()
      tried.push(`futures ${interval}: ${seriesRangeLabel(sortedOf(nat))}`)
      if (covers(nat, interval)) {
        bars = nat
        usedResolution = interval
        source = `futures:${interval}`
        chosen = true
        notes.push(`No readable cached ${symbol} sub-hourly series covers this trade's window — replaying the trade's own ${interval.toUpperCase()} candles.`)
      }
    }
  }

  // 3 + 4: the spot series, aligned onto the trade's basis (futures trades).
  if (!chosen) {
    const spotSub = await spotSubBars(supabase, resolution)
    tried.push(`cTrader spot ${resolution}: ${seriesRangeLabel(sortedOf(spotSub))}`)
    if (covers(spotSub, resolution)) {
      bars = spotSub
      usedResolution = resolution
      source = `ctrader-spot:${resolution}`
      chosen = true
      if (!nativeSpot) {
        const offset = offsetAt(await getNativeFutures(), spotSub, entryMs)
        if (offset != null) {
          bars = alignToBasis(spotSub, offset)
          notes.push(
            `No covering ${symbol} ${resolution} series — drawing the cTrader spot ${resolution} path shifted onto the futures basis at the entry (${offset >= 0 ? "+" : ""}${offset.toFixed(2)}).`,
          )
        } else {
          notes.push("Spot path shown unshifted: no futures bar close enough to the entry to measure the basis.")
        }
      }
    } else {
      const spotNative = await spotNativeBars(supabase, interval)
      tried.push(`cTrader spot ${interval}: ${seriesRangeLabel(sortedOf(spotNative))}`)
      if (covers(spotNative, interval)) {
        bars = spotNative
        usedResolution = interval
        source = `ctrader-spot:${interval}`
        chosen = true
        notes.push(`No spot ${resolution} series covers this trade's window — replaying spot ${interval.toUpperCase()} candles.`)
      }
    }
  }

  if (!chosen || !bars.length) return refusal()
  if (nativeSpot && source.startsWith("ctrader-spot:")) {
    notes.push("Native closed cTrader spot bars; no futures price alignment or substitution.")
  }

  const sorted = sortedOf(bars)
  const lastMs = sorted[sorted.length - 1].t
  const anchorEntry = entryMs ?? sorted[0].t
  const anchorExit = Math.min(exitMs ?? lastMs, lastMs)
  const stepMs = stepFor(usedResolution)

  const window = sorted.filter((bar) => bar.t >= anchorEntry - LEAD_BARS * stepMs && bar.t <= anchorExit + 2 * stepMs)
  // Coverage was proven above, so the window contains the entry bar. If a
  // future change breaks that invariant, refuse rather than substitute.
  if (!window.length) return refusal()
  const finalWindow = window.length > MAX_WINDOW_BARS ? window.slice(-MAX_WINDOW_BARS) : window

  return json({
    ok: true,
    symbol,
    source,
    interval,
    resolution: usedResolution,
    intervalMs,
    fromMs: finalWindow[0].t,
    toMs: finalWindow[finalWindow.length - 1].t,
    bars: finalWindow,
    notes,
  })
}
