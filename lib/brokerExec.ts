/**
 * Broker execution engine — mirrors activated paper positions onto the
 * cTrader DEMO account through the Open API (`lib/ctraderExec.ts`).
 *
 * invoked as a best-effort pass at the end of spot scans
 * (`runSpotScans`), after `save_spot_scan` has committed paper state
 * (activations, scale-out legs, stop moves, closes) transactionally.
 * The paper journal stays the source of truth for fills; this engine
 * translates paper state transitions into broker orders:
 *
 *   - new activation  → market order (fixed: SL+TP@2R; scale-out: SL only)
 *   - scale-out leg fill → partial close (leg volume), then stop amend
 *   - paper close     → close whatever the broker still holds
 *
 * Safety model (all enforced here, fail-closed):
 *   - Kill switch: nothing happens unless CTRADER_EXEC_ENABLED=1.
 *   - Dry-run default: unless CTRADER_EXEC_DRY_RUN=0, the exact intended
 *     payloads are recorded and NOTHING is sent (the client still connects
 *     read-only to prove auth + demo-ness and to use real symbol rules).
 *   - Demo-only: hardcoded demo host in the client, account picked from
 *     the token's non-live accounts, explicit live account refused.
 *   - Bounded blast radius: max open mirrored positions and max new
 *     orders per pass are capped; the first broker error aborts the pass.
 *   - Spot only: futures (GC=F) paper rows are never selected.
 *
 * Dry-run rows never advance broker counters (legs_closed, last stop,
 * broker ids), so flipping CTRADER_EXEC_DRY_RUN=0 replays the same paper
 * transitions as real sends.
 */

import { randomUUID } from "node:crypto"
import {
  CTraderExecError,
  createExecSessionFromEnv,
  parseOrphanExecutionEvent,
  pickExecAccount,
  protocolVolumeForQuantity,
  refreshExecAccessToken,
  roundPriceToDigits,
  tradeSideNumber,
  EXEC_PAYLOAD,
  ORDER_TYPE_MARKET,
  type BrokerPositionInfo,
  type CTraderExecSession,
  type ExecSymbolInfo,
  type SocketFactory,
} from "./ctraderExec"
import { strategyCode } from "./strategies"
import type { BrokerExecutionRow, PaperPositionRow } from "./types"

export const SPOT_PAPER_SYMBOL = "XAU/USD"

// ---------------------------------------------------------------------------
// Config
// ---------------------------------------------------------------------------

export interface BrokerExecConfig {
  enabled: boolean
  dryRun: boolean
  accountId: string | null
  maxNewPerPass: number
  maxOpen: number
  labelPrefix: string
  /** Wall-clock budget for the broker pass; the loop stops starting new
   *  network calls once exceeded so the Vercel function stays under
   *  maxDuration instead of being killed mid-call. */
  timeBudgetMs: number
}

/** Order-send attempts allowed before a paper position fails permanently. */
export const MAX_EXEC_ATTEMPTS = 2
/** A claim older than this is considered stale (pass crashed mid-send) and
 *  can be reclaimed by the next pass. */
export const STALE_CLAIM_MS = 10 * 60 * 1000

function clampIntEnv(raw: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = raw == null ? NaN : Number.parseInt(raw.trim(), 10)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(Math.max(parsed, min), max)
}

export function readBrokerExecConfig(env: Record<string, string | undefined> = process.env): BrokerExecConfig {
  const labelPrefix =
    (env.CTRADER_EXEC_LABEL_PREFIX ?? "").trim().replace(/[^a-zA-Z0-9-]/g, "-").slice(0, 40) || "xau-lab"
  return {
    enabled: env.CTRADER_EXEC_ENABLED?.trim() === "1",
    // Default dry-run: only an explicit "0" sends real (demo) orders.
    dryRun: env.CTRADER_EXEC_DRY_RUN?.trim() !== "0",
    accountId: env.CTRADER_ACCOUNT_ID?.trim() || null,
    maxNewPerPass: clampIntEnv(env.CTRADER_EXEC_MAX_NEW_PER_PASS, 3, 1, 20),
    maxOpen: clampIntEnv(env.CTRADER_EXEC_MAX_OPEN, 12, 1, 50),
    labelPrefix,
    timeBudgetMs: clampIntEnv(env.CTRADER_EXEC_TIME_BUDGET_MS, 45_000, 1_000, 120_000),
  }
}

function sanitizeLabelPart(raw: string | null | undefined, maxLen: number): string {
  return String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen)
}

/**
 * Human-readable descriptor identifying a paper position in the broker's
 * position list: strategy code + timeframe, e.g. "a01-1h" / "a08-4h".
 * Unknown strategies fall back to "unknown-<tf>" so opens are still
 * grouped and traceable instead of unlabeled.
 */
export function paperLabelDescriptor(paper: Pick<PaperPositionRow, "strategy_id" | "interval">): string {
  const code = (strategyCode(paper.strategy_id) ?? "unknown").toLowerCase()
  const timeframe = sanitizeLabelPart(paper.interval, 8) || "tf"
  return `${code}-${timeframe}`
}

/**
 * Broker position label, e.g. "xau-lab-a01-1h-101": prefix + descriptor +
 * paper-journal id. The paper id is the join key back to
 * `broker_executions.paper_position_id` / `paper_positions.id`; the
 * descriptor tells the operator which strategy+timeframe is which.
 */
export function brokerLabel(
  config: Pick<BrokerExecConfig, "labelPrefix">,
  paperPositionId: number | bigint,
  descriptor?: string | null,
): string {
  const part = sanitizeLabelPart(descriptor, 40)
  return part
    ? `${config.labelPrefix}-${part}-${paperPositionId}`.slice(0, 100)
    : `${config.labelPrefix}-${paperPositionId}`
}

// ---------------------------------------------------------------------------
// Planner (pure: paper row + exec row + symbol rules → actions)
// ---------------------------------------------------------------------------

export type PlannedActionKind = "new_order" | "close_leg" | "amend_sltp" | "close_remainder"

export interface PlannedAction {
  kind: PlannedActionKind
  /** Scale-out leg number for close_leg actions, else null. */
  leg: number | null
  /** Broker payload fields except ctidTraderAccountId (added at send). */
  payload: Record<string, unknown>
  volumeCents: number | null
  stopLoss: number | null
  note: string | null
}

export interface ExecPlan {
  actions: PlannedAction[]
  /** When set, no action is taken this pass; the reason is recorded. */
  skipReason: string | null
  /** Paper is closed and the broker side needs nothing (or is dry-run). */
  terminalClosed: boolean
  side: "BUY" | "SELL" | null
  volumeCents: number | null
  entryPrice: number | null
  stopLoss: number | null
  takeProfit: number | null
}

function filledLegs(paper: PaperPositionRow): Array<{ leg: number; quantity: number }> {
  const legs = Array.isArray(paper.legs) ? paper.legs : []
  return legs
    .filter((leg) => leg && leg.exit_time != null && Number.isFinite(leg.leg) && Number.isFinite(leg.quantity))
    .sort((a, b) => a.leg - b.leg)
    .map((leg) => ({ leg: leg.leg, quantity: leg.quantity }))
}

export function planExecActions(args: {
  paper: PaperPositionRow
  exec: BrokerExecutionRow | null
  symbol: ExecSymbolInfo
  /** undefined = not reconciled (dry-run); null = reconciled, absent. */
  brokerPosition: BrokerPositionInfo | null | undefined
  openLiveCount: number
  newOrdersUsedThisPass: number
  config: Pick<BrokerExecConfig, "maxOpen" | "maxNewPerPass" | "labelPrefix">
}): ExecPlan {
  const { paper, exec, symbol, config } = args
  const side: "BUY" | "SELL" = paper.direction === "bearish" ? "SELL" : "BUY"
  const round = (price: number | null | undefined): number | null =>
    price == null || !Number.isFinite(price) ? null : roundPriceToDigits(price, symbol.digits)
  const initialStop = round(paper.initial_stop_price ?? paper.stop_price)
  const base: ExecPlan = {
    actions: [],
    skipReason: null,
    terminalClosed: false,
    side,
    volumeCents: exec?.volume_cents ?? null,
    entryPrice: paper.entry_price ?? null,
    stopLoss: initialStop,
    takeProfit: null,
  }
  const skip = (reason: string): ExecPlan => ({ ...base, skipReason: reason })

  // --- Paper already closed -------------------------------------------------
  if (paper.status === "closed") {
    if (!exec || exec.mode === "dry_run" || !exec.broker_position_id) {
      return { ...base, terminalClosed: true }
    }
    if (args.brokerPosition === undefined) return skip("RECONCILE_UNAVAILABLE")
    if (args.brokerPosition == null) return { ...base, terminalClosed: true }

    // Replay any filled legs that were never acknowledged on the broker
    // (e.g. leg 1 filled and the stop was hit in the SAME candle, so the
    // paper closed before the mirror sent the partial close). The broker
    // still holds the full position, so the partial closes must go out
    // BEFORE the close_remainder, otherwise the whole position closes at
    // the stale (un-amended) stop.
    const actions: PlannedAction[] = []
    for (const leg of filledLegs(paper)) {
      if (leg.leg <= (exec.legs_closed ?? 0)) continue
      const legVol = protocolVolumeForQuantity(leg.quantity, symbol)
      if (legVol.belowMin) continue
      actions.push({
        kind: "close_leg",
        leg: leg.leg,
        payload: {
          positionId: Number(args.brokerPosition.positionId),
          volume: legVol.volumeCents,
        },
        volumeCents: legVol.volumeCents,
        stopLoss: null,
        note: null,
      })
    }
    actions.push({
      kind: "close_remainder",
      leg: null,
      payload: {
        positionId: Number(args.brokerPosition.positionId),
        volume: args.brokerPosition.volumeCents,
      },
      volumeCents: args.brokerPosition.volumeCents,
      stopLoss: null,
      note: null,
    })
    return { ...base, actions }
  }

  if (paper.status !== "open" || paper.entry_price == null || paper.quantity == null || paper.quantity <= 0) {
    return skip("PAPER_NOT_ACTIONABLE")
  }

  const isScaleOut = (paper.exit_mode ?? "fixed") === "scale_out"
  const targetPrice = round(paper.target_price)

  const newOrderAction = (volumeCents: number): PlannedAction => {
    const payload: Record<string, unknown> = {
      symbolId: symbol.symbolId,
      orderType: ORDER_TYPE_MARKET,
      tradeSide: tradeSideNumber(side),
      volume: volumeCents,
      label: brokerLabel(config, paper.id ?? 0, paperLabelDescriptor(paper)),
    }
    if (initialStop != null) payload.stopLoss = initialStop
    if (!isScaleOut && targetPrice != null) payload.takeProfit = targetPrice
    return { kind: "new_order", leg: null, payload, volumeCents, stopLoss: initialStop, note: null }
  }

  // --- Fresh activation (or dry-run catch-up from scratch) ------------------
  if (!exec || exec.mode === "dry_run") {
    if (!exec) {
      if (args.openLiveCount >= config.maxOpen) return skip("MAX_OPEN_REACHED")
      if (args.newOrdersUsedThisPass >= config.maxNewPerPass) return skip("PASS_NEW_ORDER_LIMIT")
    }
    if (initialStop == null) return skip("NO_STOP_PRICE")
    if (!isScaleOut && targetPrice == null) return skip("NO_TARGET_PRICE")
    const { volumeCents, belowMin } = protocolVolumeForQuantity(paper.quantity, symbol)
    if (belowMin) return skip("BELOW_MIN_VOLUME")
    const actions: PlannedAction[] = [newOrderAction(volumeCents)]
    if (exec?.mode === "dry_run") {
      // Show the full catch-up a live mirror would execute from here:
      // close already-filled paper legs, then move the stop to current.
      let remaining = volumeCents
      for (const leg of filledLegs(paper)) {
        const legVol = protocolVolumeForQuantity(leg.quantity, symbol)
        if (legVol.belowMin || legVol.volumeCents > remaining) continue
        actions.push({
          kind: "close_leg",
          leg: leg.leg,
          payload: { volume: legVol.volumeCents },
          volumeCents: legVol.volumeCents,
          stopLoss: null,
          note: null,
        })
        remaining -= legVol.volumeCents
      }
      const currentStop = round(paper.current_stop_price)
      if (currentStop != null && actions.length > 1) {
        actions.push({
          kind: "amend_sltp",
          leg: null,
          payload: { stopLoss: currentStop },
          volumeCents: null,
          stopLoss: currentStop,
          note: null,
        })
      }
    }
    return {
      ...base,
      actions,
      volumeCents,
      takeProfit: isScaleOut ? null : targetPrice,
    }
  }

  // --- Live mirror sync -------------------------------------------------------
  if (!exec.broker_position_id) return skip("MISSING_BROKER_POSITION_ID")
  if (args.brokerPosition === undefined) return skip("RECONCILE_UNAVAILABLE")
  // reconcilePositions returns every OPEN broker position. The paper is still
  // open but the broker position is gone: the broker's own SL/TP (or a manual
  // close) exited it intrabar. Record a clean, expected event instead of a
  // generic error so the operator can see the paper/broker desync explicitly.
  if (args.brokerPosition == null) return skip("BROKER_CLOSED_EXTERNALLY")

  const actions: PlannedAction[] = []
  const notes: string[] = []
  for (const leg of filledLegs(paper)) {
    if (leg.leg <= (exec.legs_closed ?? 0)) continue
    const legVol = protocolVolumeForQuantity(leg.quantity, symbol)
    if (legVol.belowMin) {
      notes.push(`LEG_${leg.leg}_BELOW_MIN_SKIPPED`)
      continue
    }
    actions.push({
      kind: "close_leg",
      leg: leg.leg,
      payload: {
        positionId: Number(args.brokerPosition.positionId),
        volume: legVol.volumeCents,
      },
      volumeCents: legVol.volumeCents,
      stopLoss: null,
      note: null,
    })
  }
  const currentStop = round(paper.current_stop_price)
  if (currentStop != null && currentStop !== exec.last_stop_sent) {
    actions.push({
      kind: "amend_sltp",
      leg: null,
      payload: {
        positionId: Number(args.brokerPosition.positionId),
        stopLoss: currentStop,
      },
      volumeCents: null,
      stopLoss: currentStop,
      note: actions.length > 0 ? notes.join(";") || null : notes.join(";") || null,
    })
  }
  return { ...base, actions }
}

// ---------------------------------------------------------------------------
// Engine pass
// ---------------------------------------------------------------------------

export interface BrokerExecPassSummary {
  status: "disabled" | "ok" | "error"
  mode: "dry_run" | "live"
  items: number
  opened: number
  actionsSent: number
  dryRunActions: number
  skipped: number
  /** Late broker fills reconciled from orphan events (timeout-with-fill). */
  reconciled: number
  errors: string[]
}

export interface BrokerExecPassDeps {
  env?: Record<string, string | undefined>
  sessionFactory?: SocketFactory
  fetchFn?: typeof fetch
}

type DbClient = any

async function upsertExecRow(supabase: DbClient, row: Record<string, unknown>): Promise<void> {
  const { error } = await supabase
    .from("broker_executions")
    .upsert({ ...row, updated_at: new Date().toISOString() }, { onConflict: "paper_position_id" })
  if (error) {
    throw new CTraderExecError("EXEC_DB_WRITE_FAILED", 0)
  }
}

// ---------------------------------------------------------------------------
// Atomic claim (idempotency gate)
// ---------------------------------------------------------------------------

export interface ExecClaimResult {
  claimed: boolean
  reason: "CLAIMED" | "CLAIM_ALREADY_TAKEN" | "MAX_ATTEMPTS_EXCEEDED" | "NO_ROW"
  row: BrokerExecutionRow | null
}

const CLAIM_COLUMNS = [
  "id",
  "paper_position_id",
  "mode",
  "status",
  "broker_order_id",
  "broker_position_id",
  "legs_closed",
  "last_stop_sent",
  "closed_volume_cents",
  "volume_cents",
  "attempts",
  "claim_token",
] as const

/**
 * Atomically claim a paper position's broker work BEFORE any broker mutation
 * is sent. This converts the `broker_executions.paper_position_id` UNIQUE
 * constraint into a pre-execution gate:
 *
 *   - New orders: INSERT ... ON CONFLICT (paper_position_id) DO NOTHING.
 *     Only the pass whose INSERT returns a row may send the order.
 *   - Existing rows (sync actions, or a retry of a failed order): an atomic
 *     UPDATE that takes `claim_token`. `isNewOrder` bounds retries via
 *     `attempts`; sync claims never increment it.
 *
 * Returns CLAIM_ALREADY_TAKEN when another in-flight pass owns the row.
 */
export async function claimPaperForExec(
  supabase: DbClient,
  paperPositionId: number,
  token: string,
  isNewOrder: boolean,
): Promise<ExecClaimResult> {
  const nowIso = new Date().toISOString()

  // 1) Insert-first gate for new orders.
  const inserted = await supabase
    .from("broker_executions")
    .insert({
      paper_position_id: paperPositionId,
      mode: "live",
      status: "pending",
      intended_payload: null,
      attempts: 1,
      claim_token: token,
      updated_at: nowIso,
    })
    .select(CLAIM_COLUMNS.join(", "))
    .onConflict("paper_position_id")
    .doNothing()
  if (inserted.error) throw new CTraderExecError("EXEC_DB_CLAIM_FAILED", 0)
  if (inserted.data?.length) {
    return { claimed: true, reason: "CLAIMED", row: inserted.data[0] as BrokerExecutionRow }
  }

  // 2) Row already exists — load it for the attempts gate and claim state.
  const { data: existing, error: existingError } = await supabase
    .from("broker_executions")
    .select("*")
    .eq("paper_position_id", paperPositionId)
    .maybeSingle()
  if (existingError) throw new CTraderExecError("EXEC_DB_CLAIM_FAILED", 0)
  if (!existing) return { claimed: false, reason: "NO_ROW", row: null }

  if (isNewOrder && Number(existing.attempts ?? 0) >= MAX_EXEC_ATTEMPTS) {
    return { claimed: false, reason: "MAX_ATTEMPTS_EXCEEDED", row: existing as BrokerExecutionRow }
  }

  // 3) Atomic claim of the existing row: fresh claim, own reclaim, or stale
  //    reclaim (a previous pass crashed mid-send). The UPDATE's WHERE is
  //    evaluated atomically — the first pass to match wins.
  const patch: Record<string, unknown> = { claim_token: token, status: "pending", updated_at: nowIso }
  if (isNewOrder) {
    patch.attempts = Number(existing.attempts ?? 0) + 1
    patch.intended_payload = null
  }
  const staleIso = new Date(Date.now() - STALE_CLAIM_MS).toISOString()
  const attempts: Array<[string, string, unknown]> = [
    ["is", "claim_token", null],
    ["eq", "claim_token", token],
    ["lt", "updated_at", staleIso],
  ]
  for (const [method, column, value] of attempts) {
    const query: any = supabase
      .from("broker_executions")
      .update(patch)
      .eq("paper_position_id", paperPositionId)
      .in("status", ["pending", "open", "error", "skipped"])
    query[method](column, value)
    const { data, error } = await query.select(CLAIM_COLUMNS.join(", "))
    if (error) throw new CTraderExecError("EXEC_DB_CLAIM_FAILED", 0)
    if (data?.length) return { claimed: true, reason: "CLAIMED", row: data[0] as BrokerExecutionRow }
  }
  return { claimed: false, reason: "CLAIM_ALREADY_TAKEN", row: existing as BrokerExecutionRow }
}

function errorCodeOf(error: unknown): string {
  if (error instanceof CTraderExecError) return error.code
  return "EXEC_INTERNAL_ERROR"
}

interface WorkItem {
  paper: PaperPositionRow
  exec: BrokerExecutionRow | null
}

export async function runBrokerExecPass(supabase: DbClient, deps: BrokerExecPassDeps = {}): Promise<BrokerExecPassSummary> {
  const env = deps.env ?? process.env
  const config = readBrokerExecConfig(env)
  const mode: "dry_run" | "live" = config.dryRun ? "dry_run" : "live"
  const summary: BrokerExecPassSummary = {
    status: "ok",
    mode,
    items: 0,
    opened: 0,
    actionsSent: 0,
    dryRunActions: 0,
    skipped: 0,
    reconciled: 0,
    errors: [],
  }
  if (!config.enabled) {
    summary.status = "disabled"
    return summary
  }

  // --- Load work items -------------------------------------------------------
  let items: WorkItem[]
  try {
    const { data: papersOpen, error: papersError } = await supabase
      .from("paper_positions")
      .select("*")
      .eq("symbol", SPOT_PAPER_SYMBOL)
      .in("status", ["open"])
      .not("entry_price", "is", null)
      .order("id", { ascending: true })
      .limit(100)
    if (papersError) throw new CTraderExecError("EXEC_DB_READ_FAILED", 0)
    // Load pending/open rows (in-flight or synced positions) AND
    // error/skipped rows (failed or skipped attempts) so the planner can
    // bound retries via `attempts` instead of treating them as invisible.
    const { data: execs, error: execsError } = await supabase
      .from("broker_executions")
      .select("*")
      .in("status", ["pending", "open", "error", "skipped"])
      .limit(100)
    if (execsError) throw new CTraderExecError("EXEC_DB_READ_FAILED", 0)

    const paperById = new Map<number, PaperPositionRow>()
    for (const row of (papersOpen ?? []) as PaperPositionRow[]) {
      if (row.id != null) paperById.set(Number(row.id), row)
    }
    const execList = (execs ?? []) as BrokerExecutionRow[]
    const missingIds = execList
      .map((e) => Number(e.paper_position_id))
      .filter((id) => Number.isFinite(id) && !paperById.has(id))
    if (missingIds.length > 0) {
      const { data: extraPapers, error: extraError } = await supabase
        .from("paper_positions")
        .select("*")
        .in("id", missingIds)
      if (extraError) throw new CTraderExecError("EXEC_DB_READ_FAILED", 0)
      for (const row of (extraPapers ?? []) as PaperPositionRow[]) {
        if (row.id != null) paperById.set(Number(row.id), row)
      }
    }

    const execByPaper = new Map<number, BrokerExecutionRow>()
    for (const row of execList) execByPaper.set(Number(row.paper_position_id), row)

    const ordered: WorkItem[] = []
    const existingIds = [...execByPaper.keys()].filter((id) => paperById.has(id)).sort((a, b) => a - b)
    for (const id of existingIds) {
      ordered.push({ paper: paperById.get(id)!, exec: execByPaper.get(id)! })
    }
    for (const [id, paper] of [...paperById.entries()].sort((a, b) => a[0] - b[0])) {
      if (!execByPaper.has(id)) ordered.push({ paper, exec: null })
    }
    items = ordered
  } catch (error) {
    summary.status = "error"
    summary.errors.push(errorCodeOf(error))
    return summary
  }

  summary.items = items.length
  if (items.length === 0) return summary

  // --- Atomic claim phase (live mode only) -----------------------------------
  // Before any broker socket work, atomically claim every paper position that
  // needs a NEW ORDER. The INSERT ... ON CONFLICT DO NOTHING gate means two
  // overlapping passes (cron + manual) can never both send the same order:
  // only the pass whose INSERT returns a row proceeds. Papers owned by
  // another in-flight pass are excluded without touching their row.
  const passToken = randomUUID()
  const claimedPaperIds = new Set<number>()
  const excludedPaperIds = new Set<number>()
  const labelToPaper = new Map<string, number>()
  if (mode === "live") {
    for (const item of items) {
      const paperId = Number(item.paper.id)
      labelToPaper.set(brokerLabel(config, paperId, paperLabelDescriptor(item.paper)), paperId)
      if (item.paper.status !== "open") continue
      // Already mirrored with a live broker position → sync candidate, not a
      // new order. Sync claims happen per-item before their sends.
      if (item.exec && item.exec.mode === "live" && item.exec.broker_position_id) continue

      const claim = await claimPaperForExec(supabase, paperId, `${passToken}:${paperId}`, true)
      if (claim.claimed) {
        claimedPaperIds.add(paperId)
        continue
      }
      if (claim.reason === "MAX_ATTEMPTS_EXCEEDED") {
        // Permanent failure: record the terminal error row and exclude.
        await upsertExecRow(supabase, {
          paper_position_id: paperId,
          mode: "live",
          status: "error",
          broker_order_id: claim.row?.broker_order_id ?? null,
          broker_position_id: claim.row?.broker_position_id ?? null,
          closed_volume_cents: claim.row?.closed_volume_cents ?? 0,
          legs_closed: claim.row?.legs_closed ?? 0,
          last_stop_sent: claim.row?.last_stop_sent ?? null,
          intended_payload: null,
          last_event: null,
          error: "MAX_ATTEMPTS_EXCEEDED",
          claim_token: null,
        })
        summary.skipped += 1
      } else {
        // CLAIM_ALREADY_TAKEN: another in-flight pass owns this paper. Do not
        // write anything — its row is mid-flight and our write could clobber it.
        summary.skipped += 1
      }
      excludedPaperIds.add(paperId)
    }
  }

  // --- Broker session ----------------------------------------------------------
  let session: CTraderExecSession
  let credentials: ReturnType<typeof createExecSessionFromEnv>["credentials"]
  try {
    const created = createExecSessionFromEnv(env, deps.sessionFactory)
    session = created.session
    credentials = created.credentials
  } catch (error) {
    summary.status = "error"
    summary.errors.push(errorCodeOf(error))
    return summary
  }

  let refreshed = false
  const withTokenRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (error) {
      const code = error instanceof CTraderExecError ? error.code : ""
      if (!refreshed && credentials.refreshToken && /TOKEN|UNAUTHORIZED|AUTH/.test(code)) {
        refreshed = true
        const fresh = await refreshExecAccessToken(credentials, deps.fetchFn ?? fetch)
        session.setAccessToken(fresh)
        return fn()
      }
      throw error
    }
  }

  try {
    await session.open()
    const { accounts } = await withTokenRetry(() => session.resolveAccounts())
    const account = pickExecAccount(accounts, { explicitId: config.accountId })
    if (account.isLive) {
      // pickExecAccount already refuses live accounts; belt and braces.
      throw new CTraderExecError("EXEC_LIVE_ACCOUNT_REFUSED", 0)
    }
    await withTokenRetry(() => session.accountAuth(account.id))
    const symbol = await session.discoverSymbol(account.id)

    const brokerById = new Map<string, BrokerPositionInfo>()
    const brokerByLabel = new Map<string, BrokerPositionInfo>()
    if (mode === "live") {
      const positions = await session.reconcilePositions(account.id)
      for (const position of positions) {
        brokerById.set(position.positionId, position)
        if (position.label) brokerByLabel.set(position.label, position)
      }
    }

    let openLiveCount = items.filter((i) => i.exec?.mode === "live" && i.exec?.status === "open").length
    let newOrdersUsed = 0
    let aborted = false
    // Wall-clock budget: stop starting new network calls once exceeded so the
    // function stays under Vercel's maxDuration instead of being killed
    // mid-call (which would lose the broker ids and force a re-send).
    const deadline = Date.now() + config.timeBudgetMs
    const sentPositions = new Map<string, number>()

    /**
     * Consume unsolicited execution events (late fills that arrived after a
     * local timeout, or second fill reports). A late fill for a timed-out
     * send means the order DID execute on the broker: reconcile the row to
     * "open" with the true broker ids so the next pass syncs instead of
     * re-sending a duplicate order.
     */
    const reconcileOrphans = async (): Promise<void> => {
      for (const orphan of session.takeOrphanEvents()) {
        const parsed = parseOrphanExecutionEvent(orphan)
        if (!parsed) continue
        let paperId = parsed.label ? labelToPaper.get(parsed.label) ?? null : null
        if (paperId == null && parsed.positionId) {
          paperId = sentPositions.get(parsed.positionId) ?? null
        }
        if (paperId == null) continue
        const { data: row } = await supabase
          .from("broker_executions")
          .select("*")
          .eq("paper_position_id", paperId)
          .maybeSingle()
        if (!row) continue
        if (row.status === "error" && !row.broker_position_id) {
          await upsertExecRow(supabase, {
            paper_position_id: paperId,
            mode: "live",
            status: "open",
            broker_order_id: parsed.orderId != null ? Number(parsed.orderId) : null,
            broker_position_id: parsed.positionId != null ? Number(parsed.positionId) : null,
            closed_volume_cents: row.closed_volume_cents ?? 0,
            legs_closed: row.legs_closed ?? 0,
            last_stop_sent: row.last_stop_sent ?? null,
            intended_payload: row.intended_payload ?? null,
            last_event: { kind: "orphan_reconciled", positionId: parsed.positionId, orderId: parsed.orderId },
            error: null,
            claim_token: null,
          })
          summary.reconciled += 1
        }
      }
    }

    for (const item of items) {
      if (aborted) break
      if (excludedPaperIds.has(Number(item.paper.id))) continue
      if (mode === "live" && Date.now() >= deadline) {
        aborted = true
        summary.errors.push("TIME_BUDGET_EXCEEDED")
        break
      }
      const { paper, exec } = item
      const paperId = Number(paper.id)
      const label = brokerLabel(config, paperId, paperLabelDescriptor(paper))
      let brokerPosition: BrokerPositionInfo | null | undefined
      if (mode === "live") {
        brokerPosition = exec?.broker_position_id
          ? (brokerById.get(String(exec.broker_position_id)) ?? null)
          : (brokerByLabel.get(label) ?? null)
      }

      const plan = planExecActions({
        paper,
        exec,
        symbol,
        brokerPosition,
        openLiveCount,
        newOrdersUsedThisPass: newOrdersUsed,
        config,
      })

      const rowBase: Record<string, unknown> = {
        paper_position_id: paperId,
        mode: exec?.mode ?? mode,
        side: plan.side,
        symbol_id: symbol.symbolId,
        volume_cents: plan.volumeCents,
        entry_price: plan.entryPrice,
        stop_loss: plan.stopLoss,
        // Preserve the TP recorded at entry on later sync upserts (the
        // planner only sets it for fresh activations).
        take_profit: plan.takeProfit ?? exec?.take_profit ?? null,
        intended_payload: plan.actions.length > 0 ? plan.actions : null,
      }

      if (plan.skipReason) {
        summary.skipped += 1
        await upsertExecRow(supabase, {
          ...rowBase,
          mode: exec?.mode ?? mode,
          status: exec ? "error" : "skipped",
          broker_order_id: exec?.broker_order_id ?? null,
          broker_position_id: exec?.broker_position_id ?? (brokerPosition?.positionId ?? null),
          closed_volume_cents: exec?.closed_volume_cents ?? 0,
          legs_closed: exec?.legs_closed ?? 0,
          last_stop_sent: exec?.last_stop_sent ?? null,
          intended_payload: null,
          // BROKER_CLOSED_EXTERNALLY: the paper is open but the broker
          // position is gone (broker SL/TP or manual close) — record a
          // clean, expected event instead of a generic error.
          last_event: plan.skipReason === "BROKER_CLOSED_EXTERNALLY"
            ? { kind: "broker_closed_externally" }
            : null,
          error: plan.skipReason,
          claim_token: null,
        })
        continue
      }

      if (plan.terminalClosed) {
        if (exec) {
          await upsertExecRow(supabase, {
            ...rowBase,
            status: "closed",
            broker_order_id: exec.broker_order_id ?? null,
            broker_position_id: exec.broker_position_id ?? null,
            closed_volume_cents: exec.closed_volume_cents ?? 0,
            legs_closed: exec.legs_closed ?? 0,
            last_stop_sent: exec.last_stop_sent ?? null,
            intended_payload: null,
            error: null,
            claim_token: null,
          })
        }
        continue
      }

      if (plan.actions.length === 0) continue

      if (mode === "dry_run") {
        summary.dryRunActions += plan.actions.length
        await upsertExecRow(supabase, {
          ...rowBase,
          status: exec?.mode === "live" ? (exec.status ?? "open") : "pending",
          broker_order_id: exec?.broker_order_id ?? null,
          broker_position_id: exec?.broker_position_id ?? null,
          closed_volume_cents: exec?.closed_volume_cents ?? 0,
          legs_closed: exec?.legs_closed ?? 0,
          last_stop_sent: exec?.last_stop_sent ?? null,
          last_event: null,
          error: null,
          claim_token: null,
        })
        continue
      }

      // --- Live send -------------------------------------------------------------
      // Sync-only actions (close_leg / amend_sltp / close_remainder) mutate
      // an already-open broker position. Claim the row atomically first so two
      // overlapping passes cannot both close the same leg or remainder.
      const hasNewOrderAction = plan.actions.some((a) => a.kind === "new_order")
      if (!hasNewOrderAction) {
        const syncClaim = await claimPaperForExec(supabase, paperId, `${passToken}:${paperId}`, false)
        if (!syncClaim.claimed) {
          summary.skipped += 1
          summary.errors.push("CLAIM_ALREADY_TAKEN")
          continue
        }
      }

      const rowState: Record<string, unknown> = {
        ...rowBase,
        mode: "live",
        status: "open",
        broker_order_id: exec?.broker_order_id ?? null,
        broker_position_id:
          exec?.broker_position_id ?? (brokerPosition ? Number(brokerPosition.positionId) : null),
        closed_volume_cents: exec?.closed_volume_cents ?? 0,
        legs_closed: exec?.legs_closed ?? 0,
        last_stop_sent: exec?.last_stop_sent ?? null,
        error: null,
        claim_token: null,
      }
      try {
        for (const action of plan.actions) {
          if (Date.now() >= deadline) {
            throw new CTraderExecError("TIME_BUDGET_EXCEEDED", 0)
          }
          if (action.kind === "new_order") {
            const result = await session.newOrder({
              accountId: account.id,
              symbolId: symbol.symbolId,
              side: plan.side!,
              volumeCents: action.volumeCents!,
              stopLoss:
                typeof action.payload.stopLoss === "number" ? action.payload.stopLoss : null,
              takeProfit:
                typeof action.payload.takeProfit === "number" ? action.payload.takeProfit : null,
              label: label,
              comment: `xau-lab ${strategyCode(paper.strategy_id) ?? "unknown"} ${paper.strategy_id} ${paper.interval} #${paperId}`,
            })
            if (!result.positionId) {
              throw new CTraderExecError("EXEC_FILL_WITHOUT_POSITION", EXEC_PAYLOAD.NEW_ORDER_REQ)
            }
            rowState.broker_order_id = result.orderId ? Number(result.orderId) : null
            rowState.broker_position_id = Number(result.positionId)
            rowState.last_stop_sent = action.stopLoss
            rowState.last_event = {
              kind: action.kind,
              orderId: result.orderId,
              positionId: result.positionId,
              executionPrice: result.executionPrice,
              executionType: result.executionType,
            }
            // Remember the broker position for orphan reconciliation (late
            // fill events that arrive after this request already resolved).
            sentPositions.set(String(result.positionId), paperId)
            newOrdersUsed += 1
            openLiveCount += 1
            summary.opened += 1
          } else if (action.kind === "close_leg") {
            const result = await session.closePosition({
              accountId: account.id,
              positionId: String(rowState.broker_position_id),
              volumeCents: action.volumeCents!,
            })
            rowState.legs_closed = action.leg
            rowState.closed_volume_cents =
              Number(rowState.closed_volume_cents ?? 0) + (action.volumeCents ?? 0)
            rowState.last_event = {
              kind: action.kind,
              leg: action.leg,
              orderId: result.orderId,
              executionPrice: result.executionPrice,
              executionType: result.executionType,
            }
          } else if (action.kind === "amend_sltp") {
            await session.amendPositionSltp({
              accountId: account.id,
              positionId: String(rowState.broker_position_id),
              stopLoss: action.stopLoss,
            })
            rowState.last_stop_sent = action.stopLoss
          } else if (action.kind === "close_remainder") {
            await session.closePosition({
              accountId: account.id,
              positionId: String(rowState.broker_position_id),
              volumeCents: action.volumeCents!,
            })
            rowState.status = "closed"
            rowState.closed_volume_cents = rowState.volume_cents
          }
          summary.actionsSent += 1
        }
        if (paper.status === "closed") rowState.status = "closed"
        await upsertExecRow(supabase, rowState)
        // Consume any late broker events that arrived during this item
        // (e.g. a second fill report) and reconcile timed-out sends.
        await reconcileOrphans()
      } catch (error) {
        const code = errorCodeOf(error)
        summary.errors.push(code)
        summary.status = "error"
        try {
          await upsertExecRow(supabase, { ...rowState, status: "error", error: code, claim_token: null })
        } catch {
          // DB write failure is already an operator-visible summary error.
        }
        // A timeout may have been followed by a late fill on the broker —
        // reconcile it now so the next pass does not re-send the order.
        await reconcileOrphans().catch(() => undefined)
        aborted = true
      }
    }

    // Final sweep for late events that arrived after the last item.
    await reconcileOrphans().catch(() => undefined)
  } catch (error) {
    summary.status = "error"
    const code = errorCodeOf(error)
    if (!summary.errors.includes(code)) summary.errors.push(code)
    // Release claims held for papers this pass never reached (session-level
    // failure) so the next pass can reclaim them immediately.
    for (const paperId of claimedPaperIds) {
      await supabase
        .from("broker_executions")
        .update({ claim_token: null, updated_at: new Date().toISOString() })
        .eq("paper_position_id", paperId)
        .catch(() => undefined)
    }
  } finally {
    await session.close().catch(() => undefined)
  }

  return summary
}
