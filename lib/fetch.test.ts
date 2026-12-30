import assert from "node:assert/strict"
import test from "node:test"

import { bestExitFieldsForTrade, getDashboardDataWithClient, spotLabWarnings, worstExitFieldsForTrade, type DashboardMarket } from "./fetch"
import { STRATEGIES } from "./strategies"

function mockDashboardClient(rows: Record<string, any[]> = {}) {
  const filters: Array<{ table: string; column: string; value: unknown }> = []
  return {
    filters,
    from(table: string) {
      let page: any[] | null = null
      const chain: any = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters.push({ table, column, value })
          return chain
        },
        neq: () => chain,
        order: () => chain,
        limit: () => chain,
        range: (from: number, to: number) => { page = (rows[table] ?? []).slice(from, to + 1); return chain },
        maybeSingle: () => Promise.resolve({ data: rows[table]?.[0] ?? null, error: null }),
        then: (resolve: any, reject: any) =>
          Promise.resolve({ data: page ?? (rows[table] ?? []), error: null }).then(resolve, reject),
      }
      return chain
    },
  }
}

const markets: Array<{ market: DashboardMarket; symbol: string; source: string }> = [
  { market: "futures", symbol: "GC=F", source: "futures" },
  { market: "spot", symbol: "XAU/USD", source: "spot" },
]

test("dashboard scopes every read and retains exactly identified rows", async () => {
  for (const { market, symbol, source } of markets) {
    const db = mockDashboardClient({
      smc_swings: [{ symbol, interval: "1h", source }],
      scan_runs: [{ symbol, interval: "1h", source, status: "ok" }],
      strategy_backtests: STRATEGIES.map((spec, index) => ({
        id: index + 1,
        run_id: `run-${market}`,
        run_at: "2026-01-01T00:00:00.000Z",
        symbol,
        interval: "1h",
        source,
        strategy_id: spec.id,
        account: spec.account,
        candle_count: 100,
        first_candle: "2025-12-01T00:00:00.000Z",
        last_candle: "2026-01-01T00:00:00.000Z",
        trades: [],
      })),
      paper_positions: [{ id: 1, symbol, interval: "1h", source, status: "pending" }],
      paper_accounts: [{ symbol, interval: "1h", source, strategy_id: STRATEGIES[0].id }],
    })
    const data = await getDashboardDataWithClient(db, "1h", market)
    assert.equal(data.error, null)
    assert.equal(data.scan?.source, source)
    assert.equal(data.swings.length, 1)
    assert.equal(data.backtests.length, 9)
    assert.equal(data.paperPositions.length, 1)
    assert.equal(data.paperAccounts.length, 1)
    for (const table of ["strategy_backtests", "paper_positions", "paper_accounts"]) {
      assert.ok(db.filters.some((filter) => filter.table === table && filter.column === "source" && filter.value === source))
    }
    assert.ok(db.filters.some((filter) => filter.table === "scan_runs" &&
      filter.column === "source" && filter.value === source))
    const sourceFilters = db.filters.filter((filter) => filter.column === "source")
    assert.ok(sourceFilters.length >= 10)
    // Spot candles now come primarily from cTrader database history
    // (source=ctrader on xauusd_analysis_candles); every snapshot/scan read
    // must still carry the market's canonical source.
    const snapshotSourceFilters = sourceFilters.filter((filter) =>
      filter.table !== "xauusd_analysis_candles" && filter.table !== "xauusd_candles")
    assert.ok(snapshotSourceFilters.length >= 10)
    assert.ok(snapshotSourceFilters.every((filter) => filter.value === source))
  }
})

test("dashboard suppresses mismatched snapshot and run identities", async () => {
  for (const { market, symbol, source } of markets) {
    const wrongSource = source === "spot" ? "futures" : "spot"
    const snapshotDb = mockDashboardClient({
      smc_swings: [{ symbol, interval: "1h", source: wrongSource }],
    })
    const snapshot = await getDashboardDataWithClient(snapshotDb, "1h", market)
    assert.match(snapshot.error ?? "", /smc_swings.*mismatched market identity/)
    assert.deepEqual(snapshot.swings, [])

    const runDb = mockDashboardClient({
      scan_runs: [{ symbol, interval: "1h", source: wrongSource, status: "ok" }],
    })
    const run = await getDashboardDataWithClient(runDb, "1h", market)
    assert.match(run.error ?? "", /scan_runs.*mismatched market identity/)
    assert.equal(run.scan, null)
  }
})

test("dashboard rejects explicitly conflicting candle providers", async () => {
  for (const { market, symbol, source } of markets) {
    const db = mockDashboardClient({
      candles: [{
        symbol,
        interval: "1h",
        source,
        provider: source === "futures" ? "twelvedata" : "yfinance",
        time: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(),
        open: 100,
        high: 102,
        low: 99,
        close: 101,
        volume: 1,
      }],
    })
    const data = await getDashboardDataWithClient(db, "1h", market)
    assert.match(data.error ?? "", /invalid/)
    assert.deepEqual(data.candles, [])
  }
})

test("invalid explicit dashboard markets fail without reading another market", async () => {
  const db = {
    from() { throw new Error("database must not be called") },
  }
  const data = await getDashboardDataWithClient(db, "1h", "other" as DashboardMarket)
  assert.equal(data.configured, false)
  assert.equal(data.symbol, "other")
  assert.deepEqual(data.candles, [])
  assert.match(data.error ?? "", /unsupported dashboard market/)
})

test("dashboard backfills bounded best-exit fields and skips a coarse exit wick", () => {
  const trade = {
    status: "closed", pnl: -10, direction: "bearish",
    entry_time: "2026-01-01T00:00:00.000Z", exit_time: "2026-01-01T02:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 110, risk_amount: 20,
  } as any
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 99, close: 100 },
    { time: "2026-01-01T01:00:00.000Z", open: 99, high: 102, low: 90, close: 95 },
    { time: "2026-01-01T02:00:00.000Z", open: 95, high: 999, low: 1, close: 105 },
  ].map((candle) => ({ ...candle, symbol: "GC=F", interval: "1h", source: "futures", volume: 1 })) as any
  const fields = bestExitFieldsForTrade(trade, candles, "1h")
  assert.equal(fields.best_exit_time, "2026-01-01T01:00:00.000Z")
  assert.equal(fields.best_exit_price, 90)
  assert.equal(fields.best_pnl, 20)
  assert.equal(fields.best_r, 1)
  assert.equal(fields.best_exit_after_entry_ms, 3_600_000)
  assert.equal(fields.best_exit_never_in_profit, false)
})

test("dashboard backfills worst-excursion fields for winners too and skips a coarse exit wick", () => {
  const trade = {
    status: "closed", pnl: 25, direction: "bullish",
    entry_time: "2026-01-01T00:00:00.000Z", exit_time: "2026-01-01T02:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 90, risk_amount: 20,
  } as any
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 100, close: 101 },
    { time: "2026-01-01T01:00:00.000Z", open: 101, high: 103, low: 90, close: 102 },
    { time: "2026-01-01T02:00:00.000Z", open: 102, high: 110, low: 1, close: 108 },
  ].map((candle) => ({ ...candle, symbol: "GC=F", interval: "1h", source: "futures", volume: 1 })) as any
  const fields = worstExitFieldsForTrade(trade, candles, "1h")
  assert.equal(fields.worst_exit_time, "2026-01-01T01:00:00.000Z")
  assert.equal(fields.worst_exit_price, 90)
  assert.equal(fields.worst_pnl, -20)
  assert.equal(fields.worst_r, -1)
  assert.equal(fields.worst_exit_after_entry_ms, 3_600_000)
  assert.equal(fields.worst_exit_never_in_loss, false)
})

test("worst backfill respects explicit producer nulls and reports Never in loss", () => {
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 100, close: 101 },
    { time: "2026-01-01T01:00:00.000Z", open: 101, high: 103, low: 101, close: 102 },
  ].map((candle) => ({ ...candle, symbol: "GC=F", interval: "1h", source: "futures", volume: 1 })) as any
  const base = {
    status: "closed", pnl: 25, direction: "bullish",
    entry_time: "2026-01-01T00:00:00.000Z", exit_time: "2026-01-01T01:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 90, risk_amount: 20,
  } as any
  const never = worstExitFieldsForTrade(base, candles, "1h")
  assert.equal(never.worst_exit_never_in_loss, true)
  assert.equal(never.worst_exit_price, null)
  assert.equal(never.worst_pnl, null)

  const stored = {
    ...base,
    worst_exit_time: null, worst_exit_price: null, worst_pnl: null, worst_r: null,
    worst_exit_after_entry_ms: null, worst_exit_never_in_loss: null,
  } as any
  assert.deepEqual(worstExitFieldsForTrade(stored, candles, "1h"), {})
})

test("dashboard backfill does not overwrite explicit unknown producer evidence", () => {
  const trade = {
    status: "closed", pnl: -10, direction: "bearish",
    entry_time: "2026-01-01T00:00:00.000Z", exit_time: "2026-01-01T02:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 110, risk_amount: 20,
    best_exit_time: null, best_exit_price: null, best_pnl: null, best_r: null,
    best_exit_after_entry_ms: null, best_exit_never_in_profit: null,
  } as any
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 90, close: 100 },
    { time: "2026-01-01T01:00:00.000Z", open: 100, high: 101, low: 99, close: 100 },
    { time: "2026-01-01T02:00:00.000Z", open: 100, high: 101, low: 99, close: 100 },
  ].map((candle) => ({ ...candle, symbol: "GC=F", interval: "1h", source: "futures", volume: 1 })) as any
  assert.deepEqual(bestExitFieldsForTrade(trade, candles, "1h"), {})
})

test("dashboard backfill reports Never in profit without inventing a price", () => {
  const trade = {
    status: "closed", pnl: -10, direction: "bullish",
    entry_time: "2026-01-01T00:00:00.000Z", exit_time: "2026-01-01T01:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 90, risk_amount: 20,
  } as any
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 100, low: 99, close: 100 },
    { time: "2026-01-01T01:00:00.000Z", open: 100, high: 100, low: 99, close: 105 },
  ].map((candle) => ({ ...candle, symbol: "GC=F", interval: "1h", source: "futures", volume: 1 })) as any
  const fields = bestExitFieldsForTrade(trade, candles, "1h")
  assert.equal(fields.best_exit_time, null)
  assert.equal(fields.best_exit_price, null)
  assert.equal(fields.best_pnl, null)
  assert.equal(fields.best_r, null)
  assert.equal(fields.best_exit_never_in_profit, true)
})

test("dashboard backfill preserves a complete stored Never-in-profit result", () => {
  const trade = {
    status: "closed", pnl: -10, direction: "bearish",
    entry_time: "2026-01-01T00:00:00.000Z", exit_time: "2026-01-01T02:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 110, risk_amount: 20,
    best_exit_time: null, best_exit_price: null, best_pnl: null, best_r: null,
    best_exit_after_entry_ms: null, best_exit_never_in_profit: true,
  } as any
  assert.deepEqual(bestExitFieldsForTrade(trade, [], "1h"), {})
})

test("dashboard backfill refuses an off-grid recorded boundary", () => {
  const trade = {
    status: "closed", pnl: -10, direction: "bearish",
    entry_time: "2026-01-01T00:30:00.000Z", exit_time: "2026-01-01T02:00:00.000Z",
    entry_price: 100, quantity: 2, stop_price: 110, risk_amount: 20,
  } as any
  const candles = [
    { time: "2026-01-01T00:00:00.000Z", open: 100, high: 101, low: 90, close: 100 },
    { time: "2026-01-01T01:00:00.000Z", open: 100, high: 101, low: 99, close: 100 },
    { time: "2026-01-01T02:00:00.000Z", open: 100, high: 101, low: 99, close: 100 },
  ].map((candle) => ({ ...candle, symbol: "GC=F", interval: "1h", source: "futures", volume: 1 })) as any
  assert.deepEqual(bestExitFieldsForTrade(trade, candles, "1h"), {})
})


test("spotLabWarnings stays silent when candles and scans are healthy", () => {
  const now = Date.parse("2026-12-30T20:15:00Z")
  const warnings = spotLabWarnings({
    nowMs: now,
    lastCandleAt: "2026-12-30T19:00:00.000Z",
    lastM1At: "2026-12-30T20:14:00.000Z",
    scans: [{ interval: "1h", status: "ok", startedAt: null, finishedAt: "2026-12-30T20:09:10Z", previousFinishedAt: null, error: null, setups: [] }],
    gapWarning: null,
  })
  assert.deepEqual(warnings, [])
})

test("spotLabWarnings does not false-warn over a closure (stale M1 tail)", () => {
  const now = Date.parse("2026-12-26T12:00:00Z") // Christmas closure
  const warnings = spotLabWarnings({
    nowMs: now,
    lastCandleAt: "2026-12-24T18:00:00.000Z",
    lastM1At: "2026-12-24T18:44:00.000Z",
    scans: [],
    gapWarning: null,
  })
  assert.deepEqual(warnings, [])
})

test("spotLabWarnings flags stale candles only when the market is provably open", () => {
  const now = Date.parse("2026-12-30T20:15:00Z")
  const warnings = spotLabWarnings({
    nowMs: now,
    lastCandleAt: "2026-12-30T16:00:00.000Z",
    lastM1At: "2026-12-30T20:14:00.000Z",
    scans: [],
    gapWarning: null,
  })
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /Spot candles stale/)
})

test("spotLabWarnings surfaces gap warnings and failed scans first", () => {
  const now = Date.parse("2026-12-30T20:15:00Z")
  const warnings = spotLabWarnings({
    nowMs: now,
    lastCandleAt: "2026-12-30T19:00:00.000Z",
    lastM1At: "2026-12-30T20:14:00.000Z",
    scans: [{ interval: "4h", status: "error", startedAt: null, finishedAt: null, previousFinishedAt: null, error: "boom", setups: [] }],
    gapWarning: { at: "2026-12-30T19:12:00Z", detail: "H1 hole of 1501 minutes" },
  })
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /Candle gap warning/)
  assert.match(warnings[0], /1501 minutes/)
  assert.match(warnings[1], /4H scan failed \(error\): boom/)
})
