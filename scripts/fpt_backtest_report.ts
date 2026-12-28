/**
 * READ-ONLY FPT real-history backtest report.
 *
 * SELECTs XAU/USD spot M5 bars from the cTrader database table that the
 * production site already uses (same single picked environment, never mixed),
 * paginates safely, runs the FPT engine with the DEFAULT research config,
 * and writes an aggregates-only JSON report. It performs NO database writes,
 * NO orders, and never prints secret values. Raw bars are not written out.
 * The report file is written progressively (with a stage marker) so a
 * failure mid-run still leaves an honest, inspectable artifact.
 *
 * Env: SUPABASE_PROJECT_REF, SUPABASE_SERVICE_ROLE_KEY (GitHub Actions secrets)
 * Args (optional): monthsBack maxBars outputPath
 */
import { createClient } from "@supabase/supabase-js"
import { writeFileSync } from "node:fs"

import {
  CTRADER_SPOT_SOURCE,
  CTRADER_STORED_SYMBOL,
  pickCtraderEnvironment,
} from "../lib/ctraderSpot"
import {
  DEFAULT_FPT_CONFIG,
  FPT_SETUP_DEFS,
  analyzeFpt,
  computeFptMetrics,
  simulateFptPortfolio,
  splitFptInOut,
  type FptMetrics,
} from "../lib/fpt"
import { prepareModule2Bars, type M2Bar } from "../lib/module2"
import { fetchPagedSpotBars, summarizeSpotCoverage } from "../lib/spotHistory"

const monthsBack = Number(process.argv[2] ?? process.env.FPT_BACKTEST_MONTHS ?? 13)
const maxBars = Math.min(150000, Math.max(1000, Number(process.argv[3] ?? process.env.FPT_BACKTEST_MAXBARS ?? 150000)))
const outPath = process.argv[4] ?? "fpt-backtest-report.json"
const ref = (process.env.SUPABASE_PROJECT_REF ?? "").trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? "").trim()

const report: Record<string, unknown> = {
  generatedAt: new Date().toISOString(),
  strategy: "fpt_fair_price_theory_v1",
  instrument: "XAU/USD spot (cTrader database, M5)",
  monthsRequested: monthsBack,
  maxBarsCap: maxBars,
  config: DEFAULT_FPT_CONFIG,
  readOnly: true,
  stage: "init",
  ok: false,
}

function persist(): void {
  try {
    writeFileSync(outPath, JSON.stringify(report, null, 2))
  } catch {
    /* artifact write is best-effort; stdout summary still prints */
  }
}

function sanitizeMessage(err: unknown): string {
  let msg = err instanceof Error ? err.message : String(err)
  msg = msg.replace(/https?:\/\/[^\s"'\\]+/g, "<url>")
  if (ref) msg = msg.split(ref).join("<ref>")
  if (key) msg = msg.split(key).join("<secret>")
  return msg.slice(0, 300)
}

function metricsBlock(m: FptMetrics) {
  return {
    closedTrades: m.trades,
    wins: m.wins,
    losses: m.losses,
    winRate: m.trades ? m.winRate : null,
    profitFactor: Number.isFinite(m.profitFactor) ? m.profitFactor : null,
    netR: m.netR,
    expectancyR: m.trades ? m.avgR : null,
    maxDrawdownR: m.maxDrawdownR,
    avgHoldingBars: m.avgHoldingBars,
    avgMaeR: m.avgMaeR,
    avgMfeR: m.avgMfeR,
  }
}

async function main(): Promise<void> {
  if (!ref || !key) {
    report.error =
      "Missing SUPABASE_PROJECT_REF / SUPABASE_SERVICE_ROLE_KEY environment. Real-history evidence cannot be produced without read-only database access."
    persist()
    console.log("FPT-BACKTEST: missing Supabase configuration — see report.")
    return
  }
  if (!/^[a-z0-9-]+$/i.test(ref)) {
    report.error = "SUPABASE_PROJECT_REF is not a valid project reference."
    report.stage = "config"
    persist()
    console.log("FPT-BACKTEST: invalid project ref — see report.")
    return
  }

  report.stage = "client"
  persist()
  const supabase = createClient(`https://${ref}.supabase.co`, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  const nowSec = Math.floor(Date.now() / 1000 / 300) * 300
  const fromSec = nowSec - Math.floor(monthsBack * 30.44 * 86400)

  report.stage = "environment-pick"
  persist()
  const environment = await pickCtraderEnvironment(supabase, "M5")
  report.environment = environment
  if (!environment) {
    report.error = "No cTrader M5 environment found in the database."
    persist()
    console.log("FPT-BACKTEST: no cTrader M5 environment — see report.")
    return
  }

  const fromIso = new Date(fromSec * 1000).toISOString()
  const toIso = new Date(nowSec * 1000).toISOString()
  const fetchPage = async (offset: number, limit: number): Promise<M2Bar[]> => {
    const { data, error } = await supabase
      .from("xauusd_analysis_candles")
      .select("ts,o,h,l,c")
      .eq("source", CTRADER_SPOT_SOURCE)
      .eq("environment", environment)
      .eq("symbol", CTRADER_STORED_SYMBOL)
      .eq("period", "M5")
      .gte("ts", fromIso)
      .lt("ts", toIso)
      .order("ts", { ascending: true })
      .range(offset, offset + limit - 1)
    if (error) throw new Error("database page query failed")
    const rows = Array.isArray(data) ? data : []
    const bars: M2Bar[] = []
    for (const row of rows as Array<Record<string, unknown>>) {
      const time = Math.floor(Date.parse(String(row.ts ?? "")) / 1000)
      if (!Number.isFinite(time) || time <= 0) continue
      bars.push({ time, open: Number(row.o), high: Number(row.h), low: Number(row.l), close: Number(row.c) })
    }
    return bars
  }

  report.stage = "page-fetch"
  persist()
  const paged = await fetchPagedSpotBars(fetchPage, { pageSize: 1000, maxBars, fromSec, toSec: nowSec })
  const bars = prepareModule2Bars(paged.bars, nowSec)
  const coverage = summarizeSpotCoverage(bars, fromSec, nowSec, { intervalSec: 300, truncated: paged.truncated })
  report.coverage = {
    requestedFrom: coverage.requestedFrom,
    requestedTo: coverage.requestedTo,
    actualFrom: coverage.from,
    actualTo: coverage.to,
    bars: coverage.count,
    complete: coverage.complete,
    truncated: coverage.truncated,
    gapCount: coverage.gapCount,
    longestGapSec: coverage.longestGapSec,
    expectedBreaks: coverage.expectedBreaks,
    fetchError: paged.error,
    pagesFetched: paged.pagesFetched,
  }
  persist()

  if (!bars.length) {
    report.error = "No usable spot bars retrieved for the requested range."
    persist()
    console.log("FPT-BACKTEST: no bars retrieved — see report.")
    return
  }

  report.stage = "engine"
  persist()
  const t0 = Date.now()
  const analysis = analyzeFpt(bars, DEFAULT_FPT_CONFIG, {
    instrument: "XAU/USD",
    provider: "ctrader-db",
  })
  const engineMs = Date.now() - t0
  const portfolio = simulateFptPortfolio(analysis.trades)
  const split = splitFptInOut(analysis.trades, 0.3)

  const perSetup: Record<string, unknown> = {}
  for (const def of FPT_SETUP_DEFS) {
    const subset = analysis.trades.filter((t) => t.setupId === def.id)
    const m = subset.length ? computeFptMetrics(subset) : null
    perSetup[def.id] = m
      ? {
          label: def.label,
          signals: subset.length,
          closed: m.trades,
          unresolved: m.unresolved,
          ...metricsBlock(m),
        }
      : { label: def.label, signals: 0, closed: 0, unresolved: subset.length }
  }

  report.stage = "report"
  report.ok = true
  report.engineMs = engineMs
  report.sessionsEnumerated = analysis.days.length
  report.totals = {
    signalsExecuted: analysis.trades.length,
    ...metricsBlock(analysis.metrics),
  }
  report.perSetup = perSetup
  report.inSample = metricsBlock(computeFptMetrics(split.inSample))
  report.outOfSample = metricsBlock(computeFptMetrics(split.outOfSample))
  report.oosStartDate = split.oosStartDate
  report.portfolio = {
    candidates: analysis.trades.length,
    accepted: portfolio.accepted.length,
    skipped: portfolio.skipped.length,
    ...metricsBlock(portfolio.metrics),
  }
  report.unresolvedTotal = analysis.openTrades.length
  persist()

  console.log(
    `FPT-BACKTEST ok bars=${coverage.count} complete=${coverage.complete} sessions=${analysis.days.length} ` +
      `signals=${analysis.trades.length} closed=${analysis.metrics.trades} unresolved=${analysis.metrics.unresolved} ` +
      `netR=${analysis.metrics.netR.toFixed(2)} portfolioAccepted=${portfolio.accepted.length} skipped=${portfolio.skipped.length}`,
  )
}

main().catch((err) => {
  report.ok = false
  report.errorName = err instanceof Error ? err.name : "UnknownError"
  report.errorMessage = sanitizeMessage(err)
  persist()
  console.log("FPT-BACKTEST failed — see report artifact.")
  process.exitCode = 1
})
