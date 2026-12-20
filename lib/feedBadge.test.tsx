import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import { FeedBadge } from "../app/components/panels"
import type { DashboardData, ScanRunRow } from "./types"

function dashboard(symbol: string, source: string): DashboardData {
  const scan: ScanRunRow = {
    symbol,
    interval: "1h",
    status: "ok",
    data_rows: 200,
    source,
    error: null,
    started_at: null,
    finished_at: null,
    created_at: "2026-12-18T00:00:00Z",
    momentum: null,
    wave_direction: null,
    exhaustion: null,
    latest_close: null,
    strategy_setups: null,
  }
  return {
    configured: true,
    symbol,
    interval: "1h",
    candles: [],
    swings: [],
    bos: [],
    orderBlocks: [],
    fvgs: [],
    liquidity: [],
    waves: [],
    signals: [],
    previousHighLow: [],
    scan,
    backtests: [],
    paperPositions: [],
    paperAccounts: [],
    error: null,
  }
}

test("feed badge verifies spot identity and never presents futures as spot", () => {
  const spot = renderToStaticMarkup(<FeedBadge data={dashboard("XAU/USD", "spot")} />)
  assert.match(spot, /XAU\/USD · SPOT/)
  assert.match(spot, /is-ok/)

  for (const data of [dashboard("GC=F", "spot"), dashboard("GC=F", "futures"), dashboard("XAU/USD", "futures")]) {
    const html = renderToStaticMarkup(<FeedBadge data={data} />)
    assert.match(html, /SPOT FEED UNVERIFIED/)
    assert.doesNotMatch(html, /GC=F Futures|TwelveData Spot|XAU\/USD · SPOT/)
    assert.match(html, /is-dim/)
  }
})
