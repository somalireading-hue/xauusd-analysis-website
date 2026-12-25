import assert from "node:assert/strict"
import test from "node:test"

import { getDashboardDataWithClient, type DashboardMarket } from "./fetch"

function mockDashboardClient(rows: Record<string, any[]> = {}) {
  const filters: Array<{ table: string; column: string; value: unknown }> = []
  return {
    filters,
    from(table: string) {
      const chain: any = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters.push({ table, column, value })
          return chain
        },
        order: () => chain,
        limit: () => chain,
        maybeSingle: () => Promise.resolve({ data: rows[table]?.[0] ?? null, error: null }),
        then: (resolve: any, reject: any) =>
          Promise.resolve({ data: rows[table] ?? [], error: null }).then(resolve, reject),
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
    })
    const data = await getDashboardDataWithClient(db, "1h", market)
    assert.equal(data.error, null)
    assert.equal(data.scan?.source, source)
    assert.equal(data.swings.length, 1)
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
