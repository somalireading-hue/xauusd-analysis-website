/**
 * TEMPORARY server-side statistics for the pinned selection period only.
 *
 * Reads scripts/m2-split.json and REFUSES any window outside selection.
 * Loads M5 bars via PostgREST (service role from CI env), reports gaps /
 * duplicates, runs the full curated grid (1,872 configs) through the
 * diagnostic and backtest engines, and stores compact aggregate JSON into
 * ctrader_meta (key=m2_selection_stats) so results are readable without CI
 * logs. NO config ranking: aggregates only, no best-config identification.
 * The 2-year dataset is never sent to a browser.
 */
import { createHash } from "crypto"
import { readFileSync } from "fs"
import * as E from "../lib/module2"
import * as C from "../lib/module2Combinations"

const COST_PER_OZ = 0.45 // same assumption as the Part A offline runs

interface Split {
  pinnedAt: string
  dataset: { backfillFrom: string; backfillTo: string }
  selection: { from: string; to: string; months: number }
  testing: { from: string; to: string }
}

function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`missing env ${name}`)
  return v
}

async function fetchSelectionBars(ref: string, key: string, fromIso: string, toIso: string): Promise<E.M2Bar[]> {
  const base = `https://${ref}.supabase.co/rest/v1/xauusd_analysis_candles`
  const headers = { apikey: key, Authorization: `Bearer ${key}` }
  const bars: E.M2Bar[] = []
  const PAGE = 1000
  for (let offset = 0; ; offset += PAGE) {
    const qs = new URLSearchParams({
      select: "ts,o,h,l,c",
      source: "eq.ctrader",
      environment: "eq.demo",
      symbol: "eq.XAUUSD",
      period: "eq.M5",
      ts: `gte.${fromIso}`,
      order: "ts.asc",
      limit: String(PAGE),
      offset: String(offset),
    })
    // second ts filter (lt) appended manually to keep URLSearchParams from merging keys
    const url = `${base}?${qs.toString()}&ts=lt.${toIso}`
    const res = await fetch(url, { headers })
    if (!res.ok) throw new Error(`rest fetch failed http=${res.status} offset=${offset}`)
    const rows = (await res.json()) as Array<{ ts: string; o: number; h: number; l: number; c: number }>
    for (const r of rows) bars.push({ time: Date.parse(r.ts) / 1000, open: r.o, high: r.h, low: r.l, close: r.c })
    if (rows.length < PAGE) break
  }
  return bars
}

async function storeSummary(ref: string, key: string, value: unknown): Promise<void> {
  const url = `https://${ref}.supabase.co/rest/v1/ctrader_meta?on_conflict=key`
  const res = await fetch(url, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify([{ key: "m2_selection_stats", value, updated_at: new Date().toISOString() }]),
  })
  if (!res.ok) throw new Error(`meta store failed http=${res.status}`)
}

interface RunFailure { pass: string; index: number; branch: string; message: string }
const failures: RunFailure[] = []
const progress = { stage: "init", diagDone: 0, btDone: 0, total: 0 }

function famKeyOf(def: C.M2CombinationDef): "stophunt" | "fvg-mss" | "fvg-limitce" {
  if (def.branch === "stophunt") return "stophunt"
  return def.config.fvgEntry === "limit-ce" ? "fvg-limitce" : "fvg-mss"
}

function median(sortedAsc: number[]): number {
  if (!sortedAsc.length) return 0
  const m = Math.floor(sortedAsc.length / 2)
  return sortedAsc.length % 2 ? sortedAsc[m] : (sortedAsc[m - 1] + sortedAsc[m]) / 2
}

async function main(): Promise<void> {
  const split = JSON.parse(readFileSync("scripts/m2-split.json", "utf8")) as Split
  const selFrom = Date.parse(split.selection.from) / 1000
  const selTo = Date.parse(split.selection.to) / 1000
  if (!(selFrom < selTo)) throw new Error("split selection window invalid")
  const ref = env("SUPABASE_PROJECT_REF")
  const key = env("SUPABASE_SERVICE_ROLE_KEY")

  const t0 = Date.now()
  const raw = await fetchSelectionBars(ref, key, split.selection.from, split.selection.to)
  // hard guard: nothing at/after selection end may enter the engine
  const bars = raw.filter((b) => b.time >= selFrom && b.time < selTo)
  if (bars.length !== raw.length) console.log(`GUARD dropped ${raw.length - bars.length} bars outside selection`)
  bars.sort((a, b) => a.time - b.time)
  console.log(`BARS n=${bars.length} first=${new Date(bars[0].time * 1000).toISOString()} last=${new Date(bars[bars.length - 1].time * 1000).toISOString()}`)

  // ---- gaps & duplicates ----
  const seen = new Set<number>()
  let duplicates = 0
  const gaps: Array<{ start: number; end: number; minutes: number }> = []
  let gap5to30 = 0
  let gap30to26h = 0
  let gapOver26h = 0
  for (let i = 0; i < bars.length; i++) {
    if (seen.has(bars[i].time)) duplicates++
    seen.add(bars[i].time)
    if (i > 0) {
      const mins = (bars[i].time - bars[i - 1].time) / 60
      if (mins > 5) {
        if (mins <= 30) gap5to30++
        else if (mins <= 26 * 60) gap30to26h++
        else gapOver26h++
        gaps.push({ start: bars[i - 1].time, end: bars[i].time, minutes: mins })
      }
    }
  }
  gaps.sort((a, b) => b.minutes - a.minutes)
  const topGaps = gaps.slice(0, 15).map((g) => ({
    fromNy: E.formatDateTimeNy(g.start),
    toNy: E.formatDateTimeNy(g.end),
    minutes: g.minutes,
  }))
  console.log(`GAPS dup=${duplicates} gt5m_le30m=${gap5to30} gt30m_le26h=${gap30to26h} gt26h=${gapOver26h}`)

  const prepared = E.prepareModule2Bars(bars)
  const total = C.totalModule2Combinations()
  progress.total = total
  console.log(`CONFIGS total=${total}`)

  const checkpoint = async (stage: string, extra: Record<string, unknown> = {}) => {
    progress.stage = stage
    try {
      await storeSummary(ref, key, {
        stage, pinnedAt: split.pinnedAt, selection: split.selection,
        bars: bars.length, duplicates, diagDone: progress.diagDone, btDone: progress.btDone,
        total: progress.total, failures: failures.slice(0, 50), failureCount: failures.length,
        ...extra,
      })
      console.log(`CHECKPOINT ${stage} diag=${progress.diagDone} bt=${progress.btDone} failures=${failures.length}`)
    } catch (e) {
      console.log(`CHECKPOINT_STORE_FAILED ${stage}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  await checkpoint("bars-loaded", {
    firstBarUtc: new Date(bars[0].time * 1000).toISOString(),
    lastBarUtc: new Date(bars[bars.length - 1].time * 1000).toISOString(),
    gaps: { gt5m_le30m: gap5to30, gt30m_le26h: gap30to26h, gt26h: gapOver26h, top: topGaps },
  })

  // ---- diagnostic pass (gate distribution, all configs) ----
  type Fam = "stophunt" | "fvg-mss" | "fvg-limitce"
  const diagAgg: Record<Fam, { signalDays: number; blockedDays: number; reasons: Map<string, number> }> = {
    stophunt: { signalDays: 0, blockedDays: 0, reasons: new Map() },
    "fvg-mss": { signalDays: 0, blockedDays: 0, reasons: new Map() },
    "fvg-limitce": { signalDays: 0, blockedDays: 0, reasons: new Map() },
  }
  const ownFamFirstGate: Record<Fam, Map<string, number>> = {
    stophunt: new Map(),
    "fvg-mss": new Map(),
    "fvg-limitce": new Map(),
  }
  const DATA_CODES = new Set(["day-before-data", "day-asian-bars", "day-london-bars", "day-ny-bars", "day-complete-bars"])
  let diagNonTestableDays = 0
  for (let i = 0; i < total; i++) {
    const def = C.decodeModule2Combination(i)
    const opts = C.resolvedOptionsForConfig(def.config, COST_PER_OZ)
    let hist: ReturnType<typeof E.diagnoseModule2History>
    try {
      hist = E.diagnoseModule2History(prepared, opts)
    } catch (e) {
      failures.push({ pass: "diagnose", index: i, branch: famKeyOf(def), message: (e instanceof Error ? e.message : String(e)).slice(0, 200) })
      progress.diagDone = i + 1
      continue
    }
    progress.diagDone = i + 1
    if (i === 0) diagNonTestableDays = hist.days.filter((d) => !d.testable && d.dayGate && DATA_CODES.has(d.dayGate.code)).length
    for (const fam of ["stophunt", "fvg-mss", "fvg-limitce"] as Fam[]) {
      const pf = hist.totals.perFamily[fam]
      diagAgg[fam].signalDays += pf.signalDays
      diagAgg[fam].blockedDays += pf.blockedDays
      for (const r of pf.reasons) diagAgg[fam].reasons.set(r.code, (diagAgg[fam].reasons.get(r.code) ?? 0) + r.count)
      if (famKeyOf(def) === fam) {
        for (const r of pf.reasons) ownFamFirstGate[fam].set(r.code, (ownFamFirstGate[fam].get(r.code) ?? 0) + r.count)
        if (pf.signalDays > 0) ownFamFirstGate[fam].set("__signal__", (ownFamFirstGate[fam].get("__signal__") ?? 0) + pf.signalDays)
      }
    }
    if ((i + 1) % 468 === 0) console.log(`DIAG ${i + 1}/${total} elapsedSec=${((Date.now() - t0) / 1000).toFixed(0)}`)
    if ((i + 1) % 156 === 0) await checkpoint("diagnostic-partial")
  }
  console.log(`DIAG_DONE nonTestableDays_firstConfig=${diagNonTestableDays} elapsedSec=${((Date.now() - t0) / 1000).toFixed(0)}`)

  const sortReasons = (m: Map<string, number>) =>
    [...m.entries()].map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count)
  const summaryDiag = {
    stage: "diagnostic-done",
    pinnedAt: split.pinnedAt,
    selection: split.selection,
    bars: bars.length,
    firstBarUtc: new Date(bars[0].time * 1000).toISOString(),
    lastBarUtc: new Date(bars[bars.length - 1].time * 1000).toISOString(),
    duplicates,
    gaps: { gt5m_le30m: gap5to30, gt30m_le26h: gap30to26h, gt26h: gapOver26h, top: topGaps },
    configs: total,
    nonTestableDays_firstConfig: diagNonTestableDays,
    diagnostic: {
      perFamilyAllConfigs: {
        stophunt: diagAgg.stophunt.signalDays + diagAgg.stophunt.blockedDays > 0
          ? { signalDays: diagAgg.stophunt.signalDays, blockedDays: diagAgg.stophunt.blockedDays, reasons: sortReasons(diagAgg.stophunt.reasons) }
          : null,
        "fvg-mss": { signalDays: diagAgg["fvg-mss"].signalDays, blockedDays: diagAgg["fvg-mss"].blockedDays, reasons: sortReasons(diagAgg["fvg-mss"].reasons) },
        "fvg-limitce": { signalDays: diagAgg["fvg-limitce"].signalDays, blockedDays: diagAgg["fvg-limitce"].blockedDays, reasons: sortReasons(diagAgg["fvg-limitce"].reasons) },
      },
      ownFamilyFirstGate: {
        stophunt: sortReasons(ownFamFirstGate.stophunt),
        "fvg-mss": sortReasons(ownFamFirstGate["fvg-mss"]),
        "fvg-limitce": sortReasons(ownFamFirstGate["fvg-limitce"]),
      },
    },
    elapsedSecAtDiagDone: Math.round((Date.now() - t0) / 1000),
    failures: failures.slice(0, 50),
    failureCount: failures.length,
  }
  await storeSummary(ref, key, summaryDiag)
  console.log("STORED stage=diagnostic-done")

  // ---- backtest pass (descriptive aggregates only, no ranking) ----
  const btAgg: Record<string, { configs: number; zeroTrade: number; tradesPerConfig: number[]; distinctLists: Set<string> }> = {}
  for (let i = 0; i < total; i++) {
    const def = C.decodeModule2Combination(i)
    const fam = famKeyOf(def)
    btAgg[fam] ??= { configs: 0, zeroTrade: 0, tradesPerConfig: [], distinctLists: new Set() }
    const a = btAgg[fam]
    a.configs++
    let bt: ReturnType<typeof E.backtestModule2>
    try {
      bt = E.backtestModule2(prepared, C.resolvedOptionsForConfig(def.config, COST_PER_OZ))
    } catch (e) {
      failures.push({ pass: "backtest", index: i, branch: fam, message: (e instanceof Error ? e.message : String(e)).slice(0, 200) })
      progress.btDone = i + 1
      continue
    }
    progress.btDone = i + 1
    const n = bt.trades.length
    a.tradesPerConfig.push(n)
    if (n === 0) a.zeroTrade++
    const h = createHash("md5")
      .update(bt.trades.map((t) => `${t.dayKey}|${t.entryTime}|${t.entryPrice}|${t.exitReason ?? ""}|${t.exitPrice ?? ""}`).join(";"))
      .digest("hex")
    a.distinctLists.add(h)
    if ((i + 1) % 468 === 0) console.log(`BT ${i + 1}/${total} elapsedSec=${((Date.now() - t0) / 1000).toFixed(0)}`)
    if ((i + 1) % 312 === 0) await checkpoint("backtest-partial")
  }
  const backtest: Record<string, unknown> = {}
  let totalDistinct = 0
  for (const [fam, a] of Object.entries(btAgg)) {
    const sorted = [...a.tradesPerConfig].sort((x, y) => x - y)
    totalDistinct += a.distinctLists.size
    backtest[fam] = {
      configs: a.configs,
      zeroTradeConfigs: a.zeroTrade,
      configsWithTrades: a.configs - a.zeroTrade,
      medianTradesPerConfig: median(sorted),
      meanTradesPerConfig: a.tradesPerConfig.reduce((s, v) => s + v, 0) / Math.max(1, a.configs),
      maxTradesPerConfig: sorted.length ? sorted[sorted.length - 1] : 0,
      distinctTradeLists: a.distinctLists.size,
    }
  }
  const finalSummary = {
    ...summaryDiag,
    stage: "complete",
    backtest,
    distinctTradeListsTotal: totalDistinct,
    elapsedSecTotal: Math.round((Date.now() - t0) / 1000),
    note: "Descriptive aggregates over selection period only. No config ranking performed; testing period untouched.",
  }
  await storeSummary(ref, key, finalSummary)
  console.log(`DONE stage=complete elapsedSec=${finalSummary.elapsedSecTotal}`)
}

main().catch(async (e) => {
  const msg = e instanceof Error ? e.message : String(e)
  console.error(`STATS_FAILED ${msg}`)
  try {
    await storeSummary(env("SUPABASE_PROJECT_REF"), env("SUPABASE_SERVICE_ROLE_KEY"), {
      stage: "failed", progress, failures: failures.slice(0, 50), failureCount: failures.length, error: msg.slice(0, 500),
    })
  } catch { /* best effort */ }
  process.exit(1)
})
