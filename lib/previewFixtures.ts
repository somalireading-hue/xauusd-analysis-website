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

import { profileExitMode, STRATEGIES, type RunExitMode } from "./strategies"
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
  exitMode?: "fixed" | "scale_out"
}

const SLIP = 0.0002

function buildFixtureTrades(spec: FixtureTradeSpec): { trades: BacktestTrade[]; summary: Record<string, unknown> } {
  const scaleOut = spec.exitMode === "scale_out"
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
      target_r: scaleOut ? 3 : 2,
      exit_mode: scaleOut ? "scale_out" : "fixed",
      ...(scaleOut
        ? {
            initial_stop_price: stopPrice,
            current_stop_price: stopPrice,
            leg1_target_price: entryPrice + dirSign * 1.5 * atr,
            leg2_target_price: entryPrice + dirSign * 3 * atr,
            leg3_target_price: entryPrice + dirSign * 4.5 * atr,
            legs: [],
            stop_adjustments: [],
            realized_pnl: 0,
            realized_r: 0,
          }
        : {}),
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
      if (scaleOut) {
        // Leg 1 banked at +1R; remainder rides under the tightened -0.5R stop.
        const leg1Exit = (entryPrice + dirSign * 1.5 * atr) * (1 - dirSign * SLIP)
        const leg1Qty = quantity * 0.5
        const leg1Pnl = dirSign * (leg1Exit - entryPrice) * leg1Qty
        const postStop = entryPrice - dirSign * 0.5 * 1.5 * atr
        const remaining = quantity - leg1Qty
        const unrealized = dirSign * (mark - entryPrice) * remaining
        trades.push({
          ...base,
          status: "open",
          current_stop_price: postStop,
          legs: [{
            leg: 1, fraction: 0.5, quantity: leg1Qty,
            target_price: entryPrice + dirSign * 1.5 * atr,
            exit_time: iso(entryMs + stepMs), exit_price: leg1Exit,
            exit_reason: "target", pnl: leg1Pnl, pnl_r: leg1Pnl / riskAmount,
          }],
          stop_adjustments: [{ time: iso(entryMs + stepMs), from_price: stopPrice, to_price: postStop, reason: "leg1-filled" }],
          realized_pnl: leg1Pnl,
          realized_r: leg1Pnl / riskAmount,
          mark_price: mark,
          unrealized_pnl: unrealized,
          unrealized_r: (leg1Pnl + unrealized) / riskAmount,
          exit_time: null,
          exit_price: null,
          exit_reason: null,
          pnl: null,
          pnl_r: null,
          confluence_score: 2,
          last_evaluated_time: iso(entryMs + stepMs),
        } as unknown as BacktestTrade)
        continue
      }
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

    if (scaleOut) {
      const soExitMs = entryMs + stepMs * (1 + Math.floor(rng() * 5))
      const sd = 1.5 * atr
      const t1 = entryPrice + dirSign * sd
      const t2 = entryPrice + dirSign * 2 * sd
      const t3 = entryPrice + dirSign * 3 * sd
      const post1 = entryPrice - dirSign * 0.5 * sd
      const beStop = entryPrice * (1 + dirSign * SLIP)
      const leg = (n: number, raw: number, reason: string, atMs: number, qty: number, target: number | null) => {
        const exitPrice = raw * (1 - dirSign * SLIP)
        const pnl = dirSign * (exitPrice - entryPrice) * qty
        return {
          leg: n, fraction: qty / quantity, quantity: qty, target_price: target,
          exit_time: iso(atMs), exit_price: exitPrice, exit_reason: reason,
          pnl, pnl_r: pnl / riskAmount,
        }
      }
      const roll = rng()
      const legs = roll < 0.3
        ? [leg(1, stopPrice, "stop", soExitMs, quantity, null)]
        : roll < 0.55
          ? [leg(1, t1, "target", entryMs + stepMs, quantity * 0.5, t1), leg(2, post1, "stop", soExitMs, quantity * 0.5, null)]
          : roll < 0.75
            ? [leg(1, t1, "target", entryMs + stepMs, quantity * 0.5, t1), leg(2, t2, "target", entryMs + 2 * stepMs, quantity * 0.25, t2), leg(3, beStop, "stop", soExitMs, quantity * 0.25, null)]
            : roll < 0.9
              ? [leg(1, t1, "target", entryMs + stepMs, quantity * 0.5, t1), leg(2, t2, "target", entryMs + 2 * stepMs, quantity * 0.25, t2), leg(3, t3, "target", soExitMs, quantity * 0.25, t3)]
              : [leg(1, stopPrice - dirSign * atr * 0.35, "gap-stop", soExitMs, quantity, null)]
      const adjustments: Array<{ time: string | null; from_price: number; to_price: number; reason: string }> = []
      if (legs.length > 1) adjustments.push({ time: iso(entryMs + stepMs), from_price: stopPrice, to_price: post1, reason: "leg1-filled" })
      if (legs.length > 2) adjustments.push({ time: iso(entryMs + 2 * stepMs), from_price: post1, to_price: beStop, reason: "leg2-filled" })
      const totalPnl = legs.reduce((sum, l) => sum + l.pnl, 0)
      const weightedExit = legs.reduce((sum, l) => sum + l.exit_price * l.quantity, 0) / quantity
      trades.push({
        ...base,
        status: "closed",
        current_stop_price: adjustments.length ? adjustments[adjustments.length - 1].to_price : stopPrice,
        legs,
        stop_adjustments: adjustments,
        realized_pnl: totalPnl,
        realized_r: totalPnl / riskAmount,
        exit_time: iso(soExitMs),
        exit_price: weightedExit,
        exit_reason: legs[legs.length - 1].exit_reason,
        pnl: totalPnl,
        pnl_r: totalPnl / riskAmount,
        mark_price: weightedExit,
        unrealized_pnl: 0,
        unrealized_r: 0,
        last_evaluated_time: iso(soExitMs),
        confluence_score: 2,
      } as unknown as BacktestTrade)
      equity += totalPnl
      price = t1
      cursor = Math.floor((soExitMs - spec.windowStartMs) / stepMs)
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
  exitMode: RunExitMode = "fixed",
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
      exitMode: exitMode === "auto" ? profileExitMode(spec.id) : exitMode,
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
        exit_mode: exitMode,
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
          : interval === "1h"
            ? "Confluence light(s) older than 8 bars: SCAN 11b, SWEEP 9b"
            : "Confluence light(s) older than 2 bars: SCAN 4b",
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
      confluence_ages: (interval === "1h" ? { scan: 11, sweep: 9 } : { scan: 4 }) as Record<string, number>,
      stale_flags: valid ? [] : interval === "1h" ? ["scan", "sweep"] : ["scan"],
      fresh_bars: interval === "1h" ? 8 : 2,
      exit_mode: "fixed",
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
      // Scale-out open position: leg 1 banked at +1R, stop tightened to -0.5R.
      ...base,
      id: 905, interval: "1h", strategy_id: "full-confluence", rules: specOf("full-confluence"), strategy_name: "Full Confluence",
      direction: "bullish", status: "open",
      target_r: 3, exit_mode: "scale_out",
      signal_time: h(9), entry_time: h(8), entry_price: 3501.4, stop_price: 3480.33, target_price: 3564.61,
      initial_stop_price: 3480.33, current_stop_price: 3490.88,
      leg1_target_price: 3522.47, leg2_target_price: 3543.54, leg3_target_price: 3564.61,
      legs: [{
        leg: 1, fraction: 0.5, quantity: 2.37, target_price: 3522.47,
        exit_time: h(6), exit_price: 3521.77, exit_reason: "target", pnl: 48.18, pnl_r: 0.48,
      }],
      stop_adjustments: [{ time: h(6), from_price: 3480.33, to_price: 3490.88, reason: "leg1-filled" }],
      realized_pnl: 48.18, realized_r: 0.48,
      exit_time: null, exit_price: null, exit_reason: null,
      quantity: 4.74, risk_amount: 99.9, equity_before: 9990.1,
      pnl: null, pnl_r: null, mark_price: 3520.95,
      setup_key: "fixture-pos-so-open", signal_fingerprint: "fixturefp-so1",
      confluence: { scan: true, sweep: true, signal: true }, confluence_score: 3,
      momentum: "BULLISH", last_evaluated_time: h(1), created_at: h(8), updated_at: h(1),
    } as unknown as PaperPositionRow,
    {
      // Scale-out closed position: full runner to +3R across three legs.
      ...base,
      id: 906, interval: "1h", strategy_id: "two-of-three", rules: specOf("two-of-three"), strategy_name: "2/3 Agreement",
      direction: "bearish", status: "closed",
      target_r: 3, exit_mode: "scale_out",
      signal_time: h(52), entry_time: h(51), entry_price: 3580.91, stop_price: 3601.98, target_price: 3517.7,
      initial_stop_price: 3601.98, current_stop_price: 3581.63,
      leg1_target_price: 3559.84, leg2_target_price: 3538.77, leg3_target_price: 3517.7,
      legs: [
        { leg: 1, fraction: 0.5, quantity: 2.37, target_price: 3559.84, exit_time: h(49), exit_price: 3560.55, exit_reason: "target", pnl: 48.17, pnl_r: 0.48 },
        { leg: 2, fraction: 0.25, quantity: 1.185, target_price: 3538.77, exit_time: h(47), exit_price: 3539.48, exit_reason: "target", pnl: 49.1, pnl_r: 0.49 },
        { leg: 3, fraction: 0.25, quantity: 1.185, target_price: 3517.7, exit_time: h(44), exit_price: 3518.4, exit_reason: "target", pnl: 74.1, pnl_r: 0.74 },
      ],
      stop_adjustments: [
        { time: h(49), from_price: 3601.98, to_price: 3591.43, reason: "leg1-filled" },
        { time: h(47), from_price: 3591.43, to_price: 3581.63, reason: "leg2-filled" },
      ],
      realized_pnl: 171.37, realized_r: 1.72,
      exit_time: h(44), exit_price: 3544.3, exit_reason: "target",
      quantity: 4.74, risk_amount: 99.9, equity_before: 9990.1,
      pnl: 171.37, pnl_r: 1.72, mark_price: 3519.8,
      setup_key: "fixture-pos-so-closed", signal_fingerprint: "fixturefp-so2",
      confluence: { scan: true, sweep: true, signal: false }, confluence_score: 2,
      momentum: "BEARISH", last_evaluated_time: h(44), created_at: h(51), updated_at: h(44),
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

  const scanHistory: Record<"1h" | "4h", SpotLabScan[]> = {
    "1h": [0, 1, 2, 3, 4, 5].map((i) => ({
      interval: "1h",
      status: i === 4 ? "error" : "ok",
      startedAt: iso(nowMs - (i + 1) * HOUR_MS - 60_000),
      finishedAt: iso(nowMs - (i + 1) * HOUR_MS),
      previousFinishedAt: iso(nowMs - (i + 2) * HOUR_MS),
      lastPingAt: iso(nowMs - (i + 1) * HOUR_MS),
      error: i === 4 ? "stored H1 lags the live M1 feed by 2.4h; scan failed, no signals created" : null,
      setups: i === 4 ? [] : fixtureSetups("1h", lastH1Ms - i * HOUR_MS, i === 0 ? new Set(["direction-baseline", "two-of-three"]) : i === 2 ? new Set(["full-confluence"]) : new Set<string>()),
    })),
    "4h": [0, 1, 2].map((i) => ({
      interval: "4h",
      status: "ok",
      startedAt: iso(nowMs - (i + 1) * 4 * HOUR_MS - 60_000),
      finishedAt: iso(nowMs - (i + 1) * 4 * HOUR_MS),
      previousFinishedAt: iso(nowMs - (i + 2) * 4 * HOUR_MS),
      lastPingAt: iso(nowMs - (i + 1) * 4 * HOUR_MS),
      error: null,
      setups: fixtureSetups("4h", hourFloor(nowMs) - 4 * HOUR_MS - i * 4 * HOUR_MS, i === 1 ? new Set(["two-of-three"]) : new Set<string>()),
    })),
  }

  return {
    price: 3520.95,
    priceProvider: "cTrader (database)",
    priceAt: iso(nowMs - 60_000),
    lastCandleAt: iso(lastH1Ms),
    lastCandleClose: 3520.95,
    lastM1At: iso(nowMs - 60_000),
    scans,
    scanHistory,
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
  exitMode: RunExitMode = "fixed",
  nowMs: number = Date.now(),
): SpotBacktestSuccess {
  const stepMs = interval === "1h" ? HOUR_MS : 4 * HOUR_MS
  const lastMs = (interval === "1h" ? hourFloor(nowMs) - HOUR_MS : hourFloor(nowMs) - 4 * HOUR_MS)
  const startMs = fromMs ?? lastMs - (interval === "1h" ? 499 : 219) * stepMs
  const endMs = toMs ?? lastMs + stepMs
  const bars = Math.max(30, Math.floor((Math.min(endMs, lastMs + stepMs) - startMs) / stepMs))
  const rows = buildFixtureRun(interval, startMs, bars, nowMs, exitMode)
  return {
    ok: true,
    symbol: "XAU/USD",
    source: "spot",
    provider: "ctrader",
    interval,
    exitMode,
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
