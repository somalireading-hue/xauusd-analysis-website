import assert from "node:assert/strict"
import test from "node:test"

import fixtureJson from "./fixtures/valid-dashboard.json"
import backtestFixtureJson from "./fixtures/backtest-accounts.json"
import { authorizeStrategyAdmin } from "../lib/admin-auth"
import { accountError, runStrategyBacktest } from "../lib/backtest"
import { validateCachedCandles } from "../lib/candle-quality"
import { readFuturesCandles } from "../lib/candle-store"
import { selectLatestBacktestRun } from "../lib/fetch"
import { currentAtr, emaOf, toSeconds } from "../lib/indicators"
import { activatePaperPosition, evaluatePaperBar, syncPaperPositions } from "../lib/paper"
import { computeRiskPlan } from "../lib/risk"
import { runScan, validateServicePayload } from "../lib/scan"
import { wilderRsiSeries } from "../lib/summary"
import {
  candleSeconds,
  closedCandles,
  hasLatestClosedCandle,
  currentStrategySetup,
  invalidBacktestReason,
  DEFAULT_STRATEGY_ID,
  STOP_ATRS,
  STRATEGIES,
  TARGET_R,
} from "../lib/strategies"
import type {
  CandleRow,
  DashboardData,
  PaperPositionRow,
  StrategyBacktestRow,
  StrategySetup,
} from "../lib/types"

const NOW = Date.parse("2026-01-03T22:00:00.000Z")
const BACKTEST_NOW = Date.parse("2026-01-03T17:00:00.000Z")
const fixture = fixtureJson as unknown as DashboardData

function cloneFixture(): DashboardData {
  return JSON.parse(JSON.stringify(fixture)) as DashboardData
}

function scanServicePayload(interval: "1h" | "4h" = "1h"): any {
  const data = cloneFixture()
  const base = Date.parse(data.candles[0].time)
  const seconds = interval === "4h" ? 14_400 : 3_600
  const shift = (value: unknown) => {
    if (typeof value !== "string") return value
    const parsed = Date.parse(value)
    if (!Number.isFinite(parsed)) return value
    const hours = (parsed - base) / 3_600_000
    return new Date(base + hours * seconds * 1000).toISOString()
  }
  const rows = (values: any[]) => values.map((row) => Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      key === "interval" ? interval : key === "time" || key.endsWith("_time") ? shift(value) : value,
    ]),
  ))
  return {
    ok: true,
    symbol: "GC=F",
    interval,
    source: "futures",
    provider: "yfinance",
    meta: {
      symbol: "GC=F",
      interval,
      source: "futures",
      provider: "yfinance",
      data_quality: {
        invalid_candle_times: 0,
        invalid_ohlc_rows: 0,
        duplicate_candle_times: 0,
        excluded_future_candles: 0,
        excluded_incomplete_candles: 0,
      },
    },
    candles: data.candles.map((row, index) => ({
      symbol: "GC=F",
      interval,
      source: "futures",
      time: new Date(base + index * seconds * 1000).toISOString(),
      open: row.open,
      high: row.high,
      low: row.low,
      close: row.close,
      volume: row.volume,
    })),
    strategy_setups: rows(data.scan!.strategy_setups!),
    swings: rows(data.swings),
    bos_choch: rows(data.bos),
    order_blocks: rows(data.orderBlocks),
    fvgs: rows(data.fvgs),
    liquidity_zones: rows(data.liquidity),
    previous_high_low: rows(data.previousHighLow),
    waves: rows(data.waves),
    signals: rows(data.signals),
    momentum: data.scan!.momentum,
    exhaustion: data.scan!.exhaustion,
    wave_direction: data.scan!.wave_direction,
  }
}

function defaultSetup(data: DashboardData): StrategySetup {
  const setup = data.scan?.strategy_setups?.find((row) => row.strategy_id === DEFAULT_STRATEGY_ID)
  assert.ok(setup)
  return setup
}

function candle(time: string, open = 100, high = 101, low = 99, close = 100.5): CandleRow {
  return { symbol: "GC=F", interval: "1h", time, open, high, low, close, volume: 1000, source: "futures" }
}

function pendingPosition(overrides: Partial<PaperPositionRow> = {}): PaperPositionRow {
  const spec = STRATEGIES.find((strategy) => strategy.id === DEFAULT_STRATEGY_ID)!
  return {
    id: 1,
    symbol: "GC=F",
    interval: "1h",
    strategy_id: spec.id,
    strategy_name: spec.name,
    setup_key: "setup-1",
    signal_fingerprint: "fingerprint-1",
    signal_time: "2026-01-01T01:00:00.000Z",
    direction: "bullish",
    status: "pending",
    confluence: { scan: true, sweep: true, signal: true },
    rules: spec,
    atr: 2,
    stop_atrs: STOP_ATRS,
    target_r: TARGET_R,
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
    created_at: "2026-01-01T01:00:00.000Z",
    ...overrides,
  }
}

test("candle validation separates forming, future, invalid and duplicate rows", () => {
  const now = Date.parse("2026-01-01T02:30:00.000Z")
  const first = candle("2026-01-01T00:00:00.000Z")
  const second = candle("2026-01-01T01:00:00.000Z", 101, 102, 100, 101.5)
  const forming = candle("2026-01-01T02:00:00.000Z")
  const future = candle("2026-01-01T04:00:00.000Z")
  const invalid = candle("2026-01-01T01:30:00.000Z", 100, 99, 101, 100)
  const report = validateCachedCandles(
    [second, forming, future, first, invalid, { ...second, close: 101.75 }],
    "GC=F",
    "1h",
    now,
  )
  assert.equal(report.excludedIncomplete, 1)
  assert.equal(report.excludedFuture, 1)
  assert.equal(report.invalid, 1)
  assert.equal(report.duplicates, 1)
  assert.deepEqual(report.candles.map((row) => row.time), [first.time])
  assert.equal(toSeconds("2026-01-01T00:00:00"), Date.parse("2026-01-01T00:00:00Z") / 1000)
  assert.equal(toSeconds("2026-01-01T05:30:00+05:30"), Date.parse("2026-01-01T00:00:00Z") / 1000)
  const sourceReport = validateCachedCandles([
    { ...first, source: "spot" },
    { ...second, source: "futures" },
    { ...candle("2026-01-01T00:30:00.000Z"), source: undefined },
  ], "GC=F", "1h", now, "futures")
  assert.equal(sourceReport.invalid, 2)
  assert.deepEqual(sourceReport.candles.map((row) => row.source), ["futures"])
  const spotFirst = { ...first, source: "spot", close: 100.75 }
  for (const rows of [[spotFirst, first], [first, spotFirst]]) {
    const mixed = validateCachedCandles(rows, "GC=F", "1h", now, "futures")
    assert.equal(mixed.invalid, 1)
    assert.equal(mixed.duplicates, 0)
    assert.deepEqual(mixed.candles.map((row) => row.close), [first.close])
  }
})

test("the persistence reader filters futures and revalidates mixed sources and duplicates", async () => {
  const now = Date.parse("2026-01-01T02:30:00.000Z")
  const first = candle("2026-01-01T00:00:00.000Z")
  const second = candle("2026-01-01T01:00:00.000Z", 101, 102, 100, 101.5)
  const rows = [
    { ...first, source: "spot", close: 100.75 },
    first,
    second,
    { ...second, close: 101.75 },
  ]
  const filters: Array<[string, unknown]> = []
  const supabase = {
    from(table: string) {
      assert.equal(table, "candles")
      return candleQuery(rows, (column, value) => filters.push([column, value]))
    },
  }
  const result = await readFuturesCandles(supabase, "GC=F", "1h", now)
  assert.equal(result.error, null)
  assert.ok(filters.some(([column, value]) => column === "source" && value === "futures"))
  assert.equal(result.quality?.invalid, 1)
  assert.equal(result.quality?.duplicates, 1)
  assert.deepEqual(result.candles.map((row) => row.time), [first.time])
})

test("browser EMA, RSI and ATR match the independent Python fixture", () => {
  const data = cloneFixture()
  const setup = defaultSetup(data)
  const closes = data.candles.map((row) => row.close)
  const rsi = wilderRsiSeries(closes, 14)
  assert.ok(Math.abs(rsi[rsi.length - 1] - Number(setup.rsi)) < 0.00006)
  const ema20 = emaOf(data.candles.map((row) => ({ ...row, time: candleSeconds(row.time) })), 20)
  const ema50 = emaOf(data.candles.map((row) => ({ ...row, time: candleSeconds(row.time) })), 50)
  assert.ok(Math.abs(ema20[ema20.length - 1].value - Number(setup.ema20)) < 0.00006)
  assert.ok(Math.abs(ema50[ema50.length - 1].value - Number(setup.ema50)) < 0.00006)
  assert.ok(Math.abs((currentAtr(data.candles, 14) ?? 0) - Number(setup.atr)) < 0.000001)
})

test("independent valid setup passes only at its closed-candle instant", () => {
  const data = cloneFixture()
  assert.equal(currentStrategySetup(data, DEFAULT_STRATEGY_ID, NOW)?.valid, true)
  const plan = computeRiskPlan(data, NOW)
  assert.equal(plan?.valid, true)
  assert.equal(plan?.entry, 113.3)
  assert.ok(plan?.stop && plan.stop.price < plan.entry!)

  const early = currentStrategySetup(data, DEFAULT_STRATEGY_ID, NOW - 30 * 60 * 1000)
  assert.equal(early?.valid, false)
  assert.match(early?.reason ?? "", /stale|forming/i)
})

test("phase-aware freshness rejects stale plans and supports off-grid 4h bars", () => {
  const data = cloneFixture()
  const stale = currentStrategySetup(data, DEFAULT_STRATEGY_ID, NOW + 60 * 60 * 1000)
  assert.equal(stale?.valid, false)
  assert.match(stale?.reason ?? "", /stale|newest closed candle/i)
  assert.equal(computeRiskPlan(data, NOW + 60 * 60 * 1000)?.valid, false)

  const offGrid = [candle("2026-01-03T13:00:00.000Z")]
  assert.equal(hasLatestClosedCandle(offGrid, "4h", Date.parse("2026-01-03T19:00:00.000Z")), true)
  assert.equal(hasLatestClosedCandle(offGrid, "4h", Date.parse("2026-01-03T21:01:00.000Z")), false)
})

test("forming, future, stale and legacy setups cannot authorize a plan", () => {
  const formingData = cloneFixture()
  const forming = candle("2026-01-03T22:00:00.000Z", 500, 501, 499, 500.5)
  formingData.candles.push(forming)
  assert.equal(closedCandles(formingData.candles, "1h", NOW + 30 * 60 * 1000).length, 70)
  const formingSetup = defaultSetup(formingData)
  formingSetup.signal_time = forming.time
  formingSetup.entry_reference = forming.close
  formingData.signals.forEach((row) => { row.time = forming.time; row.event_time = forming.time })
  const formingResult = currentStrategySetup(formingData, DEFAULT_STRATEGY_ID, NOW + 30 * 60 * 1000)
  assert.equal(formingResult?.valid, false)
  assert.match(formingResult?.reason ?? "", /forming|stale/i)

  const futureData = cloneFixture()
  defaultSetup(futureData).signal_time = "2026-01-03T23:00:00.000Z"
  assert.match(currentStrategySetup(futureData, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /future|stale/i)

  const staleData = cloneFixture()
  defaultSetup(staleData).signal_time = "2026-01-03T20:00:00.000Z"
  assert.match(currentStrategySetup(staleData, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /stale/i)

  const legacy = cloneFixture()
  legacy.scan!.strategy_setups = null
  assert.equal(currentStrategySetup(legacy, DEFAULT_STRATEGY_ID, NOW)?.valid, false)
  assert.match(currentStrategySetup(legacy, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /legacy/i)
})

test("tampering, missing identity, conflicts and data errors fail closed", () => {
  const tampered = cloneFixture()
  defaultSetup(tampered).atr = Number(defaultSetup(tampered).atr) + 0.1
  assert.match(currentStrategySetup(tampered, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /indicator context/i)

  const missingIdentity = cloneFixture()
  delete missingIdentity.signals[0].event_id
  assert.match(currentStrategySetup(missingIdentity, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /identity/i)

  const conflict = cloneFixture()
  const signal = conflict.signals.find((row) => row.type === "SIGNAL")!
  signal.direction = "bearish"
  signal.agreement = false
  const conflictSetup = currentStrategySetup(conflict, DEFAULT_STRATEGY_ID, NOW)
  assert.equal(conflictSetup?.valid, false)
  assert.match(conflictSetup?.reason ?? "", /disagree/i)
  const plan = computeRiskPlan(conflict, NOW)
  assert.equal(plan?.valid, false)
  assert.equal(plan?.bias, "NEUTRAL")
  assert.equal(plan?.entry, null)
  assert.equal(plan?.stop, null)
  assert.equal(plan?.tp1, null)
  assert.equal(plan?.tp2, null)
  assert.equal(plan?.tp3, null)

  const qualityError = cloneFixture()
  qualityError.error = "Candle quality: future-opening candles"
  assert.equal(currentStrategySetup(qualityError, DEFAULT_STRATEGY_ID, NOW)?.valid, false)

  const spotScan = cloneFixture()
  spotScan.scan!.source = "spot"
  assert.equal(currentStrategySetup(spotScan, DEFAULT_STRATEGY_ID, NOW)?.valid, false)
  assert.match(currentStrategySetup(spotScan, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /futures snapshot/i)
  assert.equal(computeRiskPlan(spotScan, NOW)?.valid, false)

  const spotCandle = cloneFixture()
  spotCandle.candles[0].source = "spot"
  assert.equal(currentStrategySetup(spotCandle, DEFAULT_STRATEGY_ID, NOW)?.valid, false)
  assert.match(currentStrategySetup(spotCandle, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /non-futures source/i)
  assert.equal(computeRiskPlan(spotCandle, NOW)?.valid, false)
})

test("incomplete or mismatched nine-account snapshots cannot authorize a plan", () => {
  const incomplete = cloneFixture()
  incomplete.scan!.strategy_setups = incomplete.scan!.strategy_setups!.slice(0, 8)
  assert.equal(currentStrategySetup(incomplete)?.valid, false)
  assert.match(currentStrategySetup(incomplete)?.reason ?? "", /nine distinct/i)
  assert.equal(computeRiskPlan(incomplete)?.valid, false)

  const missingDefault = cloneFixture()
  missingDefault.scan!.strategy_setups = missingDefault.scan!.strategy_setups!
    .filter((setup) => setup.strategy_id !== DEFAULT_STRATEGY_ID)
  const missingDefaultResult = currentStrategySetup(missingDefault, DEFAULT_STRATEGY_ID, NOW)
  assert.equal(missingDefaultResult?.valid, false)
  assert.match(missingDefaultResult?.reason ?? "", /default strategy setup is missing/i)
  const missingDefaultPlan = computeRiskPlan(missingDefault, NOW)
  assert.equal(missingDefaultPlan?.valid, false)
  assert.equal(missingDefaultPlan?.entry, null)

  const duplicate = cloneFixture()
  duplicate.scan!.strategy_setups![0] = { ...duplicate.scan!.strategy_setups![1] }
  assert.equal(currentStrategySetup(duplicate)?.valid, false)

  const mixedTimes = cloneFixture()
  mixedTimes.scan!.strategy_setups![0].signal_time = "2026-01-03T20:00:00.000Z"
  const mixedTimesResult = currentStrategySetup(mixedTimes, DEFAULT_STRATEGY_ID, NOW)
  assert.equal(mixedTimesResult?.valid, false)
  assert.match(mixedTimesResult?.reason ?? "", /same latest closed candle/i)
  assert.equal(computeRiskPlan(mixedTimes, NOW)?.valid, false)

  const wrongAssumption = cloneFixture()
  wrongAssumption.scan!.strategy_setups![0].stop_atrs = 2
  assert.equal(currentStrategySetup(wrongAssumption, DEFAULT_STRATEGY_ID, NOW)?.valid, false)
  assert.match(currentStrategySetup(wrongAssumption, DEFAULT_STRATEGY_ID, NOW)?.reason ?? "", /assumptions/i)
})

test("two-of-three evidence does not satisfy the default three-of-three plan", () => {
  const data = cloneFixture()
  const setup = defaultSetup(data)
  setup.confluence_score = 2
  setup.confluence = { scan: true, sweep: true, signal: false }
  data.signals = data.signals.filter((row) => row.type !== "SIGNAL")
  data.signals.forEach((row) => {
    row.confluence = { scan: true, sweep: true, signal: false }
    row.agreement = false
  })
  const result = currentStrategySetup(data, DEFAULT_STRATEGY_ID, NOW)
  assert.equal(result?.valid, false)
  assert.match(result?.reason ?? "", /3\/3|confluence/i)
})

test("scanner enforces feed, interval, setup identity, and event time", () => {
  for (const interval of ["1h", "4h"] as const) {
    const payload = scanServicePayload(interval)
    const validated = validateServicePayload(payload, interval, Date.now())
    assert.equal(validated.candles.length, 70)
    assert.equal(validated.setups.length, 9)
  }
  const wrongInterval = scanServicePayload("1h")
  wrongInterval.interval = "4h"
  assert.throws(() => validateServicePayload(wrongInterval, "1h", Date.now()), /identity/i)
  const wrongFeed = scanServicePayload("1h")
  wrongFeed.source = "spot"
  assert.throws(() => validateServicePayload(wrongFeed, "1h", Date.now()), /futures feed/i)
  const wrongProvider = scanServicePayload("1h")
  wrongProvider.provider = "twelvedata"
  wrongProvider.meta.provider = "twelvedata"
  assert.throws(() => validateServicePayload(wrongProvider, "1h", Date.now()), /provider/i)
  for (const provider of ["twelvedata", null]) {
    const wrongCandleProvider = scanServicePayload("1h")
    wrongCandleProvider.candles[0].provider = provider
    assert.throws(() => validateServicePayload(wrongCandleProvider, "1h", Date.now()), /provider/i)
  }
  const conflictingSnapshot = scanServicePayload("1h")
  conflictingSnapshot.signals[0].symbol = "XAU/USD"
  assert.throws(() => validateServicePayload(conflictingSnapshot, "1h", Date.now()), /conflicting symbol/)
  const missingCandleIdentity = scanServicePayload("1h")
  delete missingCandleIdentity.candles[0].symbol
  assert.throws(() => validateServicePayload(missingCandleIdentity, "1h", Date.now()), /mismatched symbol\/interval/i)
  const mixedCandleFeed = scanServicePayload("1h")
  mixedCandleFeed.candles[0].source = "spot"
  assert.throws(() => validateServicePayload(mixedCandleFeed, "1h", Date.now()), /non-futures source/i)
  const badSetup = scanServicePayload("1h")
  badSetup.strategy_setups[0].account = 99
  assert.throws(() => validateServicePayload(badSetup, "1h", Date.now()), /identity\/assumptions/i)
  const futureEvent = scanServicePayload("1h")
  futureEvent.signals[0].event_time = "2099-01-01T00:00:00Z"
  assert.throws(() => validateServicePayload(futureEvent, "1h", Date.now()), /nonfuture/i)
})

test("paper execution applies adverse fills and conservative exits", () => {
  const entryBar = candle("2026-01-01T02:00:00.000Z", 100, 101, 99, 100.5)
  const active = activatePaperPosition(pendingPosition(), entryBar, 10_000)
  assert.equal(active.status, "open")
  assert.ok(Math.abs((active.entry_price ?? 0) - 100.02) < 1e-9)
  assert.ok(Math.abs((active.stop_price ?? 0) - 97.02) < 1e-9)
  assert.ok(Math.abs((active.target_price ?? 0) - 106.02) < 1e-9)

  const marked = evaluatePaperBar(active, entryBar)
  assert.equal(marked.closed, false)
  const target = evaluatePaperBar(marked.position, candle("2026-01-01T03:00:00.000Z", 100.5, 107, 100, 106))
  assert.equal(target.position.exit_reason, "target")
  assert.ok((target.position.pnl ?? 0) > 0)
  const ambiguous = evaluatePaperBar(active, candle("2026-01-01T03:00:00.000Z", 100, 107, 96, 100))
  assert.equal(ambiguous.position.exit_reason, "stop")
  assert.ok((ambiguous.position.pnl ?? 0) < 0)
  assert.ok(Math.abs((ambiguous.position.pnl ?? 0) + 100) < 1e-6)
  const gap = evaluatePaperBar(active, candle("2026-01-01T03:00:00.000Z", 96, 97, 95, 96.5))
  assert.equal(gap.position.exit_reason, "gap-stop")
})

test("journal client uses only the atomic RPC and reports exclusions once", async () => {
  const data = cloneFixture()
  const setups = data.scan!.strategy_setups!
  const calls: Array<{ name: string; args: any }> = []
  const supabase = {
    rpc(name: string, args: any) {
      calls.push({ name, args })
      return Promise.resolve({
        data: { ok: true, inserted: 1, activated: 2, closed: 3, expired: 4, pending: 5, open: 6 },
        error: null,
      })
    },
    from() { throw new Error("direct table access is forbidden in this test") },
  }
  const forming = candle("2026-01-03T22:00:00.000Z")
  const future = candle("2026-01-03T23:00:00.000Z")
  const result = await syncPaperPositions(
    supabase,
    "GC=F",
    "1h",
    [...data.candles, forming, future],
    setups,
    NOW + 30 * 60 * 1000,
  )
  assert.equal(result.ok, true, result.error)
  assert.equal(result.inserted, 1)
  assert.equal(result.activated, 2)
  assert.equal(result.closed, 3)
  assert.equal(result.expired, 4)
  assert.equal(result.excludedIncomplete, 1)
  assert.equal(result.excludedFuture, 1)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, "sync_paper_positions")
  assert.equal(calls[0].args.p_candles.length, 70)
  assert.equal(calls[0].args.p_setups.length, 9)
  assert.equal(calls[0].args.p_now, new Date(NOW + 30 * 60 * 1000).toISOString())
})

test("journal client rejects incomplete accounts and RPC errors without writing", async () => {
  const data = cloneFixture()
  let rpcCalls = 0
  const supabase = {
    rpc() { rpcCalls += 1; return Promise.resolve({ data: null, error: { message: "synthetic RPC failure" } }) },
    from() { throw new Error("direct table access is forbidden") },
  }
  const incomplete = await syncPaperPositions(supabase, "GC=F", "1h", data.candles, data.scan!.strategy_setups!.slice(1), NOW)
  assert.equal(incomplete.ok, false)
  assert.match(incomplete.error ?? "", /nine/i)
  assert.equal(rpcCalls, 0)

  const failed = await syncPaperPositions(supabase, "GC=F", "1h", data.candles, data.scan!.strategy_setups!, NOW)
  assert.equal(failed.ok, false)
  assert.match(failed.error ?? "", /synthetic RPC failure/)
  assert.equal(rpcCalls, 1)

  const mixedSource = await syncPaperPositions(
    supabase,
    "GC=F",
    "1h",
    data.candles.map((row, index) => index === 0 ? { ...row, source: "spot" } : row),
    data.scan!.strategy_setups!,
    NOW,
  )
  assert.equal(mixedSource.ok, false)
  assert.match(mixedSource.error ?? "", /non-futures source/i)
  assert.equal(rpcCalls, 1)

  const missingSource = await syncPaperPositions(
    supabase,
    "GC=F",
    "1h",
    data.candles.map((row, index) => index === 0 ? { ...row, source: undefined } : row),
    data.scan!.strategy_setups!,
    NOW,
  )
  assert.equal(missingSource.ok, false)
  assert.match(missingSource.error ?? "", /missing or non-futures source/i)
  assert.equal(rpcCalls, 1)

  const duplicate = await syncPaperPositions(
    supabase,
    "GC=F",
    "1h",
    [...data.candles, { ...data.candles[0] }],
    data.scan!.strategy_setups!,
    NOW,
  )
  assert.equal(duplicate.ok, false)
  assert.match(duplicate.error ?? "", /duplicate/i)
  assert.equal(rpcCalls, 1)
})

test("lost scan saves are confirmed independently for both intervals", async () => {
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const previousFetch = globalThis.fetch
  const saves: any[] = []
  const finishes: any[] = []
  const errorInserts: any[] = []
  const confirmationCalls: Array<Record<string, unknown>> = []
  const requests: any[] = []
  const claims: any[] = []
  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    globalThis.fetch = async (_input: any, init: any) => {
      const body = JSON.parse(init.body)
      requests.push({ body, headers: init.headers })
      return new Response(JSON.stringify(scanServicePayload(body.interval)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }
    const supabase = {
      from(table: string) {
        if (table === "cache_meta") return cacheQuery("futures")
        assert.equal(table, "scan_runs")
        const filters: Record<string, unknown> = {}
        const api: any = {
          select: () => api,
          eq: (column: string, value: unknown) => { filters[column] = value; return api },
          limit: () => api,
          insert: (row: any) => { errorInserts.push(row); return Promise.resolve({ data: null, error: null }) },
          then: (resolve: any, reject: any) => {
            confirmationCalls.push({ ...filters })
            const payload = scanServicePayload(filters.interval as "1h" | "4h")
            return Promise.resolve({
              data: [{
                symbol: "GC=F",
                interval: filters.interval,
                data_rows: 70,
                source: "futures",
                strategy_setups: payload.strategy_setups,
                finished_at: new Date().toISOString(),
              }],
              error: null,
            }).then(resolve, reject)
          },
        }
        return api
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_scan") {
          claims.push(args)
          return Promise.resolve({ data: [{ status: "claimed" }], error: null })
        }
        if (name === "save_strategy_scan") {
          saves.push(args)
          return Promise.reject(new Error("synthetic lost scan response"))
        }
        if (name === "finish_strategy_operation") {
          finishes.push(args)
          return Promise.resolve({ data: null, error: null })
        }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const results = await runScan(supabase, { adminKey: "test-admin-key" })
    assert.equal(results.length, 2)
    assert.ok(results.every((result) => result.status === "ok" && result.confirmed === true), JSON.stringify(results))
    assert.equal(saves.length, 2)
    assert.equal(requests.length, 2)
    assert.equal(claims.length, 2)
    assert.ok(claims.every((claim) => claim.p_force === false))
    assert.ok(requests.every((request) => request.headers["x-strategy-admin-key"] === "test-admin-key"))
    assert.equal(finishes.length, 0)
    assert.equal(errorInserts.length, 0)
    assert.equal(confirmationCalls.length, 2)
    for (const call of confirmationCalls) {
      const save = saves.find((row) => row.p_interval === call.interval)
      assert.ok(save)
      assert.equal(call.operation_run_id, save.p_run_id)
      assert.equal(call.symbol, "GC=F")
      assert.equal(call.status, "ok")
    }
  } finally {
    globalThis.fetch = previousFetch
    if (previousUrl == null) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
  }
})

test("failed scan reconciliation releases its claim and rejects non-futures confirmation", async () => {
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const previousFetch = globalThis.fetch
  const saves: any[] = []
  const finishes: any[] = []
  const errorInserts: any[] = []
  const claims: any[] = []
  let fetches = 0
  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    globalThis.fetch = async () => {
      fetches += 1
      return new Response(JSON.stringify(scanServicePayload("1h")), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }
    const supabase = {
      from(table: string) {
        if (table === "cache_meta") return cacheQuery("futures")
        assert.equal(table, "scan_runs")
        const filters: Record<string, unknown> = {}
        const api: any = {
          select: () => api,
          eq: (column: string, value: unknown) => { filters[column] = value; return api },
          limit: () => api,
          insert: (row: any) => {
            errorInserts.push(row)
            return Promise.reject(new Error("synthetic error-row insert failure"))
          },
          then: (resolve: any, reject: any) => {
            const payload = scanServicePayload(filters.interval as "1h" | "4h")
            return Promise.resolve({
              data: [{
                symbol: "GC=F",
                interval: filters.interval,
                data_rows: 70,
                source: "spot",
                strategy_setups: payload.strategy_setups,
                finished_at: new Date().toISOString(),
              }],
              error: null,
            }).then(resolve, reject)
          },
        }
        return api
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_scan") {
          claims.push(args)
          return Promise.resolve({
            data: [{ status: args.p_interval === "4h" ? "skipped" : "claimed", reason: "test skip" }],
            error: null,
          })
        }
        if (name === "save_strategy_scan") {
          saves.push(args)
          return Promise.reject(new Error("synthetic lost scan response"))
        }
        if (name === "finish_strategy_operation") {
          finishes.push(args)
          return Promise.resolve({ data: null, error: null })
        }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const results = await runScan(supabase, { adminKey: "test-admin-key", force: true })
    assert.equal(results[0].status, "error")
    assert.match(results[0].error ?? "", /not confirmed/i)
    assert.equal(results[1].status, "skipped")
    assert.equal(fetches, 1)
    assert.equal(saves.length, 1)
    assert.equal(claims.length, 2)
    assert.ok(claims.every((claim) => claim.p_force === true))
    assert.equal(errorInserts.length, 1)
    assert.equal(errorInserts[0].source, "futures")
    assert.equal(finishes.length, 1)
    assert.equal(finishes[0].p_ok, false)
    assert.equal(finishes[0].p_run_id, saves[0].p_run_id)
    assert.equal(errorInserts[0].operation_run_id, saves[0].p_run_id)
  } finally {
    globalThis.fetch = previousFetch
    if (previousUrl == null) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
  }
})

test("non-futures futures-cache metadata fails before claim or service", async () => {
  const previousFetch = globalThis.fetch
  let fetches = 0
  let claims = 0
  globalThis.fetch = async () => { fetches += 1; throw new Error("service must not be called") }
  const supabase = {
    from(table: string) {
      if (table === "cache_meta") return cacheQuery("spot")
      if (table === "scan_runs") return { insert: () => Promise.resolve({ error: null }) }
      throw new Error(`unexpected table ${table}`)
    },
    rpc() { claims += 1; return Promise.resolve({ data: null, error: null }) },
  }
  try {
    const results = await runScan(supabase)
    assert.ok(results.every((result) => result.status === "error" && /cache metadata/.test(result.error ?? "")))
    assert.equal(fetches, 0)
    assert.equal(claims, 0)
  } finally {
    globalThis.fetch = previousFetch
  }
})

function backtestRow(runId: string, runAt: string, index: number): StrategyBacktestRow {
  const spec = STRATEGIES[index]
  return {
    id: index + 1,
    run_id: runId,
    symbol: "GC=F",
    interval: "1h",
    strategy_id: spec.id,
    strategy_name: spec.name,
    account: spec.account,
    rules: spec,
    summary: {} as StrategyBacktestRow["summary"],
    trades: [],
    assumptions: {},
    run_at: runAt,
    candle_count: 70,
    first_candle: "2026-01-01T00:00:00Z",
    last_candle: "2026-01-03T21:00:00Z",
  }
}

test("lost scan confirmation rejects extra setup rows", async () => {
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const previousFetch = globalThis.fetch
  const saves: any[] = []
  const finishes: any[] = []
  const errorInserts: any[] = []
  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    globalThis.fetch = async () => new Response(JSON.stringify(scanServicePayload("1h")), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })
    const payload = scanServicePayload("1h")
    const supabase = {
      from(table: string) {
        if (table === "cache_meta") return cacheQuery("futures")
        assert.equal(table, "scan_runs")
        const api: any = {
          select: () => api,
          eq: () => api,
          limit: () => api,
          insert: (row: any) => {
            errorInserts.push(row)
            return Promise.resolve({ data: null, error: null })
          },
          then: (resolve: any, reject: any) => Promise.resolve({
            data: [{
              symbol: "GC=F",
              interval: "1h",
              data_rows: 70,
              source: "futures",
              finished_at: new Date(NOW).toISOString(),
              strategy_setups: [...payload.strategy_setups, payload.strategy_setups[0]],
            }],
            error: null,
          }).then(resolve, reject),
        }
        return api
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_scan") {
          return Promise.resolve({
            data: [{ status: args.p_interval === "1h" ? "claimed" : "skipped", reason: "test" }],
            error: null,
          })
        }
        if (name === "save_strategy_scan") {
          saves.push(args)
          return Promise.reject(new Error("synthetic lost save"))
        }
        if (name === "finish_strategy_operation") {
          finishes.push(args)
          return Promise.resolve({ data: null, error: null })
        }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const results = await runScan(supabase, { adminKey: "test-admin-key" })
    assert.equal(results[0].status, "error")
    assert.match(results[0].error ?? "", /not confirmed/i)
    assert.equal(results[1].status, "skipped")
    assert.equal(saves.length, 1)
    assert.equal(errorInserts.length, 1)
    assert.equal(finishes.length, 1)
  } finally {
    globalThis.fetch = previousFetch
    if (previousUrl == null) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
  }
})

test("missing cache metadata cannot be treated as a fresh futures skip", async () => {
  const previousFetch = globalThis.fetch
  const claims: any[] = []
  let fetches = 0
  try {
    globalThis.fetch = async () => { fetches += 1; throw new Error("must not be called") }
    const supabase = {
      from(table: string) {
        assert.equal(table, "cache_meta")
        return candleQuery([])
      },
      rpc(name: string, args: any) {
        assert.equal(name, "claim_strategy_scan")
        claims.push(args)
        return Promise.resolve({ data: [{ status: "skipped", reason: "synthetic skip" }], error: null })
      },
    }
    const results = await runScan(supabase)
    assert.equal(results.length, 2)
    assert.ok(results.every((result) => result.status === "skipped"))
    assert.equal(claims.length, 2)
    assert.ok(claims.every((claim) => claim.p_force === true))
    assert.equal(fetches, 0)
  } finally {
    globalThis.fetch = previousFetch
  }
})

test("legacy backtest quality failures cannot be ranked", () => {
  const original = (backtestFixtureJson as unknown as { backtests: StrategyBacktestRow[] }).backtests[0]
  const row = () => JSON.parse(JSON.stringify(original)) as StrategyBacktestRow
  assert.equal(invalidBacktestReason(row()), null)
  const forming = row()
  forming.excluded_incomplete_candles = 1
  forming.assumptions.data_quality = { excluded_incomplete_candles: 1 }
  assert.equal(invalidBacktestReason(forming), null)
  for (const mutate of [
    (value: StrategyBacktestRow) => { value.excluded_future_candles = 1 },
    (value: StrategyBacktestRow) => { value.analysis_errors = 1 },
    (value: StrategyBacktestRow) => { value.assumptions.data_quality = { invalid_ohlc_rows: 1 } },
    (value: StrategyBacktestRow) => { value.assumptions.data_quality = { duplicate_candle_times: 1 } },
    (value: StrategyBacktestRow) => { value.assumptions.data_quality = { payload_truncated_candles: 1 } },
  ]) {
    const invalid = row()
    mutate(invalid)
    assert.ok(invalidBacktestReason(invalid))
  }
})

test("latest backtest selection never mixes partial runs", () => {
  const oldRun = STRATEGIES.map((_, index) => backtestRow("old-run", "2026-01-01T00:00:00Z", index))
  const latestRun = STRATEGIES.map((_, index) => backtestRow("latest-run", "2026-01-02T00:00:00Z", index))
  const complete = selectLatestBacktestRun([...oldRun, ...latestRun])
  assert.equal(complete.error, null)
  assert.equal(complete.rows.length, 9)
  assert.ok(complete.rows.every((row) => row.run_id === "latest-run"))
  assert.deepEqual(complete.rows.map((row) => row.account), [1, 2, 3, 4, 5, 6, 7, 8, 9])

  const partial = selectLatestBacktestRun([...oldRun, ...latestRun.slice(0, 8)])
  assert.equal(partial.rows.length, 0)
  assert.match(partial.error ?? "", /complete nine-account/i)

  const inconsistent = latestRun.map((row) => ({ ...row }))
  inconsistent[0].candle_count = 69
  const rejected = selectLatestBacktestRun(inconsistent)
  assert.equal(rejected.rows.length, 0)
  assert.match(rejected.error ?? "", /candle window/i)
})

test("backtest validator accepts independent Python output and rejects tampering", () => {
  const fixture = backtestFixtureJson as unknown as { candles: CandleRow[]; backtests: StrategyBacktestRow[] }
  for (const row of fixture.backtests) {
    assert.equal(accountError(row, fixture.candles, "1h"), null, row.strategy_id)
  }
  const tampered = JSON.parse(JSON.stringify(fixture.backtests)) as StrategyBacktestRow[]
  tampered[0].summary.net_pnl += 1
  assert.match(accountError(tampered[0], fixture.candles, "1h") ?? "", /reconcile|P&L/i)

  const wrongEntry = JSON.parse(JSON.stringify(fixture.backtests)) as StrategyBacktestRow[]
  const traded = wrongEntry.find((row) => row.trades.length > 0)!
  traded.trades[0].entry_time = "2026-01-03T13:00:00.000Z"
  assert.match(accountError(traded, fixture.candles, "1h") ?? "", /immediate next candle/i)
})

function candleQuery(rows: any[], onEq?: (column: string, value: unknown) => void) {
  const api: any = {
    select: () => api,
    eq: (column: string, value: unknown) => { onEq?.(column, value); return api },
    order: () => api,
    limit: () => api,
    then: (resolve: any, reject: any) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
  }
  return api
}

function cacheQuery(source: string) {
  const row: any = { source }
  return candleQuery([row], (column, value) => {
    if (column === "symbol") row.symbol = value
    if (column === "interval") row.interval = value
  })
}

function mockSnapshotTable(
  table: string,
  candles: CandleRow[],
  backtests: StrategyBacktestRow[],
  now = BACKTEST_NOW,
  mutate?: (table: string, row: any) => void,
) {
  const latest = candles[candles.length - 1]
  const finishedAt = new Date(now).toISOString()
  let row: any
  if (table === "scan_runs") {
    row = {
      symbol: latest.symbol,
      interval: latest.interval,
      status: "ok",
      source: "futures",
      data_rows: candles.length,
      finished_at: finishedAt,
      latest_close: latest.close,
      strategy_setups: backtests.map((backtest) => ({
        strategy_id: backtest.strategy_id,
        signal_time: latest.time,
      })),
    }
  } else if (table === "cache_meta") {
    row = { symbol: latest.symbol, interval: latest.interval, source: "futures", rows: candles.length, last_fetched_at: finishedAt }
  } else {
    throw new Error(`unexpected snapshot table ${table}`)
  }
  mutate?.(table, row)
  return candleQuery([row])
}

function backtestServicePayload(candles: CandleRow[], backtests: StrategyBacktestRow[]) {
  return {
    ok: true,
    symbol: "GC=F",
    interval: "1h",
    source: "cache",
    // The service serializes the actual cached futures identity on every row.
    candles: candles.map(({ symbol, interval, source, time, open, high, low, close, volume }) => ({
      symbol, interval, source, time, open, high, low, close, volume,
    })),
    backtests: backtests.map((row) => ({
      ...row,
      symbol: row.symbol ?? "GC=F",
      interval: row.interval ?? "1h",
      source: row.source ?? "futures",
    })),
    meta: {
      symbol: "GC=F",
      interval: "1h",
      source: "cache",
      data_quality: {
        invalid_candle_times: 0,
        invalid_ohlc_rows: 0,
        duplicate_candle_times: 0,
        excluded_future_candles: 0,
        excluded_incomplete_candles: 0,
        payload_truncated_candles: 0,
      },
    },
  }
}

async function mockedBacktestRunner(options: {
  backtests?: StrategyBacktestRow[]
  candles?: CandleRow[]
  save?: (args: any) => Promise<any>
  persisted?: Array<{ strategy_id: string }>
  mutatePayload?: (payload: any) => void
  mutateSnapshot?: (table: string, row: any, read: number) => void
  now?: number
} = {}) {
  const fixture = backtestFixtureJson as unknown as { candles: CandleRow[]; backtests: StrategyBacktestRow[] }
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const previousFetch = globalThis.fetch
  const saves: any[] = []
  const finishes: any[] = []
  const claims: any[] = []
  const confirmationFilters: Array<[string, unknown]> = []
  const candleFilters: Array<[string, unknown]> = []
  const snapshotReads: Record<string, number> = {}
  let fetches = 0
  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    globalThis.fetch = async () => {
      fetches += 1
      const payload = backtestServicePayload(
        fixture.candles,
        options.backtests ?? fixture.backtests,
      )
      options.mutatePayload?.(payload)
      return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } })
    }
    const supabase = {
      from(table: string) {
        if (table === "candles") {
          return candleQuery(options.candles ?? fixture.candles, (column, value) => candleFilters.push([column, value]))
        }
        if (table === "scan_runs" || table === "cache_meta") {
          const read = (snapshotReads[table] ?? 0) + 1
          snapshotReads[table] = read
          return mockSnapshotTable(
            table,
            fixture.candles,
            fixture.backtests,
            options.now ?? BACKTEST_NOW,
            (changedTable, row) => options.mutateSnapshot?.(changedTable, row, read),
          )
        }
        if (table === "strategy_backtests") {
          return candleQuery(options.persisted ?? [], (column, value) => confirmationFilters.push([column, value]))
        }
        throw new Error(`unexpected table ${table}`)
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_backtest") {
          claims.push(args)
          return Promise.resolve({ data: [{ status: "claimed" }], error: null })
        }
        if (name === "save_strategy_backtest") {
          saves.push(args)
          return options.save ? options.save(args) : Promise.resolve({ data: null, error: null })
        }
        if (name === "finish_strategy_operation") {
          finishes.push(args)
          return Promise.resolve({ data: null, error: null })
        }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const result = await runStrategyBacktest(supabase, "1h", "test-admin-key", options.now ?? BACKTEST_NOW)
    return { result, saves, finishes, claims, confirmationFilters, candleFilters, fetches }
  } finally {
    globalThis.fetch = previousFetch
    if (previousUrl == null) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
  }
}

test("authorized backtest saves one validated nine-account run with mocked I/O", async () => {
  const fixture = backtestFixtureJson as unknown as { candles: CandleRow[]; backtests: StrategyBacktestRow[] }
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const previousFetch = globalThis.fetch
  const saved: any[] = []
  const finishes: any[] = []
  const requests: Array<{ input: any; init: any }> = []
  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    globalThis.fetch = async (input: any, init: any) => {
      requests.push({ input, init })
      return new Response(JSON.stringify(backtestServicePayload(fixture.candles, fixture.backtests)), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }
    const supabase = {
      from(table: string) {
        if (table === "candles") return candleQuery(fixture.candles)
        if (table === "scan_runs" || table === "cache_meta") {
          return mockSnapshotTable(table, fixture.candles, fixture.backtests)
        }
        if (table === "strategy_backtests") {
          return candleQuery(saved.length ? saved[0].p_rows.map((row: StrategyBacktestRow) => ({
            symbol: row.symbol, interval: row.interval, source: row.source, strategy_id: row.strategy_id,
          })) : [])
        }
        throw new Error(`unexpected table ${table}`)
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_backtest") return Promise.resolve({ data: [{ status: "claimed" }], error: null })
        if (name === "save_strategy_backtest") {
          saved.push(args)
          return Promise.resolve({ data: null, error: null })
        }
        if (name === "finish_strategy_operation") {
          finishes.push(args)
          return Promise.resolve({ data: null, error: null })
        }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const result = await runStrategyBacktest(supabase, "1h", "test-admin-key", BACKTEST_NOW)
    assert.equal(result.ok, true, result.error)
    assert.equal(result.accounts, 9)
    assert.equal(result.candles, 65)
    assert.equal(result.closedTrades, 1)
    assert.equal(saved.length, 1)
    assert.equal(saved[0].p_rows.length, 9)
    assert.ok(saved[0].p_rows.every((row: StrategyBacktestRow) => row.run_id === saved[0].p_run_id))
    assert.equal(finishes.length, 0)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].init.headers["x-strategy-admin-key"], "test-admin-key")
    assert.equal(JSON.parse(requests[0].init.body).backtest, true)
    assert.equal(JSON.parse(requests[0].init.body).candles.length, 65)
  } finally {
    globalThis.fetch = previousFetch
    if (previousUrl == null) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
  }
})

test("non-futures cache rows are filtered and rejected before backtest I/O", async () => {
  const previousFetch = globalThis.fetch
  const previousUrl = process.env.PYTHON_SERVICE_URL
  const filters: Array<[string, unknown]> = []
  const finishes: any[] = []
  let fetches = 0
  let saves = 0
  try {
    process.env.PYTHON_SERVICE_URL = "https://service.example"
    globalThis.fetch = async () => { fetches += 1; throw new Error("must not be called") }
    const supabase = {
      from(table: string) {
        assert.equal(table, "candles")
        return candleQuery([{ ...candle("2020-01-01T00:00:00.000Z"), source: "spot" }], (column, value) => filters.push([column, value]))
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_backtest") return Promise.resolve({ data: [{ status: "claimed" }], error: null })
        if (name === "save_strategy_backtest") { saves += 1; return Promise.resolve({ data: null, error: null }) }
        if (name === "finish_strategy_operation") { finishes.push(args); return Promise.resolve({ data: null, error: null }) }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const result = await runStrategyBacktest(supabase, "1h", "test-admin-key", BACKTEST_NOW)
    assert.equal(result.ok, false)
    assert.equal(result.status, 422)
    assert.match(result.error ?? "", /non-futures/i)
    assert.ok(filters.some(([column, value]) => column === "source" && value === "futures"))
    assert.equal(fetches, 0)
    assert.equal(saves, 0)
    assert.equal(finishes.length, 0)
  } finally {
    globalThis.fetch = previousFetch
    if (previousUrl == null) delete process.env.PYTHON_SERVICE_URL
    else process.env.PYTHON_SERVICE_URL = previousUrl
  }
})

test("duplicate futures timestamps prevent backtest service calls and append-only saves", async () => {
  const fixture = backtestFixtureJson as unknown as { candles: CandleRow[] }
  const original = fixture.candles[20]
  const duplicated = await mockedBacktestRunner({
    candles: [...fixture.candles, { ...original, close: original.high }],
  })
  assert.equal(duplicated.result.ok, false)
  assert.equal(duplicated.result.status, 422)
  assert.match(duplicated.result.error ?? "", /duplicate/i)
  assert.ok(duplicated.candleFilters.some(([column, value]) => column === "source" && value === "futures"))
  assert.equal(duplicated.fetches, 0)
  assert.equal(duplicated.saves.length, 0)
  assert.equal(duplicated.claims.length, 0)
  assert.equal(duplicated.finishes.length, 0)
})

test("a non-futures service response row cannot reach the backtest save", async () => {
  const rejected = await mockedBacktestRunner({
    mutatePayload: (payload) => { payload.candles[0].source = "spot" },
  })
  assert.equal(rejected.result.ok, false)
  assert.equal(rejected.result.status, 502)
  assert.match(rejected.result.error ?? "", /non-futures/i)
  assert.equal(rejected.fetches, 1)
  assert.equal(rejected.saves.length, 0)
  assert.equal(rejected.finishes.length, 1)
})

test("missing or conflicting backtest account identity cannot reach save", async () => {
  for (const mutate of [
    (payload: any) => { delete payload.backtests[0].symbol },
    (payload: any) => { payload.backtests[0].source = "spot" },
  ]) {
    const rejected = await mockedBacktestRunner({ mutatePayload: mutate })
    assert.equal(rejected.result.ok, false)
    assert.equal(rejected.result.status, 502)
    assert.match(rejected.result.error ?? "", /account identity/i)
    assert.equal(rejected.saves.length, 0)
  }
})

test("backtest cache provider conflicts cannot reach save", async () => {
  for (const mutate of [
    (payload: any) => { payload.provider = "twelvedata" },
    (payload: any) => { payload.meta.provider = "twelvedata" },
    (payload: any) => { payload.candles[0].provider = "twelvedata" },
    (payload: any) => { payload.candles[0].provider = null },
    (payload: any) => { payload.backtests[0].provider = "twelvedata" },
    (payload: any) => { payload.backtests[0].provider = null },
  ]) {
    const rejected = await mockedBacktestRunner({ mutatePayload: mutate })
    assert.equal(rejected.result.ok, false)
    assert.equal(rejected.result.status, 502)
    assert.match(rejected.result.error ?? "", /provider/i)
    assert.equal(rejected.saves.length, 0)
  }
})

test("spot scan or cache metadata stops backtest before service I/O", async () => {
  for (const table of ["scan_runs", "cache_meta"]) {
    const rejected = await mockedBacktestRunner({
      mutateSnapshot: (changedTable, row) => {
        if (changedTable === table) row.source = "spot"
      },
    })
    assert.equal(rejected.result.ok, false, table)
    assert.equal(rejected.result.status, 422, table)
    assert.match(rejected.result.error ?? "", /futures/i, table)
    assert.equal(rejected.fetches, 0, table)
    assert.equal(rejected.saves.length, 0, table)
    assert.equal(rejected.claims.length, 0, table)
    assert.equal(rejected.finishes.length, 0, table)
  }
})

test("stale or mismatched futures snapshots stop backtest before service I/O", async () => {
  const stale = await mockedBacktestRunner({ now: BACKTEST_NOW + 60 * 60 * 1000 })
  assert.equal(stale.result.ok, false)
  assert.equal(stale.result.status, 422)
  assert.match(stale.result.error ?? "", /stale|newest closed candle/i)
  assert.equal(stale.fetches, 0)
  assert.equal(stale.saves.length, 0)
  assert.equal(stale.claims.length, 0)
  assert.equal(stale.finishes.length, 0)

  const mismatched = await mockedBacktestRunner({
    mutateSnapshot: (table, row) => {
      if (table === "cache_meta") row.last_fetched_at = new Date(BACKTEST_NOW + 1000).toISOString()
    },
  })
  assert.equal(mismatched.result.ok, false)
  assert.equal(mismatched.result.status, 422)
  assert.match(mismatched.result.error ?? "", /different snapshots/i)
  assert.equal(mismatched.fetches, 0)
  assert.equal(mismatched.saves.length, 0)
  assert.equal(mismatched.claims.length, 0)
  assert.equal(mismatched.finishes.length, 0)
})

test("a snapshot replaced after claiming is released before service I/O", async () => {
  const changed = await mockedBacktestRunner({
    mutateSnapshot: (table, row, read) => {
      if (table === "cache_meta" && read === 2) row.source = "spot"
    },
  })
  assert.equal(changed.result.ok, false)
  assert.equal(changed.result.status, 422)
  assert.match(changed.result.error ?? "", /futures/i)
  assert.equal(changed.claims.length, 1)
  assert.equal(changed.fetches, 0)
  assert.equal(changed.saves.length, 0)
  assert.equal(changed.finishes.length, 1)
  assert.equal(changed.finishes[0].p_ok, false)
})

test("a snapshot replaced during service cannot reach the save RPC", async () => {
  const changed = await mockedBacktestRunner({
    mutateSnapshot: (table, row, read) => {
      if (table === "cache_meta" && read === 3) row.source = "spot"
    },
  })
  assert.equal(changed.result.ok, false)
  assert.equal(changed.result.status, 422)
  assert.match(changed.result.error ?? "", /futures/i)
  assert.equal(changed.claims.length, 1)
  assert.equal(changed.fetches, 1)
  assert.equal(changed.saves.length, 0)
  assert.equal(changed.finishes.length, 1)
  assert.equal(changed.finishes[0].p_ok, false)
})

test("future cache rows prevent backtest service calls and append-only saves", async () => {
  const previousFetch = globalThis.fetch
  const finishes: any[] = []
  let saves = 0
  let fetches = 0
  try {
    globalThis.fetch = async () => { fetches += 1; throw new Error("must not be called") }
    const supabase = {
      from(table: string) {
        assert.equal(table, "candles")
        return candleQuery([candle("2099-01-01T00:00:00.000Z")])
      },
      rpc(name: string, args: any) {
        if (name === "claim_strategy_backtest") return Promise.resolve({ data: [{ status: "claimed" }], error: null })
        if (name === "save_strategy_backtest") { saves += 1; return Promise.resolve({ data: null, error: null }) }
        if (name === "finish_strategy_operation") { finishes.push(args); return Promise.resolve({ data: null, error: null }) }
        throw new Error(`unexpected RPC ${name}`)
      },
    }
    const result = await runStrategyBacktest(supabase, "1h", "test-admin-key", BACKTEST_NOW)
    assert.equal(result.ok, false)
    assert.equal(result.status, 422)
    assert.match(result.error ?? "", /future/i)
    assert.equal(fetches, 0)
    assert.equal(saves, 0)
    assert.equal(finishes.length, 0)
  } finally {
    globalThis.fetch = previousFetch
  }
})

test("malformed accounts and analysis errors never reach the append-only save", async () => {
  const fixture = backtestFixtureJson as unknown as { backtests: StrategyBacktestRow[] }
  const malformed = JSON.parse(JSON.stringify(fixture.backtests)) as StrategyBacktestRow[]
  malformed[0].account = 99
  const malformedResult = await mockedBacktestRunner({ backtests: malformed })
  assert.equal(malformedResult.result.ok, false)
  assert.equal(malformedResult.result.status, 502)
  assert.match(malformedResult.result.error ?? "", /metadata|mismatched/i)
  assert.equal(malformedResult.saves.length, 0)
  assert.equal(malformedResult.finishes.length, 1)

  const withAnalysisError = JSON.parse(JSON.stringify(fixture.backtests)) as StrategyBacktestRow[]
  withAnalysisError[0].analysis_errors = 1
  withAnalysisError[0].error = "synthetic prefix failure"
  const errorResult = await mockedBacktestRunner({ backtests: withAnalysisError })
  assert.equal(errorResult.result.ok, false)
  assert.equal(errorResult.result.status, 502)
  assert.match(errorResult.result.error ?? "", /analysis errors/i)
  assert.equal(errorResult.saves.length, 0)
  assert.equal(errorResult.finishes.length, 1)
})

test("a lost save response is confirmed by run ID without a blind retry", async () => {
  const fixture = backtestFixtureJson as unknown as { backtests: StrategyBacktestRow[] }
  const persisted = fixture.backtests.map((row) => ({
    symbol: "GC=F", interval: "1h", source: "futures", strategy_id: row.strategy_id,
  }))
  const confirmed = await mockedBacktestRunner({
    persisted,
    save: () => Promise.reject(new Error("synthetic lost response")),
  })
  assert.equal(confirmed.result.ok, true, confirmed.result.error)
  assert.equal(confirmed.saves.length, 1)
  assert.equal(confirmed.finishes.length, 0)
  assert.equal(confirmed.fetches, 1)
  const runId = confirmed.saves[0].p_run_id
  assert.ok(confirmed.confirmationFilters.some(([column, value]) => column === "run_id" && value === runId))
  assert.ok(confirmed.confirmationFilters.some(([column, value]) => column === "symbol" && value === "GC=F"))
  assert.ok(confirmed.confirmationFilters.some(([column, value]) => column === "interval" && value === "1h"))

  const unconfirmed = await mockedBacktestRunner({
    persisted: [],
    save: () => Promise.reject(new Error("synthetic lost response")),
  })
  assert.equal(unconfirmed.result.ok, false)
  assert.match(unconfirmed.result.error ?? "", /not confirmed/i)
  assert.equal(unconfirmed.saves.length, 1)
  assert.equal(unconfirmed.finishes.length, 1)

  const ambiguousAcknowledgement = await mockedBacktestRunner({
    persisted: [],
    save: () => Promise.resolve({ data: null, error: null }),
  })
  assert.equal(ambiguousAcknowledgement.result.ok, false)
  assert.match(ambiguousAcknowledgement.result.error ?? "", /not confirmed/i)
  assert.equal(ambiguousAcknowledgement.saves.length, 1)
})

test("manual admin authorization fails closed and enforces same origin", () => {
  const previous = process.env.STRATEGY_ADMIN_KEY
  try {
    delete process.env.STRATEGY_ADMIN_KEY
    const missing = authorizeStrategyAdmin(new Request("https://dashboard.example/api/scan", { method: "POST" }))
    assert.ok("response" in missing)
    assert.equal(missing.response.status, 503)

    process.env.STRATEGY_ADMIN_KEY = "test-secret"
    const wrong = authorizeStrategyAdmin(new Request("https://dashboard.example/api/scan", {
      method: "POST",
      headers: { host: "dashboard.example", "x-strategy-admin-key": "wrong" },
    }))
    assert.ok("response" in wrong)
    assert.equal(wrong.response.status, 401)

    const crossOrigin = authorizeStrategyAdmin(new Request("https://dashboard.example/api/scan", {
      method: "POST",
      headers: {
        host: "dashboard.example",
        origin: "https://evil.example",
        "x-strategy-admin-key": "test-secret",
      },
    }))
    assert.ok("response" in crossOrigin)
    assert.equal(crossOrigin.response.status, 403)

    const authorized = authorizeStrategyAdmin(new Request("https://dashboard.example/api/scan", {
      method: "POST",
      headers: {
        host: "dashboard.example",
        origin: "https://dashboard.example",
        "x-forwarded-proto": "https",
        "x-strategy-admin-key": "test-secret",
      },
    }))
    assert.deepEqual(authorized, { key: "test-secret" })
  } finally {
    if (previous == null) delete process.env.STRATEGY_ADMIN_KEY
    else process.env.STRATEGY_ADMIN_KEY = previous
  }
})
