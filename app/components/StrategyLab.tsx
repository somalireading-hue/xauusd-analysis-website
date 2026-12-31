"use client"
import CopyTableButton from "@/app/components/CopyTableButton"
import TradeReplayModal from "@/app/components/TradeReplayModal"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import type {
  BacktestTrade,
  PaperPositionRow,
  SpotLabData,
  SpotLabScan,
  StrategyBacktestRow,
} from "@/lib/types"
import type { ReplayTrade } from "@/lib/replayModel"
import type { SpotBacktestSuccess } from "@/lib/spotBacktest"
import {
  freshnessLabel,
  MIN_RANK_TRADES,
  resolveRunExitMode,
  RISK_PCT,
  signalFreshBars,
  SLIPPAGE_PCT,
  STARTING_EQUITY,
  STOP_ATRS,
  STRATEGIES,
  TARGET_R,
  type RunExitMode,
} from "@/lib/strategies"
import { paperRowR, unrealizedPaperPnl } from "@/lib/paper"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"

/**
 * Strategy Lab — XAU/USD spot only, one timeframe at a time.
 *
 * Layout: (1) compact status bar; (2) a single 1H/4H switch that drives the
 * whole page; (3) tab switch — Backtest Lab (historical runner: date range,
 * Fixed/Scale-Out exit mode, leaderboard, equity curve, trade table with
 * replay) or Forward Testing (spot paper journal: account equities, live
 * open positions with TP1/TP2/TP3, closed journal with realized legs, and
 * the recent-scan monitor with exact rejection reasons); (4) rules
 * collapsed. No GC=F UI anywhere in the Lab; GC=F data remains in the
 * database for reference only.
 */

interface Props {
  lab: SpotLabData
  configured: boolean
  /** True when rendering fixture data (local preview only). */
  preview?: boolean
}

type LabInterval = "1h" | "4h"

const RECENT_CLOSED = 5
const RECENT_BT_TRADES = 10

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

const timeOfDay = (value: string | null | undefined) => {
  if (!value) return "—"
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return "—"
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "UTC",
    hour12: false,
  }).format(date)
}

/** Next scheduler check: the forward test is pinged every 15 minutes. */
function nextCheckAt(scan: SpotLabScan): string | null {
  const base = scan.lastPingAt ?? scan.finishedAt
  if (!base) return null
  const ms = Date.parse(base)
  return Number.isFinite(ms) ? new Date(ms + 15 * 60_000).toISOString() : null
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
      <td data-label="Best exit time"><span>{time}</span>{trade.best_exit_never_in_profit === true ? <small>hindsight</small> : null}</td>
      <td data-label="Best exit price">{price}</td>
      <td data-label="Best P&L" className={numericPnl ? (trade.best_pnl! >= 0 ? "positive" : "negative") : undefined}>{pnl}</td>
      <td data-label="Best R" className={numericR ? (trade.best_r! >= 0 ? "positive" : "negative") : undefined}>{r}</td>
    </>
  )
}

function worstExitTableValues(trade: BacktestTrade | PaperPositionRow): string[] {
  const never = trade.worst_exit_never_in_loss === true
  const time = never
    ? "Never in loss"
    : trade.worst_exit_time
      ? `${dateTime(trade.worst_exit_time)} UTC`
      : "—"
  const price = never ? "—" : number(trade.worst_exit_price)
  const pnl = never ? "Never in loss" : money(trade.worst_pnl)
  const r = never || trade.worst_r == null ? "—" : `${number(trade.worst_r, 2)}R`
  return [time, price, pnl, r]
}

function WorstExitCells({ trade }: { trade: BacktestTrade | PaperPositionRow }) {
  const [time, price, pnl, r] = worstExitTableValues(trade)
  const numericPnl = !String(pnl).includes("Never") && trade.worst_pnl != null
  const numericR = trade.worst_r != null && trade.worst_exit_never_in_loss !== true
  return (
    <>
      <td data-label="Worst exit time"><span>{time}</span>{trade.worst_exit_never_in_loss === true ? <small>hindsight</small> : null}</td>
      <td data-label="Worst exit price">{price}</td>
      <td data-label="Worst P&L" className={numericPnl ? (trade.worst_pnl! >= 0 ? "positive" : "negative") : undefined}>{pnl}</td>
      <td data-label="Worst R" className={numericR ? (trade.worst_r! >= 0 ? "positive" : "negative") : undefined}>{r}</td>
    </>
  )
}


/** Map DB-shaped scale-out fields onto the replay modal's camelCase contract. */
function toReplayLegs(legs: BacktestTrade["legs"]): ReplayTrade["legs"] {
  return legs?.map((leg) => ({
    leg: leg.leg,
    fraction: leg.fraction,
    quantity: leg.quantity,
    targetPrice: leg.target_price,
    exitTime: leg.exit_time,
    exitPrice: leg.exit_price,
    exitReason: leg.exit_reason,
    pnl: leg.pnl,
    pnlR: leg.pnl_r,
  }))
}

function toReplayAdjustments(adjustments: BacktestTrade["stop_adjustments"]): ReplayTrade["stopAdjustments"] {
  return adjustments?.map((adj) => ({ time: adj.time, fromPrice: adj.from_price, toPrice: adj.to_price, reason: adj.reason }))
}

/** Compact scale-out leg summary for table cells, e.g. "L1 50% +0.49R · L2 25% +0.50R · L3 riding". */
function legsSummary(trade: BacktestTrade | PaperPositionRow): string {
  const legs = trade.legs ?? []
  if (trade.exit_mode !== "scale_out" && !legs.length) return "—"
  if (!legs.length) return "no legs filled yet"
  const parts = legs.map((leg) =>
    `L${leg.leg} ${Math.round(leg.fraction * 100)}% ${leg.pnl_r >= 0 ? "+" : "−"}${Math.abs(leg.pnl_r).toFixed(2)}R ${leg.exit_reason}`,
  )
  if (trade.status === "open") parts.push("runner riding")
  return parts.join(" · ")
}

/** Entry/levels cell line: fixed "S … · T …" or scale-out with TP1/TP2/TP3 + live stop. */
function levelsLine(trade: BacktestTrade | PaperPositionRow): string {
  if (trade.entry_price == null) return `ATR ${number(trade.atr)}`
  if (trade.exit_mode === "scale_out") {
    const stop = trade.status === "open" && trade.current_stop_price != null ? trade.current_stop_price : trade.stop_price
    return `S ${number(stop)} · TP1 ${number(trade.leg1_target_price)} · TP2 ${number(trade.leg2_target_price)} · TP3 ${number(trade.leg3_target_price ?? trade.target_price)}`
  }
  return `S ${number(trade.stop_price)} · T ${number(trade.target_price)}`
}

/**
 * Live Scan Monitor (Forward Testing tab): recent claimed scans for the
 * selected timeframe with their SWEEP/BOS/CHOCH light counts, which setups
 * validated, and the exact rejection reason when a scan placed no trade.
 */
function ScanMonitor({ scans, interval }: { scans: SpotLabScan[]; interval: string }) {
  return (
    <>
      <h4 className="lab-subhead">Live Scan Monitor — recent {interval.toUpperCase()} scans</h4>
      {scans.length ? (
        <div className="strategy-table-scroll">
          <table className="strategy-table">
            <thead>
              <tr><th>Scan finished (UTC)</th><th>Status</th><th>Setup lights (of 9)</th><th>Valid setups</th><th>Why no trade / rejection reason</th></tr>
            </thead>
            <tbody>
              {scans.map((scan, index) => {
                const lights = { scan: 0, sweep: 0, signal: 0 }
                const validLabels: string[] = []
                let firstReason: string | null = null
                for (const setup of scan.setups) {
                  if (setup.confluence?.scan) lights.scan += 1
                  if (setup.confluence?.sweep) lights.sweep += 1
                  if (setup.confluence?.signal) lights.signal += 1
                  if (setup.valid) validLabels.push(`A${String(setup.account).padStart(2, "0")}`)
                  else if (!firstReason && setup.reason) firstReason = setup.reason
                }
                const dot = (on: number) => (
                  <span className={on > 0 ? "lab-light on" : "lab-light"} aria-hidden="true">●</span>
                )
                return (
                  <tr key={`${scan.finishedAt ?? index}-${index}`}>
                    <td data-label="Scan finished"><span>{dateTime(scan.finishedAt)}</span><small>{scan.interval.toUpperCase()} · {timeOfDay(scan.finishedAt)} UTC</small></td>
                    <td data-label="Status">
                      <span className={`status-pill ${scan.status === "ok" ? "open" : "closed"}`}>{scan.status.toUpperCase()}</span>
                      {scan.error ? <small>{scan.error}</small> : null}
                    </td>
                    <td data-label="Setup lights">
                      <span>{dot(lights.sweep)} SWEEP {lights.sweep}/9</span>
                      <small>{dot(lights.scan)} BOS/CHOCH {lights.scan}/9 · {dot(lights.signal)} SIGNAL {lights.signal}/9</small>
                    </td>
                    <td data-label="Valid setups">{validLabels.length ? validLabels.join(" · ") : "— none —"}</td>
                    <td data-label="Rejection reason">
                      {scan.status !== "ok"
                        ? scan.error ?? "Scan failed — see status"
                        : validLabels.length
                          ? "Trade setup(s) recorded in the journal above"
                          : firstReason ?? "No setup passed — see latest rejection table above"}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="strategy-empty">No recent {interval.toUpperCase()} scans recorded yet. Claimed scans appear here every 15 minutes with their confluence lights and rejection reasons.</div>
      )}
    </>
  )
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
    <td data-label="Replay">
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
  // Scale-out open rows: banked legs already realized + remaining mark.
  const banked = position.exit_mode === "scale_out" ? (position.realized_pnl ?? 0) : 0
  const pnl = position.status === "closed" ? position.pnl : position.status === "open" ? openPnl + banked : null
  const r = paperRowR(position)
  const account = STRATEGIES.find((spec) => spec.id === position.strategy_id)?.account
  return { pnl, r, accountLabel: `A${String(account ?? "?").padStart(2, "0")}` }
}

function paperTableRows(positions: PaperPositionRow[]): string[][] {
  const header = ["Account", "Signal (UTC)", "Status", "Entry / levels", "Exit / mark", "Exit price", "Scale-out legs", "R", "P&L", "Best exit time", "Best exit price", "Best P&L", "Best R", "Worst exit time", "Worst exit price", "Worst P&L", "Worst R"]
  const rows = positions.slice(0, 150).map((position) => {
    const { pnl, r, accountLabel } = paperMetrics(position)
    return [
      `${accountLabel} · ${position.strategy_name}`,
      `${dateTime(position.signal_time)} · ${position.direction.toUpperCase()}`,
      position.status.toUpperCase(),
      position.entry_price == null
        ? "Awaiting next candle"
        : `${number(position.entry_price)} · ${levelsLine(position)}`,
      position.status === "closed"
        ? dateTime(position.exit_time)
        : position.status === "open"
          ? `${number(position.mark_price)} · ${position.exit_reason ?? "mark-to-market"}`
          : "— · not activated",
      position.status === "closed"
        ? number(position.exit_price)
        : position.status === "open"
          ? number(position.mark_price)
          : "—",
      legsSummary(position),
      r == null ? "—" : `${number(r, 2)}R`,
      money(pnl),
      ...bestExitTableValues(position),
      ...worstExitTableValues(position),
    ]
  })
  return [header, ...rows]
}

function tradeTableRows(trades: BacktestTrade[]): string[][] {
  const ordered = [...trades].sort((a, b) => String(b.entry_time).localeCompare(String(a.entry_time))).slice(0, 150)
  const header = ["Signal (UTC)", "Entry (UTC)", "Side", "Entry", "Stop", "Target", "Exit", "Exit price", "Scale-out legs", "Result", "R", "P&L", "Best exit time", "Best exit price", "Best P&L", "Best R", "Worst exit time", "Worst exit price", "Worst P&L", "Worst R"]
  const rows = ordered.map((trade) => [
    dateTime(trade.signal_time),
    dateTime(trade.entry_time),
    trade.direction.toUpperCase(),
    number(trade.entry_price),
    number(trade.stop_price),
    number(trade.target_price),
    trade.status === "closed" ? dateTime(trade.exit_time) : `Open · mark ${number(trade.mark_price)}`,
    trade.status === "closed" ? number(trade.exit_price) : `mark ${number(trade.mark_price)}`,
    legsSummary(trade),
    trade.status === "open" ? "OPEN" : (trade.exit_reason?.toUpperCase() ?? "—"),
    `${number(trade.pnl_r ?? trade.unrealized_r, 2)}R`,
    money(trade.pnl ?? trade.unrealized_pnl),
    ...bestExitTableValues(trade),
    ...worstExitTableValues(trade),
  ])
  return [header, ...rows]
}

function BacktestTradeRows({
  trades,
  interval,
  replayEnabled = true,
  replayReason = "Replay is unavailable for this row's recorded provider",
  onReplay,
}: {
  trades: BacktestTrade[]
  interval: string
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
            <tr><th>Signal → entry</th><th>Side</th><th>Entry / levels</th><th>Exit</th><th>Exit price</th><th>Scale-out legs</th><th>Result</th><th>R</th><th>P&amp;L</th><th>Best exit time</th><th>Best exit price</th><th>Best P&amp;L</th><th>Best R</th><th>Worst exit time</th><th>Worst exit price</th><th>Worst P&amp;L</th><th>Worst R</th><th>Replay</th></tr>
          </thead>
          <tbody>
            {ordered.map((trade) => (
              <tr key={trade.setup_key}>
                <td data-label="Signal → entry"><span>{dateTime(trade.signal_time)}</span><small>→ {dateTime(trade.entry_time)}</small></td>
                <td data-label="Side"><span className={`direction-pill ${trade.direction}`}>{trade.direction.toUpperCase()}</span></td>
                <td data-label="Entry / levels"><span>{number(trade.entry_price)}</span><small>{levelsLine(trade)}</small></td>
                <td data-label="Exit"><span>{trade.status === "closed" ? dateTime(trade.exit_time) : `Open · mark ${number(trade.mark_price)}`}</span><small>{trade.exit_reason ?? `${number(trade.quantity, 6)} XAU`}</small></td>
                <td data-label="Exit price">{trade.status === "closed" ? number(trade.exit_price) : `mark ${number(trade.mark_price)}`}</td>
                <td data-label="Scale-out legs"><span>{legsSummary(trade)}</span></td>
                <td data-label="Result"><span className={`outcome-text ${trade.status === "open" ? "open" : (trade.pnl ?? 0) >= 0 ? "win" : "loss"}`}>{trade.status === "open" ? "OPEN" : trade.exit_reason?.toUpperCase()}</span></td>
                <td data-label="R" className={(trade.pnl_r ?? trade.unrealized_r) >= 0 ? "positive" : "negative"}>{number(trade.pnl_r ?? trade.unrealized_r, 2)}R</td>
                <td data-label="P&L" className={(trade.pnl ?? trade.unrealized_pnl) >= 0 ? "positive" : "negative"}>{money(trade.pnl ?? trade.unrealized_pnl)}</td>
                <BestExitCells trade={trade} />
                <WorstExitCells trade={trade} />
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
                      dataSymbol: "XAU/USD",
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
                      exitMode: trade.exit_mode,
                      initialStopPrice: trade.initial_stop_price ?? trade.stop_price,
                      currentStopPrice: trade.current_stop_price ?? trade.stop_price,
                      leg1TargetPrice: trade.leg1_target_price,
                      leg2TargetPrice: trade.leg2_target_price,
                      leg3TargetPrice: trade.leg3_target_price,
                      legs: toReplayLegs(trade.legs),
                      stopAdjustments: toReplayAdjustments(trade.stop_adjustments),
                    })
                  }
                />
              </tr>
            ))}
          </tbody>
        </table>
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
            <tr><th>Account</th><th>Signal</th><th>Status</th><th>Entry / levels</th><th>Exit / mark</th><th>Exit price</th><th>Scale-out legs</th><th>R</th><th>P&amp;L</th><th>Best exit time</th><th>Best exit price</th><th>Best P&amp;L</th><th>Best R</th><th>Worst exit time</th><th>Worst exit price</th><th>Worst P&amp;L</th><th>Worst R</th><th>Replay</th></tr>
          </thead>
          <tbody>
            {positions.map((position) => {
              const { pnl, r, accountLabel } = paperMetrics(position)
              return (
                <tr key={position.id ?? position.setup_key}>
                  <td data-label="Account"><span>{accountLabel}</span><small>{position.strategy_name}</small></td>
                  <td data-label="Signal"><span>{dateTime(position.signal_time)}</span><small className={position.direction}>{position.direction.toUpperCase()}</small></td>
                  <td data-label="Status"><span className={`status-pill ${position.status}`}>{position.status.toUpperCase()}</span></td>
                  <td data-label="Entry / levels"><span>{position.entry_price == null ? "Awaiting next candle" : number(position.entry_price)}</span><small>{position.entry_price == null ? `ATR ${number(position.atr)}` : levelsLine(position)}</small></td>
                  <td data-label="Exit / mark"><span>{position.status === "closed" ? dateTime(position.exit_time) : position.status === "open" ? number(position.mark_price) : "—"}</span><small>{position.exit_reason ?? (position.status === "open" ? "mark-to-market" : "not activated")}</small></td>
                  <td data-label="Exit price">{position.status === "closed" ? number(position.exit_price) : position.status === "open" ? number(position.mark_price) : "—"}</td>
                  <td data-label="Scale-out legs"><span>{legsSummary(position)}</span></td>
                  <td data-label="R" className={(r ?? 0) >= 0 ? "positive" : "negative"}>{r == null ? "—" : `${number(r)}R`}</td>
                  <td data-label="P&L" className={(pnl ?? 0) >= 0 ? "positive" : "negative"}>{money(pnl)}</td>
                  <BestExitCells trade={position} />
                  <WorstExitCells trade={position} />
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
                        exitMode: position.exit_mode,
                        initialStopPrice: position.initial_stop_price ?? position.stop_price,
                        currentStopPrice: position.current_stop_price ?? position.stop_price,
                        leg1TargetPrice: position.leg1_target_price,
                        leg2TargetPrice: position.leg2_target_price,
                        leg3TargetPrice: position.leg3_target_price,
                        legs: toReplayLegs(position.legs),
                        stopAdjustments: toReplayAdjustments(position.stop_adjustments),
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

/** Realized-equity sparkline from the selected account's own trades. */
function EquityCurve({ trades }: { trades: BacktestTrade[] }) {
  const closed = trades
    .filter((trade) => trade.status === "closed" && trade.exit_time)
    .sort((a, b) => String(a.exit_time).localeCompare(String(b.exit_time)))
  const openTrade = trades.find((trade) => trade.status === "open")
  const points: number[] = [STARTING_EQUITY]
  let equity = STARTING_EQUITY
  for (const trade of closed) {
    equity += trade.pnl ?? 0
    points.push(equity)
  }
  const endEquity = equity + (openTrade?.unrealized_pnl ?? 0)
  if (openTrade) points.push(endEquity)
  if (points.length < 2) {
    return <p className="strategy-empty">No closed trades in this run — no equity curve yet.</p>
  }
  const min = Math.min(...points, STARTING_EQUITY)
  const max = Math.max(...points, STARTING_EQUITY)
  const span = max - min || 1
  const width = 760
  const height = 170
  const pad = 10
  const x = (i: number) => pad + (i / (points.length - 1)) * (width - pad * 2)
  const y = (v: number) => height - pad - ((v - min) / span) * (height - pad * 2)
  const line = points.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ")
  return (
    <div className="lab-equity">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`Realized equity curve, ${closed.length} closed trades`}>
        <line x1={pad} x2={width - pad} y1={y(STARTING_EQUITY)} y2={y(STARTING_EQUITY)} className="lab-equity-base" />
        <polyline points={line} className="lab-equity-line" fill="none" />
        <circle cx={x(points.length - 1)} cy={y(points[points.length - 1])} r="4" className="lab-equity-dot" />
      </svg>
      <div className="lab-equity-meta">
        <span>{money(endEquity - STARTING_EQUITY)} total curve P&amp;L</span>
        <span>peak {money(max - STARTING_EQUITY)} · trough {money(min - STARTING_EQUITY)}</span>
      </div>
    </div>
  )
}

export default function StrategyLab({ lab, configured, preview = false }: Props) {
  const router = useRouter()
  const [tf, setTf] = useState<LabInterval>("1h")
  const [fromDate, setFromDate] = useState("")
  const [toDate, setToDate] = useState("")
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; message: string } | null>(null)
  const [spotResult, setSpotResult] = useState<SpotBacktestSuccess | null>(null)
  // Mirrors the server's 30s compute-only cooldown so repeat presses wait
  // politely (countdown on the button) instead of hitting a 429 error.
  const [coolUntil, setCoolUntil] = useState(0)
  const [nowTick, setNowTick] = useState(() => Date.now())
  useEffect(() => {
    if (!coolUntil) return
    const id = window.setInterval(() => {
      const now = Date.now()
      setNowTick(now)
      if (now >= coolUntil) window.clearInterval(id)
    }, 250)
    return () => window.clearInterval(id)
  }, [coolUntil])
  const coolSecs = coolUntil ? Math.max(0, Math.ceil((coolUntil - nowTick) / 1000)) : 0
  const [tab, setTab] = useState<"backtest" | "forward">("backtest")
  const [exitMode, setExitMode] = useState<RunExitMode>("auto")
  const [selectedId, setSelectedId] = useState(STRATEGIES[0].id)
  const [showAllClosed, setShowAllClosed] = useState(false)
  const [showAllBt, setShowAllBt] = useState(false)
  const [replay, setReplay] = useState<ReplayTrade | null>(null)

  // Deep link: /#strategy-lab-spot scrolls to the Lab.
  useEffect(() => {
    if (window.location.hash === "#strategy-lab-spot") {
      document.getElementById("strategy-lab")?.scrollIntoView({ behavior: "smooth", block: "start" })
    }
  }, [])

  function switchTimeframe(iv: LabInterval) {
    setTf(iv)
    setSpotResult(null)
    setShowAllClosed(false)
    setShowAllBt(false)
  }

  const scan = lab.scans.find((s) => s.interval === tf)
  const openPositions = useMemo(
    () => lab.positions.filter((p) => p.interval === tf && (p.status === "open" || p.status === "pending")),
    [lab.positions, tf],
  )
  const closedPositions = useMemo(
    () =>
      lab.positions
        .filter((p) => p.interval === tf && p.status === "closed")
        .sort((a, b) => String(b.signal_time).localeCompare(String(a.signal_time))),
    [lab.positions, tf],
  )
  const closedShown = showAllClosed ? closedPositions : closedPositions.slice(0, RECENT_CLOSED)
  const expiredCount = lab.positions.filter((p) => p.interval === tf && p.status === "expired").length

  // Displayed backtest rows: a just-finished run wins; otherwise the latest
  // saved run for the selected timeframe (already on another device too).
  const displayRows = useMemo<StrategyBacktestRow[]>(() => {
    if (spotResult && spotResult.interval === tf) {
      return spotResult.backtests.map((row) =>
        ({
          ...(row as unknown as StrategyBacktestRow),
          symbol: "XAU/USD",
          interval: tf,
          source: "spot",
          provider: "ctrader",
          candle_count: spotResult.candleCount,
          first_candle: spotResult.firstCandle,
          last_candle: spotResult.lastCandle,
          run_at: spotResult.savedAt ?? spotResult.lastCandle,
        }) as StrategyBacktestRow,
      )
    }
    return lab.backtestRuns[tf]
  }, [spotResult, tf, lab.backtestRuns])

  const selectedRow = displayRows.find((row) => row.strategy_id === selectedId) ?? displayRows[0]
  const selectedClosed = selectedRow?.summary.closed_trades ?? 0
  const notEnoughTrades = Boolean(selectedRow) && selectedClosed < MIN_RANK_TRADES
  const replayEnabledForSelected = Boolean(
    spotResult || selectedRow?.assumptions?.provider === "ctrader",
  )
  const range = lab.candleRanges[tf]
  const selectedTradesSorted = useMemo(
    () =>
      selectedRow
        ? [...selectedRow.trades].sort((a, b) => String(b.entry_time).localeCompare(String(a.entry_time)))
        : [],
    [selectedRow],
  )
  const btTradesShown = showAllBt ? selectedTradesSorted : selectedTradesSorted.slice(0, RECENT_BT_TRADES)

  async function runSpotBacktest() {
    if (busy || coolUntil > Date.now()) return
    const startedAt = Date.now()
    setBusy(true)
    setFeedback(null)
    const payload: Record<string, string> = { interval: tf, exit_mode: exitMode }
    if (fromDate) payload.from = `${fromDate}T00:00:00.000Z`
    if (toDate) {
      const end = new Date(`${toDate}T00:00:00.000Z`)
      end.setUTCDate(end.getUTCDate() + 1) // inclusive last day -> exclusive end
      payload.to = end.toISOString()
    }
    const post = async (withAdminKey: boolean) => {
      const init: RequestInit = {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }
      const response = withAdminKey
        ? await fetchWithStrategyAdmin("/api/backtest-spot", init)
        : await fetch("/api/backtest-spot", init)
      const result = await response.json().catch(() => null)
      return { response, result }
    }
    try {
      let { response, result } = await post(false)
      if (response.ok && result?.ok && result.saveSkipped === "admin-required") {
        // Compute-only answer: ask for the key once and retry so the run saves.
        const computed = result as SpotBacktestSuccess
        try {
          const retry = await post(true)
          if (retry.response.ok && retry.result?.ok) {
            response = retry.response
            result = retry.result
          } else if (retry.response.status === 429) {
            const wait = typeof retry.result?.retryAfter === "number" ? retry.result.retryAfter : 30
            setSpotResult(computed)
            setCoolUntil(Date.now() + wait * 1000)
            setFeedback({ error: false, message: `Results computed (not saved yet) — saving is rate-limited; press Run again in ${wait}s and the save will go through.` })
            return
          } else {
            setSpotResult(computed)
            setFeedback({ error: true, message: `Computed, but saving failed: ${retry.result?.error ?? `HTTP ${retry.response.status}`} — the results below are NOT saved.` })
            return
          }
        } catch (cause) {
          if (cause instanceof AdminKeyCancelledError) {
            setSpotResult(result as SpotBacktestSuccess)
            setCoolUntil(startedAt + 30_000)
            setFeedback({ error: false, message: "Save cancelled — showing the computed results (not saved)." })
            return
          }
          throw cause
        }
      }
      if (!response.ok || !result?.ok) {
        if (response.status === 429) {
          const wait = typeof result?.retryAfter === "number" ? result.retryAfter : 30
          setCoolUntil(Date.now() + wait * 1000)
          setFeedback({ error: false, message: `A backtest just ran — please wait ${wait}s, then press Run again.` })
        } else {
          setFeedback({ error: true, message: result?.error ?? `Backtest failed (HTTP ${response.status})` })
        }
      } else {
        const done = result as SpotBacktestSuccess
        setSpotResult(done)
        if (done.backtests[0]?.strategy_id) setSelectedId(done.backtests[0].strategy_id)
        const runLabel = done.runId ? ` · run ${done.runId.slice(0, 8)}` : ""
        if (done.saved && done.existing) {
          setFeedback({ error: false, message: `✓ Identical backtest already saved${runLabel} — showing the saved run; nothing was overwritten (${done.candleCount} candles).` })
        } else if (done.saved) {
          setFeedback({ error: false, message: `✓ Backtest saved${runLabel} · ${done.backtests.length} accounts · ${done.candleCount} candles · ${done.seconds ?? "—"}s` })
        } else if (done.saveError) {
          setFeedback({ error: true, message: `Computed, but NOT saved: ${done.saveError}` })
        } else {
          setFeedback({ error: false, message: done.saveSkipped === "admin-not-configured"
            ? `✓ Backtest complete · ${done.candleCount} candles · NOT saved (STRATEGY_ADMIN_KEY is not configured on the server)`
            : `✓ Backtest complete · ${done.candleCount} candles · NOT saved (admin key required to save)` })
        }
        setCoolUntil(startedAt + 30_000)
        router.refresh()
      }
    } catch (cause) {
      setFeedback(
        cause instanceof AdminKeyCancelledError
          ? { error: false, message: cause.message }
          : { error: true, message: String(cause) },
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="strategy-lab" id="strategy-lab" aria-labelledby="strategy-lab-title">
      <div className="strategy-lab-head">
        <div>
          <span className="strategy-kicker">STRATEGY LAB // XAU/USD SPOT</span>
          <h2 id="strategy-lab-title">Which rules actually make money?</h2>
          <p>
            Spot backtesting and spot forward testing only. GC=F futures data stays in the
            database for reference — the Lab never backtests it and never trades it.
          </p>
        </div>
        {preview ? <span className="lab-preview-chip" title="Local preview with fixture data — production shows live database values">Preview fixtures — not live data</span> : null}
      </div>

      {!configured && !preview ? <div className="strategy-empty">Configure Supabase to run and store spot strategy results.</div> : null}
      {lab.error ? <div className="strategy-empty">Some Lab data failed to load: {lab.error}</div> : null}

      {/* 1 — Status bar */}
      <div className="lab-statusbar" aria-label="Market and scan status">
        <div className="lab-stat">
          <span className="lab-stat-label">XAU/USD spot</span>
          <strong className="lab-stat-value">
            {lab.price != null ? money(lab.price).replace(/^\+/, "") : lab.lastCandleClose != null ? `${number(lab.lastCandleClose)} (last close)` : "—"}
          </strong>
          <small>{lab.priceProvider ?? "—"}{lab.priceAt ? ` · ${dateTime(lab.priceAt)} UTC` : ""}</small>
        </div>
        <div className="lab-stat">
          <span className="lab-stat-label">Last closed 1H candle</span>
          <strong className="lab-stat-value">{lab.lastCandleAt ? `${dateTime(lab.lastCandleAt)} UTC` : "—"}</strong>
          <small>
            close {lab.lastCandleClose != null ? number(lab.lastCandleClose) : "—"}
            {lab.lastM1At ? ` · 1m tail ${timeOfDay(lab.lastM1At)} UTC` : ""}
          </small>
        </div>
        <div className="lab-stat">
          <span className="lab-stat-label">{tf.toUpperCase()} last scan</span>
          <strong className="lab-stat-value">
            {scan ? (scan.status === "ok" ? timeOfDay(scan.finishedAt) : `${scan.status}${scan.error ? `: ${scan.error}` : ""}`) : "no scan yet"}
          </strong>
          <small>{scan ? `checked ${timeOfDay(scan.lastPingAt ?? scan.finishedAt)} UTC · next check ~${timeOfDay(nextCheckAt(scan))} UTC` : "—"}</small>
        </div>
        <div className="lab-stat">
          <span className="lab-stat-label">Available candles</span>
          <strong className="lab-stat-value">{range.count} · {tf.toUpperCase()}</strong>
          <small>{dateTime(range.first)} → {dateTime(range.last)} UTC</small>
        </div>
      </div>
      {lab.warnings.length ? (
        <div className="lab-warnings" role="alert">
          {lab.warnings.map((warning) => <p key={warning}>⚠ {warning}</p>)}
        </div>
      ) : null}

      {/* 2 — One timeframe for the whole page */}
      <div className="lab-tf-row">
        <div className="lab-tf-switch" role="tablist" aria-label="Timeframe">
          {(["1h", "4h"] as const).map((iv) => (
            <button
              key={iv}
              type="button"
              role="tab"
              aria-selected={tf === iv}
              className={tf === iv ? "active" : ""}
              onClick={() => switchTimeframe(iv)}
            >
              {iv.toUpperCase()}
            </button>
          ))}
        </div>
        <span className="lab-note">
          One timeframe at a time — accounts, journal, rejections and backtest below all follow this switch.
        </span>
      </div>

      {/* 3 — Tab switch: Backtest Lab | Forward Testing (Paper Journal) */}
      <div className="lab-tabs" role="tablist" aria-label="Strategy Lab sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "backtest"}
          className={tab === "backtest" ? "active" : ""}
          onClick={() => setTab("backtest")}
        >
          Backtest Lab
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "forward"}
          className={tab === "forward" ? "active" : ""}
          onClick={() => setTab("forward")}
        >
          Forward Testing (Paper Journal)
        </button>
      </div>

      {/* 3 — Forward test */}
      {tab === "forward" ? (
      <div className="lab-section">
        <div className="history-head">
          <div>
            <strong>Forward test — {tf.toUpperCase()} spot paper journal</strong>
            <span>Live scan-sampled setups on cTrader spot candles; pending rows activate only on the immediate next candle.</span>
          </div>
          <span>{openPositions.filter((p) => p.status === "open").length} open · {openPositions.filter((p) => p.status === "pending").length} pending · {closedPositions.length} closed{expiredCount ? ` · ${expiredCount} expired` : ""}</span>
        </div>

        <h4 className="lab-subhead">Accounts ({tf.toUpperCase()})</h4>
        <div className="lab-accts" aria-label={`${tf} paper account equity`}>
          {STRATEGIES.map((spec) => {
            const account = lab.accounts.find((row) => row.strategy_id === spec.id && row.interval === tf)
            const openPnl = lab.positions
              .filter((p) => p.strategy_id === spec.id && p.interval === tf && p.status === "open")
              .reduce((sum, p) => sum + unrealizedPaperPnl(p), 0)
            const realized = account ? account.realized_equity - STARTING_EQUITY : null
            const bankedOpen = lab.positions
              .filter((p) => p.strategy_id === spec.id && p.interval === tf && p.status === "open" && p.exit_mode === "scale_out")
              .reduce((sum, p) => sum + (p.realized_pnl ?? 0), 0)
            const equity = account ? account.realized_equity + openPnl + bankedOpen : null
            return (
              <div className="lab-acct" key={spec.id} title={`${spec.name} — ${spec.description}`}>
                <span>A{String(spec.account).padStart(2, "0")} · {spec.name}</span>
                <strong className={(equity ?? STARTING_EQUITY) >= STARTING_EQUITY ? "positive" : "negative"}>{account ? money(equity) : "—"}</strong>
                <small>{account ? `equity · ${money(realized)} realized · ${money(openPnl + bankedOpen)} open · ${account.closed_trades} closed` : "no account state yet"}</small>
              </div>
            )
          })}
        </div>

        <h4 className="lab-subhead">Open trades</h4>
        {openPositions.length ? (
          <PaperPositionRows positions={openPositions} onReplay={setReplay} />
        ) : (
          <div className="strategy-empty">No open {tf.toUpperCase()} XAU/USD spot positions right now. New setups appear here after the next scan — zero open trades is a result, not missing data.</div>
        )}

        <h4 className="lab-subhead">Closed trades (recent)</h4>
        {closedPositions.length ? (
          <>
            <PaperPositionRows positions={closedShown} onReplay={setReplay} />
            {closedPositions.length > RECENT_CLOSED ? (
              <button type="button" className="strategy-card-select lab-showall" onClick={() => setShowAllClosed((v) => !v)}>
                {showAllClosed ? "Show less" : `Show all ${closedPositions.length} closed trades`}
              </button>
            ) : null}
          </>
        ) : (
          <div className="strategy-empty">No closed {tf.toUpperCase()} XAU/USD spot trades yet. The journal only records setups from live scans going forward — history is never invented.</div>
        )}

        <h4 className="lab-subhead">Why the latest setups were rejected</h4>
        <p className="lab-note" style={{ margin: "0 14px 8px" }}>
          {scan
            ? `Latest ${tf.toUpperCase()} scan finished ${timeOfDay(scan.finishedAt)} UTC (${scan.status}) · signal bar ${dateTime(scan.setups[0]?.signal_time)} UTC`
            : `No ${tf.toUpperCase()} scan recorded yet`}
        </p>
        {scan?.setups.length ? (
          <div className="strategy-table-scroll">
            <table className="strategy-table">
              <thead><tr><th>Account</th><th>Strategy</th><th>Direction</th><th>Result</th><th>Reason</th></tr></thead>
              <tbody>
                {scan.setups.map((setup) => (
                  <tr key={setup.setup_key}>
                    <td data-label="Account">A{String(setup.account).padStart(2, "0")}</td>
                    <td data-label="Strategy">{setup.strategy_name}</td>
                    <td data-label="Direction">{setup.direction ? <span className={`direction-pill ${setup.direction}`}>{setup.direction.toUpperCase()}</span> : "—"}</td>
                    <td data-label="Result">{setup.valid ? <span className="lab-valid">VALID</span> : <span className="lab-invalid">REJECTED</span>}</td>
                    <td data-label="Reason">{setup.valid ? "All checks passed — recorded in the journal above" : setup.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="strategy-empty">No setups stored for this timeframe yet. They are recorded by every scan from now on.</div>
        )}
        <ScanMonitor scans={lab.scanHistory?.[tf] ?? []} interval={tf} />
      </div>
      ) : null}

      {/* 4 — Backtest */}
      {tab === "backtest" ? (
      <div className="lab-section">
        <div className="history-head">
          <div>
            <strong>Backtest — {tf.toUpperCase()} XAU/USD spot (cTrader)</strong>
            <span>Hypothetical walk-forward run of the same 9 rules over saved cTrader spot candles. Every run is stored immutably with its trades, range, rules and candles; re-running identical data returns the saved run.</span>
          </div>
          <span>{displayRows.length ? `${displayRows[0]?.candle_count ?? 0} candles` : "not run yet"}</span>
        </div>

        <div className="lab-controls">
          <label className="lab-date">
            <span>From</span>
            <input
              type="date"
              value={fromDate}
              min={range.first?.slice(0, 10)}
              max={range.last?.slice(0, 10)}
              onChange={(e) => setFromDate(e.target.value)}
            />
          </label>
          <label className="lab-date">
            <span>To</span>
            <input
              type="date"
              value={toDate}
              min={range.first?.slice(0, 10)}
              max={range.last?.slice(0, 10)}
              onChange={(e) => setToDate(e.target.value)}
            />
          </label>
          <div className="lab-exitmode" role="radiogroup" aria-label="Execution mode">
            <span>Execution mode</span>
            <button
              type="button"
              role="radio"
              aria-checked={exitMode === "auto"}
              className={exitMode === "auto" ? "active" : ""}
              onClick={() => { setExitMode("auto"); setSpotResult(null) }}
              title="Per-strategy optimal profiles: baseline/high-frequency accounts scale out; high-confluence accounts ride the fixed target"
            >
              Auto · Per-Strategy Optimal
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={exitMode === "fixed"}
              className={exitMode === "fixed" ? "active" : ""}
              onClick={() => { setExitMode("fixed"); setSpotResult(null) }}
            >
              Fixed Target (2R)
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={exitMode === "scale_out"}
              className={exitMode === "scale_out" ? "active" : ""}
              onClick={() => { setExitMode("scale_out"); setSpotResult(null) }}
            >
              Scale-Out (1R / 2R / 3R + trailing SL)
            </button>
          </div>
          <button type="button" className="backtest-button" onClick={runSpotBacktest} disabled={busy || coolSecs > 0}>
            {busy ? "Running backtest…" : coolSecs > 0 ? `Wait ${coolSecs}s to run again` : `Run ${tf.toUpperCase()} backtest`}
          </button>
        </div>
        {busy ? (
          <div className="lab-progress" role="status" aria-label="Backtest running">
            <div className="lab-progress-bar" />
            <span>Computing on cTrader spot candles — up to about 4 minutes for the longest ranges. If saving asks for the admin key, enter it when prompted.</span>
          </div>
        ) : null}
        {feedback ? (
          <div className={`backtest-feedback ${feedback.error ? "error" : "ok"}`} role={feedback.error ? "alert" : "status"}>
            {feedback.message}
          </div>
        ) : null}

        {displayRows.length ? (
          <>
            <div className="backtest-meta">
              <span>Run {dateTime(displayRows[0]?.run_at)} UTC</span>
              <span>{displayRows[0]?.candle_count ?? 0} candles · {tf.toUpperCase()}</span>
              <span>{dateTime(displayRows[0]?.first_candle)} → {dateTime(displayRows[0]?.last_candle)} UTC</span>
              <span>provider: cTrader (database)</span>
              <span>exit mode: {spotResult?.exitMode ?? (displayRows[0]?.assumptions as { exit_mode?: string } | undefined)?.exit_mode ?? (((displayRows[0]?.trades?.[0] as { exit_mode?: string } | undefined)?.exit_mode) ?? "fixed")}</span>
              {spotResult && !spotResult.saved ? <span className="lab-unsaved">Not saved — admin key required to save</span> : null}
              <span>available history: {range.count} candles ({dateTime(range.first)} → {dateTime(range.last)} UTC)</span>
            </div>
            <div className="strategy-table-scroll">
              <table className="strategy-table">
                <thead><tr><th>Account</th><th>Closed / open</th><th>Net P&amp;L</th><th>Open P&amp;L</th><th>Total P&amp;L</th><th>Win rate</th><th>Profit factor</th><th>Max DD</th><th /></tr></thead>
                <tbody>
                  {STRATEGIES.map((spec) => {
                    const row = displayRows.find((r) => r.strategy_id === spec.id)
                    const summary = row?.summary
                    const total = (summary?.net_pnl ?? 0) + (summary?.open_unrealized_pnl ?? 0)
                    const enough = (summary?.closed_trades ?? 0) >= MIN_RANK_TRADES
                    const shownExitModeRaw = spotResult?.exitMode ?? (row?.assumptions as { exit_mode?: string } | undefined)?.exit_mode
                    const shownExitMode: RunExitMode = shownExitModeRaw === "scale_out" || shownExitModeRaw === "auto" ? shownExitModeRaw : "fixed"
                    const profileMode = resolveRunExitMode(spec.id, shownExitMode)
                    return (
                      <tr key={spec.id} className={selectedId === spec.id ? "is-selected" : ""}>
                        <td data-label="Account">A{String(spec.account).padStart(2, "0")} · {spec.name} <span className={`lab-profile-badge mode-${profileMode}`} title={profileMode === "scale_out" ? "Scale-out exits: 50% @ +1R (stop to -0.5R), 25% @ +2R (stop to break-even), 25% runner @ +3R" : "Fixed target: full position to +2R"}>{profileMode === "scale_out" ? "[Scale-Out]" : "[Fixed 2R]"}</span></td>
                        <td data-label="Closed / open">{row ? `${summary?.closed_trades ?? 0} / ${summary?.open_trades ?? 0}` : "—"}</td>
                        <td data-label="Net P&L" className={(summary?.net_pnl ?? 0) >= 0 ? "positive" : "negative"}>{row ? money(summary?.net_pnl) : "—"}</td>
                        <td data-label="Open P&L" className={(summary?.open_unrealized_pnl ?? 0) >= 0 ? "positive" : "negative"}>{row ? money(summary?.open_unrealized_pnl) : "—"}</td>
                        <td data-label="Total P&L" className={total >= 0 ? "positive" : "negative"}>{row ? money(total) : "—"}</td>
                        <td data-label="Win rate">{row ? `${number(summary?.win_rate)}%` : "—"}</td>
                        <td data-label="Profit factor">{row ? (summary?.gross_loss === 0 && (summary?.gross_profit ?? 0) > 0 ? "∞" : summary?.profit_factor == null ? "—" : summary.profit_factor.toFixed(2)) : "—"}</td>
                        <td data-label="Max DD">{row ? `${number(summary?.max_drawdown_pct)}%` : "—"}</td>
                        <td data-label="Trades">
                          {row ? (
                            <span className="lab-trades-cell">
                              <button type="button" className="strategy-card-select" onClick={() => setSelectedId(spec.id)}>Trades</button>
                              {enough ? null : <span className="lab-notenough-badge">not enough trades</span>}
                            </span>
                          ) : "—"}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>

            {selectedRow ? (
              <>
                <div className="history-head">
                  <div>
                    <strong>A{String(selectedRow.account ?? STRATEGIES.find((s) => s.id === selectedRow.strategy_id)?.account ?? "?")} · {selectedRow.strategy_name}</strong>
                    <span>XAU/USD spot · hypothetical positions from the saved backtest run</span>
                  </div>
                  <span>{selectedRow.trades.length} trades</span>
                </div>
                {notEnoughTrades ? (
                  <div className="lab-notenough" role="status">
                    Not enough trades yet: {selectedClosed} closed, needs at least {MIN_RANK_TRADES}. The raw numbers below are shown anyway — nothing is hidden, but this is not a result to rank yet.
                  </div>
                ) : null}
                <div className="lab-metrics">
                  <div className="lab-metric">
                    <span>Net P&amp;L</span>
                    <strong className={selectedRow.summary.net_pnl >= 0 ? "positive" : "negative"}>{money(selectedRow.summary.net_pnl)}</strong>
                  </div>
                  <div className="lab-metric">
                    <span>Total P&amp;L (incl. open)</span>
                    <strong className={selectedRow.summary.net_pnl + selectedRow.summary.open_unrealized_pnl >= 0 ? "positive" : "negative"}>
                      {money(selectedRow.summary.net_pnl + selectedRow.summary.open_unrealized_pnl)}
                    </strong>
                  </div>
                  <div className="lab-metric">
                    <span>Win rate</span>
                    <strong>{number(selectedRow.summary.win_rate)}% of {selectedClosed} closed</strong>
                  </div>
                  <div className="lab-metric">
                    <span>Max drawdown</span>
                    <strong>{number(selectedRow.summary.max_drawdown_pct)}%</strong>
                    <small>includes open mark-to-market</small>
                  </div>
                  <div className="lab-metric">
                    <span>Closed trades</span>
                    <strong>{selectedClosed} closed · {selectedRow.summary.open_trades} open</strong>
                  </div>
                </div>
                <EquityCurve trades={selectedRow.trades} />
                {selectedRow.trades.length ? (
                  <>
                    <BacktestTradeRows
                      trades={btTradesShown}
                      interval={tf}
                      replayEnabled={replayEnabledForSelected}
                      replayReason="Replay unavailable: this saved run has no cTrader provider evidence"
                      onReplay={setReplay}
                    />
                    {selectedTradesSorted.length > RECENT_BT_TRADES ? (
                      <button type="button" className="strategy-card-select lab-showall" onClick={() => setShowAllBt((v) => !v)}>
                        {showAllBt ? "Show less" : `Show all ${selectedTradesSorted.length} trades`}
                      </button>
                    ) : null}
                  </>
                ) : (
                  <div className="strategy-empty">No activated positions for this account in the saved range. Zero trades is a result, not fabricated history.</div>
                )}
              </>
            ) : null}
          </>
        ) : (
          <div className="strategy-empty">
            No saved {tf.toUpperCase()} spot backtest yet. Press Run — the result is computed from cTrader candles in the database and saved permanently (trades, range, rules and candles used), so it survives refresh and shows on any device.
          </div>
        )}
      </div>
      ) : null}

      {/* 5 — Rules & explanations (collapsed) */}
      <details className="lab-rules">
        <summary>Rules &amp; explanations</summary>
        <div className="lab-rules-body">
          <div className="backtest-assumptions">
            <span>${STARTING_EQUITY.toLocaleString()} start</span><span>{RISK_PCT * 100}% equity risk</span><span>{STOP_ATRS}× ATR stop</span><span>{TARGET_R}R fixed target</span><span>scale-out: 50% @ +1R → SL −0.5R · 25% @ +2R → SL break-even · 25% runner @ +3R</span><span>next-open entry</span><span>{SLIPPAGE_PCT * 100}% slippage / fill</span><span>stop-first ambiguity</span><span>rank: total P&amp;L · 5+ closed</span><span>drawdown includes open</span>
          </div>
          <p>
            <strong>Freshness rule: {freshnessLabel(tf)}.</strong> A setup is only valid when its confluence lights
            (SCAN / SWEEP / SIGNAL) fired within the last {signalFreshBars(tf)} bars on the {tf.toUpperCase()} timeframe ({tf === "1h" ? "1H = 8 bars (8h); 4H = 2 bars (8h)" : "4H = 2 bars (8h); 1H = 8 bars (8h)"}).
            Older lights are rejected with the reason shown in the Forward Testing tab — a stale signal never becomes a trade.
          </p>
          <p>
            <strong>Entries &amp; exits.</strong> Signals are evaluated on closed candles and filled at the
            next bar&apos;s open plus 0.02% slippage. Size risks 1% of account equity against the
            1.5×ATR stop distance plus the exit-slippage buffer. If one bar touches both stop and
            target, the stop is assumed first. Gaps through a level fill at the slipped open.
          </p>
          <p>
            <strong>Saving.</strong> Every Run stores an immutable copy — trades, date range, rules and the
            exact candles used. Re-running identical data returns the saved run instead of duplicating
            or overwriting it. Saved runs are read from the database, so they appear after a refresh
            and on any device.
          </p>
          <h4 className="lab-subhead">The nine rule accounts</h4>
          <ul className="lab-rule-list">
            {STRATEGIES.map((spec) => (
              <li key={spec.id}>
                <strong>A{String(spec.account).padStart(2, "0")} · {spec.name}</strong>
                <span>{spec.description}</span>
                <small>
                  Needs {spec.min_confluence}/3 agreeing lights
                  {spec.momentum ? " · momentum must match direction" : ""}
                  {spec.ema ? " · EMA20/50 trend filter" : ""}
                  {spec.rsi ? " · RSI 35–65 filter" : ""}
                  {spec.pullback ? " · within 1 ATR of EMA20 (pullback)" : ""}
                </small>
              </li>
            ))}
          </ul>
        </div>
      </details>

      {replay ? <TradeReplayModal trade={replay} onClose={() => setReplay(null)} /> : null}

      <p className="strategy-disclaimer">
        Virtual paper accounts only. No brokerage orders are placed. Backtests are hypothetical, include the
        assumptions above, and do not predict future returns. Rankings use total hypothetical P&amp;L
        (realized + open) and require five closed trades and no analysis errors. The forward journal is
        scan-sampled, not tick-continuous; persistent realized equity and open mark-to-market P&amp;L remain separate.
      </p>
    </section>
  )
}
