/**
 * TEMPORARY server-side comparison: current Asian-pool FVG rule (results
 * reused from the saved m2_selection_stats run — old rule is NOT rerun over
 * the grid) vs the new London-range sweep option, selection period only.
 *
 * - Gate counts for ALL FVG configs (diagnose pass, London mode).
 * - Trade-count distribution for ALL FVG configs (backtest pass, London mode).
 * - 6 logic-frozen representatives (first FVG-MSS + first FVG-LimitCE config
 *   per bias type, by grid index — never performance-picked): trades, win
 *   rate, avg net R after costs, max drawdown, old vs new, restricted to the
 *   last 6 months of the selection period (user instruction). Only these 6
 *   get an old-rule backtest (seconds); the full old grid is not rerun.
 * - Resume: progress + aggregates checkpointed to ctrader_meta
 *   (key=m2_london_compare) every 156 configs; a rerun restores and continues.
 * - No ranking, no tuning, testing period untouched (split enforced).
 */
import { createHash } from "crypto"
import { readFileSync } from "fs"
import * as E from "../lib/module2"
import * as C from "../lib/module2Combinations"

const COST_PER_OZ = 0.45
const META_KEY = "m2_london_compare"
const CKPT_EVERY = 156

interface Split {
  pinnedAt: string
  selection: { from: string; to: string; months: number }
}

function env(name: string): string {
  const v = process.env[name]
  if (!v) throw new Error(`missing env ${name}`)
  return v
}

type Fam = "fvg-mss" | "fvg-limitce"
interface DiagAgg { signalDays: number; reasons: Map<string, number> }
interface BtAgg { configs: number; zeroTrade: number; tradesPerConfig: number[]; distinct: Set<string> }
interface RunFailure { pass: string; index: number; message: string }

function famKeyOf(def: C.M2CombinationDef): Fam | null {
  if (def.branch !== "fvg") return null
  return def.config.fvgEntry === "limit-ce" ? "fvg-limitce" : "fvg-mss"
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
    const res = await fetch(`${base}?${qs.toString()}&ts=lt.${toIso}`, { headers })
    if (!res.ok) throw new Error(`rest fetch failed http=${res.status} offset=${offset}`)
    const rows = (await res.json()) as Array<{ ts: string; o: number; h: number; l: number; c: number }>
    for (const r of rows) bars.push({ time: Date.parse(r.ts) / 1000, open: r.o, high: r.h, low: r.l, close: r.c })
    if (rows.length < PAGE) break
  }
  return bars
}

async function metaGet(ref: string, key: string, metaKey: string): Promise<Record<string, unknown> | null> {
  const url = `https://${ref}.supabase.co/rest/v1/ctrader_meta?key=eq.${metaKey}&select=value`
  const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
  if (!res.ok) throw new Error(`meta get failed http=${res.status}`)
  const rows = (await res.json()) as Array<{ value: Record<string, unknown> }>
  return rows[0]?.value ?? null
}

async function metaSet(ref: string, key: string, metaKey: string, value: unknown): Promise<void> {
  const url = `https://${ref}.supabase.co/rest/v1/ctrader_meta?on_conflict=key`
  const res = await fetch(url, {
    method: "POST",
    headers: {
      apikey: key,
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Prefer: "resolution=merge-duplicates,return=minimal",
    },
    body: JSON.stringify([{ key: metaKey, value, updated_at: new Date().toISOString() }]),
  })
  if (!res.ok) throw new Error(`meta set failed http=${res.status}`)
}

function median(sortedAsc: number[]): number {
  if (!sortedAsc.length) return 0
  const m = Math.floor(sortedAsc.length / 2)
  return sortedAsc.length % 2 ? sortedAsc[m] : (sortedAsc[m - 1] + sortedAsc[m]) / 2
}

function tradeListHash(trades: E.M2Trade[]): string {
  return createHash("md5")
    .update(trades.map((t) => `${t.dayKey}|${t.entryTime}|${t.entryPrice}|${t.exitReason ?? ""}|${t.exitPrice ?? ""}`).join(";"))
    .digest("hex")
}

function repStatsOf(trades: E.M2Trade[]) {
  let wins = 0
  let losses = 0
  let sumNetR = 0
  let equity = 0
  let peak = 0
  let maxDrawdownR = 0
  for (const t of trades) {
    const r = E.tradeNetR(t)
    sumNetR += r
    if (r > 0) wins++
    else if (r < 0) losses++
    equity += r
    if (equity > peak) peak = equity
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity)
  }
  const n = trades.length
  return {
    trades: n,
    wins,
    losses,
    winRate: n ? (wins / n) * 100 : 0,
    avgNetR: n ? sumNetR / n : 0,
    sumNetR,
    maxDrawdownR,
  }
}

async function main(): Promise<void> {
  const split = JSON.parse(readFileSync("scripts/m2-split.json", "utf8")) as Split
  const selFrom = Date.parse(split.selection.from) / 1000
  const selTo = Date.parse(split.selection.to) / 1000
  if (!(selFrom < selTo)) throw new Error("split selection window invalid")
  const ref = env("SUPABASE_PROJECT_REF")
  const key = env("SUPABASE_SERVICE_ROLE_KEY")
  const t0 = Date.now()

  // ---- old-rule aggregates (saved; not rerun) ----
  const oldStats = await metaGet(ref, key, "m2_selection_stats")
  if (!oldStats) throw new Error("saved m2_selection_stats not found — run stats first")
  const oldDiag = (oldStats as { diagnostic?: { ownFamilyFirstGate?: Record<string, unknown> } }).diagnostic
  const oldBt = (oldStats as { backtest?: Record<string, unknown> }).backtest
  const oldGaps = (oldStats as { gaps?: unknown }).gaps
  if (!oldDiag?.ownFamilyFirstGate || !oldBt) throw new Error("saved stats payload incomplete")

  // ---- resume state ----
  const prior = await metaGet(ref, key, META_KEY)
  const stagePrior = (prior?.stage as string) ?? "none"
  const resumable = ["diagnostic-partial", "diagnostic-done", "backtest-partial", "complete"].includes(stagePrior)
  const diagAgg: Record<Fam, DiagAgg> = {
    "fvg-mss": { signalDays: 0, reasons: new Map() },
    "fvg-limitce": { signalDays: 0, reasons: new Map() },
  }
  const btAgg: Record<Fam, BtAgg> = {
    "fvg-mss": { configs: 0, zeroTrade: 0, tradesPerConfig: [], distinct: new Set() },
    "fvg-limitce": { configs: 0, zeroTrade: 0, tradesPerConfig: [], distinct: new Set() },
  }
  let failures: RunFailure[] = []
  let diagNext = 0
  let btNext = 0
  let reps: Array<Record<string, unknown>> | null = null
  if (prior && resumable) {
    const d = prior.diagAgg as Record<Fam, { signalDays: number; reasons: Array<[string, number]> }> | undefined
    if (d) for (const f of ["fvg-mss", "fvg-limitce"] as Fam[]) {
      diagAgg[f].signalDays = d[f]?.signalDays ?? 0
      diagAgg[f].reasons = new Map(d[f]?.reasons ?? [])
    }
    const b = prior.btAgg as Record<Fam, { configs: number; zeroTrade: number; tradesPerConfig: number[]; distinct: string[] }> | undefined
    if (b) for (const f of ["fvg-mss", "fvg-limitce"] as Fam[]) {
      btAgg[f].configs = b[f]?.configs ?? 0
      btAgg[f].zeroTrade = b[f]?.zeroTrade ?? 0
      btAgg[f].tradesPerConfig = b[f]?.tradesPerConfig ?? []
      btAgg[f].distinct = new Set(b[f]?.distinct ?? [])
    }
    failures = (prior.failures as RunFailure[]) ?? []
    diagNext = (prior.diagNext as number) ?? 0
    btNext = (prior.btNext as number) ?? 0
    reps = (prior.reps as Array<Record<string, unknown>>) ?? null
    console.log(`RESUME stage=${stagePrior} diagNext=${diagNext} btNext=${btNext} reps=${reps ? reps.length : 0}`)
  }

  const serializeDiag = () => ({
    "fvg-mss": { signalDays: diagAgg["fvg-mss"].signalDays, reasons: [...diagAgg["fvg-mss"].reasons.entries()] },
    "fvg-limitce": { signalDays: diagAgg["fvg-limitce"].signalDays, reasons: [...diagAgg["fvg-limitce"].reasons.entries()] },
  })
  const serializeBt = () => ({
    "fvg-mss": { configs: btAgg["fvg-mss"].configs, zeroTrade: btAgg["fvg-mss"].zeroTrade, tradesPerConfig: btAgg["fvg-mss"].tradesPerConfig, distinct: [...btAgg["fvg-mss"].distinct] },
    "fvg-limitce": { configs: btAgg["fvg-limitce"].configs, zeroTrade: btAgg["fvg-limitce"].zeroTrade, tradesPerConfig: btAgg["fvg-limitce"].tradesPerConfig, distinct: [...btAgg["fvg-limitce"].distinct] },
  })
  const checkpoint = async (stage: string) => {
    await metaSet(ref, key, META_KEY, {
      stage,
      pinnedAt: split.pinnedAt,
      selection: split.selection,
      diagNext,
      btNext,
      diagAgg: serializeDiag(),
      btAgg: serializeBt(),
      reps,
      failures: failures.slice(0, 50),
      failureCount: failures.length,
      elapsedSec: Math.round((Date.now() - t0) / 1000),
    })
    console.log(`CHECKPOINT ${stage} diagNext=${diagNext} btNext=${btNext} failures=${failures.length}`)
  }

  // ---- bars (selection only, hard guard) ----
  const rawBars = await fetchSelectionBars(ref, key, split.selection.from, split.selection.to)
  const bars = rawBars.filter((b) => b.time >= selFrom && b.time < selTo)
  bars.sort((a, b) => a.time - b.time)
  const seen = new Set<number>()
  let duplicates = 0
  for (const b of bars) { if (seen.has(b.time)) duplicates++; seen.add(b.time) }
  console.log(`BARS n=${bars.length} duplicates=${duplicates} first=${new Date(bars[0].time * 1000).toISOString()} last=${new Date(bars[bars.length - 1].time * 1000).toISOString()}`)
  const prepared = E.prepareModule2Bars(bars)
  const total = C.totalModule2Combinations()

  // ---- representatives (first index per bias x entry; computed once) ----
  if (!reps) {
    const wanted = new Map<string, number>()
    for (let i = 0; i < total && wanted.size < 6; i++) {
      const def = C.decodeModule2Combination(i)
      const fam = famKeyOf(def)
      if (!fam) continue
      const k = `${def.biasId}|${fam}`
      if (!wanted.has(k)) wanted.set(k, i)
    }
    // Representative backtests restricted to the last 6 months of the
    // selection period (user instruction). Bars from 14 days before the
    // window are included only as history warm-up (bias/pools/ADR); trades
    // are counted only when their entry falls inside the 6-month window.
    const repFromDate = new Date(split.selection.to)
    repFromDate.setUTCMonth(repFromDate.getUTCMonth() - 6)
    const repFromSec = repFromDate.getTime() / 1000
    const repBars = bars.filter((b) => b.time >= repFromSec - 14 * 86400 && b.time < selTo)
    const preparedRep = E.prepareModule2Bars(repBars)
    console.log(`REP_WINDOW from=${repFromDate.toISOString()} to=${split.selection.to} warmupBars=${repBars.length}`)
    reps = []
    for (const [k, idx] of [...wanted.entries()].sort()) {
      const def = C.decodeModule2Combination(idx)
      const baseOpts = C.resolvedOptionsForConfig(def.config, COST_PER_OZ)
      const oldBtRep = E.backtestModule2(preparedRep, baseOpts)
      const newBtRep = E.backtestModule2(preparedRep, { ...baseOpts, fvgSweepMode: "london-range" })
      const o = repStatsOf(oldBtRep.trades.filter((t) => t.entryTime >= repFromSec))
      const n = repStatsOf(newBtRep.trades.filter((t) => t.entryTime >= repFromSec))
      reps.push({
        key: k,
        index: idx,
        configLabel: def.configLabel,
        old: o,
        new: n,
        flagLowTrades: o.trades < 30 || n.trades < 30,
      })
      console.log(`REP ${k} idx=${idx} oldTrades=${o.trades} newTrades=${n.trades}`)
    }
    await checkpoint("representatives-done")
  }

  // ---- diagnostic pass (London mode, FVG configs, own-family gates) ----
  for (let i = diagNext; i < total; i++) {
    const def = C.decodeModule2Combination(i)
    const fam = famKeyOf(def)
    diagNext = i + 1
    if (!fam) continue
    try {
      const opts = { ...C.resolvedOptionsForConfig(def.config, COST_PER_OZ), fvgSweepMode: "london-range" as const }
      const hist = E.diagnoseModule2History(prepared, opts)
      const pf = hist.totals.perFamily[fam]
      diagAgg[fam].signalDays += pf.signalDays
      const prevSig = diagAgg[fam].reasons.get("__signal__") ?? 0
      if (pf.signalDays > 0) diagAgg[fam].reasons.set("__signal__", prevSig + pf.signalDays)
      for (const r of pf.reasons) diagAgg[fam].reasons.set(r.code, (diagAgg[fam].reasons.get(r.code) ?? 0) + r.count)
    } catch (e) {
      failures.push({ pass: "diagnose", index: i, message: (e instanceof Error ? e.message : String(e)).slice(0, 200) })
    }
    if ((i + 1) % CKPT_EVERY === 0) await checkpoint("diagnostic-partial")
  }
  await checkpoint("diagnostic-done")

  // ---- backtest pass (London mode, FVG configs, trade-count distribution) ----
  for (let i = btNext; i < total; i++) {
    const def = C.decodeModule2Combination(i)
    const fam = famKeyOf(def)
    btNext = i + 1
    if (!fam) continue
    try {
      const opts = { ...C.resolvedOptionsForConfig(def.config, COST_PER_OZ), fvgSweepMode: "london-range" as const }
      const bt = E.backtestModule2(prepared, opts)
      const a = btAgg[fam]
      a.configs++
      a.tradesPerConfig.push(bt.trades.length)
      if (bt.trades.length === 0) a.zeroTrade++
      a.distinct.add(tradeListHash(bt.trades))
    } catch (e) {
      failures.push({ pass: "backtest", index: i, message: (e instanceof Error ? e.message : String(e)).slice(0, 200) })
    }
    if ((i + 1) % CKPT_EVERY === 0) await checkpoint("backtest-partial")
  }

  const btOut: Record<string, unknown> = {}
  for (const f of ["fvg-mss", "fvg-limitce"] as Fam[]) {
    const a = btAgg[f]
    const sorted = [...a.tradesPerConfig].sort((x, y) => x - y)
    btOut[f] = {
      configs: a.configs,
      zeroTradeConfigs: a.zeroTrade,
      configsWithTrades: a.configs - a.zeroTrade,
      medianTradesPerConfig: median(sorted),
      meanTradesPerConfig: a.tradesPerConfig.reduce((s, v) => s + v, 0) / Math.max(1, a.configs),
      maxTradesPerConfig: sorted.length ? sorted[sorted.length - 1] : 0,
      distinctTradeLists: a.distinct.size,
    }
  }
  const sortReasons = (m: Map<string, number>) =>
    [...m.entries()].map(([code, count]) => ({ code, count })).sort((x, y) => y.count - x.count)

  await metaSet(ref, key, META_KEY, {
    stage: "complete",
    pinnedAt: split.pinnedAt,
    selection: split.selection,
    bars: bars.length,
    duplicates,
    oldRule: {
      ownFamilyFirstGate: (oldDiag.ownFamilyFirstGate as Record<string, unknown>)?.["fvg-mss"] ?? null,
      ownFamilyFirstGateLimitCe: (oldDiag.ownFamilyFirstGate as Record<string, unknown>)?.["fvg-limitce"] ?? null,
      backtest: { "fvg-mss": (oldBt as Record<string, unknown>)["fvg-mss"], "fvg-limitce": (oldBt as Record<string, unknown>)["fvg-limitce"] },
      gaps: oldGaps,
      source: "m2_selection_stats (saved run 52209361155; old grid not rerun)",
    },
    londonRule: {
      ownFamilyFirstGate: {
        "fvg-mss": sortReasons(diagAgg["fvg-mss"].reasons),
        "fvg-limitce": sortReasons(diagAgg["fvg-limitce"].reasons),
      },
      signalDays: { "fvg-mss": diagAgg["fvg-mss"].signalDays, "fvg-limitce": diagAgg["fvg-limitce"].signalDays },
      backtest: btOut,
    },
    representatives: reps,
    failures: failures.slice(0, 50),
    failureCount: failures.length,
    elapsedSecTotal: Math.round((Date.now() - t0) / 1000),
    repWindow: "Representative backtests: last 6 months of selection only (entries counted inside window; 14d warm-up bars before window for history). Gate counts and trade distributions: full 15-month selection, comparable to saved old-rule results.",
    note: "Selection period only. No ranking, no tuning. Testing period untouched.",
  })
  console.log(`DONE stage=complete elapsedSec=${Math.round((Date.now() - t0) / 1000)}`)
}

main().catch((e) => {
  console.error(`COMPARE_FAILED ${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
})
