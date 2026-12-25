/**
 * Server-only cTrader spot backtest.
 *
 * Reads validated closed XAU/USD candles from cTrader database history
 * (lib/ctraderSpot.ts) and sends them to the Python service as a
 * source=cache + provider=ctrader backtest (compute-only spot mode — no
 * Twelve Data fetch, no futures fallback). The same nine walk-forward rule
 * accounts as the futures Strategy Lab are evaluated, but results are
 * returned to the caller only: this module writes NOTHING to Supabase.
 * In particular it never touches the ongoing paper journal
 * (paper_positions / paper_accounts, driven by save_strategy_scan) or the
 * persisted GC=F futures backtest tables. Spot results are hypothetical,
 * ephemeral, and identity-stamped XAU/USD/spot/ctrader end to end.
 */

import { readCtraderSpotCandles } from "./ctraderSpot"
import { getPythonServiceHeaders, getPythonServiceUrl } from "./service"
import type { BacktestTrade } from "./types"

export type SpotBacktestInterval = "1h" | "4h"

export interface SpotBacktestSummary {
  net_pnl?: number
  open_unrealized_pnl?: number
  total_return_pct?: number
  return_pct?: number
  closed_trades?: number
  open_trades?: number
  win_rate?: number
  profit_factor?: number | null
  gross_profit?: number
  gross_loss?: number
  max_drawdown_pct?: number
  [key: string]: unknown
}

export interface SpotBacktestAccountRow {
  strategy_id: string
  strategy_name?: string
  symbol?: string
  source?: string
  provider?: string
  interval?: string
  summary?: SpotBacktestSummary
  trades?: BacktestTrade[]
  [key: string]: unknown
}

export interface SpotBacktestSuccess {
  ok: true
  symbol: "XAU/USD"
  source: "spot"
  provider: "ctrader"
  interval: SpotBacktestInterval
  environment: string | null
  candleCount: number
  firstCandle: string
  lastCandle: string
  seconds?: number
  backtests: SpotBacktestAccountRow[]
}

export type SpotBacktestOutcome =
  | { status: number; body: SpotBacktestSuccess }
  | { status: number; body: { ok: false; error: string } }

const PYTHON_TIMEOUT_MS = 120_000
const MIN_CANDLES = 30

const fail = (status: number, error: string): SpotBacktestOutcome =>
  ({ status, body: { ok: false, error } })

export async function runSpotBacktest(
  client: any,
  interval: SpotBacktestInterval,
): Promise<SpotBacktestOutcome> {
  const read = await readCtraderSpotCandles(client, interval, Date.now(), 500)
  if (read.error) {
    return fail(502, `cTrader spot history unavailable: ${read.error}`)
  }
  const candles = read.candles
  if (candles.length < MIN_CANDLES) {
    return fail(422, `Only ${candles.length} validated closed cTrader ${interval} candles in database (need ≥${MIN_CANDLES}); no backtest fabricated`)
  }

  const serviceUrl = getPythonServiceUrl()
  if (!serviceUrl) return fail(503, "Python service URL is not configured")

  let response: Response
  try {
    response = await fetch(`${serviceUrl}/api/analyze`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...getPythonServiceHeaders(),
      },
      body: JSON.stringify({
        symbol: "XAU/USD",
        source: "cache",
        provider: "ctrader",
        interval,
        period: "1mo",
        backtest: true,
        candle_limit: 500,
        swing_length: 5,
        candles: candles.map((c) => ({
          symbol: "XAU/USD",
          interval,
          source: "ctrader",
          provider: "ctrader",
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
        })),
      }),
      signal: AbortSignal.timeout(PYTHON_TIMEOUT_MS),
      cache: "no-store",
    })
  } catch {
    return fail(502, "Spot backtest service unavailable or timed out")
  }

  const payload: any = await response.json().catch(() => null)
  if (!response.ok || !payload?.ok) {
    return fail(
      response.ok ? 502 : response.status,
      typeof payload?.error === "string" ? payload.error : `Spot backtest service HTTP ${response.status}`,
    )
  }

  // Fail closed on any identity drift: spot results must never be presented
  // as (or contaminated by) another instrument/feed.
  if (payload.symbol !== "XAU/USD" || payload.source !== "spot" ||
      payload.provider !== "ctrader" || payload.interval !== interval ||
      !Array.isArray(payload.backtests)) {
    return fail(502, "Backtest service response does not match requested XAU/USD spot cTrader identity; nothing displayed as spot results")
  }
  for (const row of payload.backtests) {
    if (!row || typeof row !== "object") {
      return fail(502, "Backtest service returned a malformed account row; nothing displayed")
    }
    const identity: Record<string, string> = {
      symbol: "XAU/USD", source: "spot", interval, provider: "ctrader",
    }
    for (const [key, expected] of Object.entries(identity)) {
      if (key in row && row[key] !== expected) {
        return fail(502, `Backtest result contains conflicting ${key} identity; nothing displayed`)
      }
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      symbol: "XAU/USD",
      source: "spot",
      provider: "ctrader",
      interval,
      environment: read.environment,
      candleCount: candles.length,
      firstCandle: candles[0].time,
      lastCandle: candles[candles.length - 1].time,
      seconds: typeof payload.meta?.backtest_seconds === "number" ? payload.meta.backtest_seconds : undefined,
      backtests: payload.backtests as SpotBacktestAccountRow[],
    },
  }
}
