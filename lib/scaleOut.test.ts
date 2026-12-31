import assert from "node:assert/strict"
import test from "node:test"
import { createHash } from "node:crypto"

import { accountError } from "./backtest"
import {
  activatePaperPosition,
  evaluatePaperBar,
  paperRowR,
  unrealizedPaperPnl,
} from "./paper"
import { scaleOutReplayDecor } from "./replayModel"
import { spotBacktestContentHash } from "./spotBacktest"
import {
  freshnessLabel,
  RISK_PCT,
  SCALE_OUT_RUNNER_TARGET_R,
  signalFreshBars,
  SLIPPAGE_PCT,
  STARTING_EQUITY,
  STOP_ATRS,
  STRATEGIES,
} from "./strategies"
import type { BacktestTrade, CandleRow, PaperPositionRow, StrategyBacktestRow } from "./types"

const approx = (actual: number, expected: number, tol = 0.02) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${actual} !≈ ${expected} (tol ${tol})`)

/* ---------------- timeframe-specific freshness ---------------- */

test("signalFreshBars: 1H = 8 bars, 4H = 3 bars, default 2", () => {
  assert.equal(signalFreshBars("1h"), 8)
  assert.equal(signalFreshBars("60m"), 8)
  assert.equal(signalFreshBars("4h"), 3)
  assert.equal(signalFreshBars("240m"), 3)
  assert.equal(signalFreshBars("1d"), 2)
  assert.equal(signalFreshBars(null), 2)
  assert.equal(signalFreshBars(undefined), 2)
  assert.equal(freshnessLabel("1h"), "8 bars (8h)")
  assert.equal(freshnessLabel("4h"), "3 bars (12h)")
})

/* ---------------- backtest content hash separation ---------------- */

const hashCandles: CandleRow[] = [
  { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 99, close: 100.5, volume: 10 } as CandleRow,
]

test("spotBacktestContentHash: fixed keeps legacy identity, scale_out is distinct per account", () => {
  const legacy = createHash("sha256")
    .update(JSON.stringify([
      "XAU/USD", "spot", "1h", null, null, "full-momentum",
      hashCandles.map((c) => [c.time, c.open, c.high, c.low, c.close, c.volume ?? null]),
    ]))
    .digest("hex")
  assert.equal(spotBacktestContentHash("1h", null, null, hashCandles, "full-momentum"), legacy)
  assert.equal(spotBacktestContentHash("1h", null, null, hashCandles, "full-momentum", "fixed"), legacy)
  const scaled = spotBacktestContentHash("1h", null, null, hashCandles, "full-momentum", "scale_out")
  assert.notEqual(scaled, legacy)
  assert.notEqual(
    scaled,
    spotBacktestContentHash("1h", null, null, hashCandles, "full-confluence", "scale_out"),
  )
  const auto = spotBacktestContentHash("1h", null, null, hashCandles, "full-momentum", "auto")
  assert.notEqual(auto, legacy)
  assert.notEqual(auto, scaled)
})

/* ---------------- paper mirror: activation + scale-out bars ---------------- */

const bar = (iso: string, o: number, h: number, l: number, c: number): CandleRow =>
  ({ time: iso, open: o, high: h, low: l, close: c, volume: 1000, source: "spot" }) as CandleRow

const pendingScaleOut = (): PaperPositionRow => ({
  symbol: "XAU/USD",
  interval: "1h",
  source: "spot",
  strategy_id: "full-momentum",
  strategy_name: "Full Momentum",
  setup_key: "test-so-1",
  signal_fingerprint: "fp-so-1",
  signal_time: "2026-01-01T00:00:00.000Z",
  direction: "bullish",
  status: "pending",
  confluence: { scan: true, sweep: true, signal: true },
  rules: STRATEGIES.find((s) => s.id === "full-momentum")!,
  atr: 2,
  stop_atrs: STOP_ATRS,
  target_r: SCALE_OUT_RUNNER_TARGET_R,
  exit_mode: "scale_out",
  entry_time: null,
  entry_price: null,
  stop_price: null,
  target_price: null,
  quantity: null,
  equity_before: null,
  risk_amount: null,
  last_evaluated_time: null,
  mark_price: null,
  exit_time: null,
  exit_price: null,
  exit_reason: null,
  pnl: null,
  pnl_r: null,
})

const activated = () =>
  activatePaperPosition(pendingScaleOut(), bar("2026-01-01T01:00:00.000Z", 160, 161, 159, 160.5), STARTING_EQUITY)

test("activatePaperPosition stamps scale-out legs, stops and zero realized state", () => {
  const pos = activated()
  approx(pos.entry_price!, 160.032, 0.001)
  approx(pos.stop_price!, 157.032, 0.001)
  approx(pos.initial_stop_price!, 157.032, 0.001)
  approx(pos.current_stop_price!, 157.032, 0.001)
  approx(pos.leg1_target_price!, 163.032, 0.001)
  approx(pos.leg2_target_price!, 166.032, 0.001)
  approx(pos.leg3_target_price!, 169.032, 0.001)
  approx(pos.target_price!, 169.032, 0.001)
  assert.deepEqual(pos.legs, [])
  assert.deepEqual(pos.stop_adjustments, [])
  assert.equal(pos.realized_pnl, 0)
  assert.equal(pos.risk_amount, STARTING_EQUITY * RISK_PCT)
})

test("scale-out runner reaches +3R across three banked legs", () => {
  let pos = activated()
  let r = evaluatePaperBar(pos, bar("2026-01-01T02:00:00.000Z", 161, 164, 161, 163))
  pos = r.position
  assert.equal(r.closed, false)
  assert.equal(pos.legs!.length, 1)
  assert.equal(pos.legs![0].fraction, 0.5)
  approx(pos.current_stop_price!, 158.532, 0.001)
  assert.ok((pos.realized_pnl ?? 0) > 0)
  assert.ok(r.pnlDelta > 0)

  r = evaluatePaperBar(pos, bar("2026-01-01T03:00:00.000Z", 162, 167, 162, 165))
  pos = r.position
  assert.equal(pos.legs!.length, 2)
  approx(pos.current_stop_price!, 160.064, 0.001)

  r = evaluatePaperBar(pos, bar("2026-01-01T04:00:00.000Z", 165, 170, 165, 168))
  pos = r.position
  assert.equal(r.closed, true)
  assert.equal(pos.status, "closed")
  assert.equal(pos.exit_reason, "target")
  assert.equal(pos.legs!.length, 3)
  assert.deepEqual(pos.legs!.map((l) => l.exit_reason), ["target", "target", "target"])
  approx(pos.pnl!, pos.legs!.reduce((s, l) => s + l.pnl, 0), 0.01)
  assert.ok((pos.pnl_r ?? 0) > 1.6 && (pos.pnl_r ?? 0) < 1.8, `pnl_r ${pos.pnl_r}`)
  assert.deepEqual(pos.stop_adjustments!.map((a) => a.reason), ["leg1-filled", "leg2-filled"])
})

test("scale-out stop after leg 1 still banks a profit", () => {
  let pos = activated()
  pos = evaluatePaperBar(pos, bar("2026-01-01T02:00:00.000Z", 161, 164, 161, 163)).position
  const r = evaluatePaperBar(pos, bar("2026-01-01T03:00:00.000Z", 160.5, 161, 158, 159))
  assert.equal(r.closed, true)
  assert.equal(r.position.exit_reason, "stop")
  assert.equal(r.position.legs!.length, 2)
  assert.equal(r.position.legs![1].exit_reason, "stop")
  assert.ok((r.position.pnl ?? 0) > 0)
  assert.ok((r.position.pnl_r ?? 0) > 0.2 && (r.position.pnl_r ?? 0) < 0.27)
})

test("scale-out initial stop before leg 1 loses exactly the planned risk", () => {
  const pos = activated()
  const r = evaluatePaperBar(pos, bar("2026-01-01T02:00:00.000Z", 160, 161, 156, 157))
  assert.equal(r.closed, true)
  assert.equal(r.position.legs!.length, 1)
  assert.equal(r.position.legs![0].fraction, 1)
  approx(r.position.pnl!, -100, 0.05)
  approx(r.position.pnl_r!, -1, 0.01)
  assert.deepEqual(r.position.stop_adjustments, [])
})

test("scale-out open row marks only the remaining quantity and R includes banked legs", () => {
  let pos = activated()
  pos = evaluatePaperBar(pos, bar("2026-01-01T02:00:00.000Z", 161, 164, 161, 163)).position
  const remaining = pos.quantity! / 2
  approx(unrealizedPaperPnl(pos, 163), (163 - pos.entry_price!) * remaining, 0.01)
  const totalR = paperRowR(pos, 163)
  assert.ok(totalR != null && totalR > 0.9, `R ${totalR}`)
})

test("scale-out gap through the tightened stop after leg 1 fills at the open", () => {
  let pos = activated()
  pos = evaluatePaperBar(pos, bar("2026-01-01T02:00:00.000Z", 161, 164, 161, 163)).position
  const r = evaluatePaperBar(pos, bar("2026-01-01T03:00:00.000Z", 157, 158, 156.5, 157.5))
  assert.equal(r.closed, true)
  assert.equal(r.position.exit_reason, "gap-stop")
  assert.equal(r.position.legs![1].exit_reason, "gap-stop")
  approx(r.position.legs![1].exit_price, 157 * (1 - SLIPPAGE_PCT), 0.001)
})

test("fixed-mode mirror is unchanged (single +2R target, no legs)", () => {
  const pending = pendingScaleOut()
  pending.exit_mode = "fixed"
  pending.target_r = 2
  const pos = activatePaperPosition(pending, bar("2026-01-01T01:00:00.000Z", 160, 161, 159, 160.5), STARTING_EQUITY)
  approx(pos.target_price!, 166.032, 0.001)
  const r = evaluatePaperBar(pos, bar("2026-01-01T02:00:00.000Z", 161, 167, 161, 165))
  assert.equal(r.closed, true)
  assert.equal(r.position.exit_reason, "target")
  assert.equal(r.position.legs, undefined)
})

/* ---------------- accountError save-path validation ---------------- */

function scaleOutSavedRow() {
  const spec = STRATEGIES[0]
  const times = [
    "2026-01-01T00:00:00.000Z", "2026-01-01T01:00:00.000Z", "2026-01-01T02:00:00.000Z",
    "2026-01-01T03:00:00.000Z", "2026-01-01T04:00:00.000Z", "2026-01-01T05:00:00.000Z",
  ]
  const candles: CandleRow[] = [
    bar(times[0], 100, 100.5, 99.5, 100),
    bar(times[1], 159, 160, 158, 159.5), // signal bar
    bar(times[2], 160, 161, 159, 160.5), // entry bar (open 160)
    bar(times[3], 161, 164, 161, 163),   // leg 1 target touched
    bar(times[4], 164, 167, 164, 166),   // leg 2 target touched
    bar(times[5], 167, 170, 167, 169),   // leg 3 target touched
  ]
  const entry = 160 * (1 + SLIPPAGE_PCT)
  const sd = STOP_ATRS * 2
  const stop = entry - sd
  const risk = STARTING_EQUITY * RISK_PCT
  const quantity = risk / (sd + SLIPPAGE_PCT * stop)
  const legFill = (raw: number, qty: number) => raw * (1 - SLIPPAGE_PCT)
  const mkLeg = (n: number, rawTarget: number, qty: number, time: string) => {
    const exitPrice = legFill(rawTarget, qty)
    const pnl = (exitPrice - entry) * qty
    return {
      leg: n, fraction: qty / quantity, quantity: qty, target_price: rawTarget,
      exit_time: time, exit_price: exitPrice, exit_reason: "target", pnl, pnl_r: pnl / risk,
    }
  }
  const legs = [
    mkLeg(1, entry + sd, quantity * 0.5, times[3]),
    mkLeg(2, entry + 2 * sd, quantity * 0.25, times[4]),
    mkLeg(3, entry + 3 * sd, quantity * 0.25, times[5]),
  ]
  const pnl = legs.reduce((s, l) => s + l.pnl, 0)
  const trade: BacktestTrade = {
    strategy_id: spec.id,
    strategy_name: spec.name,
    setup_key: "so-validation-1",
    signal_fingerprint: "fp-so-validation",
    signal_time: times[1],
    direction: "bullish",
    status: "closed",
    confluence: { scan: true, sweep: true, signal: true },
    confluence_score: 3,
    momentum: "BULLISH",
    rsi: 55,
    atr: 2,
    stop_atrs: STOP_ATRS,
    target_r: SCALE_OUT_RUNNER_TARGET_R,
    exit_mode: "scale_out",
    entry_time: times[2],
    entry_price: entry,
    stop_price: stop,
    target_price: entry + 3 * sd,
    initial_stop_price: stop,
    current_stop_price: entry * (1 + SLIPPAGE_PCT),
    leg1_target_price: entry + sd,
    leg2_target_price: entry + 2 * sd,
    leg3_target_price: entry + 3 * sd,
    legs,
    stop_adjustments: [
      { time: times[3], from_price: stop, to_price: entry - 0.5 * sd, reason: "leg1-filled" },
      { time: times[4], from_price: entry - 0.5 * sd, to_price: entry * (1 + SLIPPAGE_PCT), reason: "leg2-filled" },
    ],
    realized_pnl: pnl,
    realized_r: pnl / risk,
    quantity,
    equity_before: STARTING_EQUITY,
    risk_amount: risk,
    last_evaluated_time: times[5],
    mark_price: 169,
    unrealized_pnl: 0,
    unrealized_r: 0,
    exit_time: times[5],
    exit_price: legs.reduce((s, l) => s + l.exit_price * l.quantity, 0) / quantity,
    exit_reason: "target",
    pnl,
    pnl_r: pnl / risk,
  } as unknown as BacktestTrade
  const row = {
    strategy_id: spec.id,
    strategy_name: spec.name,
    account: spec.account,
    rules: spec,
    candle_count: candles.length,
    first_candle: times[0],
    last_candle: times[5],
    evaluated_prefixes: candles.length - 1,
    analysis_errors: 0,
    excluded_future_candles: 0,
    excluded_incomplete_candles: 0,
    run_at: "2026-01-02T00:00:00.000Z",
    error: null,
    assumptions: {
      data_quality: { invalid_candle_times: 0, invalid_ohlc_rows: 0, duplicate_candle_times: 0, excluded_future_candles: 0 },
    },
    summary: {
      starting_equity: STARTING_EQUITY,
      realized_equity: STARTING_EQUITY + pnl,
      final_equity: STARTING_EQUITY + pnl,
      net_pnl: pnl,
      return_pct: (pnl / STARTING_EQUITY) * 100,
      open_unrealized_pnl: 0,
      total_pnl: pnl,
      total_return_pct: (pnl / STARTING_EQUITY) * 100,
      closed_trades: 1,
      open_trades: 0,
      wins: 1,
      losses: 0,
      breakeven: 0,
      win_rate: 100,
      gross_profit: pnl,
      gross_loss: 0,
      profit_factor: null,
      expectancy_r: pnl / risk,
      max_drawdown_pct: 0,
      rank_eligible: false,
    },
    trades: [trade],
  } as unknown as StrategyBacktestRow
  return { row, candles, trade }
}

test("accountError accepts a reconciling scale-out trade and rejects tampered legs", () => {
  const { row, candles, trade } = scaleOutSavedRow()
  assert.equal(accountError(row, candles, "1h"), null)
  const tampered = structuredClone(trade) as BacktestTrade
  tampered.legs![0].pnl += 5
  const badRow = { ...row, trades: [tampered] } as unknown as StrategyBacktestRow
  assert.match(accountError(badRow, candles, "1h") ?? "", /leg P&L|realized|reconcile/)
  const badFraction = structuredClone(trade) as BacktestTrade
  badFraction.legs![0].fraction = 0.25
  assert.match(accountError({ ...row, trades: [badFraction] } as unknown as StrategyBacktestRow, candles, "1h") ?? "", /fraction/)
})

test("accountError enforces the requested exit mode (stale-engine guard)", () => {
  const { row, candles } = scaleOutSavedRow()
  const soRow = structuredClone(row) as StrategyBacktestRow
  soRow.assumptions.exit_mode = "scale_out"
  assert.equal(accountError(soRow, candles, "1h", "scale_out"), null)
  assert.match(accountError(soRow, candles, "1h", "fixed") ?? "", /exit mode/)
  // Stale engine: scale-out requested but assumptions carry no exit_mode
  // (the pre-scale-out Python service) — must fail, not save fixed trades.
  assert.match(accountError(row, candles, "1h", "scale_out") ?? "", /assumptions/)
  // Stale engine variant: assumptions claim scale-out but trades omit it.
  const staleRow = structuredClone(soRow) as StrategyBacktestRow
  delete (staleRow.trades[0] as unknown as Record<string, unknown>).exit_mode
  assert.match(accountError(staleRow, candles, "1h", "scale_out") ?? "", /exit mode does not match/)
  // Legacy fixed saves stay valid when no mode is enforced.
  assert.equal(accountError(row, candles, "1h"), null)
})

test("accountError auto mode enforces per-strategy profiles", () => {
  const { row, candles, trade } = scaleOutSavedRow()
  // direction-baseline profiles to scale_out: accepts with auto assumptions.
  const soRow = structuredClone(row) as StrategyBacktestRow
  soRow.assumptions.exit_mode = "auto"
  assert.equal(accountError(soRow, candles, "1h", "auto"), null)
  // Same scale-out trade under a fixed-profile strategy (full-momentum)
  // must reject in auto mode.
  const spec = STRATEGIES.find((item) => item.id === "full-momentum")!
  const wrongProfileTrade = structuredClone(trade) as BacktestTrade
  wrongProfileTrade.strategy_id = spec.id
  wrongProfileTrade.strategy_name = spec.name
  const wrongProfileRow = {
    ...soRow,
    strategy_id: spec.id,
    strategy_name: spec.name,
    account: spec.account,
    rules: spec,
    trades: [wrongProfileTrade],
  } as unknown as StrategyBacktestRow
  assert.match(accountError(wrongProfileRow, candles, "1h", "auto") ?? "", /exit mode does not match/)
  // Auto run whose assumptions do not confirm "auto" (e.g. a global-mode
  // payload) must fail closed.
  assert.match(accountError(row, candles, "1h", "auto") ?? "", /assumptions/)
})

/* ---------------- replay decoration ---------------- */

test("scaleOutReplayDecor builds stop-path segments, TP slices and leg markers", () => {
  const trade = {
    exitMode: "scale_out" as const,
    entryTime: "2026-01-01T02:00:00.000Z",
    exitTime: "2026-01-01T05:00:00.000Z",
    stopPrice: 157.032,
    initialStopPrice: 157.032,
    targetPrice: 169.032,
    leg1TargetPrice: 163.032,
    leg2TargetPrice: 166.032,
    leg3TargetPrice: 169.032,
    legs: [
      { leg: 1, fraction: 0.5, quantity: 5, targetPrice: 163.032, exitTime: "2026-01-01T03:00:00.000Z", exitPrice: 163, exitReason: "target", pnl: 50, pnlR: 0.49 },
      { leg: 2, fraction: 0.25, quantity: 2.5, targetPrice: 166.032, exitTime: "2026-01-01T04:00:00.000Z", exitPrice: 166, exitReason: "target", pnl: 50, pnlR: 0.5 },
    ],
    stopAdjustments: [
      { time: "2026-01-01T03:00:00.000Z", fromPrice: 157.032, toPrice: 158.532, reason: "leg1-filled" },
      { time: "2026-01-01T04:00:00.000Z", fromPrice: 158.532, toPrice: 160.064, reason: "leg2-filled" },
    ],
  }
  const decor = scaleOutReplayDecor(trade as never)
  assert.deepEqual(
    decor.segments.filter((s) => s.kind === "stop").map((s) => s.price),
    [157.032, 158.532, 160.064],
  )
  assert.deepEqual(decor.segments.filter((s) => s.kind !== "stop").map((s) => s.kind), ["tp1", "tp2", "tp3"])
  assert.equal(decor.segments.find((s) => s.kind === "tp1")!.toTime, "2026-01-01T03:00:00.000Z")
  assert.deepEqual(decor.markers.map((m) => m.label), ["L1 50% +0.49R", "L2 25% +0.50R"])
  assert.deepEqual(scaleOutReplayDecor({ ...trade, exitMode: "fixed" } as never), { segments: [], markers: [] })
})
