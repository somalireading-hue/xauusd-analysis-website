/**
 * Market-data freshness classification for the FPT panel.
 *
 * States are derived from REAL candle timestamps plus the actual New York
 * market calendar (via nyWallParts — automatic EST/EDT handling, no hardcoded
 * offsets). A feed is never called LIVE merely because its last candle falls
 * inside a session window: LIVE requires a freshly closed bar while the
 * market is actually open.
 *
 * XAU/USD spot trading week (New York wall time): Sunday 18:00 -> Friday
 * 17:00, with a daily break Mon-Thu 17:00-18:00.
 */

import { nyWallParts } from "./module2"

export type FptMarketState = "LIVE" | "DELAYED" | "STALE" | "MARKET CLOSED" | "HISTORICAL"

/** True when the spot market is closed at `nowSec` according to the NY calendar. */
export function isSpotMarketClosedNy(nowSec: number): boolean {
  const p = nyWallParts(nowSec)
  if (p.weekday === 6) return true // Saturday
  if (p.weekday === 0) return p.hour < 18 // Sunday before the 18:00 reopen
  if (p.weekday === 5) return p.hour >= 17 // Friday at/after the 17:00 close
  return p.hour === 17 // Mon-Thu daily break 17:00-18:00
}

export function fptMarketState(args: {
  /** Start time of the latest loaded bar, or null when no bars are loaded. */
  lastBarTime: number | null
  /** Loaded bar interval in seconds (e.g. 300 for the 5m spot feed). */
  intervalSec: number
  nowSec: number
  /** True when the user is inspecting a past session rather than the latest one. */
  viewingHistorical: boolean
}): FptMarketState {
  if (args.viewingHistorical) return "HISTORICAL"
  if (args.lastBarTime == null) return "STALE"
  if (isSpotMarketClosedNy(args.nowSec)) return "MARKET CLOSED"
  const interval = Math.max(1, args.intervalSec)
  const ageSec = args.nowSec - args.lastBarTime
  // LIVE: the latest closed bar ended within ~2 intervals (+2 min slack).
  if (ageSec <= 2 * interval + 120) return "LIVE"
  // DELAYED: bars are arriving but behind (up to an hour old).
  if (ageSec <= 3600) return "DELAYED"
  return "STALE"
}
