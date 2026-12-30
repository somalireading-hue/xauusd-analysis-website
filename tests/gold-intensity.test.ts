import assert from "node:assert/strict"
import test from "node:test"
import {
  DT_MINUTES,
  classifyRegime,
  computeBasis,
  computeCandleEfficiency,
  computeFuturesMetrics,
  computeGldMetrics,
  computeGoldVenueBars,
  computeRelativeIntensity,
  computeSpotMetrics,
  detectLbmaWindow,
  formatEatTime,
  formatUtcTime,
  getGldOzPerShare,
  isGldMarketActive,
  isLondonNyOverlap,
  isVerifiedBucket,
  startOfUtcDayMs,
  verifiedCutoffMs,
} from "../lib/gold-intensity/math"
import {
  fetchAllVenueBars,
  fetchSpotVenueBars,
  mergeVenueBars,
  parseYahooChartBars,
} from "../lib/gold-intensity/providers"
import { clampLimit, fetchLatestGoldVenueBars, shouldRunDailyPrune } from "../lib/gold-intensity/store"

test("COMEX futures V_m, I_m, and avgSizeOz cover EXACT_PRINT and BAR_PROXY modes", () => {
  // EXACT_PRINT: exact sum of individual prints in troy oz
  const exact = computeFuturesMetrics({
    exactPrintSizesOz: [100, 300, 500, 100],
  })
  assert.equal(exact.sizeMode, "EXACT_PRINT")
  assert.equal(exact.volOz, 1000)
  assert.equal(exact.intensity, 1000 / DT_MINUTES)
  assert.equal(exact.avgSizeOz, 250)
  assert.equal(exact.effectiveContracts, 10)
  assert.equal(exact.effectiveTradeCount, 4)

  // BAR_PROXY with explicit N
  const proxy = computeFuturesMetrics({
    contracts: 25,
    tradeCount: 10,
  })
  assert.equal(proxy.sizeMode, "BAR_PROXY")
  assert.equal(proxy.volOz, 2500)
  assert.equal(proxy.intensity, 500)
  assert.equal(proxy.avgSizeOz, 250)

  // BAR_PROXY with N = 0 uses Math.max(N, 1)
  const zeroN = computeFuturesMetrics({
    contracts: 12,
    tradeCount: 0,
  })
  assert.equal(zeroN.sizeMode, "BAR_PROXY")
  assert.equal(zeroN.avgSizeOz, 1200)

  // BAR_PROXY with missing N (null) keeps avgSizeOz honestly null
  const missingN = computeFuturesMetrics({
    contracts: 12,
    tradeCount: null,
  })
  assert.equal(missingN.sizeMode, "BAR_PROXY")
  assert.equal(missingN.volOz, 1200)
  assert.equal(missingN.avgSizeOz, null)

  // REGRESSION (PR #15): when the futures trade count is absent, avgSizeOz
  // and effectiveTradeCount stay honestly null. Spot tick counts must never
  // be substituted as a futures transaction denominator.
  const noCount = computeFuturesMetrics({
    contracts: 10,
    tradeCount: null,
  })
  assert.equal(noCount.sizeMode, "BAR_PROXY")
  assert.equal(noCount.volOz, 1000)
  assert.equal(noCount.avgSizeOz, null)
  assert.equal(noCount.effectiveTradeCount, null)
})

test("Spot XAU/USD sets avgSizeOz to null and tracks quote frequency per minute", () => {
  const spot = computeSpotMetrics(125)
  assert.equal(spot.avgSizeOz, null)
  assert.equal(spot.tickCount, 125)
  assert.equal(spot.tickIntensity, 25)

  const missing = computeSpotMetrics(null)
  assert.equal(missing.avgSizeOz, null)
  assert.equal(missing.tickCount, null)
  assert.equal(missing.tickIntensity, null)
})

test("GLD converts shares with configurable constant and excludes outside NY hours & holidays", () => {
  assert.equal(getGldOzPerShare(undefined), 0.0915)
  assert.equal(getGldOzPerShare("0.092"), 0.092)
  assert.equal(getGldOzPerShare("invalid"), 0.0915)
  assert.equal(getGldOzPerShare("-1"), 0.0915)

  // Winter (EST, UTC-5): 09:30 NY = 14:30 UTC, 16:00 NY = 21:00 UTC
  assert.equal(isGldMarketActive("2026-12-22T14:25:00Z"), false) // 09:25 EST
  assert.equal(isGldMarketActive("2026-12-22T14:30:00Z"), true) // 09:30 EST
  assert.equal(isGldMarketActive("2026-12-22T20:55:00Z"), true) // 15:55 EST
  assert.equal(isGldMarketActive("2026-12-22T21:00:00Z"), false) // 16:00 EST

  // Summer (EDT, UTC-4): 09:30 NY = 13:30 UTC, 16:00 NY = 20:00 UTC
  assert.equal(isGldMarketActive("2026-07-15T13:25:00Z"), false) // 09:25 EDT
  assert.equal(isGldMarketActive("2026-07-15T13:30:00Z"), true) // 09:30 EDT
  assert.equal(isGldMarketActive("2026-07-15T19:55:00Z"), true) // 15:55 EDT
  assert.equal(isGldMarketActive("2026-07-15T20:00:00Z"), false) // 16:00 EDT

  // Weekends
  assert.equal(isGldMarketActive("2026-12-19T16:00:00Z"), false) // Saturday
  assert.equal(isGldMarketActive("2026-12-20T16:00:00Z"), false) // Sunday

  // NYSE Holidays (2026)
  assert.equal(isGldMarketActive("2026-01-01T16:00:00Z"), false) // New Year's Day
  assert.equal(isGldMarketActive("2026-01-19T16:00:00Z"), false) // MLK Day
  assert.equal(isGldMarketActive("2026-04-03T15:00:00Z"), false) // Good Friday
  assert.equal(isGldMarketActive("2026-07-03T15:00:00Z"), false) // Independence Day (observed Fri)
  assert.equal(isGldMarketActive("2026-11-26T16:00:00Z"), false) // Thanksgiving
  assert.equal(isGldMarketActive("2026-12-25T16:00:00Z"), false) // Christmas Day

  // Active GLD conversion
  const active = computeGldMetrics({
    bucketTs: "2026-12-22T15:00:00Z",
    shares: 10_000,
    ozPerShare: 0.0915,
  })
  assert.equal(active.active, true)
  assert.equal(active.volOz, 915)
  assert.equal(active.intensity, 183)

  // Inactive GLD must return null volume/intensity (never zero)
  const closed = computeGldMetrics({
    bucketTs: "2026-12-22T22:00:00Z",
    shares: 10_000,
  })
  assert.equal(closed.active, false)
  assert.equal(closed.volOz, null)
  assert.equal(closed.intensity, null)
  assert.equal(closed.effectiveShares, null)
})

test("LBMA AM/PM auction windows handle UK winter (GMT) and summer (BST) DST shifts", () => {
  // Winter: 2026-01-15 (GMT = UTC+0)
  assert.equal(detectLbmaWindow("2026-01-15T10:20:00Z"), null)
  assert.equal(detectLbmaWindow("2026-01-15T10:25:00Z"), "AM")
  assert.equal(detectLbmaWindow("2026-01-15T10:30:00Z"), "AM")
  assert.equal(detectLbmaWindow("2026-01-15T10:35:00Z"), "AM")
  assert.equal(detectLbmaWindow("2026-01-15T10:40:00Z"), null)

  assert.equal(detectLbmaWindow("2026-01-15T14:50:00Z"), null)
  assert.equal(detectLbmaWindow("2026-01-15T14:55:00Z"), "PM")
  assert.equal(detectLbmaWindow("2026-01-15T15:00:00Z"), "PM")
  assert.equal(detectLbmaWindow("2026-01-15T15:05:00Z"), "PM")
  assert.equal(detectLbmaWindow("2026-01-15T15:10:00Z"), null)

  // Summer: 2026-07-15 (BST = UTC+1) -> London 10:25-10:40 = 09:25-09:40 UTC
  assert.equal(detectLbmaWindow("2026-07-15T09:20:00Z"), null)
  assert.equal(detectLbmaWindow("2026-07-15T09:25:00Z"), "AM")
  assert.equal(detectLbmaWindow("2026-07-15T09:30:00Z"), "AM")
  assert.equal(detectLbmaWindow("2026-07-15T09:35:00Z"), "AM")
  assert.equal(detectLbmaWindow("2026-07-15T09:40:00Z"), null)
  assert.equal(detectLbmaWindow("2026-07-15T10:30:00Z"), null) // 11:30 BST — NOT AM fix!

  // Summer PM: London 14:55-15:10 = 13:55-14:10 UTC
  assert.equal(detectLbmaWindow("2026-07-15T13:50:00Z"), null)
  assert.equal(detectLbmaWindow("2026-07-15T13:55:00Z"), "PM")
  assert.equal(detectLbmaWindow("2026-07-15T14:00:00Z"), "PM")
  assert.equal(detectLbmaWindow("2026-07-15T14:05:00Z"), "PM")
  assert.equal(detectLbmaWindow("2026-07-15T14:10:00Z"), null)
  assert.equal(detectLbmaWindow("2026-07-15T15:00:00Z"), null) // 16:00 BST — NOT PM fix!

  // Weekend always null
  assert.equal(detectLbmaWindow("2026-01-17T10:30:00Z"), null)
})

test("Dual UTC / EAT (UTC+3) formatting and 15:30–17:30 EAT overlap highlight", () => {
  assert.equal(formatUtcTime("2026-12-22T12:30:00Z"), "2026-12-22 12:30 UTC")
  assert.equal(formatEatTime("2026-12-22T12:30:00Z"), "2026-12-22 15:30 EAT")
  assert.equal(isLondonNyOverlap("2026-12-22T12:25:00Z"), false) // 15:25 EAT
  assert.equal(isLondonNyOverlap("2026-12-22T12:30:00Z"), true) // 15:30 EAT
  assert.equal(isLondonNyOverlap("2026-12-22T14:25:00Z"), true) // 17:25 EAT
  assert.equal(isLondonNyOverlap("2026-12-22T14:30:00Z"), false) // 17:30 EAT
  assert.equal(isLondonNyOverlap("2026-12-20T13:00:00Z"), false) // Sunday
})

test("Relative intensity R_m enforces null-safe 5-sample warm-up, 20-day window, and epsilon guard", () => {
  assert.equal(computeRelativeIntensity(100, []), null)
  assert.equal(computeRelativeIntensity(100, [50, 50, 50, 50]), null) // 4 samples < 5
  assert.equal(computeRelativeIntensity(100, [50, null, 50, undefined, 50, 50]), null) // only 4 finite
  assert.equal(computeRelativeIntensity(null, [50, 50, 50, 50, 50]), null)

  // Exactly 5 samples -> ratio computed
  assert.equal(computeRelativeIntensity(150, [100, 100, 100, 100, 100]), 1.5)

  // Uses only latest 20 samples when > 20 exist
  const history = [...Array(5).fill(1000), ...Array(20).fill(50)]
  assert.equal(computeRelativeIntensity(100, history), 2.0)

  // Zero mean never divides by zero (uses epsilon)
  const zeroRatio = computeRelativeIntensity(10, [0, 0, 0, 0, 0])
  assert.ok(zeroRatio != null && Number.isFinite(zeroRatio) && zeroRatio > 0)
})

test("Basis, candle efficiency, and all four deterministic AMD regime states", () => {
  const b = computeBasis(3012.5, 3000.0, 11.25)
  assert.equal(b.basisUsd, 12.5)
  assert.equal(b.basisDelta, 1.25)
  assert.equal(computeBasis(null, 3000).basisUsd, null)

  const eff = computeCandleEfficiency({ open: 3000, high: 3000, low: 3000, close: 3000 }, 0)
  assert.equal(eff.range, 0.01)
  assert.equal(eff.bodyRatio, 0)
  assert.equal(eff.rangeRatio, 1)

  // 1) ACCUMULATION: R_f >= 1.25, avgSizeOz > mean20, rangeRatio <= 0.85
  assert.equal(
    classifyRegime({
      relFutures: 1.4,
      relSpot: 1.0,
      relGld: null,
      gldActive: false,
      avgSizeOz: 320,
      avgSizeOzMean20: 250,
      open: 3000,
      high: 3004,
      low: 2999,
      close: 3002,
      atr20: 10, // rangeRatio = 0.5 <= 0.85
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "ACCUMULATION",
  )

  // 2) MANIPULATION (high sweep + rejection back inside prior range, bodyRatio <= 0.45)
  assert.equal(
    classifyRegime({
      relFutures: 2.0,
      relSpot: 1.2,
      relGld: 1.0,
      gldActive: true,
      avgSizeOz: 200,
      avgSizeOzMean20: 250,
      open: 3008,
      high: 3020, // wicks beyond priorHigh20 (3010)
      low: 3005,
      close: 3007, // closes inside [2990, 3010], bodyRatio = 1/15 <= 0.45
      atr20: 10,
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "MANIPULATION",
  )

  // MANIPULATION triggered by R_spot >= 1.8 even when R_futures is below 1.8
  assert.equal(
    classifyRegime({
      relFutures: 1.1,
      relSpot: 1.9,
      relGld: null,
      gldActive: false,
      avgSizeOz: null,
      avgSizeOzMean20: null,
      open: 2992,
      high: 2996,
      low: 2982, // wicks below priorLow20 (2990)
      close: 2993, // closes inside [2990, 3010], bodyRatio = 1/14 <= 0.45
      atr20: 10,
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "MANIPULATION",
  )

  // 3) DISTRIBUTION: R_f >= 1.5, rangeRatio >= 1.15, bodyRatio >= 0.55
  // When GLD is active and R_gld >= 1.2 -> DISTRIBUTION
  assert.equal(
    classifyRegime({
      relFutures: 1.7,
      relSpot: 1.5,
      relGld: 1.35,
      gldActive: true,
      avgSizeOz: 200,
      avgSizeOzMean20: 200,
      open: 3000,
      high: 3015,
      low: 2999,
      close: 3014, // range=16, rangeRatio=1.6, bodyRatio=14/16=0.875
      atr20: 10,
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "DISTRIBUTION",
  )

  // When GLD is active and R_gld < 1.2 -> NEUTRAL (not confirmed by GLD)
  assert.equal(
    classifyRegime({
      relFutures: 1.7,
      relSpot: 1.5,
      relGld: 0.9,
      gldActive: true,
      avgSizeOz: 200,
      avgSizeOzMean20: 200,
      open: 3000,
      high: 3015,
      low: 2999,
      close: 3014,
      atr20: 10,
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "NEUTRAL",
  )

  // When GLD is inactive (closed), GLD is excluded so DISTRIBUTION still triggers
  assert.equal(
    classifyRegime({
      relFutures: 1.7,
      relSpot: 1.5,
      relGld: null,
      gldActive: false,
      avgSizeOz: 200,
      avgSizeOzMean20: 200,
      open: 3000,
      high: 3015,
      low: 2999,
      close: 3014,
      atr20: 10,
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "DISTRIBUTION",
  )

  // 4) NEUTRAL default
  assert.equal(
    classifyRegime({
      relFutures: 0.9,
      relSpot: 0.8,
      relGld: null,
      gldActive: false,
      avgSizeOz: 100,
      avgSizeOzMean20: 150,
      open: 3000,
      high: 3005,
      low: 2998,
      close: 3002,
      atr20: 10,
      priorHigh20: 3010,
      priorLow20: 2990,
    }),
    "NEUTRAL",
  )
})

test("computeGoldVenueBars computes causal 20-day slot R_m and excludes closed GLD bars", () => {
  // Seed 5 prior weekdays at 15:00 UTC (10:00 NY -> GLD active) and 22:00 UTC (17:00 NY -> GLD closed)
  const historyDays = ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]
  const history = historyDays.flatMap((d) => [
    {
      bucketTs: `${d}T15:00:00Z`,
      futuresHigh: 3010,
      futuresLow: 3000,
      futuresClose: 3005,
      basisUsd: 10,
      futuresIntensity: 200,
      spotTickIntensity: 20,
      gldIntensity: 100,
      gldActive: true,
      avgSizeOz: 100,
    },
    {
      bucketTs: `${d}T22:00:00Z`,
      futuresHigh: 3010,
      futuresLow: 3000,
      futuresClose: 3005,
      basisUsd: 10,
      futuresIntensity: 100,
      spotTickIntensity: 10,
      gldIntensity: 0, // Even if a stray zero existed, gldActive=false must exclude it
      gldActive: false,
      avgSizeOz: 100,
    },
  ])

  const out = computeGoldVenueBars(
    [
      {
        bucketTs: "2026-12-21T15:00:00Z", // Monday 10:00 NY = GLD active, 15:00 UTC = LBMA PM fix (winter GMT)
        spotOpen: 2995,
        spotHigh: 3000,
        spotLow: 2990,
        spotClose: 2996,
        spotTickCount: 150,
        futuresOpen: 3006,
        futuresHigh: 3009,
        futuresLow: 3003,
        futuresClose: 3007,
        futuresContracts: 15, // 1500 oz -> 300 oz/min -> R=1.5
        futuresTradeCount: 5, // avgSize = 300 oz > 100 mean
        gldShares: 10_000,
      },
      {
        bucketTs: "2026-12-21T22:00:00Z", // 17:00 NY -> GLD closed
        spotClose: 2998,
        futuresOpen: 3008,
        futuresHigh: 3010,
        futuresLow: 3006,
        futuresClose: 3008,
        futuresContracts: 10,
        futuresTradeCount: 10,
        gldShares: 50_000, // Should be ignored & nulled out
      },
    ],
    { history, gldOzPerShare: 0.0915 },
  )

  assert.equal(out.length, 2)
  // First bar: 15:00 UTC Monday winter
  assert.equal(out[0].lbma_window, "PM")
  assert.equal(out[0].gld_active, true)
  assert.equal(out[0].futures_vol_oz, 1500)
  assert.equal(out[0].futures_intensity, 300)
  assert.equal(out[0].futures_rel_intensity, 1.5)
  assert.equal(out[0].spot_tick_intensity, 30)
  assert.equal(out[0].spot_rel_intensity, 1.5)
  assert.equal(out[0].gld_vol_oz, 915)
  assert.equal(out[0].gld_intensity, 183)
  assert.equal(out[0].gld_rel_intensity, 1.83)
  assert.equal(out[0].avg_size_oz, 300)
  assert.equal(out[0].size_mode, "BAR_PROXY")
  assert.equal(out[0].basis_usd, 11)
  assert.equal(out[0].basis_delta, 1)
  assert.equal(out[0].regime, "ACCUMULATION") // range=6, atr20=10 -> rangeRatio=0.6 <= 0.85

  // Second bar: GLD closed -> excluded
  assert.equal(out[1].gld_active, false)
  assert.equal(out[1].gld_vol_oz, null)
  assert.equal(out[1].gld_intensity, null)
  assert.equal(out[1].gld_rel_intensity, null)
  assert.equal(out[1].lbma_window, null)
})

test("Provider parsers exclude forming bars and gracefully degrade on timeouts/errors", async () => {
  const nowMs = Date.parse("2026-12-22T15:03:00Z")
  const tClosed = Math.floor(Date.parse("2026-12-22T14:55:00Z") / 1000)
  const tForming = Math.floor(Date.parse("2026-12-22T15:00:00Z") / 1000)

  const parsed = parseYahooChartBars(
    {
      chart: {
        result: [
          {
            timestamp: [tClosed, tForming],
            indicators: {
              quote: [
                {
                  open: [3000, 3002],
                  high: [3005, 3008],
                  low: [2999, 3001],
                  close: [3003, 3006],
                  volume: [42, 10],
                },
              ],
            },
          },
        ],
      },
    },
    nowMs,
  )
  assert.equal(parsed.length, 1)
  assert.equal(parsed[0].bucketTs, "2026-12-22T14:55:00.000Z")
  assert.equal(parsed[0].volume, 42)

  // Merge bars cleanly
  const merged = mergeVenueBars(
    [{ bucketTs: "2026-12-22T14:55:00Z", open: 2990, high: 2995, low: 2989, close: 2993, tickCount: 80 }],
    [{ bucketTs: "2026-12-22T14:55:00Z", open: 3000, high: 3005, low: 2999, close: 3003, contracts: 42, tradeCount: null }],
    [{ bucketTs: "2026-12-22T14:55:00Z", close: 275.5, shares: 5000, tradeCount: null }],
  )
  assert.equal(merged.length, 1)
  assert.equal(merged[0].spotClose, 2993)
  assert.equal(merged[0].futuresContracts, 42)
  assert.equal(merged[0].gldShares, 5000)

  // Partial failure: spot & GLD timeout/fail, GC=F succeeds -> no crash!
  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes("GC%3DF")) {
      return new Response(
        JSON.stringify({
          chart: {
            result: [
              {
                timestamp: [tClosed],
                indicators: { quote: [{ open: [3000], high: [3005], low: [2999], close: [3003], volume: [12] }] },
              },
            ],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      )
    }
    throw new Error("Simulated upstream failure apikey=supersecret")
  }) as typeof fetch

  const res = await fetchAllVenueBars({
    fetchFn: mockFetch,
    nowMs,
    timeoutMs: 100,
    env: {},
  })
  assert.equal(res.futures.ok, true)
  assert.equal(res.futures.bars.length, 1)
  assert.equal(res.spot.ok, false)
  assert.equal(res.gld.ok, false)
  assert.ok(!res.spot.error?.includes("supersecret")) // Secrets scrubbed
  assert.equal(res.merged.length, 1)

  // Store helpers
  assert.equal(clampLimit(undefined, 120), 120)
  assert.equal(clampLimit("9999", 120), 500)
  assert.equal(clampLimit("-5", 120), 1)
  assert.equal(shouldRunDailyPrune(new Date("2026-12-22T00:05:00Z")), true)
  assert.equal(shouldRunDailyPrune(new Date("2026-12-22T00:10:00Z")), false)
  assert.equal(shouldRunDailyPrune(new Date("2026-12-22T12:05:00Z")), false)
})

test("Gold intensity API routes fail closed on missing secrets and never hit upstream on GET", async () => {
  const prevCron = process.env.CRON_SECRET
  const prevAdmin = process.env.STRATEGY_ADMIN_KEY
  try {
    delete process.env.CRON_SECRET
    delete process.env.STRATEGY_ADMIN_KEY

    const ingestMod = await import("../app/api/gold-intensity/ingest/route")
    const syncMod = await import("../app/api/gold-intensity/sync/route")
    const latestMod = await import("../app/api/gold-intensity/latest/route")

    // Missing CRON_SECRET -> 500 fail-closed
    const noSecretRes = await ingestMod.POST(new Request("https://example.test/api/gold-intensity/ingest", { method: "POST" }))
    assert.equal(noSecretRes.status, 500)
    assert.equal(noSecretRes.headers.get("cache-control"), "no-store")

    // Wrong bearer token -> 401
    process.env.CRON_SECRET = "expected-cron-secret"
    const badAuthRes = await ingestMod.POST(
      new Request("https://example.test/api/gold-intensity/ingest", {
        method: "POST",
        headers: { authorization: "Bearer wrong-secret" },
      }),
    )
    assert.equal(badAuthRes.status, 401)

    // Sync route fails closed without STRATEGY_ADMIN_KEY
    const syncRes = await syncMod.POST(new Request("https://example.test/api/gold-intensity/sync", { method: "POST" }))
    assert.equal(syncRes.status, 503)

    // GET latest when Supabase env is unset -> graceful 503 JSON, no upstream fetch
    const latestRes = await latestMod.GET(new Request("https://example.test/api/gold-intensity/latest?limit=120"))
    assert.equal(latestRes.status, 503)
    const latestBody = (await latestRes.json()) as { ok: boolean; dtMinutes: number }
    assert.equal(latestBody.ok, false)
    assert.equal(latestBody.dtMinutes, 5)
  } finally {
    if (prevCron === undefined) delete process.env.CRON_SECRET
    else process.env.CRON_SECRET = prevCron
    if (prevAdmin === undefined) delete process.env.STRATEGY_ADMIN_KEY
    else process.env.STRATEGY_ADMIN_KEY = prevAdmin
  }
})

test("spot venue bars use cTrader M5 plus the complete current M1 tail", async () => {
  const calls: { tables: string[]; selects: string[]; eqs: [string, unknown][] } = { tables: [], selects: [], eqs: [] }
  const analysisRows = [
    { ts: "2026-12-24T17:55:00.000Z", o: 3628.46, h: 3632.8, l: 3628.1, c: 3629.92, activity: 1206, environment: "demo" },
    // This stale stored close is replaced by the complete M1-derived bucket.
    { ts: "2026-12-24T18:00:00.000Z", o: 3630.0, h: 3633.0, l: 3629.0, c: 3631.4, activity: 1068, environment: "demo" },
    // Forming stored bar — must be excluded (bucket end is after nowMs).
    { ts: "2026-12-24T18:05:00.000Z", o: 3631.0, h: 3632.0, l: 3630.0, c: 3631.5, activity: 10, environment: "demo" },
  ]
  const m1Rows = Array.from({ length: 5 }, (_, minute) => ({
    ts: new Date(Date.parse("2026-12-24T18:00:00.000Z") + minute * 60_000).toISOString(),
    o: 3630,
    h: 3632,
    l: 3629,
    c: 3630 + minute * 0.1,
    volume: 100 + minute,
  }))
  const fakeSupabase = {
    from(table: string) {
      calls.tables.push(table)
      const rows = table === "xauusd_candles" ? m1Rows : table === "xauusd_analysis_candles" ? analysisRows : []
      let page: unknown[] | null = null
      const builder: Record<string, unknown> = {
        select(cols: string) {
          calls.selects.push(cols)
          return builder
        },
        eq(col: string, val: unknown) {
          calls.eqs.push([col, val])
          return builder
        },
        order() { return builder },
        limit() { return builder },
        range(from: number, to: number) { page = rows.slice(from, to + 1); return builder },
        then(onFulfilled: (v: { data: unknown[]; error: null }) => unknown) {
          return Promise.resolve({ data: page ?? rows, error: null }).then(onFulfilled)
        },
      }
      return builder
    },
  } as never

  const result = await fetchSpotVenueBars({
    supabase: fakeSupabase,
    env: {},
    nowMs: Date.parse("2026-12-24T18:07:00.000Z"),
  })

  assert.equal(result.ok, true)
  assert.equal(result.provider, "ctrader-db")
  assert.ok(calls.tables.includes("xauusd_analysis_candles"))
  assert.ok(calls.tables.includes("xauusd_candles"))
  assert.ok(calls.selects.some((cols) => /activity/.test(cols)))
  assert.equal(result.bars.length, 2)
  assert.equal(result.bars[1].bucketTs, "2026-12-24T18:00:00.000Z")
  assert.equal(result.bars[1].close, 3630.4)
  assert.equal(result.bars[1].tickCount, 510)
})

test("verified cutoff holds back only the currently forming 5m bucket", () => {
  const nowMs = Date.parse("2026-12-26T02:56:00.000Z")
  assert.equal(startOfUtcDayMs(nowMs), Date.parse("2026-12-26T00:00:00.000Z"))
  assert.equal(verifiedCutoffMs(nowMs), Date.parse("2026-12-26T02:55:00.000Z"))

  // Same-day closed buckets are publishable; the forming bucket is not.
  assert.equal(isVerifiedBucket("2026-12-25T23:55:00.000Z", nowMs), true)
  assert.equal(isVerifiedBucket("2026-12-26T00:00:00.000Z", nowMs), true)
  assert.equal(isVerifiedBucket("2026-12-26T02:50:00.000Z", nowMs), true)
  assert.equal(isVerifiedBucket("2026-12-26T02:55:00.000Z", nowMs), false)
  assert.equal(isVerifiedBucket("2026-12-26T03:00:00.000Z", nowMs), false)
  assert.equal(isVerifiedBucket("2026-12-26T02:51:00.000Z", nowMs), false)
})

test("latest Gold bars query and filter allow same-day closed rows but not forming rows", async () => {
  const now = new Date("2026-12-26T02:56:00.000Z")
  const rows = [
    { bucket_ts: "2026-12-26T00:05:00.000Z", spot_close: 3634 },
    { bucket_ts: "2026-12-26T02:55:00.000Z", spot_close: 3635 },
  ]
  let cutoff: string | null = null
  const builder: Record<string, unknown> = {
    select() { return builder },
    lt(_column: string, value: string) { cutoff = value; return builder },
    order() { return builder },
    limit() { return builder },
    then(onFulfilled: (value: { data: unknown[]; error: null }) => unknown) {
      // Return both rows deliberately: the application filter is defense in depth.
      return Promise.resolve({ data: rows, error: null }).then(onFulfilled)
    },
  }
  const result = await fetchLatestGoldVenueBars({ from: () => builder } as never, 120, now)

  assert.equal(cutoff, "2026-12-26T02:55:00.000Z")
  assert.equal(result.ok, true)
  assert.equal(result.count, 1)
  assert.equal(result.latest?.bucket_ts, "2026-12-26T00:05:00.000Z")
  assert.equal(result.latest?.spot_close, 3634)
})

test("computeGoldVenueBars with nowMs keeps elapsed same-day bars", () => {
  const raw = [
    {
      bucketTs: "2026-12-25T23:55:00.000Z",
      spotOpen: 3630,
      spotHigh: 3635,
      spotLow: 3629,
      spotClose: 3634,
      spotTickCount: 900,
      futuresOpen: 3640,
      futuresHigh: 3645,
      futuresLow: 3639,
      futuresClose: 3644,
      futuresContracts: 120,
      futuresTradeCount: null,
    },
    {
      // Same-day closed bucket — eligible as soon as its five minutes elapsed.
      bucketTs: "2026-12-26T00:05:00.000Z",
      spotOpen: 3634,
      spotHigh: 3636,
      spotLow: 3633,
      spotClose: 3635,
      spotTickCount: 400,
      futuresOpen: 3644,
      futuresHigh: 3646,
      futuresLow: 3643,
      futuresClose: 3645,
      futuresContracts: 60,
      futuresTradeCount: null,
    },
  ]
  const nowMs = Date.parse("2026-12-26T02:56:00.000Z")
  const gated = computeGoldVenueBars(raw, { nowMs })
  assert.equal(gated.length, 2)
  assert.equal(gated[0].bucket_ts, "2026-12-25T23:55:00.000Z")
  assert.equal(gated[0].futures_vol_oz, 12000)
  assert.equal(gated[0].avg_size_oz, null) // no trade count supplied
  assert.equal(gated[1].bucket_ts, "2026-12-26T00:05:00.000Z")
  assert.equal(gated[1].futures_vol_oz, 6000)
  const forming = { ...raw[1], bucketTs: "2026-12-26T02:55:00.000Z" }
  assert.equal(computeGoldVenueBars([forming], { nowMs }).length, 0)

  // Without nowMs the pure math path computes every supplied bar.
  const ungated = computeGoldVenueBars(raw)
  assert.equal(ungated.length, 2)
})
