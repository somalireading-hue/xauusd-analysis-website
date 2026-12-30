/**
 * PREVIEW-ONLY fixture data for the Strategy Lab redesign screenshots.
 *
 * This module is reachable only when PREVIEW_FIXTURES=1 is set in the server
 * environment (local preview). It is never set in production, and production
 * code paths never import fixture values. It exists so the spot-only Lab
 * layout can be reviewed with realistic, internally consistent data before
 * the persistence migration is approved and applied. Fixture numbers are
 * deterministic (seeded) and are NOT market data — the preview UI shows a
 * "PREVIEW" chip whenever this module supplied the data.
 */

import { STRATEGIES } from "./strategies"
import type { SpotBacktestAccountRow, SpotBacktestSuccess } from "./spotBacktest"
import type {
  BacktestTrade,
  PaperAccountRow,
  PaperPositionRow,
  SpotLabData,
  SpotLabScan,
  StrategyBacktestRow,
  StrategySetup,
} from "./types"

const HOUR_MS = 3_600_000

function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function hourFloor(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS
}

const iso = (ms: number) => new Date(ms).toISOString()

/** Planned closed-trade counts per account (deterministic fixture design). */
const PLAN_1H: Record<string, number> = {
  "direction-baseline": 14,
  "two-of-three": 9,
  "full-confluence": 6,
  "full-momentum": 5,
  "two-momentum": 8,
  "full-ema": 4,
  "full-rsi": 3,
  "two-ema-rsi": 7,
  "strict-all": 2,
}
const PLAN_4H: Record<string, number> = {
  "direction-baseline": 6,
  "two-of-three": 3,
  "full-confluence": 1,
  "full-momentum": 0,
  "two-momentum": 2,
  "full-ema": 0,
  "full-rsi": 1,
  "two-ema-rsi": 2,
  "strict-all": 0,
}

interface FixtureTradeSpec {
  strategyId: string
  interval: "1h" | "4h"
  closedCount: number
  includeOpen: boolean
  windowStartMs: number
  bars: number
}

function buildFixtureTrades(spec: FixtureTradeSpec): { trades: BacktestTrade[]; summary: Record<string, unknown> } {
  const strategy = STRATEGIES.find((s) => s.id === spec.strategyId)!
  const rng = mulberry32(spec.interval === "1h" ? 1000 + strategy.account * 77 : 5000 + strategy.account * 131)
  const stepMs = spec.interval === "1h" ? HOUR_MS : 4 * HOUR_MS
  const atrBase = spec.interval === "1h" ? 14.05 : 29.01
  let equity = 10_000
  let price = 3560
  let cursor = 0
  const trades: BacktestTrade[] = []

  const total = spec.closedCount + (spec.includeOpen ? 1 : 0)
  for (let i = 0; i < total; i += 1) {
    cursor += 2 + Math.floor(rng() * 7)
    if (cursor >= spec.bars - 2) break
    const direction = rng() < 0.52 ? "bearish" : "bullish"
    const dirSign = direction === "bullish" ? 1 : -1
    const atr = atrBase * (0.85 + rng() * 0.3)
    const signalMs = spec.windowStartMs + cursor * stepMs
    const entryMs = signalMs + stepMs
    price += (rng() - 0.5) * atr * 1.6
    const open = Math.round(price * 100) / 100
    const entryPrice = open * (1 + dirSign * 0.0002)
    const stopPrice = entryPrice - dirSign * 1.5 * atr
    const targetPrice = entryPrice + dirSign * 1.5 * atr * 2
    const riskAmount = equity * 0.01
    const quantity = Math.round((riskAmount / (1.5 * atr + 0.0002 * Math.abs(stopPrice))) * 10000) / 10000
    const isOpen = spec.includeOpen && i === total - 1

    const base = {
      strategy_id: strategy.id,
      strategy_name: strategy.name,
      direction,
      atr: Math.round(atr * 100) / 100,
      stop_atrs: 1.5,
      target_r: 2,
      confluence: { scan: true, sweep: rng() < 0.8, signal: rng() < 0.5 },
      momentum: dirSign > 0 ? "BULLISH" : "BEARISH",
      signal_time: iso(signalMs),
      entry_time: iso(entryMs),
      entry_price: entryPrice,
      stop_price: stopPrice,
      target_price: targetPrice,
      quantity,
      equity_before: Math.round(equity * 100) / 100,
      risk_amount: Math.round(riskAmount * 100) / 100,
      setup_key: `fixture-${spec.interval}-${strategy.id}-${i}`,
      signal_fingerprint: `fixturefp${strategy.account}${i}`,
      last_evaluated_time: iso(entryMs),
      best_exit_time: null,
      best_exit_price: null,
      best_pnl: null,
      best_r: null,
      best_exit_after_entry_ms: null,
      best_exit_never_in_profit: false,
    } as unknown as BacktestTrade

    if (isOpen) {
      const mark = entryPrice + dirSign * atr * (rng() - 0.4)
      const unrealized = dirSign * (mark - entryPrice) * quantity
      trades.push({
        ...base,
        status: "open",
        mark_price: mark,
        unrealized_pnl: unrealized,
        unrealized_r: (dirSign * (mark - entryPrice)) / (1.5 * atr),
        exit_time: null,
        exit_price: null,
        exit_reason: null,
        pnl: null,
        pnl_r: null,
        confluence_score: 2,
      } as unknown as BacktestTrade)
      continue
    }

    const win = rng() < 0.46
    const gap = rng() < 0.18
    const exitMs = entryMs + stepMs * (1 + Math.floor(rng() * 5))
    const rawExit = win ? targetPrice : stopPrice
    const exitPrice = rawExit * (1 - dirSign * 0.0002) + (gap ? -dirSign * atr * 0.35 : 0)
    const pnl = dirSign * (exitPrice - entryPrice) * quantity
    const exitReason = win ? (gap ? "gap-target" : "target") : (gap ? "gap-stop" : "stop")
    trades.push({
      ...base,
      status: "closed",
      exit_time: iso(exitMs),
      exit_price: exitPrice,
      exit_reason: exitReason,
      pnl,
      pnl_r: (dirSign * (exitPrice - entryPrice)) / (1.5 * atr),
      mark_price: exitPrice,
      unrealized_pnl: 0,
      unrealized_r: 0,
      last_evaluated_time: iso(exitMs),
      confluence_score: 2,
    } as unknown as BacktestTrade)
    equity += pnl
    price = exitPrice
    cursor = Math.floor((exitMs - spec.windowStartMs) / stepMs)
  }

  const closed = trades.filter((t) => t.status === "closed")
  const open = trades.filter((t) => t.status === "open")
  const netPnl = closed.reduce((sum, t) => sum + (t.pnl ?? 0), 0)
  const wins = closed.filter((t) => (t.pnl ?? 0) > 0)
  const losses = closed.filter((t) => (t.pnl ?? 0) < 0)
  const grossProfit = wins.reduce((sum, t) => sum + (t.pnl ?? 0), 0)
  const grossLoss = -losses.reduce((sum, t) => sum + (t.pnl ?? 0), 0)
  const openPnl = open.reduce((sum, t) => sum + (t.unrealized_pnl ?? 0), 0)
  let peak = 10_000
  let eq = 10_000
  let maxDd = 0
  for (const t of [...closed].sort((a, b) => String(a.exit_time).localeCompare(String(b.exit_time)))) {
    eq += t.pnl ?? 0
    peak = Math.max(peak, eq)
    if (peak > 0) maxDd = Math.max(maxDd, ((peak - eq) / peak) * 100)
  }
  void openPnl
  const summary = {
    starting_equity: 10_000,
    realized_equity: 10_000 + netPnl,
    final_equity: 10_000 + netPnl + openPnl,
    net_pnl: netPnl,
    return_pct: (netPnl / 10_000) * 100,
    open_unrealized_pnl: openPnl,
    total_pnl: netPnl + openPnl,
    total_return_pct: ((netPnl + openPnl) / 10_000) * 100,
    closed_trades: closed.length,
    open_trades: open.length,
    wins: wins.length,
    losses: losses.length,
    breakeven: closed.length - wins.length - losses.length,
    win_rate: closed.length ? (wins.length / closed.length) * 100 : 0,
    gross_profit: grossProfit,
    gross_loss: grossLoss,
    profit_factor: grossLoss > 0 ? grossProfit / grossLoss : null,
    expectancy_r: closed.length ? closed.reduce((sum, t) => sum + (t.pnl_r ?? 0), 0) / closed.length : 0,
    max_drawdown_pct: maxDd,
    rank_eligible: closed.length >= 5,
    unactivated_setups: 0,
  }
  return { trades, summary }
}

function buildFixtureRun(
  interval: "1h" | "4h",
  windowStartMs: number,
  bars: number,
  runAtMs: number,
): StrategyBacktestRow[] {
  const plan = interval === "1h" ? PLAN_1H : PLAN_4H
  const stepMs = interval === "1h" ? HOUR_MS : 4 * HOUR_MS
  return STRATEGIES.map((spec) => {
    const { trades, summary } = buildFixtureTrades({
      strategyId: spec.id,
      interval,
      closedCount: plan[spec.id] ?? 0,
      includeOpen: spec.id === "direction-baseline",
      windowStartMs,
      bars,
    })
    return {
      run_id: `fixture-${interval}-run`,
      symbol: "XAU/USD",
      interval,
      source: "spot",
      provider: "ctrader",
      strategy_id: spec.id,
      strategy_name: spec.name,
      account: spec.account,
      rules: spec,
      summary: summary as unknown as StrategyBacktestRow["summary"],
      trades,
      assumptions: {
        provider: "ctrader",
        source: "spot",
        data_quality: {
          invalid_candle_times: 0,
          invalid_ohlc_rows: 0,
          duplicate_candle_times: 0,
          excluded_future_candles: 0,
          excluded_incomplete_candles: 0,
        },
      },
      run_at: iso(runAtMs),
      candle_count: bars,
      first_candle: iso(windowStartMs),
      last_candle: iso(windowStartMs + (bars - 1) * stepMs),
      evaluated_prefixes: bars - 40,
      analysis_errors: 0,
      excluded_future_candles: 0,
      excluded_incomplete_candles: 0,
      error: null,
    } satisfies StrategyBacktestRow
  })
}

function fixtureSetups(interval: "1h" | "4h", signalMs: number, validIds: Set<string>): StrategySetup[] {
  return STRATEGIES.map((spec) => {
    const valid = validIds.has(spec.id)
    return {
      strategy_id: spec.id,
      strategy_name: spec.name,
      account: spec.account,
      valid,
      reason: valid
        ? ""
        : spec.min_confluence >= 3
          ? "Requires 3/3 confluence; currently 2/3"
          : "Confluence light(s) older than 8 bars: SCAN 11b, SWEEP 9b",
      direction: valid ? "bearish" : null,
      signal_time: iso(signalMs),
      setup_key: `fixture-setup-${interval}-${spec.id}`,
      signal_fingerprint: "fixturefp0000000000aa",
      confluence: { scan: true, sweep: true, signal: false },
      confluence_score: 2,
      momentum: "BEARISH",
      rsi: 41.2,
      ema20: 3576.72,
      ema50: 3614.85,
      atr: interval === "1h" ? 14.05 : 29.01,
      entry_reference: 3520.95,
      stop_atrs: 1.5,
      target_r: 2,
      rules: spec,
      confluence_ages: { scan: 11, sweep: 9 },
      stale_flags: valid ? [] : ["scan", "sweep"],
    }
  })
}

function fixturePositions(nowMs: number): PaperPositionRow[] {
  const specOf = (id: string) => STRATEGIES.find((s) => s.id === id)!
  const h = (hoursAgo: number) => iso(nowMs - hoursAgo * HOUR_MS)
  const base = {
    symbol: "XAU/USD",
    source: "spot",
    atr: 14.05,
    stop_atrs: 1.5,
    target_r: 2,
    best_exit_time: null,
    best_exit_price: null,
    best_pnl: null,
    best_r: null,
    best_exit_after_entry_ms: null,
    best_exit_never_in_profit: false,
  }
  const rows: PaperPositionRow[] = [
    {
      ...base,
      id: 901, interval: "1h", strategy_id: "two-of-three", rules: specOf("two-of-three"), strategy_name: "2/3 Agreement",
      direction: "bearish", status: "open",
      signal_time: h(5), entry_time: h(4), entry_price: 3541.2, stop_price: 3562.28, target_price: 3499.05,
      exit_time: null, exit_price: null, exit_reason: null,
      quantity: 4.74, risk_amount: 99.9, equity_before: 9990.1,
      pnl: null, pnl_r: null, mark_price: 3520.95,
      setup_key: "fixture-pos-open-1", signal_fingerprint: "fixturefp-pos1",
      confluence: { scan: true, sweep: true, signal: false }, confluence_score: 2,
      momentum: "BEARISH", last_evaluated_time: h(1), created_at: h(4), updated_at: h(1),
    } as unknown as PaperPositionRow,
    {
      ...base,
      id: 902, interval: "1h", strategy_id: "direction-baseline", rules: specOf("direction-baseline"), strategy_name: "Direction Baseline",
      direction: "bearish", status: "pending",
      signal_time: h(1), entry_time: null, entry_price: null, stop_price: null, target_price: null,
      exit_time: null, exit_price: null, exit_reason: null,
      quantity: null, risk_amount: 100, equity_before: 10_000,
      pnl: null, pnl_r: null, mark_price: null,
      setup_key: "fixture-pos-pending", signal_fingerprint: "fixturefp-pos2",
      confluence: { scan: true, sweep: false, signal: false }, confluence_score: 1,
      momentum: "BEARISH", last_evaluated_time: h(1), created_at: h(1), updated_at: h(1),
    } as unknown as PaperPositionRow,
    {
      ...base,
      id: 903, interval: "1h", strategy_id: "direction-baseline", rules: specOf("direction-baseline"), strategy_name: "Direction Baseline",
      direction: "bullish", status: "closed",
      signal_time: h(30), entry_time: h(29), entry_price: 3498.4, stop_price: 3477.33, target_price: 3540.55,
      exit_time: h(26), exit_price: 3476.9, exit_reason: "stop",
      quantity: 4.75, risk_amount: 100, equity_before: 10_000,
      pnl: -102.1, pnl_r: -1.02, mark_price: 3478.2,
      setup_key: "fixture-pos-closed-1", signal_fingerprint: "fixturefp-pos3",
      confluence: { scan: true, sweep: false, signal: false }, confluence_score: 1,
      momentum: "BULLISH", last_evaluated_time: h(26), created_at: h(29), updated_at: h(26),
    } as unknown as PaperPositionRow,
    {
      ...base,
      id: 904, interval: "4h", strategy_id: "two-momentum", rules: specOf("two-momentum"), strategy_name: "2/3 + Momentum",
      direction: "bearish", status: "closed",
      signal_time: iso(nowMs - 3 * 24 * HOUR_MS), entry_time: iso(nowMs - 3 * 24 * HOUR_MS + 4 * HOUR_MS),
      entry_price: 3612.8, stop_price: 3656.32, target_price: 3525.76,
      exit_time: iso(nowMs - 2 * 24 * HOUR_MS), exit_price: 3524.1, exit_reason: "gap-target",
      quantity: 2.29, risk_amount: 99.7, equity_before: 9970,
      pnl: 203.44, pnl_r: 2.04, mark_price: 3526.3,
      setup_key: "fixture-pos-closed-2", signal_fingerprint: "fixturefp-pos4",
      confluence: { scan: true, sweep: true, signal: false }, confluence_score: 2,
      momentum: "BEARISH", last_evaluated_time: iso(nowMs - 2 * 24 * HOUR_MS),
      created_at: iso(nowMs - 3 * 24 * HOUR_MS), updated_at: iso(nowMs - 2 * 24 * HOUR_MS),
    } as unknown as PaperPositionRow,
  ]
  return rows
}

function fixtureAccounts(nowMs: number): PaperAccountRow[] {
  const rows: PaperAccountRow[] = []
  for (const interval of ["1h", "4h"] as const) {
    for (const spec of STRATEGIES) {
      const rngDelta = ((spec.account * (interval === "1h" ? 37 : 53)) % 401) - 200
      rows.push({
        symbol: "XAU/USD",
        interval,
        source: "spot",
        strategy_id: spec.id,
        realized_equity: 10_000 + rngDelta,
        closed_trades: interval === "1h" ? (spec.account % 4) : (spec.account % 2),
        updated_at: iso(nowMs - 2 * HOUR_MS),
      })
    }
  }
  return rows
}

export function fixtureSpotLabData(nowMs: number = Date.now()): SpotLabData {
  const lastH1Ms = hourFloor(nowMs) - HOUR_MS
  const runAtMs = nowMs - 4 * 60_000
  const start1h = lastH1Ms - 499 * HOUR_MS
  const last4hMs = hourFloor(nowMs) - 4 * HOUR_MS
  const start4h = last4hMs - 219 * 4 * HOUR_MS

  const scans: SpotLabScan[] = [
    {
      interval: "1h",
      status: "ok",
      startedAt: iso(nowMs - 5 * 60_000),
      finishedAt: iso(nowMs - 4 * 60_000),
      previousFinishedAt: iso(nowMs - 19 * 60_000),
      error: null,
      setups: fixtureSetups("1h", lastH1Ms, new Set(["direction-baseline", "two-of-three"])),
    },
    {
      interval: "4h",
      status: "ok",
      startedAt: iso(nowMs - 5 * 60_000),
      finishedAt: iso(nowMs - 4 * 60_000),
      previousFinishedAt: iso(nowMs - 64 * 60_000),
      error: null,
      setups: fixtureSetups("4h", hourFloor(nowMs) - 4 * HOUR_MS, new Set()),
    },
  ]

  return {
    price: 3520.95,
    priceProvider: "cTrader (database)",
    priceAt: iso(nowMs - 60_000),
    lastCandleAt: iso(lastH1Ms),
    lastCandleClose: 3520.95,
    lastM1At: iso(nowMs - 60_000),
    scans,
    gapWarning: null,
    warnings: [],
    positions: fixturePositions(nowMs),
    accounts: fixtureAccounts(nowMs),
    backtestRuns: {
      "1h": buildFixtureRun("1h", start1h, 500, runAtMs),
      "4h": buildFixtureRun("4h", start4h, 220, runAtMs),
    },
    candleRanges: {
      "1h": { count: 3059, first: iso(lastH1Ms - 3058 * HOUR_MS), last: iso(lastH1Ms) },
      "4h": { count: 801, first: iso(last4hMs - 800 * 4 * HOUR_MS), last: iso(last4hMs) },
    },
    error: null,
  }
}

export function fixtureSpotBacktest(
  interval: "1h" | "4h",
  fromMs: number | null,
  toMs: number | null,
  nowMs: number = Date.now(),
): SpotBacktestSuccess {
  const stepMs = interval === "1h" ? HOUR_MS : 4 * HOUR_MS
  const lastMs = (interval === "1h" ? hourFloor(nowMs) - HOUR_MS : hourFloor(nowMs) - 4 * HOUR_MS)
  const startMs = fromMs ?? lastMs - (interval === "1h" ? 499 : 219) * stepMs
  const endMs = toMs ?? lastMs + stepMs
  const bars = Math.max(30, Math.floor((Math.min(endMs, lastMs + stepMs) - startMs) / stepMs))
  const rows = buildFixtureRun(interval, startMs, bars, nowMs)
  return {
    ok: true,
    symbol: "XAU/USD",
    source: "spot",
    provider: "ctrader",
    interval,
    environment: "demo",
    candleCount: bars,
    firstCandle: rows[0].first_candle ?? iso(startMs),
    lastCandle: rows[0].last_candle ?? iso(startMs + (bars - 1) * stepMs),
    seconds: 4.2,
    backtests: rows as unknown as SpotBacktestAccountRow[],
    rangeStart: fromMs != null ? iso(fromMs) : null,
    rangeEnd: toMs != null ? iso(toMs) : null,
    saved: true,
    existing: false,
    runId: `fixture-${interval}-run`,
    savedAt: iso(nowMs),
    saveSkipped: null,
    saveError: null,
  }
}
