"use client"
import CopyTableButton from "@/app/components/CopyTableButton"
import TradeReplayModal from "@/app/components/TradeReplayModal"
import { LabelInfoTriggerButton } from "@/app/components/LabelInfoPopup"
import GoldFuturesExplainer from "@/app/components/GoldFuturesExplainer"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import type { BacktestTrade, PaperAccountRow, PaperPositionRow, StrategyBacktestRow } from "@/lib/types"
import type { ReplayTrade } from "@/lib/replayModel"
import type { SpotBacktestAccountRow, SpotBacktestSuccess } from "@/lib/spotBacktest"
import {
  DEFAULT_STRATEGY_ID,
  MIN_RANK_TRADES,
  RISK_PCT,
  SLIPPAGE_PCT,
  STARTING_EQUITY,
  STOP_ATRS,
  STRATEGIES,
  TARGET_R,
  invalidBacktestReason,
} from "@/lib/strategies"
import { unrealizedPaperPnl } from "@/lib/paper"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"

interface Props {
  interval: string
  backtests: StrategyBacktestRow[]
  /** Persistent XAU/USD spot backtests, kept separate from GC=F results. */
  spotBacktests?: StrategyBacktestRow[]
  positions: PaperPositionRow[]
  paperAccounts: PaperAccountRow[]
  /** Market identity of the ongoing journal, including when it is empty. */
  paperSymbol?: string
  configured: boolean
  adminConfigured: boolean
}

const money = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value)
    ? "—"
    : `${value > 0 ? "+" : value < 0 ? "−" : ""}$${Math.abs(value).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`

const number = (value: number | null | undefined, digits = 2) =>
  value == null || !Number.isFinite(value) ? "—" : value.toFixed(digits)

const dateTime = (value: string | null | undefined) => {
  if (!value) return "—"
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
    hour12: false,
  }).format(date)
}

function bestExitTableValues(trade: BacktestTrade | PaperPositionRow): string[] {
  const never = trade.best_exit_never_in_profit === true
  const time = never
    ? "Never in profit"
    : trade.best_exit_time
      ? `${dateTime(trade.best_exit_time)} UTC`
      : "—"
  const price = never ? "—" : number(trade.best_exit_price)
  const pnl = never ? "Never in profit" : money(trade.best_pnl)
  const r = never || trade.best_r == null ? "—" : `${number(trade.best_r, 2)}R`
  return [time, price, pnl, r]
}

function BestExitCells({ trade }: { trade: BacktestTrade | PaperPositionRow }) {
  const [time, price, pnl, r] = bestExitTableValues(trade)
  const numericPnl = !String(pnl).includes("Never") && trade.best_pnl != null
  const numericR = trade.best_r != null && trade.best_exit_never_in_profit !== true
  return (
    <>
      <td><span>{time}</span>{trade.best_exit_never_in_profit === true ? <small>hindsight</small> : null}</td>
      <td>{price}</td>
      <td className={numericPnl ? (trade.best_pnl! >= 0 ? "positive" : "negative") : undefined}>{pnl}</td>
      <td className={numericR ? (trade.best_r! >= 0 ? "positive" : "negative") : undefined}>{r}</td>
    </>
  )
}

function ProfitFactor({ row }: { row: StrategyBacktestRow }) {
  const summary = row.summary
  if (summary.gross_loss === 0 && summary.gross_profit > 0) return <>∞</>
  return <>{summary.profit_factor == null ? "—" : summary.profit_factor.toFixed(2)}</>
}

function ReplayCell({
  disabled,
  reason,
  onClick,
}: {
  disabled: boolean
  reason: string
  onClick: () => void
}) {
  return (
    <td>
      <button
        type="button"
        className="replay-btn"
        disabled={disabled}
        title={reason}
        aria-label={disabled ? reason : "Open the cinematic trade replay"}
        onClick={onClick}
      >
        <span aria-hidden="true">▶</span> Replay
      </button>
    </td>
  )
}

/** Same numbers the row renders, so a copied table never disagrees with it. */
function paperMetrics(position: PaperPositionRow) {
  const openPnl = unrealizedPaperPnl(position)
  const pnl = position.status === "closed" ? position.pnl : position.status === "open" ? openPnl : null
  const r =
    position.pnl_r ??
    (position.status === "open" && position.entry_price != null && position.quantity != null && position.mark_price != null
      ? ((position.direction === "bullish" ? 1 : -1) * (position.mark_price - position.entry_price)) / (position.stop_atrs * position.atr)
      : null)
  const account = STRATEGIES.find((spec) => spec.id === position.strategy_id)?.account
  return { pnl, r, accountLabel: `A${String(account ?? "?").padStart(2, "0")}` }
}

function paperTableRows(positions: PaperPositionRow[]): string[][] {
  const header = ["Account", "Signal (UTC)", "Status", "Entry / levels", "Exit / mark", "R", "P&L", "Best exit time", "Best exit price", "Best P&L", "Best R"]
  const rows = positions.slice(0, 150).map((position) => {
    const { pnl, r, accountLabel } = paperMetrics(position)
    return [
      `${accountLabel} · ${position.strategy_name}`,
      `${dateTime(position.signal_time)} · ${position.direction.toUpperCase()}`,
      position.status.toUpperCase(),
      position.entry_price == null
        ? "Awaiting next candle"
        : `${number(position.entry_price)} · ${position.stop_price == null ? `ATR ${number(position.atr)}` : `S ${number(position.stop_price)} · T ${number(position.target_price)}`}`,
      position.status === "closed"
        ? dateTime(position.exit_time)
        : position.status === "open"
          ? `${number(position.mark_price)} · ${position.exit_reason ?? "mark-to-market"}`
          : "— · not activated",
      r == null ? "—" : `${number(r, 2)}R`,
      money(pnl),
      ...bestExitTableValues(position),
    ]
  })
  return [header, ...rows]
}

function tradeTableRows(trades: BacktestTrade[]): string[][] {
  const ordered = [...trades].sort((a, b) => String(b.entry_time).localeCompare(String(a.entry_time))).slice(0, 150)
  const header = ["Signal (UTC)", "Entry (UTC)", "Side", "Entry", "Stop", "Target", "Exit", "Result", "R", "P&L", "Best exit time", "Best exit price", "Best P&L", "Best R"]
  const rows = ordered.map((trade) => [
    dateTime(trade.signal_time),
    dateTime(trade.entry_time),
    trade.direction.toUpperCase(),
    number(trade.entry_price),
    number(trade.stop_price),
    number(trade.target_price),
    trade.status === "closed" ? dateTime(trade.exit_time) : `Open · mark ${number(trade.mark_price)}`,
    trade.status === "open" ? "OPEN" : (trade.exit_reason?.toUpperCase() ?? "—"),
    `${number(trade.pnl_r ?? trade.unrealized_r, 2)}R`,
    money(trade.pnl ?? trade.unrealized_pnl),
    ...bestExitTableValues(trade),
  ])
  return [header, ...rows]
}

function BacktestTradeRows({
  trades,
  interval,
  dataSymbol = "GC=F",
  replayEnabled = true,
  replayReason = "Replay is unavailable for this row's recorded provider",
  onReplay,
}: {
  trades: BacktestTrade[]
  interval: string
  /** Candle cache to replay: GC=F for futures, XAU/USD for native spot. */
  dataSymbol?: string
  replayEnabled?: boolean
  replayReason?: string
  onReplay?: (trade: ReplayTrade) => void
}) {
  const ordered = [...trades].sort((a, b) => String(b.entry_time).localeCompare(String(a.entry_time)))
  return (
    <>
    <CopyTableButton buildRows={() => tradeTableRows(trades)} tableName="backtest positions" />
    <div className="strategy-table-scroll">
      <table className="strategy-table trade-table">
        <thead>
          <tr><th>Signal → entry</th><th>Side</th><th>Entry / levels</th><th>Exit</th><th>Result</th><th>R</th><th>P&amp;L</th><th>Best exit time</th><th>Best exit price</th><th>Best P&amp;L</th><th>Best R</th><th>Replay</th></tr>
        </thead>
        <tbody>
          {ordered.slice(0, 150).map((trade) => (
            <tr key={trade.setup_key}>
              <td><span>{dateTime(trade.signal_time)}</span><small>→ {dateTime(trade.entry_time)}</small></td>
              <td><span className={`direction-pill ${trade.direction}`}>{trade.direction.toUpperCase()}</span></td>
              <td><span>{number(trade.entry_price)}</span><small>S {number(trade.stop_price)} · T {number(trade.target_price)}</small></td>
              <td><span>{trade.status === "closed" ? dateTime(trade.exit_time) : `Open · mark ${number(trade.mark_price)}`}</span><small>{trade.exit_reason ?? `${number(trade.quantity, 6)} XAU`}</small></td>
              <td><span className={`outcome-text ${trade.status === "open" ? "open" : (trade.pnl ?? 0) >= 0 ? "win" : "loss"}`}>{trade.status === "open" ? "OPEN" : trade.exit_reason?.toUpperCase()}</span></td>
              <td className={(trade.pnl_r ?? trade.unrealized_r) >= 0 ? "positive" : "negative"}>{number(trade.pnl_r ?? trade.unrealized_r, 2)}R</td>
              <td className={(trade.pnl ?? trade.unrealized_pnl) >= 0 ? "positive" : "negative"}>{money(trade.pnl ?? trade.unrealized_pnl)}</td>
              <BestExitCells trade={trade} />
              <ReplayCell
                disabled={!trade.entry_time || !replayEnabled}
                reason={
                  !replayEnabled
                    ? replayReason
                    : trade.entry_time
                      ? trade.status === "open"
                        ? "Still open — replay runs to the latest closed candle"
                        : "Replay the closed trade on cached candles"
                      : "Never activated — no entry candle to replay"
                }
                onClick={() =>
                  onReplay?.({
                    accountLabel: `A${String(STRATEGIES.find((spec) => spec.id === trade.strategy_id)?.account ?? "?").padStart(2, "0")}`,
                    strategyName: trade.strategy_name,
                    dataSymbol,
                    displaySymbol: "XAU/USD",
                    interval,
                    direction: trade.direction,
                    status: trade.status,
                    signalTime: trade.signal_time,
                    entryTime: trade.entry_time,
                    entryPrice: trade.entry_price,
                    stopPrice: trade.stop_price,
                    targetPrice: trade.target_price,
                    exitTime: trade.exit_time,
                    exitPrice: trade.exit_price,
                    exitReason: trade.exit_reason,
                    stakeUsd: trade.risk_amount,
                    quantity: trade.quantity,
                    pnl: trade.pnl ?? trade.unrealized_pnl,
                    pnlR: trade.pnl_r ?? trade.unrealized_r,
                    markPrice: trade.mark_price,
                    bestExitTime: trade.best_exit_time,
                    bestExitPrice: trade.best_exit_price,
                    bestPnl: trade.best_pnl,
                    bestR: trade.best_r,
                    bestExitAfterEntryMs: trade.best_exit_after_entry_ms,
                    bestExitNeverInProfit: trade.best_exit_never_in_profit,
                  })
                }
              />
            </tr>
          ))}
        </tbody>
      </table>
      {ordered.length > 150 ? <p className="strategy-table-note">Showing the latest 150 of {ordered.length} trades.</p> : null}
    </div>
    </>
  )
}

function PaperPositionRows({
  positions,
  onReplay,
}: {
  positions: PaperPositionRow[]
  onReplay?: (trade: ReplayTrade) => void
}) {
  return (
    <>
    <CopyTableButton buildRows={() => paperTableRows(positions)} tableName="paper journal" />
    <div className="strategy-table-scroll">
      <table className="strategy-table paper-table trade-table">
        <thead>
          <tr><th>Account</th><th>Signal</th><th>Status</th><th>Entry / levels</th><th>Exit / mark</th><th>R</th><th>P&amp;L</th><th>Best exit time</th><th>Best exit price</th><th>Best P&amp;L</th><th>Best R</th><th>Replay</th></tr>
        </thead>
        <tbody>
          {positions.slice(0, 150).map((position) => {
            const { pnl, r, accountLabel } = paperMetrics(position)
            return (
              <tr key={position.id ?? position.setup_key}>
                <td><span>{accountLabel}</span><small>{position.strategy_name}</small></td>
                <td><span>{dateTime(position.signal_time)}</span><small className={position.direction}>{position.direction.toUpperCase()}</small></td>
              <td><span className={`status-pill ${position.status}`}>{position.status.toUpperCase()}</span></td>
                <td><span>{position.entry_price == null ? "Awaiting next candle" : number(position.entry_price)}</span><small>{position.stop_price == null ? `ATR ${number(position.atr)}` : `S ${number(position.stop_price)} · T ${number(position.target_price)}`}</small></td>
                <td><span>{position.status === "closed" ? dateTime(position.exit_time) : position.status === "open" ? number(position.mark_price) : "—"}</span><small>{position.exit_reason ?? (position.status === "open" ? "mark-to-market" : "not activated")}</small></td>
                <td className={(r ?? 0) >= 0 ? "positive" : "negative"}>{r == null ? "—" : `${number(r)}R`}</td>
                <td className={(pnl ?? 0) >= 0 ? "positive" : "negative"}>{money(pnl)}</td>
                <BestExitCells trade={position} />
                <ReplayCell
                  disabled={position.status === "pending" || position.status === "expired" || position.entry_price == null}
                  reason={
                    position.status === "pending"
                      ? "Activates on next candle"
                      : position.status === "expired"
                        ? "Expired before the next candle — never activated"
                        : position.status === "open"
                          ? "Still open — replay runs to the latest closed candle"
                          : "Replay the closed trade on cached candles"
                  }
                  onClick={() =>
                    onReplay?.({
                      accountLabel,
                      strategyName: position.strategy_name,
                      dataSymbol: position.symbol,
                      displaySymbol: "XAU/USD",
                      interval: position.interval,
                      direction: position.direction,
                      status: position.status === "closed" ? "closed" : "open",
                      signalTime: position.signal_time,
                      entryTime: position.entry_time,
                      entryPrice: position.entry_price,
                      stopPrice: position.stop_price,
                      targetPrice: position.target_price,
                      exitTime: position.exit_time,
                      exitPrice: position.exit_price,
                      exitReason: position.exit_reason,
                      stakeUsd: position.risk_amount,
                      quantity: position.quantity,
                      pnl: position.pnl,
                      pnlR: position.pnl_r,
                      markPrice: position.mark_price,
                      bestExitTime: position.best_exit_time,
                      bestExitPrice: position.best_exit_price,
                      bestPnl: position.best_pnl,
                      bestR: position.best_r,
                      bestExitAfterEntryMs: position.best_exit_after_entry_ms,
                      bestExitNeverInProfit: position.best_exit_never_in_profit,
                    })
                  }
                />
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
    </>
  )
}

export default function StrategyLab({ interval, backtests, spotBacktests = [], positions, paperAccounts, paperSymbol = "XAU/USD", configured, adminConfigured }: Props) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)
  const [selectedId, setSelectedId] = useState(STRATEGIES[0].id)
  const [tab, setTab] = useState<"backtest" | "paper" | "spot">("backtest")

  // Deep link: /#strategy-lab-spot opens the Strategy Lab on the spot tab.
  useEffect(() => {
    if (window.location.hash === "#strategy-lab-spot") setTab("spot")
  }, [])
  const [spotBusy, setSpotBusy] = useState(false)
  const [spotFeedback, setSpotFeedback] = useState<{ error: boolean; message: string } | null>(null)
  const [spotResult, setSpotResult] = useState<SpotBacktestSuccess | null>(null)
  const [spotSelectedId, setSpotSelectedId] = useState(spotBacktests[0]?.strategy_id ?? "")
  const [replay, setReplay] = useState<ReplayTrade | null>(null)
  // The nine accounts are a reference board, not the daily view: collapsed by
  // default, opened when someone wants the per-account detail.
  const [accountsOpen, setAccountsOpen] = useState(false)
  const [paperAccountsOpen, setPaperAccountsOpen] = useState(false)

  const accounts = useMemo(() => STRATEGIES.map((spec) => ({
    spec,
    row: backtests.find((row) => row.strategy_id === spec.id),
  })), [backtests])

  const totalPnl = (row: StrategyBacktestRow | undefined) =>
    (row?.summary.net_pnl ?? 0) + (row?.summary.open_unrealized_pnl ?? 0)
  const eligible = (row: StrategyBacktestRow | undefined) =>
    Boolean(row?.summary.rank_eligible && !invalidBacktestReason(row))
  const ranked = useMemo(() => [...accounts].sort((a, b) => {
    const aEligible = eligible(a.row)
    const bEligible = eligible(b.row)
    if (aEligible !== bEligible) return aEligible ? -1 : 1
    if (aEligible && bEligible) return totalPnl(b.row) - totalPnl(a.row)
    return a.spec.account - b.spec.account
  }), [accounts])

  const leader = ranked.find((account) => eligible(account.row) && totalPnl(account.row) > 0)
  const selected = accounts.find((account) => account.spec.id === selectedId) ?? accounts[0]
  const sortedRuns = backtests.map((row) => row.run_at).sort()
  const latestRun = sortedRuns[sortedRuns.length - 1]
  const analysisErrors = Math.max(0, ...backtests.map((row) => row.analysis_errors ?? 0))
  const excludedFuture = Math.max(0, ...backtests.map((row) => row.excluded_future_candles ?? 0))
  const invalidQuality = backtests.filter((row) => invalidBacktestReason(row) === "invalid candle quality").length
  const openPaper = positions.filter((position) => position.status === "open").length
  const pendingPaper = positions.filter((position) => position.status === "pending").length
  const expiredPaper = positions.filter((position) => position.status === "expired").length
  const paperSummaries = STRATEGIES.map((spec) => {
    const account = paperAccounts.find((row) => row.strategy_id === spec.id)
    const openPnl = positions
      .filter((position) => position.strategy_id === spec.id && position.status === "open")
      .reduce((sum, position) => sum + unrealizedPaperPnl(position), 0)
    return { spec, account, openPnl }
  })
  const storedSpotRows: SpotBacktestAccountRow[] = spotBacktests.map((row) => ({
    ...row,
    summary: { ...row.summary },
    trades: row.trades,
  }))
  const spotRows = spotResult?.backtests ?? storedSpotRows
  const storedSpot = spotResult ? null : spotBacktests[0] ?? null
  const spotProvider = spotResult?.provider ?? storedSpot?.provider ?? null
  const spotCandleCount = spotResult?.candleCount ?? storedSpot?.candle_count ?? 0
  const spotFirstCandle = spotResult?.firstCandle ?? storedSpot?.first_candle ?? null
  const spotLastCandle = spotResult?.lastCandle ?? storedSpot?.last_candle ?? null
  const hasSpotResults = Boolean(spotResult || storedSpot)
  const spotReplayEnabled = spotProvider === "ctrader"
  const spotSelectedRow: SpotBacktestAccountRow | undefined =
    spotRows.find((row) => row.strategy_id === spotSelectedId)

  async function runBacktest() {
    if (busy) return
    setBusy(true)
    setFeedback(null)
    try {
      const response = await fetchWithStrategyAdmin("/api/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ interval }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result?.ok) {
        setFeedback({ error: true, message: result?.error ?? `Backtest failed (HTTP ${response.status})` })
      } else if (result.excludedFuture > 0 || (result.analysisErrors ?? 0) > 0) {
        // The runner fails closed before persistence for these conditions. Keep
        // this branch for older/ incompatible runners, but never claim a save.
        setFeedback({ error: true, message: `Backtest was not accepted (${result.excludedFuture ?? 0} future rows, ${result.analysisErrors ?? 0} analysis errors). No new result should be treated as saved; correct the data and rerun.` })
      } else {
        setFeedback({ error: false, message: `✓ ${result.accounts} accounts · ${result.closedTrades} closed trades · ${result.seconds}s · ${result.excludedIncomplete ?? 0} forming row(s) excluded` })
      }
    } catch (cause) {
      setFeedback({
        error: !(cause instanceof AdminKeyCancelledError),
        message: cause instanceof AdminKeyCancelledError ? cause.message : String(cause),
      })
    } finally {
      setBusy(false)
      router.refresh()
    }
  }

  // Compute-only cTrader spot backtest: no admin key, nothing persisted,
  // no router.refresh() — the paper journal and futures results cannot
  // be affected by running it.
  async function runSpotBacktest() {
    if (spotBusy) return
    setSpotBusy(true)
    setSpotFeedback(null)
    try {
      const response = await fetch("/api/backtest-spot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ interval }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok || !result?.ok) {
        setSpotFeedback({ error: true, message: result?.error ?? `Spot backtest failed (HTTP ${response.status})` })
      } else {
        setSpotResult(result as SpotBacktestSuccess)
        setSpotSelectedId((result.backtests?.[0]?.strategy_id as string | undefined) ?? "")
        setSpotFeedback({ error: false, message: `✓ Spot backtest complete · ${result.backtests.length} accounts · ${result.candleCount} candles · ${result.seconds ?? "—"}s · stored nowhere (paper journal untouched)` })
      }
    } catch (cause) {
      setSpotFeedback({ error: true, message: String(cause) })
    } finally {
      setSpotBusy(false)
    }
  }

  return (
    <section className="strategy-lab" id="strategy-lab" aria-labelledby="strategy-lab-title">
      <div className="strategy-lab-head">
        <div>
          <span className="strategy-kicker">09 VIRTUAL ACCOUNTS // RULE LAB</span>
          <h2 id="strategy-lab-title">Which rules actually make money?</h2>
          <p>GC=F futures cards use the same 2R exit model. XAU/USD spot paper positions and spot backtests are kept in separate tabs.</p>
        </div>
        <button type="button" className="backtest-button" onClick={runBacktest} disabled={busy || !configured || !adminConfigured}>
          {busy ? "Testing GC=F futures accounts…" : "Run GC=F futures backtest"}
        </button>
      </div>

      <div className="backtest-assumptions">
        <span>${STARTING_EQUITY.toLocaleString()} start</span><span>{RISK_PCT * 100}% equity risk</span><span>{STOP_ATRS}× ATR stop</span><span>{TARGET_R}R target</span><span>next-open entry</span><span>{SLIPPAGE_PCT * 100}% slippage / fill</span><span>stop-first ambiguity</span><span>rank: total P&amp;L · 5+ closed</span><span>drawdown includes open</span>
      </div>

      <GoldFuturesExplainer variant="lab" />

      {feedback ? (
        <div className={`backtest-feedback ${feedback.error ? "error" : "ok"}`} role={feedback.error ? "alert" : "status"}>
          {feedback.message}
          {feedback.error ? (
            <button
              type="button"
              className="backtest-feedback-action"
              onClick={() => {
                setTab("spot")
                document.getElementById("strategy-lab-spot")?.scrollIntoView({ behavior: "smooth", block: "start" })
              }}
            >
              Open Spot backtest (cTrader) tab →
            </button>
          ) : null}
        </div>
      ) : null}
      {!configured ? <div className="strategy-empty">Configure Supabase to run and store virtual strategy results.</div> : null}
      {configured && !adminConfigured ? <div className="strategy-empty">Set STRATEGY_ADMIN_KEY on the website and Python service to enable manual backtests.</div> : null}
      {analysisErrors > 0 ? <div className="backtest-feedback error" role="alert">{analysisErrors} analysis prefixes failed. Affected legacy accounts are excluded from ranking; new runs with analysis errors are not saved.</div> : null}
      {excludedFuture > 0 ? <div className="backtest-feedback error" role="alert">Legacy result rejected: {excludedFuture} future-dated candle(s) were reported. It is excluded from ranking; new runs fail before persistence until the feed and cache are corrected.</div> : null}
      {invalidQuality > 0 ? <div className="backtest-feedback error" role="alert">{invalidQuality} legacy account(s) have invalid, duplicate, future, or truncated candle quality and are excluded from ranking.</div> : null}

      {latestRun ? (
        <div className="backtest-meta">
          <span>Run {dateTime(latestRun)} UTC</span>
          <span>GC=F · {backtests[0]?.candle_count ?? 0} candles · {interval.toUpperCase()}</span>
          <span>{dateTime(backtests[0]?.first_candle)} → {dateTime(backtests[0]?.last_candle)}</span>
        </div>
      ) : null}

      <div className="leader-banner" data-empty={!leader}>
        {leader ? (
          <><strong>GC=F futures hypothetical backtest leader: A{String(leader.spec.account).padStart(2, "0")} · {leader.spec.name}</strong><span>{money(totalPnl(leader.row))} total · {money(leader.row?.summary.net_pnl)} realized + {money(leader.row?.summary.open_unrealized_pnl)} open · {leader.row?.summary.closed_trades} closed</span></>
        ) : (
          <><strong>No eligible profitable GC=F futures backtest leader yet</strong><span>An account needs at least {MIN_RANK_TRADES} closed trades, positive total P&amp;L and no analysis errors. Zero-trade and tiny-sample accounts are not crowned.</span></>
        )}
      </div>

      <button
        type="button"
        className="accounts-toggle"
        aria-expanded={accountsOpen}
        onClick={() => setAccountsOpen((open) => !open)}
      >
        <span aria-hidden="true">{accountsOpen ? "▾" : "▸"}</span>{" "}
        {accountsOpen ? "Hide the nine GC=F futures accounts" : `Show the nine GC=F futures accounts (A01–A09 · ${ranked.length})`}
      </button>
      {accountsOpen ? (
      <div className="strategy-grid">
        {ranked.map(({ spec, row }, index) => {
          const summary = row?.summary
          const isEligible = eligible(row)
          const invalidReason = invalidBacktestReason(row)
          return (
            <article key={spec.id} className={`strategy-card ${selectedId === spec.id ? "is-selected" : ""} ${leader?.spec.id === spec.id ? "is-leader" : ""}`}>
              <div className="strategy-card-head">
                <span className="account-badge">A{String(spec.account).padStart(2, "0")}</span>
                {isEligible ? <span className="rank-badge">#{index + 1}</span> : <span className="sample-badge">{invalidReason ? "INVALID / ERROR" : `SAMPLE < ${MIN_RANK_TRADES}`}</span>}
              </div>
              <h3>{spec.name}{spec.id === DEFAULT_STRATEGY_ID ? <span className="default-badge">PLAN RULE</span> : null}</h3>
              <p>{spec.description}</p>
              <div className="strategy-metrics">
                <div><span><LabelInfoTriggerButton labelKey="sl-pnl" label="Realized P&L" className="label-tip-plain" /></span><strong className={(summary?.net_pnl ?? 0) >= 0 ? "positive" : "negative"}>{row ? money(summary?.net_pnl) : "—"}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="sl-pnl" label="Open P&L" className="label-tip-plain" /></span><strong className={(summary?.open_unrealized_pnl ?? 0) >= 0 ? "positive" : "negative"}>{row ? money(summary?.open_unrealized_pnl) : "—"}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="sl-pnl" label="Total P&L" className="label-tip-plain" /></span><strong className={totalPnl(row) >= 0 ? "positive" : "negative"}>{row ? money(totalPnl(row)) : "—"}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="sl-pnl" label="Total return" className="label-tip-plain" /></span><strong>{row ? `${number(summary?.total_return_pct ?? summary?.return_pct)}%` : "—"}</strong></div>
                <div><span>Closed / open</span><strong>{row ? `${summary?.closed_trades} / ${summary?.open_trades}` : "—"}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="sl-winrate" label="Win rate" context={row && summary ? `${number(summary.win_rate)}% of ${summary.closed_trades} closed trades` : undefined} className="label-tip-plain" /></span><strong>{row ? `${number(summary?.win_rate)}%` : "—"}</strong></div>
                <div><span><LabelInfoTriggerButton labelKey="sl-pf" label="Profit factor" className="label-tip-plain" /></span><strong>{row ? <ProfitFactor row={row} /> : "—"}</strong></div>
                <div title={summary?.drawdown_basis ?? "Includes open mark-to-market P&L"}><span><LabelInfoTriggerButton labelKey="sl-maxdd" label="Max DD · incl. open" className="label-tip-plain" /></span><strong>{row ? `${number(summary?.max_drawdown_pct)}%` : "—"}</strong></div>
              </div>
              <button type="button" className="strategy-card-select" disabled={!row} onClick={() => { setSelectedId(spec.id); setTab("backtest") }}>
                {row ? "View backtest positions" : "Not backtested yet"}
              </button>
            </article>
          )
        })}
      </div>
      ) : null}

      <div className="strategy-history">
        <div className="strategy-tabs" id="strategy-lab-spot" role="tablist" aria-label="Position history">
          <button type="button" role="tab" aria-selected={tab === "backtest"} className={tab === "backtest" ? "active" : ""} onClick={() => setTab("backtest")}>GC=F futures backtest</button>
          <button type="button" role="tab" aria-selected={tab === "paper"} className={tab === "paper" ? "active" : ""} onClick={() => setTab("paper")}>Ongoing paper journal <span>{positions.length}</span></button>
          <button type="button" role="tab" aria-selected={tab === "spot"} className={tab === "spot" ? "active" : ""} onClick={() => setTab("spot")}>Spot backtest (cTrader)</button>
        </div>

        {tab === "backtest" ? (
          <div role="tabpanel">
            <div className="history-head"><div><strong>A{String(selected.spec.account).padStart(2, "0")} · {selected.spec.name}</strong><span>GC=F futures · hypothetical positions from the cached walk-forward backtest</span></div><span>{selected.row?.trades.length ?? 0} trades</span></div>
            {selected.row?.trades.length ? <BacktestTradeRows trades={selected.row.trades} interval={interval} onReplay={setReplay} /> : <div className="strategy-empty">No activated positions for this account in the cached range. Run a backtest, or choose another account; zero trades is a result, not fabricated history.</div>}
          </div>
        ) : tab === "paper" ? (
          <div role="tabpanel">
            <div className="history-head"><div><strong>Ongoing {paperSymbol === "XAU/USD" ? "XAU/USD spot" : paperSymbol} virtual paper journal</strong><span>Scan-sampled setups; pending rows activate only on the immediate next candle</span></div><span>{openPaper} open · {pendingPaper} pending · {expiredPaper} expired</span></div>
            <button
              type="button"
              className="accounts-toggle"
              aria-expanded={paperAccountsOpen}
              onClick={() => setPaperAccountsOpen((open) => !open)}
            >
              <span aria-hidden="true">{paperAccountsOpen ? "▾" : "▸"}</span>{" "}
              {paperAccountsOpen ? "Hide the nine paper accounts" : `Show the nine paper accounts (A01–A09 · ${paperSummaries.length})`}
            </button>
            {paperAccountsOpen ? (
            <div className="paper-account-grid" aria-label="Persistent paper account equity">
              {paperSummaries.map(({ spec, account, openPnl }) => {
                const realized = account ? account.realized_equity - STARTING_EQUITY : null
                return (
                  <div className="paper-account-card" key={spec.id}>
                    <span>A{String(spec.account).padStart(2, "0")} · {spec.name}</span>
                    <strong className={(realized ?? 0) >= 0 ? "positive" : "negative"}>{account ? money(realized) : "—"} realized</strong>
                    <small>{account ? `${money(openPnl)} open · ${account.closed_trades} closed` : "No persistent account state yet"}</small>
                  </div>
                )
              })}
            </div>
            ) : null}
            {positions.length ? <PaperPositionRows positions={positions} onReplay={setReplay} /> : <div className="strategy-empty">No ongoing paper positions yet. They will appear here after new scans; older overwritten signal rows are not presented as executed history.</div>}
          </div>
        ) : (
          <div role="tabpanel">
            <div className="history-head"><div><strong>Spot backtest · {spotResult ? "cTrader database history" : storedSpot ? "stored XAU/USD spot results" : "cTrader / stored spot"}</strong><span>XAU/USD spot · provider {spotProvider ?? "not stored"} · {interval.toUpperCase()} · {spotResult ? "computed on demand, stored nowhere" : storedSpot ? "persistent run" : "run on demand or view persisted rows"}</span></div><span>{hasSpotResults ? `${spotCandleCount} candles` : "not run yet"}</span></div>
            <p className="strategy-table-note">{spotResult
              ? "Hypothetical walk-forward run of the same 9 rules over cTrader spot candles already in the database. Separate from the GC=F futures backtest and from the ongoing paper journal: this compute-only run writes nothing and cannot change either."
              : storedSpot
                ? "Persistent XAU/USD spot backtest rows. The provider is shown only when stored; a row without cTrader evidence cannot be replayed as cTrader. GC=F futures results and the ongoing paper journal remain separate."
                : "Run the same 9 rules over cTrader spot candles already in the database. This compute-only run writes nothing and cannot change the GC=F futures backtest or the ongoing paper journal."}</p>
            <button type="button" className="backtest-button" onClick={runSpotBacktest} disabled={spotBusy}>
              {spotBusy ? "Running spot backtest…" : `Run spot backtest (${interval.toUpperCase()})`}
            </button>
            {spotFeedback ? <div className={`backtest-feedback ${spotFeedback.error ? "error" : "ok"}`} role={spotFeedback.error ? "alert" : "status"}>{spotFeedback.message}</div> : null}
            {hasSpotResults ? (
              <>
                <div className="backtest-meta">
                  <span>{spotCandleCount} candles · {interval.toUpperCase()}</span>
                  <span>{dateTime(spotFirstCandle)} → {dateTime(spotLastCandle)} UTC</span>
                  <span>provider: {spotProvider ?? "not stored"}</span>
                  {spotResult?.environment ? <span>cTrader env: {spotResult.environment}</span> : null}
                  {spotResult?.seconds != null ? <span>{spotResult.seconds}s compute</span> : null}
                </div>
                <div className="strategy-table-scroll">
                  <table className="strategy-table">
                    <thead><tr><th>Account</th><th>Closed / open</th><th>Net P&amp;L</th><th>Open P&amp;L</th><th>Total P&amp;L</th><th>Win rate</th><th>Profit factor</th><th>Max DD</th><th /></tr></thead>
                    <tbody>
                      {STRATEGIES.map((spec) => {
                        const row = spotRows.find((r) => r.strategy_id === spec.id)
                        const summary = row?.summary
                        const total = (summary?.net_pnl ?? 0) + (summary?.open_unrealized_pnl ?? 0)
                        return (
                          <tr key={spec.id} className={spotSelectedId === spec.id ? "is-selected" : ""}>
                            <td>A{String(spec.account).padStart(2, "0")} · {spec.name}</td>
                            <td>{row ? `${summary?.closed_trades ?? 0} / ${summary?.open_trades ?? 0}` : "—"}</td>
                            <td className={(summary?.net_pnl ?? 0) >= 0 ? "positive" : "negative"}>{row ? money(summary?.net_pnl) : "—"}</td>
                            <td className={(summary?.open_unrealized_pnl ?? 0) >= 0 ? "positive" : "negative"}>{row ? money(summary?.open_unrealized_pnl) : "—"}</td>
                            <td className={total >= 0 ? "positive" : "negative"}>{row ? money(total) : "—"}</td>
                            <td>{row ? `${number(summary?.win_rate)}%` : "—"}</td>
                            <td>{row ? (summary?.gross_loss === 0 && (summary?.gross_profit ?? 0) > 0 ? "∞" : summary?.profit_factor == null ? "—" : summary.profit_factor.toFixed(2)) : "—"}</td>
                            <td>{row ? `${number(summary?.max_drawdown_pct)}%` : "—"}</td>
                            <td><button type="button" className="strategy-card-select" disabled={!row?.trades?.length} onClick={() => setSpotSelectedId(spec.id)}>Trades</button></td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                {spotSelectedRow?.trades?.length ? <BacktestTradeRows trades={spotSelectedRow.trades} interval={interval} dataSymbol="XAU/USD" replayEnabled={spotReplayEnabled} replayReason="Replay unavailable: this spot backtest does not record cTrader provider evidence" onReplay={setReplay} /> : <div className="strategy-empty">Select an account above to view its hypothetical spot trades. Zero trades is a result, not fabricated history.</div>}
              </>
            ) : (
              <div className="strategy-empty">No spot backtest run yet this session or in the persistent spot table. A manual cTrader result stays on this page only; reloading discards it, and the paper journal is never touched.</div>
            )}
          </div>
        )}
      </div>

      {replay ? <TradeReplayModal trade={replay} onClose={() => setReplay(null)} /> : null}

      <p className="strategy-disclaimer">Virtual paper accounts only. No brokerage orders are placed. Backtests are hypothetical, include the assumptions above, and do not predict future returns. Rankings use total hypothetical P&amp;L (realized + open), require five closed trades and no analysis errors. The ongoing journal is scan-sampled, not tick-continuous; persistent realized equity and open mark-to-market P&amp;L remain separate.</p>
    </section>
  )
}
