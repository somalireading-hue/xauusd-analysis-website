"use client"

/**
 * Strategy Synthesis panel — my own changes & ideas for XAU/USD.
 *
 * Renders the strategy-idea registry from `lib/strategySynthesis.ts`, runs every
 * idea through the repo's own `backtestModule2` engine + bootstrap significance
 * gate on the bars passed from the server, and shows the results with explicit
 * no-promotion honesty. No strategy is promoted; the page exists to make the
 * repo's audit conclusion auditable and to surface which hypotheses deserve an
 * untouched out-of-sample run.
 *
 * Reuses the m2-* design system from app/globals.css for visual consistency
 * with the Module 2 panel.
 */

import { useMemo, useState } from "react"
import Link from "next/link"
import {
  AUDIT_FACTS,
  AUDIT_GATES,
  STRATEGY_IDEAS,
  describeIdeaOptions,
  evaluateStrategyIdeas,
  type StrategyEvaluation,
  type StrategyIdea,
  type VerdictTier,
} from "@/lib/strategySynthesis"
import { backtestModule2, formatClockNy, type M2Bar, type M2BacktestSummary } from "@/lib/module2"
import type { M2DataQuality } from "@/lib/module2Server"

export interface StrategySynthesisPanelProps {
  initialBars: M2Bar[]
  initialFetchedAt: string | null
  initialProvider: "ctrader-db" | "twelvedata" | null
  initialDataQuality: M2DataQuality | null
}

const money = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value)
    ? "—"
    : `${value > 0 ? "+" : value < 0 ? "−" : ""}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`

const num = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits)

const verdictClass: Record<VerdictTier, string> = {
  candidate: "m2-status-pill ok",
  "not-significant": "m2-status-pill neutral",
  "insufficient-sample": "m2-status-pill neutral",
  "no-trades": "m2-status-pill neutral",
}

const categoryLabel: Record<StrategyIdea["category"], string> = {
  baseline: "Baseline",
  filter: "Filter",
  entry: "Entry",
  exit: "Exit",
  risk: "Risk",
  cost: "Cost",
}

function BacktestStats({ bt }: { bt: M2BacktestSummary }) {
  return (
    <div className="m2-bt-stats">
      <div>
        <span>Trades</span>
        <strong>{bt.tradesTaken}</strong>
        <small>of {bt.daysTested} days</small>
      </div>
      <div>
        <span>Win rate</span>
        <strong>{num(bt.winRate, 1)}%</strong>
        <small>{bt.wins}W / {bt.losses}L</small>
      </div>
      <div>
        <span>Profit factor</span>
        <strong style={{ color: bt.profitFactor != null && bt.profitFactor > 1 ? "#86efac" : "#fb7185" }}>
          {bt.profitFactor == null ? "—" : num(bt.profitFactor, 3)}
        </strong>
        <small>avg net {num(bt.avgNetR, 3)}R</small>
      </div>
      <div>
        <span>Max drawdown</span>
        <strong style={{ color: "#fcd34d" }}>{num(bt.maxDrawdownR, 2)}R</strong>
        <small>tp1 rate {num(bt.tp1Rate, 0)}%</small>
      </div>
    </div>
  )
}

function IdeaCard({ ev }: { ev: StrategyEvaluation }) {
  const { idea, backtest, bootstrap, verdictLabel, verdictNote } = ev
  return (
    <details className="m2-card" open={idea.id === "m2-baseline"}>
      <summary className="m2-combo-row-head" style={{ listStyle: "none", cursor: "pointer" }}>
        <span className="m2-combo-id">{idea.id}</span>
        <span className="m2-combo-settings">
          {idea.name}
          <span className="m2-combo-status" style={{ marginLeft: 8 }}>
            {categoryLabel[idea.category]} · {describeIdeaOptions(idea)}
          </span>
        </span>
        <span className={verdictClass[ev.verdict]}>{verdictLabel}</span>
      </summary>
      <div className="m2-combo-detail">
        <p className="m2-subtext">
          <strong style={{ color: "#e2e8f0" }}>Thesis.</strong> {idea.thesis}
        </p>
        <p className="m2-subtext">
          <strong style={{ color: "#e2e8f0" }}>Change.</strong> {idea.changes}
        </p>
        <p className="m2-subtext">
          <strong style={{ color: "#e2e8f0" }}>Evidence.</strong> {idea.evidence}
        </p>
        <p className="m2-subtext">
          <strong style={{ color: "#fda4af" }}>Caveat.</strong> {idea.caveats}
        </p>

        <BacktestStats bt={backtest} />

        <div className="m2-trade-metrics" style={{ marginTop: 10 }}>
          <div>
            <span>Expectancy</span>
            <strong>{num(backtest.avgNetR, 3)}R / trade</strong>
          </div>
          <div>
            <span>Bootstrap CI</span>
            <strong style={{ color: bootstrap.lowerBoundAboveZero ? "#86efac" : "#fb7185" }}>
              [{num(bootstrap.ciLow, 3)}, {num(bootstrap.ciHigh, 3)}]
            </strong>
          </div>
          <div>
            <span>CI lower bound</span>
            <strong style={{ color: bootstrap.lowerBoundAboveZero ? "#86efac" : "#fb7185" }}>
              {bootstrap.n === 0 ? "—" : num(bootstrap.ciLow, 3)}
            </strong>
          </div>
          <div>
            <span>Cost / oz</span>
            <strong>${backtest.costPerOz.toFixed(2)}</strong>
          </div>
        </div>

        <p className="m2-note-line" style={{ marginTop: 8 }}>
          {verdictNote}
        </p>
        <p className="m2-dim">
          Branch mix: {backtest.fvgTrades} FVG · {backtest.stTrades} Stophunt ·
          {backtest.firstDay ? ` ${backtest.firstDay} → ${backtest.lastDay}` : " no trade days"}
          {backtest.noTradeReasons.length ? ` · no-trade: ${backtest.noTradeReasons[0].reason}` : ""}
        </p>
      </div>
    </details>
  )
}

/** Cost-sensitivity sweep for the baseline: re-runs the baseline config at a range of costs. */
function BaselineCostSweep({ bars }: { bars: M2Bar[] }) {
  const costs = [0.3, 0.45, 0.6, 0.75, 0.9]
  const rows = useMemo(() => {
    const baseline = STRATEGY_IDEAS.find((i) => i.id === "m2-baseline")!
    return costs.map((c) => {
      const bt = backtestModule2(bars, { ...baseline.options, costPerOz: c })
      return { cost: c, bt }
    })
  }, [bars])

  return (
    <div className="m2-card">
      <div className="m2-card-head-row">
        <div>
          <h3>Baseline cost sensitivity</h3>
          <p className="m2-dim">
            The baseline config re-run at increasing round-trip costs. Finds the break-even cost where
            expectancy crosses zero — the audit's own cost-sensitivity lens applied to Module 2.
          </p>
        </div>
      </div>
      <div className="m2-table-wrap">
        <table className="m2-table m2-table-compact">
          <thead>
            <tr>
              <th>Cost / oz</th>
              <th>Trades</th>
              <th>Win rate</th>
              <th>Profit factor</th>
              <th>Avg net R</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const ok = r.bt.profitFactor != null && r.bt.profitFactor > 1 && r.bt.avgNetR > 0
              return (
                <tr key={r.cost}>
                  <td style={{ color: "#bae6fd", fontWeight: 600 }}>${r.cost.toFixed(2)}</td>
                  <td>{r.bt.tradesTaken}</td>
                  <td>{num(r.bt.winRate, 1)}%</td>
                  <td style={{ color: ok ? "#86efac" : "#fb7185" }}>{r.bt.profitFactor == null ? "—" : num(r.bt.profitFactor, 3)}</td>
                  <td style={{ color: ok ? "#86efac" : "#fb7185" }}>{num(r.bt.avgNetR, 3)}R</td>
                  <td>
                    {r.bt.tradesTaken === 0
                      ? <span className="m2-tag-neutral">no trades</span>
                      : ok
                        ? <span className="m2-tag-ok">positive</span>
                        : <span className="m2-tag-warn">negative</span>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="m2-note-line">
        If the baseline only pays at low cost and turns negative at the stress cost, the edge is
        cost-dependent and not robustly tradeable — consistent with the audit's no-promotion decision.
      </p>
    </div>
  )
}

export default function StrategySynthesisPanel({
  initialBars,
  initialFetchedAt,
  initialProvider,
  initialDataQuality,
}: StrategySynthesisPanelProps) {
  const [bars] = useState<M2Bar[]>(initialBars)

  const evaluations = useMemo(() => evaluateStrategyIdeas(bars), [bars])

  const candidateCount = evaluations.filter((e) => e.verdict === "candidate").length
  const notSignificant = evaluations.filter((e) => e.verdict === "not-significant").length
  const insufficient = evaluations.filter((e) => e.verdict === "insufficient-sample").length
  const noTrades = evaluations.filter((e) => e.verdict === "no-trades").length

  const providerLabel =
    initialProvider === "ctrader-db" ? "cTrader database (stored M5 + M1 tail)"
    : initialProvider === "twelvedata" ? "Twelve Data (emergency fallback — cTrader DB unavailable)"
    : "unknown (no provider identity received yet)"

  return (
    <section className="m2-panel" aria-label="Strategy synthesis — my changes and ideas">
      <header className="m2-panel-head">
        <div className="m2-title-wrap">
          <div className="m2-eyebrow">MY CHANGES &amp; IDEAS · NON-PROMOTIONAL</div>
          <h2>Strategy Synthesis — XAU/USD</h2>
          <p className="m2-subtitle">
            My own strategy synthesis grounded in this repository's gathered research: the Power-of-3
            engines, the Module 2 NY-midnight backtest engine, and the causal SMC quant audit. Each idea
            below is a concrete, documented hypothesis run through the repo's own{" "}
            <code>backtestModule2</code> engine and the audit's bootstrap significance gate. This page
            surfaces which hypotheses deserve an untouched out-of-sample run — it does not promote any
            strategy to production.
          </p>
        </div>
      </header>

      {/* Honesty banner — always visible, mirrors the repo's audit stance */}
      <div className="m2-alert m2-alert-danger" role="note">
        <strong>No strategy is promoted here.</strong> The repo's own
        <a className="underline" href="/docs/QUANT_AUDIT.md" style={{ margin: "0 4px" }}>quant audit</a>
        (2026-12-18) concluded NO STRATEGY PROMOTION: no candidate met the sample, outer-OOS,
        bootstrap, and external gates. The best 1H candidate had only 9 trades with a bootstrap CI
        crossing zero. Every result on this page is in-sample on the live feed and is a hypothesis,
        not a recommendation. Do not trade on these numbers.
      </div>

      {/* Data-source strip */}
      <div className="m2-kv-strip" style={{ marginTop: 12 }}>
        <div>
          <span>Closed 5m bars</span>
          <strong>{bars.length.toLocaleString()}</strong>
        </div>
        <div>
          <span>Provider</span>
          <strong style={{ fontSize: 12 }}>{providerLabel}</strong>
        </div>
        <div>
          <span>Last fetch</span>
          <strong style={{ fontSize: 12 }}>
            {initialFetchedAt ? initialFetchedAt.replace("T", " ").replace(".000Z", "Z") : "—"}
          </strong>
        </div>
        <div>
          <span>Last closed bar</span>
          <strong style={{ fontSize: 12 }}>
            {bars.length ? formatClockNy(bars[bars.length - 1].time + 300) + " NY" : "—"}
          </strong>
        </div>
      </div>

      {/* Audit facts, verbatim */}
      <div className="m2-card" style={{ marginTop: 14 }}>
        <div className="m2-card-head-row">
          <div>
            <h3>Repo audit facts (verbatim)</h3>
            <p className="m2-dim">
              Quoted from <code>docs/QUANT_AUDIT.md</code>. These are the repo's published results and
              are NOT restated as new findings.
            </p>
          </div>
        </div>
        <div className="m2-table-wrap">
          <table className="m2-table m2-verbatim-table">
            <thead>
              <tr>
                <th>Fact</th>
                <th>Result</th>
                <th>Note</th>
              </tr>
            </thead>
            <tbody>
              {AUDIT_FACTS.map((f) => (
                <tr key={f.label}>
                  <td>{f.label}</td>
                  <td>{f.value}</td>
                  <td>{f.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Audit gates checklist */}
      <div className="m2-card" style={{ marginTop: 14 }}>
        <div className="m2-card-head-row">
          <div>
            <h3>The audit's promotion gates (applied to every idea below)</h3>
            <p className="m2-dim">
              An idea only becomes a "candidate" if it clears all of these on THIS feed/period. Clearing
              them here is still not a promotion — it means the hypothesis is worth an untouched OOS run.
            </p>
          </div>
        </div>
        <ul className="m2-reasons">
          <li>≥ {AUDIT_GATES.minTrades} trades (external screen)</li>
          <li>Positive expectancy &amp; profit factor above 1</li>
          <li>Bootstrap expectancy CI lower bound &gt; 0</li>
          <li>Outer out-of-sample confirmation on a period frozen before inspection (required for any deployment claim — not satisfied by this page)</li>
        </ul>
      </div>

      {/* Results summary tiles */}
      <div className="m2-overview-grid" style={{ marginTop: 14 }}>
        <div className="m2-card">
          <h3>Result tally</h3>
          <div className="m2-kv-strip m2-kv-compact">
            <div>
              <span>Candidates</span>
              <strong style={{ color: "#86efac" }}>{candidateCount}</strong>
            </div>
            <div>
              <span>Not significant</span>
              <strong style={{ color: "#fb7185" }}>{notSignificant}</strong>
            </div>
            <div>
              <span>Insufficient sample</span>
              <strong style={{ color: "#fcd34d" }}>{insufficient}</strong>
            </div>
            <div>
              <span>No trades</span>
              <strong>{noTrades}</strong>
            </div>
          </div>
          <p className="m2-note-line">
            {candidateCount === 0
              ? "No idea cleared the audit's gates on this feed. That is the honest, expected outcome — it is consistent with the audit's no-promotion decision, not a failure of the engine."
              : `${candidateCount} idea(s) cleared the gates in-sample. Each still requires an untouched OOS run before any deployment consideration.`}
          </p>
        </div>
        <div className="m2-card">
          <h3>How to read the verdicts</h3>
          <ul className="m2-reasons">
            <li><span className="m2-status-pill ok">Candidate</span> Clears ≥30 trades + positive expectancy + CI &gt; 0 in-sample. Needs OOS.</li>
            <li><span className="m2-status-pill neutral">Not significant</span> Enough trades, but the bootstrap CI crosses zero.</li>
            <li><span className="m2-status-pill neutral">Insufficient sample</span> Too few trades to evaluate — inconclusive, not evidence of edge.</li>
            <li><span className="m2-status-pill neutral">No trades</span> The setup did not fire on this feed at all.</li>
          </ul>
        </div>
      </div>

      {/* Cost sensitivity sweep */}
      <div style={{ marginTop: 14 }}>
        <BaselineCostSweep bars={bars} />
      </div>

      {/* Ideas */}
      <div className="m2-card" style={{ marginTop: 14 }}>
        <div className="m2-card-head-row">
          <div>
            <h3>My strategy ideas — {STRATEGY_IDEAS.length} hypotheses</h3>
            <p className="m2-dim">
              Each is a concrete, documented change to the Module 2 baseline, with thesis, evidence,
              caveat, and a live backtest on the loaded bars. Expand any idea for the full readout.
            </p>
          </div>
        </div>
        <div className="m2-combo-list">
          {evaluations.map((ev) => (
            <IdeaCard key={ev.idea.id} ev={ev} />
          ))}
        </div>
      </div>

      {/* Honesty disclosure */}
      <details className="m2-honesty m2-bt-honesty">
        <summary>Read the full honesty disclosure &amp; methodology</summary>
        <div className="m2-honesty-body">
          <p className="m2-foot-truth">
            This page is research synthesis, not trading advice. It reuses the repository's existing,
            already-audited engines — <code>backtestModule2</code> from <code>lib/module2.ts</code> and
            <code>wilderAtrSeries</code> from <code>lib/indicators.ts</code> — and adds a percentile
            bootstrap significance gate that mirrors the audit's method in{" "}
            <code>docs/QUANT_AUDIT.md</code>. It does not reimplement any strategy and does not fetch
            any new data.
          </p>
          <p className="m2-foot-truth">
            <strong>What this page is:</strong> a transparent, auditable catalog of my own strategy
            hypotheses — each a specific, tunable change to the Module 2 baseline — run against the
            live cTrader database 5m bars through the repo's own backtest engine, with the audit's
            significance gates applied uniformly. The goal is to surface which hypotheses are worth an
            untouched out-of-sample run, and to make the repo's no-promotion conclusion reproducible.
          </p>
          <p className="m2-foot-truth">
            <strong>What this page is not:</strong> a proven profitable strategy, a deployment
            recommendation, or live trading signal. Every number is in-sample on the current feed and
            period. The audit found that the best candidate had only 9 trades with a bootstrap CI
            crossing zero — statistically indistinguishable from chance. In-sample results on a period
            you have already inspected cannot establish an edge; doing so is exactly the overfitting
            the audit was designed to catch.
          </p>
          <p className="m2-foot-truth">
            <strong>Limitations:</strong> the Module 2 engine trades max 1 trade per NY day on closed
            5m bars with next-open fills, SL-first management, and a lunch exit. It does not model
            rolling, swap, partial-fill slippage beyond the configured round-trip cost, or intraday
            position sizing. The cTrader feed is a spot proxy and is not broker-confirmed against
            futures. The bootstrap is a percentile resample of per-trade net-R and is a screen, not a
            proof of significance.
          </p>
          <p className="m2-foot-truth">
            <strong>What would change the verdict:</strong> a frozen config, evaluated on a period and
            source frozen <em>before</em> inspection, with ≥30 trades, positive expectancy, profit factor
            above 1, and a bootstrap expectancy CI lower bound strictly above 0 — plus an independent
            external baseline for comparison. Until that is produced for a given idea, its verdict here
            stands as in-sample only.
          </p>
          <p className="m2-foot-truth">
            <strong>Cross-references:</strong>{" "}
            <Link href="/" className="underline">Desk dashboard</Link> ·{" "}
            <Link href="/intelligence" className="underline">Intelligence</Link> ·{" "}
            <Link href="/ctrader" className="underline">cTrader</Link> ·{" "}
            <Link href="/gold-intensity" className="underline">Gold intensity</Link> ·{" "}
            <Link href="/ninja-test" className="underline">Ninja test</Link>. The quant audit lives at{" "}
            <code>docs/QUANT_AUDIT.md</code>.
          </p>
        </div>
      </details>

      {initialDataQuality ? (
        <p className="m2-quality-line">
          Data quality (Python spot validator): {initialDataQuality.input_rows ?? "—"} provider rows →{" "}
          {bars.length} clean closed bars; excluded incomplete {initialDataQuality.excluded_incomplete_candles ?? 0},
          future {initialDataQuality.excluded_future_candles ?? 0}; non-5m-aligned{" "}
          {initialDataQuality.unaligned_candle_times ?? 0}, duplicates{" "}
          {initialDataQuality.duplicate_candle_times ?? 0}; {initialDataQuality.gap_count ?? 0} session/weekend
          gaps (gaps are normal at breaks/weekends and never bridge FVGs).
        </p>
      ) : null}

      <p className="m2-foot-truth" style={{ marginTop: 14 }}>
        Built on the repo's gathered research (PO3 engines, Module 2 backtest engine, causal SMC audit).
        No new data, no new strategy engine, no production changes. Research synthesis only.
      </p>
    </section>
  )
}
