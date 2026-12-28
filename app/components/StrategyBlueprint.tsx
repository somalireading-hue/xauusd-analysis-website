"use client"

import Link from "next/link"
import { useMemo, useState } from "react"
import StrategyBlueprintChart from "@/app/components/StrategyBlueprintChart"
import type { LiveH1Candle } from "@/app/strategy-blueprint/page"

type LayerId = "htf" | "po3" | "m2" | "venue" | "cost"

interface ConfluenceLayer {
  id: LayerId
  title: string
  source: string
  href: string
  weight: number
  rule: string
  whyItMatters: string
}

const CONFLUENCE_LAYERS: ConfluenceLayer[] = [
  {
    id: "htf",
    title: "1. H4 → H1 → M15 Causal Bias",
    source: "/intelligence",
    href: "/intelligence",
    weight: 25,
    rule: "All structure breaks (BOS/CHoCH) must be close-confirmed on completed bars (known_index = break_bar). Never use legacy smartmoneyconcepts==0.0.27 swing/BOS timestamps.",
    whyItMatters: "Eliminates the look-ahead bias discovered in docs/QUANT_AUDIT.md where all 38 sampled BOS/CHoCH events were stamped before BrokenIndex.",
  },
  {
    id: "po3",
    title: "2. Power of 3 (PO3) Phase Alignment",
    source: "Power of 3 tab (1H)",
    href: "/?tab=po3",
    weight: 20,
    rule: "Only take longs after a confirmed downward Manipulation sweep below Accumulation open (and vice versa for shorts). Avoid chasing late Distribution.",
    whyItMatters: "Captures liquidity sweeps before displacement instead of entering at mean-reversion extremes.",
  },
  {
    id: "m2",
    title: "3. Module 2 (NY Midnight 5m) Trigger",
    source: "Module 2 tab (5m)",
    href: "/?tab=m2",
    weight: 20,
    rule: "Use closed 5m cTrader spot candles in New York time. Enter strictly on the next bar open after confirmation—never on the signal bar close.",
    whyItMatters: "Matches the causal next-open execution contract used by service/lib/backtest.py.",
  },
  {
    id: "venue",
    title: "4. 4-Venue Activity Confirmation",
    source: "/gold-intensity",
    href: "/gold-intensity",
    weight: 20,
    rule: "Check source-separated intensity: COMEX futures contracts (100 oz), cTrader spot ticks, GLD share flow, and LBMA AM/PM windows. Never mix volume units across venues.",
    whyItMatters: "Separates genuine institutional participation from thin-liquidity fakeouts during rollover or off-session hours.",
  },
  {
    id: "cost",
    title: "5. Session, Spread & Swap Gate",
    source: "Audit Cost Model",
    href: "/?tab=lab",
    weight: 15,
    rule: "Prefer London (07:00–09:00 UTC) and NY/Overlap (13:00–16:00 UTC) windows. Reject setups where spread + slippage exceed 15% of the initial 1.5×ATR stop distance.",
    whyItMatters: "Base audit cost is $0.40/oz spread + $0.10/oz round-trip slippage + 4%/2% annualized swap (triple Wednesday).",
  },
]

const AUDIT_RESULTS = [
  {
    series: "1H Baseline (Outer OOS)",
    trades: 13,
    winRate: "38.5%",
    pf: "1.180",
    expR: "+0.113 R",
    maxDD: "5.221 R",
    netR: "+1.472 R",
    netUsd: "+$22.32/oz",
    ci: "—",
    status: "Below sample gate",
  },
  {
    series: "1H Gated Fold-Selected (Outer OOS)",
    trades: 24,
    winRate: "45.8%",
    pf: "1.333",
    expR: "+0.184 R",
    maxDD: "5.451 R",
    netR: "+4.416 R",
    netUsd: "+$35.74/oz",
    ci: "[-0.317, +0.595]",
    status: "CI crosses zero",
  },
  {
    series: "1H Ungated Research (Outer OOS)",
    trades: 18,
    winRate: "27.8%",
    pf: "0.900",
    expR: "-0.074 R",
    maxDD: "6.604 R",
    netR: "-1.332 R",
    netUsd: "-$10.29/oz",
    ci: "[-0.710, +0.628]",
    status: "Negative expectancy",
  },
  {
    series: "1H Frozen Gated (External, Touched)",
    trades: 9,
    winRate: "44.4%",
    pf: "1.479",
    expR: "+0.268 R",
    maxDD: "3.026 R",
    netR: "+2.412 R",
    netUsd: "+$87.96/oz",
    ci: "[-1.009, +0.906]",
    status: "Only 9 trades",
  },
  {
    series: "4H Gated Fold-Selected (Outer OOS)",
    trades: 0,
    winRate: "—",
    pf: "—",
    expR: "—",
    maxDD: "—",
    netR: "0.000 R",
    netUsd: "$0.00/oz",
    ci: "—",
    status: "No qualifying trades",
  },
]

const SWARM_2Y_RESULTS = [
  {
    strat: "Brk10_Slope_Spread_2R ★ (NEW WINNER)",
    trades: 819,
    wr: "50.2%",
    netR: "+100.88 R",
    expR: "+0.123 R",
    usdOz: "+$2,676.82",
    pf: "1.30",
    h25_1: "+0.39",
    h25_2: "+26.39",
    h26_1: "+61.23",
    h26_2: "+12.82",
  },
  {
    strat: "Brk10_SlopeFilter_2R",
    trades: 867,
    wr: "49.3%",
    netR: "+98.49 R",
    expR: "+0.114 R",
    usdOz: "+$2,847.74",
    pf: "1.28",
    h25_1: "-3.82",
    h25_2: "+22.05",
    h26_1: "+65.89",
    h26_2: "+14.35",
  },
  {
    strat: "Brk10_Both_AllHrs_2R (Base)",
    trades: 1113,
    wr: "47.8%",
    netR: "+68.34 R",
    expR: "+0.061 R",
    usdOz: "+$1,933.60",
    pf: "1.14",
    h25_1: "-10.89",
    h25_2: "+8.83",
    h26_1: "+67.44",
    h26_2: "+2.91",
  },
  {
    strat: "Brk10_TrendSpread_0.5ATR",
    trades: 1038,
    wr: "48.1%",
    netR: "+64.74 R",
    expR: "+0.062 R",
    usdOz: "+$1,832.46",
    pf: "1.15",
    h25_1: "-6.97",
    h25_2: "+7.95",
    h26_1: "+64.13",
    h26_2: "-0.44",
  },
  {
    strat: "Brk10_Displacement_1.0ATR",
    trades: 789,
    wr: "46.8%",
    netR: "+49.12 R",
    expR: "+0.062 R",
    usdOz: "+$1,729.19",
    pf: "1.14",
    h25_1: "-11.99",
    h25_2: "+12.36",
    h26_1: "+53.52",
    h26_2: "-4.85",
  },
]

const ROADMAP_ITEMS = [
  {
    priority: "P0 · Causality",
    title: "Wire causal_smc.py into the live /api/analyze endpoint",
    detail:
      "Production currently calls legacy smartmoneyconcepts==0.0.27 in service/lib/analysis.py. Replace or dual-run with service/lib/causal_smc.py so live signals carry explicit known_index and confirmation timestamps.",
    target: "service/lib/analysis.py · service/lib/signals.py",
  },
  {
    priority: "P0 · Data Integrity",
    title: "Fix GC=F fallback storage identity & align paired feeds",
    detail:
      "Ensure spot fallbacks are never persisted under the GC=F key. Use service/lib/feed_alignment.py to log trailing basis (F−S) and enforce explicit UTC timestamps before any cross-venue comparison.",
    target: "lib/scan.ts · service/lib/feeds.py",
  },
  {
    priority: "P1 · Sample Size",
    title: "Expand 15m/1H clean history & lock a fresh holdout",
    detail:
      "The 2022–2023 dev set and 2026 GetData sample have both been touched. Freeze a brand-new, unexamined cTrader XAU/USD period (minimum 100+ trades target) before making any promotion claim.",
    target: "docs/QUANT_AUDIT.md · scripts/venue_backfill.py",
  },
  {
    priority: "P1 · Strategy Edge",
    title: "Backtest the 4-layer Confluence V1 hypothesis",
    detail:
      "Start from the frozen gated 1H candidate (swing=3, lookback=40, wave=exhaustion, MTF=structure, ATR 1.5×, 50% partial at 1.5R → 3.0R with BE=True) and test adding PO3 + Module 2 + Venue Intensity strictly inside walk-forward training windows.",
    target: "service/lib/walk_forward.py · lib/intelligence/",
  },
  {
    priority: "P2 · Risk & Ops",
    title: "Add dynamic news/spread gate & portfolio DD circuit breaker",
    detail:
      "Integrate a verified economic calendar (CPI, NFP, FOMC) to avoid news-slippage distortion, and cap daily loss at 2R / weekly drawdown at 5R in Strategy Lab paper simulation.",
    target: "lib/risk.ts · lib/paper.ts",
  },
]

function fmtMoney(n: number) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 2,
  }).format(n)
}

export default function StrategyBlueprint({
  liveCandles = [],
}: {
  liveCandles?: LiveH1Candle[]
}) {
  const [checked, setChecked] = useState<Record<LayerId, boolean>>({
    htf: true,
    po3: true,
    m2: false,
    venue: false,
    cost: true,
  })

  const [accountSize, setAccountSize] = useState(10000)
  const [riskPct, setRiskPct] = useState(1.0)
  const [entryPrice, setEntryPrice] = useState(2650)
  const [stopPrice, setStopPrice] = useState(2635)
  const [direction, setDirection] = useState<"long" | "short">("long")
  const [spreadPerOz, setSpreadPerOz] = useState(0.4)
  const [slippagePerOz, setSlippagePerOz] = useState(0.1)
  const [simWinRate, setSimWinRate] = useState(46)
  const [simAvgWinR, setSimAvgWinR] = useState(1.9)
  const [simAvgLossR, setSimAvgLossR] = useState(1.0)
  const [copiedTicket, setCopiedTicket] = useState(false)

  const confluenceScore = useMemo(() => {
    return CONFLUENCE_LAYERS.reduce((sum, l) => sum + (checked[l.id] ? l.weight : 0), 0)
  }, [checked])

  const sizeMultiplier = confluenceScore >= 80 ? 1.0 : confluenceScore >= 60 ? 0.5 : 0

  const edgeSim = useMemo(() => {
    const p = Math.min(Math.max(simWinRate / 100, 0), 1)
    const q = 1 - p
    const expectancyR = p * simAvgWinR - q * simAvgLossR
    const grossWin = p * simAvgWinR
    const grossLoss = q * simAvgLossR
    const pf = grossLoss > 0 ? grossWin / grossLoss : grossWin > 0 ? Infinity : 0
    // Full Kelly = (p*b - q) / b where b = avgWin/avgLoss; use Half-Kelly for institutional safety
    const b = simAvgLossR > 0 ? simAvgWinR / simAvgLossR : 0
    const fullKelly = b > 0 ? Math.max(0, (p * b - q) / b) : 0
    const halfKellyPct = (fullKelly * 0.5) * 100
    const proj100R = expectancyR * 100
    // 95% confidence estimate of longest losing streak over 100 trades
    const maxStreak95 = q > 0 && q < 1 ? Math.ceil(Math.log(100 * 0.05) / Math.log(q)) : 0
    return { expectancyR, pf, halfKellyPct, proj100R, maxStreak95: Math.max(1, maxStreak95) }
  }, [simWinRate, simAvgWinR, simAvgLossR])

  const calc = useMemo(() => {
    const stopDist = Math.abs(entryPrice - stopPrice)
    const sign = direction === "long" ? 1 : -1
    const baseRiskDollars = (accountSize * riskPct) / 100
    const riskDollars = baseRiskDollars * sizeMultiplier
    const costPerOz = spreadPerOz + slippagePerOz
    const effStopDist = stopDist > 0 ? stopDist : 0
    const ounces = effStopDist > 0 ? riskDollars / effStopDist : 0
    const standardLots = ounces / 100 // 1 standard XAUUSD lot = 100 troy oz
    const costPctOfR = effStopDist > 0 ? (costPerOz / effStopDist) * 100 : 0
    const tp1 = entryPrice + sign * effStopDist * 1.5
    const tp2 = entryPrice + sign * effStopDist * 3.0
    // 50% closed at 1.5R, 50% closed at 3.0R => +2.25R gross
    const grossFullR = 2.25
    const costR = effStopDist > 0 ? costPerOz / effStopDist : 0
    const netFullR = grossFullR - costR
    const netPartialOnlyR = 0.5 * 1.5 + 0.5 * 0 - costR // BE on runner
    return {
      stopDist: effStopDist,
      baseRiskDollars,
      riskDollars,
      costPerOz,
      costPctOfR,
      ounces,
      standardLots,
      tp1,
      tp2,
      netFullR,
      netPartialOnlyR,
    }
  }, [accountSize, riskPct, sizeMultiplier, entryPrice, stopPrice, direction, spreadPerOz, slippagePerOz])

  const copyTradeTicket = () => {
    const ticket = [
      `XAU/USD CONFLUENCE V1 TICKET`,
      `Action: ${sizeMultiplier === 0 ? "PASS (score < 60)" : direction.toUpperCase()}`,
      `Confluence Score: ${confluenceScore}/100 (${sizeMultiplier}x size)`,
      `Entry (next open): ${entryPrice.toFixed(2)}`,
      `Stop Loss: ${stopPrice.toFixed(2)} ($${calc.stopDist.toFixed(2)}/oz)`,
      `TP1 (50% @ 1.5R): ${calc.tp1.toFixed(2)}`,
      `TP2 (50% @ 3.0R): ${calc.tp2.toFixed(2)}`,
      `Size: ${calc.ounces.toFixed(2)} oz (${calc.standardLots.toFixed(3)} lots)`,
      `Risk (1R): ${fmtMoney(calc.riskDollars)} | Cost Drag: ${calc.costPctOfR.toFixed(1)}% of 1R`,
    ].join("\n")
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      navigator.clipboard.writeText(ticket).catch(() => {})
    }
    setCopiedTicket(true)
    setTimeout(() => setCopiedTicket(false), 1800)
  }

  const toggleLayer = (id: LayerId) => {
    setChecked((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  return (
    <main className="min-h-screen bg-[#0b0e14] text-[#e2e8f0] font-sans">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Top nav */}
        <div className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-[#1e293b] pb-5">
          <div>
            <div className="mb-2 flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-[#f5c542]">
              <span className="inline-block h-2 w-2 rounded-full bg-[#f5c542]" />
              XAU/USD Research Specification · Separate Proposal Page
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-white sm:text-3xl">
              Strategy Blueprint &amp; Upgrade Ideas
            </h1>
            <p className="mt-1 max-w-3xl text-sm text-[#8fa0b8]">
              Synthesizing everything gathered on this site—causal SMC audit results, Power of 3,
              Module 2, 4-venue intensity, and strict market identity—into one testable XAU/USD
              playbook and engineering roadmap.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 font-mono text-xs">
            <Link
              href="/"
              className="rounded-lg border border-[#263449] bg-[#0f1420] px-3 py-2 text-[#e2e8f0] hover:border-[#00f0ff] hover:text-[#00f0ff]"
            >
              ← Desk Home
            </Link>
            <Link
              href="/intelligence"
              className="rounded-lg border border-[#263449] bg-[#0f1420] px-3 py-2 text-[#e2e8f0] hover:border-[#00f0ff] hover:text-[#00f0ff]"
            >
              Intelligence
            </Link>
            <Link
              href="/gold-intensity"
              className="rounded-lg border border-[#263449] bg-[#0f1420] px-3 py-2 text-[#e2e8f0] hover:border-[#00f0ff] hover:text-[#00f0ff]"
            >
              Gold Intensity
            </Link>
            <Link
              href="/ctrader"
              className="rounded-lg border border-[#263449] bg-[#0f1420] px-3 py-2 text-[#e2e8f0] hover:border-[#00f0ff] hover:text-[#00f0ff]"
            >
              cTrader M1
            </Link>
          </div>
        </div>

        {/* Honest status banner */}
        <section className="mb-8 rounded-xl border border-[#f59e0b]/40 bg-[#f59e0b]/10 p-4 text-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="font-mono text-xs font-bold uppercase tracking-wider text-[#f59e0b]">
                Research Decision (from docs/QUANT_AUDIT.md): NO PROMOTION YET
              </p>
              <p className="mt-1 text-[#e2e8f0]">
                No strategy on this website is guaranteed profitable or cleared for live capital.
                The frozen 1H causal candidate showed positive outer-OOS expectancy (+0.184 R over
                24 trades), but its 95% bootstrap CI crosses zero ([-0.317, +0.595]). Treat this
                blueprint as a disciplined, testable specification for paper validation first.
              </p>
            </div>
            <span className="rounded-full border border-[#f59e0b]/50 bg-[#0b0e14] px-3 py-1 font-mono text-xs text-[#f59e0b]">
              Paper / Research Only
            </span>
          </div>
        </section>

        {/* Frozen Hypothesis Cards */}
        <section className="mb-8">
          <h2 className="mb-3 font-mono text-xs uppercase tracking-widest text-[#00f0ff]">
            Base Candidate From Site Research (1H Frozen Gated Choice)
          </h2>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "Structure Engine", value: "swing=3 · lookback=40", sub: "MTF = structure · wave = exhaustion" },
              { label: "Stop Loss", value: "1.5 × ATR", sub: "Fixed at signal close · non-overlapping" },
              { label: "Exit Plan", value: "50% @ 1.5R → 3.0R", sub: "Move runner to Breakeven after TP1" },
              { label: "Execution Contract", value: "Next Bar Open", sub: "Explicit UTC · costs deducted" },
            ].map((item) => (
              <div
                key={item.label}
                className="rounded-xl border border-[#1e293b] bg-[#0f1420] p-4"
              >
                <div className="font-mono text-[11px] uppercase tracking-wider text-[#8fa0b8]">
                  {item.label}
                </div>
                <div className="mt-1 font-mono text-lg font-bold text-white">{item.value}</div>
                <div className="mt-1 text-xs text-[#5b6b82]">{item.sub}</div>
              </div>
            ))}
          </div>
        </section>

        {/* Mobile-friendly Live Entry vs Skip Chart */}
        <StrategyBlueprintChart liveCandles={liveCandles} />

        {/* Interactive Confluence Checklist + Risk Calculator */}
        <section className="mb-10 grid gap-6 lg:grid-cols-12">
          {/* Checklist */}
          <div className="rounded-xl border border-[#1e293b] bg-[#0f1420] p-5 lg:col-span-7">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-white">
                  Confluence V1 Entry Checklist
                </h2>
                <p className="text-xs text-[#8fa0b8]">
                  Toggle each layer to score a live XAU/USD setup using your site&apos;s modules.
                </p>
              </div>
              <div className="text-right font-mono">
                <div className="text-2xl font-bold text-[#00f0ff]">{confluenceScore}/100</div>
                <div className="text-[11px] uppercase tracking-wider text-[#8fa0b8]">
                  {confluenceScore >= 80
                    ? "High-conviction setup"
                    : confluenceScore >= 60
                      ? "Partial — reduce size"
                      : "Pass / Wait"}
                </div>
              </div>
            </div>

            <div className="space-y-3">
              {CONFLUENCE_LAYERS.map((layer) => {
                const isOn = checked[layer.id]
                return (
                  <label
                    key={layer.id}
                    className={`flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition ${
                      isOn
                        ? "border-[#2dd4bf]/50 bg-[#2dd4bf]/5"
                        : "border-[#1e293b] bg-[#121826] hover:border-[#263449]"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={isOn}
                      onChange={() => toggleLayer(layer.id)}
                      className="mt-1 h-4 w-4 accent-[#2dd4bf]"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-white">{layer.title}</span>
                        <span className="font-mono text-xs text-[#2dd4bf]">+{layer.weight} pts</span>
                      </div>
                      <p className="mt-1 text-xs text-[#cbd5e1]">{layer.rule}</p>
                      <p className="mt-1 text-[11px] text-[#8fa0b8]">
                        Why: {layer.whyItMatters}{" "}
                        <Link href={layer.href} className="text-[#00f0ff] hover:underline">
                          ({layer.source})
                        </Link>
                      </p>
                    </div>
                  </label>
                )
              })}
            </div>
          </div>

          {/* Position Sizer & Cost-Adjusted R Calculator */}
          <div className="rounded-xl border border-[#1e293b] bg-[#0f1420] p-5 lg:col-span-5">
            <h2 className="text-lg font-semibold text-white">Risk &amp; Cost Calculator</h2>
            <p className="mb-4 text-xs text-[#8fa0b8]">
              Models the 50% @ 1.5R → 3.0R (BE runner) plan with real spread/slippage drag.
            </p>

            <div className="grid grid-cols-2 gap-3 font-mono text-xs">
              <label className="col-span-2 flex gap-2">
                <button
                  type="button"
                  onClick={() => setDirection("long")}
                  className={`flex-1 rounded-lg border py-2 font-semibold ${
                    direction === "long"
                      ? "border-[#2dd4bf] bg-[#2dd4bf]/15 text-[#2dd4bf]"
                      : "border-[#263449] bg-[#121826] text-[#8fa0b8]"
                  }`}
                >
                  LONG
                </button>
                <button
                  type="button"
                  onClick={() => setDirection("short")}
                  className={`flex-1 rounded-lg border py-2 font-semibold ${
                    direction === "short"
                      ? "border-[#ff2a6d] bg-[#ff2a6d]/15 text-[#ff2a6d]"
                      : "border-[#263449] bg-[#121826] text-[#8fa0b8]"
                  }`}
                >
                  SHORT
                </button>
              </label>

              <label className="block">
                <span className="text-[#8fa0b8]">Account ($)</span>
                <input
                  type="number"
                  min={100}
                  step={500}
                  value={accountSize}
                  onChange={(e) => setAccountSize(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-[#263449] bg-[#0b0e14] px-2.5 py-1.5 text-white"
                />
              </label>

              <label className="block">
                <span className="text-[#8fa0b8]">Risk (%)</span>
                <input
                  type="number"
                  min={0.1}
                  max={5}
                  step={0.1}
                  value={riskPct}
                  onChange={(e) => setRiskPct(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-[#263449] bg-[#0b0e14] px-2.5 py-1.5 text-white"
                />
              </label>

              <label className="block">
                <span className="text-[#8fa0b8]">Entry (next open)</span>
                <input
                  type="number"
                  step={0.5}
                  value={entryPrice}
                  onChange={(e) => setEntryPrice(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-[#263449] bg-[#0b0e14] px-2.5 py-1.5 text-white"
                />
              </label>

              <label className="block">
                <span className="text-[#8fa0b8]">Stop Loss (1.5×ATR)</span>
                <input
                  type="number"
                  step={0.5}
                  value={stopPrice}
                  onChange={(e) => setStopPrice(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-[#263449] bg-[#0b0e14] px-2.5 py-1.5 text-white"
                />
              </label>

              <label className="block">
                <span className="text-[#8fa0b8]">Spread ($/oz)</span>
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  value={spreadPerOz}
                  onChange={(e) => setSpreadPerOz(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-[#263449] bg-[#0b0e14] px-2.5 py-1.5 text-white"
                />
              </label>

              <label className="block">
                <span className="text-[#8fa0b8]">Slippage ($/oz RT)</span>
                <input
                  type="number"
                  min={0}
                  step={0.05}
                  value={slippagePerOz}
                  onChange={(e) => setSlippagePerOz(Number(e.target.value) || 0)}
                  className="mt-1 w-full rounded-lg border border-[#263449] bg-[#0b0e14] px-2.5 py-1.5 text-white"
                />
              </label>
            </div>

            <div className="mt-4 space-y-2 rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3 font-mono text-xs">
              <div className="flex justify-between">
                <span className="text-[#8fa0b8]">Confluence Multiplier</span>
                <span className={sizeMultiplier === 1 ? "text-[#2dd4bf]" : sizeMultiplier === 0.5 ? "text-[#f5c542]" : "text-[#ff2a6d]"}>
                  {sizeMultiplier}× ({sizeMultiplier === 1 ? "FULL SIZE" : sizeMultiplier === 0.5 ? "HALF SIZE" : "PASS"})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8fa0b8]">Adjusted Risk (1R)</span>
                <span className="text-white">{fmtMoney(calc.riskDollars)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8fa0b8]">Stop Distance</span>
                <span className="text-white">${calc.stopDist.toFixed(2)}/oz</span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8fa0b8]">Position Size</span>
                <span className="text-[#00f0ff]">
                  {calc.ounces.toFixed(2)} oz ({calc.standardLots.toFixed(3)} lots)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#8fa0b8]">Cost Drag (% of 1R)</span>
                <span className={calc.costPctOfR > 15 ? "text-[#ff2a6d]" : "text-[#2dd4bf]"}>
                  {calc.costPctOfR.toFixed(1)}% ({fmtMoney(calc.costPerOz * calc.ounces)})
                </span>
              </div>
              <div className="border-t border-[#1e293b] pt-2">
                <div className="flex justify-between">
                  <span className="text-[#8fa0b8]">TP1 (50% @ 1.5R)</span>
                  <span className="text-[#2dd4bf]">{calc.tp1.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8fa0b8]">TP2 (50% @ 3.0R)</span>
                  <span className="text-[#2dd4bf]">{calc.tp2.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8fa0b8]">Net if TP1 + BE</span>
                  <span className="text-white">{calc.netPartialOnlyR.toFixed(2)} R</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#8fa0b8]">Net if Full TP1 + TP2</span>
                  <span className="text-[#f5c542]">{calc.netFullR.toFixed(2)} R</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={copyTradeTicket}
              className="mt-3 w-full rounded-lg border border-[#00f0ff]/50 bg-[#00f0ff]/10 py-2 font-mono text-xs font-bold uppercase tracking-wider text-[#00f0ff] transition hover:bg-[#00f0ff]/20"
            >
              {copiedTicket ? "✓ Ticket Copied to Clipboard" : "Copy Execution Ticket"}
            </button>
          </div>
        </section>

        {/* Expectancy & Half-Kelly Edge Simulator + Hard Kill-Switches */}
        <section className="mb-10 grid gap-6 lg:grid-cols-12">
          <div className="rounded-xl border border-[#1e293b] bg-[#0f1420] p-5 lg:col-span-7">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold text-white">Expectancy &amp; Half-Kelly Edge Simulator</h2>
                <p className="text-xs text-[#8fa0b8]">
                  Stress-test the math before risking a dollar. Default matches the 1H outer-OOS win rate (46%).
                </p>
              </div>
              <span
                className={`rounded-full border px-3 py-1 font-mono text-[11px] font-bold ${
                  edgeSim.expectancyR > 0
                    ? "border-[#2dd4bf]/50 bg-[#2dd4bf]/10 text-[#2dd4bf]"
                    : "border-[#ff2a6d]/50 bg-[#ff2a6d]/10 text-[#ff2a6d]"
                }`}
              >
                {edgeSim.expectancyR > 0 ? "POSITIVE EDGE" : "NO EDGE"}
              </span>
            </div>

            <div className="grid gap-4 sm:grid-cols-3 font-mono text-xs">
              <label className="block">
                <span className="text-[#8fa0b8]">Win Rate: <strong className="text-white">{simWinRate}%</strong></span>
                <input
                  type="range"
                  min={20}
                  max={80}
                  value={simWinRate}
                  onChange={(e) => setSimWinRate(Number(e.target.value))}
                  className="mt-2 w-full accent-[#00f0ff]"
                />
              </label>
              <label className="block">
                <span className="text-[#8fa0b8]">Avg Win: <strong className="text-[#2dd4bf]">{simAvgWinR.toFixed(1)} R</strong></span>
                <input
                  type="range"
                  min={0.5}
                  max={4}
                  step={0.1}
                  value={simAvgWinR}
                  onChange={(e) => setSimAvgWinR(Number(e.target.value))}
                  className="mt-2 w-full accent-[#2dd4bf]"
                />
              </label>
              <label className="block">
                <span className="text-[#8fa0b8]">Avg Loss: <strong className="text-[#ff2a6d]">{simAvgLossR.toFixed(1)} R</strong></span>
                <input
                  type="range"
                  min={0.5}
                  max={2}
                  step={0.1}
                  value={simAvgLossR}
                  onChange={(e) => setSimAvgLossR(Number(e.target.value))}
                  className="mt-2 w-full accent-[#ff2a6d]"
                />
              </label>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4 font-mono">
              <div className="rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <div className="text-[10px] uppercase text-[#8fa0b8]">Expectancy</div>
                <div className={`mt-1 text-base font-bold ${edgeSim.expectancyR > 0 ? "text-[#2dd4bf]" : "text-[#ff2a6d]"}`}>
                  {edgeSim.expectancyR >= 0 ? "+" : ""}{edgeSim.expectancyR.toFixed(2)} R
                </div>
              </div>
              <div className="rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <div className="text-[10px] uppercase text-[#8fa0b8]">Profit Factor</div>
                <div className="mt-1 text-base font-bold text-white">
                  {Number.isFinite(edgeSim.pf) ? edgeSim.pf.toFixed(2) : "∞"}
                </div>
              </div>
              <div className="rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <div className="text-[10px] uppercase text-[#8fa0b8]">Half-Kelly Risk</div>
                <div className="mt-1 text-base font-bold text-[#f5c542]">
                  {edgeSim.halfKellyPct.toFixed(1)}%
                </div>
              </div>
              <div className="rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <div className="text-[10px] uppercase text-[#8fa0b8]">100-Trade Proj.</div>
                <div className={`mt-1 text-base font-bold ${edgeSim.proj100R >= 0 ? "text-[#00f0ff]" : "text-[#ff2a6d]"}`}>
                  {edgeSim.proj100R >= 0 ? "+" : ""}{edgeSim.proj100R.toFixed(1)} R
                </div>
              </div>
            </div>
            <p className="mt-2 font-mono text-[11px] text-[#5b6b82]">
              Est. 95% worst losing streak in 100 trades: {edgeSim.maxStreak95} consecutive losses. Never exceed Half-Kelly.
            </p>
          </div>

          <div className="rounded-xl border border-[#ff2a6d]/30 bg-[#0f1420] p-5 lg:col-span-5">
            <h2 className="text-lg font-semibold text-white">Hard Desk Kill-Switches</h2>
            <p className="mb-3 text-xs text-[#8fa0b8]">Non-negotiable institutional survival rules.</p>
            <ul className="space-y-2.5 text-xs">
              <li className="flex items-start justify-between gap-2 rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <span className="font-semibold text-white">Daily Loss Cap</span>
                <span className="font-mono font-bold text-[#ff2a6d]">-2.0 R → STOP</span>
              </li>
              <li className="flex items-start justify-between gap-2 rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <span className="font-semibold text-white">Weekly Drawdown Cap</span>
                <span className="font-mono font-bold text-[#ff2a6d]">-5.0 R → PAUSE</span>
              </li>
              <li className="flex items-start justify-between gap-2 rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <span className="font-semibold text-white">Cost-Drag Gate</span>
                <span className="font-mono font-bold text-[#f5c542]">&gt; 15% of 1R → PASS</span>
              </li>
              <li className="flex items-start justify-between gap-2 rounded-lg border border-[#1e293b] bg-[#0b0e14] p-3">
                <span className="font-semibold text-white">Tier-1 News Blackout</span>
                <span className="font-mono font-bold text-[#00f0ff]">±15 min CPI/NFP/FOMC</span>
              </li>
            </ul>
          </div>
        </section>

        {/* 2-Year Supabase Mega Swarm Results */}
        <section className="mb-10">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-mono text-xs uppercase tracking-widest text-[#2dd4bf]">
              Live Supabase 2-Year Mega Swarm (140,231 M5 → H1 · 2024-12-29 → 2026-12-28)
            </h2>
            <span className="font-mono text-[11px] text-[#8fa0b8]">
              Next-bar open · stop-first · $0.50/oz cost · overlapping signals allowed
            </span>
          </div>
          <div className="overflow-x-auto rounded-xl border border-[#2dd4bf]/30 bg-[#0f1420]">
            <table className="w-full min-w-[780px] text-left text-xs">
              <thead className="border-b border-[#1e293b] bg-[#121826] font-mono text-[11px] uppercase tracking-wider text-[#8fa0b8]">
                <tr>
                  <th className="px-4 py-3">Variant</th>
                  <th className="px-3 py-3 text-right">Trades</th>
                  <th className="px-3 py-3 text-right">WR</th>
                  <th className="px-3 py-3 text-right">Net R</th>
                  <th className="px-3 py-3 text-right">Exp R</th>
                  <th className="px-3 py-3 text-right">USD/oz</th>
                  <th className="px-3 py-3 text-right">PF</th>
                  <th className="px-3 py-3 text-right">25 H1</th>
                  <th className="px-3 py-3 text-right">25 H2</th>
                  <th className="px-3 py-3 text-right">26 H1</th>
                  <th className="px-3 py-3 text-right">26 H2</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1e293b] font-mono">
                {SWARM_2Y_RESULTS.map((row, idx) => (
                  <tr
                    key={row.strat}
                    className={idx === 0 ? "bg-[#2dd4bf]/5 hover:bg-[#2dd4bf]/10" : "hover:bg-[#121826]/70"}
                  >
                    <td className="px-4 py-3 font-sans font-semibold text-white">{row.strat}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.trades}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.wr}</td>
                    <td className="px-3 py-3 text-right font-bold text-[#2dd4bf]">{row.netR}</td>
                    <td className="px-3 py-3 text-right text-white">{row.expR}</td>
                    <td className="px-3 py-3 text-right text-[#f5c542]">{row.usdOz}</td>
                    <td className="px-3 py-3 text-right text-white">{row.pf}</td>
                    <td className={`px-3 py-3 text-right ${row.h25_1.startsWith("+") ? "text-[#2dd4bf]" : "text-[#ff2a6d]"}`}>{row.h25_1}</td>
                    <td className={`px-3 py-3 text-right ${row.h25_2.startsWith("+") ? "text-[#2dd4bf]" : "text-[#ff2a6d]"}`}>{row.h25_2}</td>
                    <td className={`px-3 py-3 text-right ${row.h26_1.startsWith("+") ? "text-[#2dd4bf]" : "text-[#ff2a6d]"}`}>{row.h26_1}</td>
                    <td className={`px-3 py-3 text-right ${row.h26_2.startsWith("+") ? "text-[#2dd4bf]" : "text-[#ff2a6d]"}`}>{row.h26_2}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-[#8fa0b8]">
            Winner: <strong className="text-white">Brk10_Both_AllHrs_2R</strong> — H1 close beyond previous 10-bar high/low aligned with SMA50/SMA200, SL 1.5×ATR14, TP 3.0×ATR14 (2R), time-stop bar 6. Note: swap and single-position overlap lock are not yet applied in the SQL swarm.
          </p>
        </section>

        {/* Audit Benchmark Table */}
        <section className="mb-10">
          <h2 className="mb-3 font-mono text-xs uppercase tracking-widest text-[#00f0ff]">
            Actual Recorded Audit Benchmarks (docs/QUANT_AUDIT.md)
          </h2>
          <div className="overflow-x-auto rounded-xl border border-[#1e293b] bg-[#0f1420]">
            <table className="w-full min-w-[720px] text-left text-xs">
              <thead className="border-b border-[#1e293b] bg-[#121826] font-mono text-[11px] uppercase tracking-wider text-[#8fa0b8]">
                <tr>
                  <th className="px-4 py-3">Series</th>
                  <th className="px-3 py-3 text-right">Trades</th>
                  <th className="px-3 py-3 text-right">Net WR</th>
                  <th className="px-3 py-3 text-right">PF</th>
                  <th className="px-3 py-3 text-right">Exp R</th>
                  <th className="px-3 py-3 text-right">Max DD</th>
                  <th className="px-3 py-3 text-right">Net R</th>
                  <th className="px-3 py-3 text-right">USD/oz</th>
                  <th className="px-3 py-3">95% CI</th>
                  <th className="px-3 py-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1e293b] font-mono">
                {AUDIT_RESULTS.map((row) => (
                  <tr key={row.series} className="hover:bg-[#121826]/70">
                    <td className="px-4 py-3 font-sans font-medium text-white">{row.series}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.trades}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.winRate}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.pf}</td>
                    <td className="px-3 py-3 text-right text-white">{row.expR}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.maxDD}</td>
                    <td className="px-3 py-3 text-right text-white">{row.netR}</td>
                    <td className="px-3 py-3 text-right text-[#cbd5e1]">{row.netUsd}</td>
                    <td className="px-3 py-3 text-[#8fa0b8]">{row.ci}</td>
                    <td className="px-3 py-3 font-sans text-[#f59e0b]">{row.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* Prioritized Changes & Ideas Roadmap */}
        <section className="mb-8">
          <h2 className="mb-3 font-mono text-xs uppercase tracking-widest text-[#00f0ff]">
            Prioritized Engineering Changes &amp; Ideas Roadmap
          </h2>
          <div className="grid gap-3">
            {ROADMAP_ITEMS.map((item) => (
              <div
                key={item.title}
                className="rounded-xl border border-[#1e293b] bg-[#0f1420] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-[#00f0ff]/10 px-2 py-0.5 font-mono text-[11px] font-bold text-[#00f0ff]">
                      {item.priority}
                    </span>
                    <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                  </div>
                  <span className="font-mono text-[11px] text-[#5b6b82]">{item.target}</span>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-[#cbd5e1]">{item.detail}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}
