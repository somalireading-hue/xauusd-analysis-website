/**
 * Data-quality classification for the cTrader XAUUSD feed.
 *
 * Every source must report one of: healthy, delayed, stale, market-closed,
 * authentication-failed, provider-error, insufficient-history.
 *
 * Critical distinction: a successful API request is NOT proof of fresh market
 * data. A request can succeed while returning the same old candles because
 * the market is closed. Freshness is judged from the latest actual candle
 * timestamp against the market calendar — never from HTTP status alone.
 */

import type { DataQualityState } from "./types"

export interface FreshnessInput {
  /** Unix ms of the latest completed candle (bar-open time). */
  lastBarMs: number | null
  /** Unix ms of the last successful synchronization, if known. */
  lastSyncMs: number | null
  /** Evaluation time (Unix ms). */
  nowMs: number
  /** Completed candles available for the engine. */
  candleCount: number
  /** Minimum completed candles required before analysis is meaningful. */
  minCandles?: number
  /** Expected sync cadence in ms (default 60_000 for the 1-minute cron). */
  expectedIntervalMs?: number
}

export interface FreshnessResult {
  state: DataQualityState
  /** Age of the latest candle in ms (null when no candles). */
  candleAgeMs: number | null
  /** Whether the market is currently closed (weekend/overnight window). */
  marketClosed: boolean
  reasons: string[]
}

/**
 * Approximate XAUUSD spot market closure: Saturday (UTC) all day, Sunday
 * before 22:00 UTC, Friday after 21:00 UTC. Broker hours vary slightly;
 * this conservative window prevents false failure alerts on closures while
 * still flagging genuinely stale feeds during the trading week.
 */
export function isSpotMarketClosed(nowMs: number): boolean {
  const d = new Date(nowMs)
  const day = d.getUTCDay() // 0 Sun … 6 Sat
  const minutes = d.getUTCHours() * 60 + d.getUTCMinutes()
  // Christmas: brokers commonly suspend XAUUSD trading on December 25.
  // This is a conservative closure indicator, not broker-specific proof.
  if (d.getUTCMonth() === 11 && d.getUTCDate() === 25) return true
  if (day === 6) return true // Saturday
  if (day === 0 && minutes < 22 * 60) return true // Sunday before open
  if (day === 5 && minutes >= 21 * 60) return true // Friday after close
  return false
}

export function classifyFreshness(input: FreshnessInput): FreshnessResult {
  const minCandles = input.minCandles ?? 30
  const expected = input.expectedIntervalMs ?? 60_000
  const closed = isSpotMarketClosed(input.nowMs)

  if (input.candleCount < minCandles || input.lastBarMs == null) {
    return {
      state: "insufficient-history",
      candleAgeMs: null,
      marketClosed: closed,
      reasons: [
        `Only ${input.candleCount} completed candles available (minimum ${minCandles}).`,
      ],
    }
  }

  const candleAgeMs = input.nowMs - input.lastBarMs
  const syncAgeMs = input.lastSyncMs != null ? input.nowMs - input.lastSyncMs : null

  if (closed) {
    return {
      state: "market-closed",
      candleAgeMs,
      marketClosed: true,
      reasons: [
        "Market is closed (weekend/overnight window); the latest candle is the last trading bar, not a feed failure.",
      ],
    }
  }

  // Market open: freshness is judged by candle age, not by sync success.
  // A sync can succeed while returning identical old candles.
  if (candleAgeMs <= expected * 2.5) {
    return {
      state: "healthy",
      candleAgeMs,
      marketClosed: false,
      reasons: [`Latest candle is ${Math.round(candleAgeMs / 1000)}s old.`],
    }
  }
  if (candleAgeMs <= expected * 10) {
    return {
      state: "delayed",
      candleAgeMs,
      marketClosed: false,
      reasons: [
        `Latest candle is ${Math.round(candleAgeMs / 1000)}s old while the market is open.`,
        syncAgeMs != null
          ? `Last sync was ${Math.round(syncAgeMs / 1000)}s ago.`
          : "No sync timestamp recorded.",
      ],
    }
  }
  return {
    state: "stale",
    candleAgeMs,
    marketClosed: false,
    reasons: [
      `Latest candle is ${Math.round(candleAgeMs / 1000)}s old while the market is open — feed is stale.`,
      "A successful sync returning unchanged candles is not fresh market data.",
    ],
  }
}

/** True when the state permits directional analysis (not just display). */
export function allowsAnalysis(state: DataQualityState): boolean {
  return state === "healthy" || state === "delayed"
}
