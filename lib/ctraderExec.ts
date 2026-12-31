/**
 * cTrader Open API — order-execution client (JSON WebSocket transport,
 * port 5036), DEMO ONLY.
 *
 * This is the trading counterpart of the read-only candle transport in
 * `supabase/functions/xauusd-sync/ctrader.ts`. It deliberately re-implements
 * the same proven envelope/session pattern in its own module so the
 * read-only whitelist there stays untouched: this file is the ONLY place in
 * the codebase allowed to emit order messages, and the engine
 * (`lib/brokerExec.ts`) is its only caller.
 *
 * Protocol facts verified against Spotware's official proto definitions
 * (github.com/spotware/openapi-proto-messages, cloned 2026-12-31):
 *
 *   - Envelope: { clientMsgId, payloadType, payload } both directions.
 *   - New order: ProtoOANewOrderReq (2106) — MARKET, absolute stopLoss /
 *     takeProfit prices. Response: ProtoOAExecutionEvent (2126), possibly
 *     preceded by an ACCEPTED event without a position; failures arrive as
 *     ProtoOAOrderErrorEvent (2132) or an execution event with errorCode.
 *   - Partial close: ProtoOAClosePositionReq (2111) with explicit volume.
 *   - Stop/take-profit amend on an open position:
 *     ProtoOAAmendPositionSLTPReq (2110), absolute prices.
 *   - Position sync: ProtoOAReconcileReq (2124) → positions with
 *     tradeData { symbolId, volume (cents), tradeSide, label }.
 *   - ALL volumes are in protocol "cents" (0.01 of a unit): 1000 = 10.00
 *     units. For XAUUSD one unit is one ounce, so cents = oz × 100.
 *     Symbol min/step/max volumes arrive in the same cents units.
 *   - ProtoOAAccountAuthRes carries no isLive flag — demo/live is proven
 *     from ProtoOAGetAccountsByTokenRes entries (isLive), exactly like the
 *     candle transport's account picker.
 *
 * NON-LIVE LOCK: the demo endpoint is the only legal execution host.
 * The constructor refuses every other host — including live — and the
 * engine additionally asserts the picked account reports isLive === false
 * before anything is sent. Spotware documents only demo/live proxies (no
 * sandbox.ctraderapi.com endpoint exists — verified live: the socket is
 * refused before auth); portal Sandbox/Playground tokens are
 * demo-environment tokens for the selected demo account, so
 * CTRADER_EXEC_HOST=sandbox is accepted as an alias for the demo host.
 */

export const CTRADER_DEMO_WS_HOST = "wss://demo.ctraderapi.com:5036"
/**
 * @deprecated There is no sandbox proxy endpoint (Spotware lists only
 * demo/live); Sandbox/Playground tokens connect via the demo host. Kept
 * as an alias so existing env values ("sandbox") keep resolving.
 */
export const CTRADER_SANDBOX_WS_HOST = CTRADER_DEMO_WS_HOST

/** The only legal execution hosts. Live endpoints can never appear here. */
export const EXEC_WS_HOSTS = {
  demo: CTRADER_DEMO_WS_HOST,
  sandbox: CTRADER_DEMO_WS_HOST,
} as const

export type ExecHostName = keyof typeof EXEC_WS_HOSTS

/**
 * Resolve CTRADER_EXEC_HOST ("demo" | "sandbox", or the demo URL; unset
 * defaults to demo). "sandbox" is an alias for the demo endpoint (see
 * CTRADER_SANDBOX_WS_HOST). Anything else — above all a live endpoint —
 * throws. Fail-closed by construction.
 */
export function resolveExecHost(value?: string | null): string {
  const v = (value ?? "").trim().toLowerCase()
  if (v === "" || v === "demo" || v === "sandbox") return CTRADER_DEMO_WS_HOST
  if (v === CTRADER_DEMO_WS_HOST) return v
  throw new CTraderExecError("EXEC_HOST_NOT_ALLOWED", 0)
}

/** OAuth token endpoint (used only when an access token has expired). */
export const CTRADER_TOKEN_URL = "https://openapi.ctrader.com/apps/token"

export const EXEC_PAYLOAD = {
  ERROR_RES: 50,
  HEARTBEAT_EVENT: 51,
  APP_AUTH_REQ: 2100,
  APP_AUTH_RES: 2101,
  ACCOUNT_AUTH_REQ: 2102,
  ACCOUNT_AUTH_RES: 2103,
  NEW_ORDER_REQ: 2106,
  AMEND_POSITION_SLTP_REQ: 2110,
  CLOSE_POSITION_REQ: 2111,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOLS_LIST_RES: 2115,
  SYMBOL_BY_ID_REQ: 2116,
  SYMBOL_BY_ID_RES: 2117,
  RECONCILE_REQ: 2124,
  RECONCILE_RES: 2125,
  EXECUTION_EVENT: 2126,
  ORDER_ERROR_EVENT: 2132,
  OA_ERROR_RES: 2142,
  GET_ACCOUNTS_BY_TOKEN_REQ: 2149,
  GET_ACCOUNTS_BY_TOKEN_RES: 2150,
} as const

/** ProtoOATradeSide numeric values (JSON transport accepts numeric enums —
 *  the candle transport already relies on this for trendbar periods). */
export const TRADE_SIDE_BUY = 1
export const TRADE_SIDE_SELL = 2
/** ProtoOAOrderType MARKET. */
export const ORDER_TYPE_MARKET = 1
/** ProtoOAExecutionType subset. */
export const EXECUTION_ORDER_ACCEPTED = 2
export const EXECUTION_ORDER_FILLED = 3
export const EXECUTION_ORDER_REJECTED = 7

const REQUEST_RESPONSE: Readonly<Record<number, number>> = {
  [EXEC_PAYLOAD.APP_AUTH_REQ]: EXEC_PAYLOAD.APP_AUTH_RES,
  [EXEC_PAYLOAD.ACCOUNT_AUTH_REQ]: EXEC_PAYLOAD.ACCOUNT_AUTH_RES,
  [EXEC_PAYLOAD.SYMBOLS_LIST_REQ]: EXEC_PAYLOAD.SYMBOLS_LIST_RES,
  [EXEC_PAYLOAD.SYMBOL_BY_ID_REQ]: EXEC_PAYLOAD.SYMBOL_BY_ID_RES,
  [EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ]: EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_RES,
  [EXEC_PAYLOAD.RECONCILE_REQ]: EXEC_PAYLOAD.RECONCILE_RES,
}

const EXECUTION_OPERATIONS: ReadonlySet<number> = new Set([
  EXEC_PAYLOAD.NEW_ORDER_REQ,
  EXEC_PAYLOAD.AMEND_POSITION_SLTP_REQ,
  EXEC_PAYLOAD.CLOSE_POSITION_REQ,
])

// ---------------------------------------------------------------------------
// Errors (broker descriptions are never surfaced — only enum-like codes)
// ---------------------------------------------------------------------------

export class CTraderExecError extends Error {
  readonly code: string
  readonly operation: number
  /** Events collected before a failure (execution ops), for diagnostics. */
  readonly partialEvents: unknown[] | null

  constructor(code: string, operation: number, partialEvents: unknown[] | null = null) {
    super(`${code} (operation ${operation})`)
    this.name = "CTraderExecError"
    this.code = code
    this.operation = operation
    this.partialEvents = partialEvents
  }
}

function sanitizeErrorCode(raw: unknown): string {
  const code = String(raw ?? "")
  return /^[A-Z0-9_]{1,64}$/.test(code) ? code : "CTRADER_UPSTREAM_ERROR"
}

// ---------------------------------------------------------------------------
// Socket abstraction (Node undici WebSocket matches; tests inject a fake)
// ---------------------------------------------------------------------------

export interface SocketLike {
  readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: string, handler: (event: any) => void): void
  removeEventListener(type: string, handler: (event: any) => void): void
}

export type SocketFactory = (url: string) => SocketLike

function defaultSocketFactory(url: string): SocketLike {
  const WS = (globalThis as any).WebSocket
  if (typeof WS !== "function") {
    throw new CTraderExecError("EXEC_WEBSOCKET_UNAVAILABLE", 0)
  }
  return new WS(url) as SocketLike
}

const SOCKET_OPEN = 1
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const EXECUTION_TIMEOUT_MS = 20_000
const HEARTBEAT_INTERVAL_MS = 8_000
const MAX_ORPHAN_EVENTS = 50

// ---------------------------------------------------------------------------
// Small parsing helpers (mirror the candle transport's defensive style)
// ---------------------------------------------------------------------------

function asInt(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const n = Number(value)
    return Number.isSafeInteger(n) ? n : null
  }
  return null
}

function asIdString(value: unknown): string | null {
  const n = asInt(value)
  if (n != null) return String(n)
  if (typeof value === "string" && /^\d+$/.test(value)) return value
  return null
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value)
    return Number.isFinite(n) ? n : null
  }
  return null
}

/** Normalize a broker symbol name for matching: "XAU/USD" → "XAUUSD". */
export function normalizeExecSymbolKey(name: string | null | undefined): string {
  return String(name ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
}

export function parseTradeSide(value: unknown): "BUY" | "SELL" | null {
  if (value === TRADE_SIDE_BUY || value === "BUY" || value === "1") return "BUY"
  if (value === TRADE_SIDE_SELL || value === "SELL" || value === "2") return "SELL"
  return null
}

export function tradeSideNumber(side: "BUY" | "SELL"): number {
  return side === "BUY" ? TRADE_SIDE_BUY : TRADE_SIDE_SELL
}

// ---------------------------------------------------------------------------
// Account picking (same rules as the read-only transport)
// ---------------------------------------------------------------------------

export interface ExecTokenAccount {
  id: string
  isLive: boolean
  broker: string
  login: string | null
}

export function pickExecAccount(
  accounts: readonly ExecTokenAccount[],
  options: { explicitId?: string | null },
): ExecTokenAccount {
  const explicit = options.explicitId?.trim()
  if (explicit) {
    const found = accounts.find((a) => a.id === explicit)
    if (!found) throw new CTraderExecError("EXEC_ACCOUNT_NOT_IN_TOKEN", EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
    if (found.isLive) throw new CTraderExecError("EXEC_LIVE_ACCOUNT_REFUSED", EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
    return found
  }
  const demo = accounts.filter((a) => a.isLive === false)
  if (demo.length === 1) return demo[0]
  if (demo.length === 0) throw new CTraderExecError("EXEC_DEMO_ACCOUNT_NOT_FOUND", EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
  throw new CTraderExecError("EXEC_DEMO_ACCOUNT_AMBIGUOUS", EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
}

// ---------------------------------------------------------------------------
// Symbol + volume math (all broker volumes are protocol cents)
// ---------------------------------------------------------------------------

export interface ExecSymbolInfo {
  symbolId: number
  symbolName: string
  digits: number
  lotSizeCents: number | null
  minVolumeCents: number
  maxVolumeCents: number | null
  stepVolumeCents: number
}

/**
 * Convert a paper-journal quantity (ounces for XAUUSD) to broker protocol
 * cents (oz × 100), rounded DOWN to the symbol step. `belowMin` is true when
 * the rounded volume is under the symbol minimum — the engine skips such
 * orders rather than exceeding intended risk.
 */
export function protocolVolumeForQuantity(
  quantityOz: number,
  symbol: Pick<ExecSymbolInfo, "minVolumeCents" | "stepVolumeCents" | "maxVolumeCents">,
): { volumeCents: number; belowMin: boolean } {
  const step = symbol.stepVolumeCents > 0 ? symbol.stepVolumeCents : 100
  const raw = Math.floor(quantityOz * 100)
  let volume = Math.floor(raw / step) * step
  if (symbol.maxVolumeCents != null && volume > symbol.maxVolumeCents) {
    volume = Math.floor(symbol.maxVolumeCents / step) * step
  }
  return { volumeCents: volume, belowMin: volume < symbol.minVolumeCents || volume <= 0 }
}

export function roundPriceToDigits(price: number, digits: number): number {
  return Number(price.toFixed(Math.min(Math.max(digits, 0), 10)))
}

// ---------------------------------------------------------------------------
// Position / execution parsing
// ---------------------------------------------------------------------------

export interface BrokerPositionInfo {
  positionId: string
  symbolId: number | null
  side: "BUY" | "SELL"
  /** Open volume in protocol cents. */
  volumeCents: number
  entryPrice: number | null
  stopLoss: number | null
  takeProfit: number | null
  label: string | null
  openTimestamp: number | null
}

export function parseBrokerPosition(raw: any): BrokerPositionInfo | null {
  const positionId = asIdString(raw?.positionId)
  const tradeData = raw?.tradeData
  if (!positionId || !tradeData || typeof tradeData !== "object") return null
  const side = parseTradeSide(tradeData.tradeSide)
  const volume = asInt(tradeData.volume)
  if (!side || volume == null || volume <= 0) return null
  return {
    positionId,
    symbolId: asInt(tradeData.symbolId),
    side,
    volumeCents: volume,
    entryPrice: asFiniteNumber(raw?.price),
    stopLoss: asFiniteNumber(raw?.stopLoss),
    takeProfit: asFiniteNumber(raw?.takeProfit),
    label: typeof tradeData.label === "string" ? tradeData.label : null,
    openTimestamp: asInt(tradeData.openTimestamp),
  }
}

export interface ExecutionSummary {
  orderId: string | null
  positionId: string | null
  executionPrice: number | null
  executionType: number | null
  /** Last collected event payload (sanitized by the caller before logging). */
  lastEvent: Record<string, unknown> | null
}

export function summarizeExecutionEvents(events: readonly any[]): ExecutionSummary {
  let orderId: string | null = null
  let positionId: string | null = null
  let executionPrice: number | null = null
  let executionType: number | null = null
  let lastEvent: Record<string, unknown> | null = null
  for (const event of events) {
    if (!event || typeof event !== "object") continue
    lastEvent = event as Record<string, unknown>
    const type = asInt(event.executionType)
    if (type != null) executionType = type
    orderId = asIdString(event.order?.orderId) ?? asIdString(event.deal?.orderId) ?? orderId
    positionId =
      asIdString(event.position?.positionId) ?? asIdString(event.deal?.positionId) ?? orderIdToPosition(event) ?? positionId
    executionPrice =
      asFiniteNumber(event.deal?.executionPrice) ??
      asFiniteNumber(event.deal?.executedPrice) ??
      asFiniteNumber(event.position?.price) ??
      executionPrice
  }
  return { orderId, positionId, executionPrice, executionType, lastEvent }

  function orderIdToPosition(event: any): string | null {
    return asIdString(event.order?.positionId)
  }
}

/**
 * Parse an unsolicited execution event stashed by the session (a late fill
 * that arrived after the local request timed out, or a second fill report).
 * Used by the engine to reconcile a timed-out send that actually filled on
 * the broker, so the next pass does not re-send the order.
 */
export function parseOrphanExecutionEvent(
  raw: unknown,
): { positionId: string | null; orderId: string | null; label: string | null } | null {
  if (!raw || typeof raw !== "object") return null
  const event = raw as any
  const positionId =
    asIdString(event.position?.positionId) ?? asIdString(event.deal?.positionId) ?? null
  const orderId = asIdString(event.order?.orderId) ?? asIdString(event.deal?.orderId) ?? null
  const label =
    typeof event.position?.tradeData?.label === "string" ? event.position.tradeData.label : null
  return { positionId, orderId, label }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export interface CTraderExecSessionOptions {
  host: string
  clientId: string
  clientSecret: string
  accessToken: string
  requestTimeoutMs?: number
  now?: () => number
}

interface PendingOnce {
  kind: "once"
  expected: number
  operation: number
  resolve: (payload: any) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

interface PendingExecution {
  kind: "execution"
  operation: number
  wantPosition: boolean
  collected: any[]
  resolve: (events: any[]) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

type PendingEntry = PendingOnce | PendingExecution

export class CTraderExecSession {
  private readonly opts: CTraderExecSessionOptions
  private readonly factory: SocketFactory
  private readonly now: () => number
  private socket: SocketLike | null = null
  private readonly pending = new Map<string, PendingEntry>()
  private orphanEvents: any[] = []
  private clientSeq = 0
  private lastSendAt = 0
  private heartbeat: ReturnType<typeof setInterval> | null = null

  constructor(opts: CTraderExecSessionOptions, factory: SocketFactory = defaultSocketFactory) {
    if (opts.host !== CTRADER_DEMO_WS_HOST) {
      // Defense in depth: this client must never be pointed at a live host.
      throw new CTraderExecError("EXEC_HOST_NOT_ALLOWED", 0)
    }
    this.opts = opts
    this.factory = factory
    this.now = opts.now ?? (() => Date.now())
  }

  setAccessToken(token: string): void {
    this.opts.accessToken = token
  }

  /** Unsolicited execution/order-error events seen so far (diagnostics). */
  takeOrphanEvents(): any[] {
    const out = this.orphanEvents
    this.orphanEvents = []
    return out
  }

  async open(): Promise<void> {
    if (this.socket) return
    const socket = this.factory(this.opts.host)
    this.socket = socket

    await new Promise<void>((resolve, reject) => {
      const onOpen = () => {
        socket.removeEventListener("error", onError)
        resolve()
      }
      const onError = () => {
        socket.removeEventListener("open", onOpen)
        reject(new CTraderExecError("EXEC_SOCKET_UNAVAILABLE", 0))
      }
      socket.addEventListener("open", onOpen)
      socket.addEventListener("error", onError)
    })

    socket.addEventListener("message", this.handleMessage)
    socket.addEventListener("close", this.handleClosed)
    socket.addEventListener("error", this.handleClosed)

    this.lastSendAt = this.now()
    this.heartbeat = setInterval(() => {
      if (this.socket === socket && socket.readyState === SOCKET_OPEN && this.now() - this.lastSendAt >= HEARTBEAT_INTERVAL_MS) {
        this.rawSend({ clientMsgId: this.nextId("hb"), payloadType: EXEC_PAYLOAD.HEARTBEAT_EVENT, payload: {} })
      }
    }, HEARTBEAT_INTERVAL_MS)

    await this.request(EXEC_PAYLOAD.APP_AUTH_REQ, {
      clientId: this.opts.clientId,
      clientSecret: this.opts.clientSecret,
    })
  }

  async resolveAccounts(): Promise<{ permissionScope: unknown; accounts: ExecTokenAccount[] }> {
    const res = await this.request(EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ, {
      accessToken: this.opts.accessToken,
    })
    const list = Array.isArray(res?.ctidTraderAccount) ? res.ctidTraderAccount : []
    const accounts: ExecTokenAccount[] = []
    for (const entry of list) {
      const id = asIdString(entry?.ctidTraderAccountId)
      if (!id) continue
      accounts.push({
        id,
        isLive: entry?.isLive === true || entry?.isLive === "true",
        broker: String(entry?.brokerTitleShort ?? ""),
        login: asIdString(entry?.traderLogin),
      })
    }
    return { permissionScope: res?.permissionScope, accounts }
  }

  /** Authorize one account on this socket. Returns provenance-checked id. */
  async accountAuth(accountId: string): Promise<string> {
    const res = await this.request(EXEC_PAYLOAD.ACCOUNT_AUTH_REQ, {
      ctidTraderAccountId: Number(accountId),
      accessToken: this.opts.accessToken,
    })
    if (String(res?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderExecError("EXEC_ACCOUNT_MISMATCH", EXEC_PAYLOAD.ACCOUNT_AUTH_RES)
    }
    return String(accountId)
  }

  /** Light list → match XAUUSD → full symbol details incl. volume rules. */
  async discoverSymbol(accountId: string, symbolName = "XAUUSD"): Promise<ExecSymbolInfo> {
    const numericId = Number(accountId)
    const res = await this.request(EXEC_PAYLOAD.SYMBOLS_LIST_REQ, {
      ctidTraderAccountId: numericId,
      includeArchivedSymbols: false,
    })
    if (String(res?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderExecError("EXEC_SYMBOL_ACCOUNT_MISMATCH", EXEC_PAYLOAD.SYMBOLS_LIST_RES)
    }
    const targetKey = normalizeExecSymbolKey(symbolName)
    const rawList = Array.isArray(res?.symbol) ? res.symbol : []
    const enabled = rawList.filter(
      (s: any) => s?.enabled !== false && asIdString(s?.symbolId) && normalizeExecSymbolKey(String(s?.symbolName ?? "")),
    )
    const exact = enabled.filter((s: any) => normalizeExecSymbolKey(String(s.symbolName)) === targetKey)
    let match: any
    if (exact.length === 1) {
      match = exact[0]
    } else if (exact.length > 1) {
      throw new CTraderExecError("EXEC_SYMBOL_AMBIGUOUS", EXEC_PAYLOAD.SYMBOLS_LIST_REQ)
    } else {
      const suffix = enabled.filter((s: any) => {
        const key = normalizeExecSymbolKey(String(s.symbolName))
        return key.startsWith(targetKey) && /^[A-Z0-9]+$/.test(key.slice(targetKey.length))
      })
      if (suffix.length !== 1) {
        throw new CTraderExecError(
          suffix.length > 1 ? "EXEC_SYMBOL_AMBIGUOUS" : "EXEC_SYMBOL_NOT_FOUND",
          EXEC_PAYLOAD.SYMBOLS_LIST_REQ,
        )
      }
      match = suffix[0]
    }
    const symbolId = asInt(match.symbolId)!

    const details = await this.request(EXEC_PAYLOAD.SYMBOL_BY_ID_REQ, {
      ctidTraderAccountId: numericId,
      symbolId: [symbolId],
    })
    if (String(details?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderExecError("EXEC_SYMBOL_ACCOUNT_MISMATCH", EXEC_PAYLOAD.SYMBOL_BY_ID_RES)
    }
    const full = (Array.isArray(details?.symbol) ? details.symbol : []).find(
      (s: any) => Number(s?.symbolId) === symbolId,
    )
    const digits = asInt(full?.digits)
    if (digits == null || digits < 0 || digits > 10) {
      throw new CTraderExecError("EXEC_SYMBOL_METADATA_INVALID", EXEC_PAYLOAD.SYMBOL_BY_ID_RES)
    }
    const minVolume = asInt(full?.minVolume)
    const stepVolume = asInt(full?.stepVolume)
    return {
      symbolId,
      symbolName: String(match.symbolName ?? symbolName),
      digits,
      lotSizeCents: asInt(full?.lotSize),
      minVolumeCents: minVolume != null && minVolume > 0 ? minVolume : 100,
      maxVolumeCents: asInt(full?.maxVolume),
      stepVolumeCents: stepVolume != null && stepVolume > 0 ? stepVolume : 100,
    }
  }

  /** Place a market order; resolves once the fill (position) is reported. */
  async newOrder(args: {
    accountId: string
    symbolId: number
    side: "BUY" | "SELL"
    volumeCents: number
    stopLoss?: number | null
    takeProfit?: number | null
    label: string
    comment?: string
  }): Promise<ExecutionSummary> {
    const payload: Record<string, unknown> = {
      ctidTraderAccountId: Number(args.accountId),
      symbolId: args.symbolId,
      orderType: ORDER_TYPE_MARKET,
      tradeSide: tradeSideNumber(args.side),
      volume: args.volumeCents,
      label: args.label.slice(0, 100),
    }
    if (args.stopLoss != null) payload.stopLoss = args.stopLoss
    if (args.takeProfit != null) payload.takeProfit = args.takeProfit
    if (args.comment) payload.comment = args.comment.slice(0, 512)
    const events = await this.requestExecution(EXEC_PAYLOAD.NEW_ORDER_REQ, payload, true)
    return summarizeExecutionEvents(events)
  }

  /** Partially (or fully) close a position by protocol-cents volume. */
  async closePosition(args: {
    accountId: string
    positionId: string
    volumeCents: number
  }): Promise<ExecutionSummary> {
    const events = await this.requestExecution(
      EXEC_PAYLOAD.CLOSE_POSITION_REQ,
      {
        ctidTraderAccountId: Number(args.accountId),
        positionId: Number(args.positionId),
        volume: args.volumeCents,
      },
      false,
    )
    return summarizeExecutionEvents(events)
  }

  /** Amend an open position's stop-loss / take-profit (absolute prices). */
  async amendPositionSltp(args: {
    accountId: string
    positionId: string
    stopLoss?: number | null
    takeProfit?: number | null
  }): Promise<ExecutionSummary> {
    const payload: Record<string, unknown> = {
      ctidTraderAccountId: Number(args.accountId),
      positionId: Number(args.positionId),
    }
    if (args.stopLoss != null) payload.stopLoss = args.stopLoss
    if (args.takeProfit != null) payload.takeProfit = args.takeProfit
    const events = await this.requestExecution(EXEC_PAYLOAD.AMEND_POSITION_SLTP_REQ, payload, false)
    return summarizeExecutionEvents(events)
  }

  /** All open positions on the account (reconcile truth). */
  async reconcilePositions(accountId: string): Promise<BrokerPositionInfo[]> {
    const res = await this.request(EXEC_PAYLOAD.RECONCILE_REQ, {
      ctidTraderAccountId: Number(accountId),
    })
    if (String(res?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderExecError("EXEC_RECONCILE_ACCOUNT_MISMATCH", EXEC_PAYLOAD.RECONCILE_RES)
    }
    const raw = Array.isArray(res?.position) ? res.position : []
    const out: BrokerPositionInfo[] = []
    for (const entry of raw) {
      const parsed = parseBrokerPosition(entry)
      if (parsed) out.push(parsed)
    }
    return out
  }

  async close(): Promise<void> {
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    const socket = this.socket
    this.socket = null
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(
        new CTraderExecError(
          "EXEC_CONNECTION_CLOSED",
          entry.operation,
          entry.kind === "execution" ? [...entry.collected] : null,
        ),
      )
    }
    this.pending.clear()
    if (socket) {
      socket.removeEventListener("message", this.handleMessage)
      socket.removeEventListener("close", this.handleClosed)
      socket.removeEventListener("error", this.handleClosed)
      try {
        socket.close()
      } catch {
        // already closed
      }
    }
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  async request(operation: number, payload: Record<string, unknown>, timeoutMs?: number): Promise<any> {
    const expected = REQUEST_RESPONSE[operation]
    if (expected == null) {
      throw new CTraderExecError("EXEC_OPERATION_NOT_ALLOWED", operation)
    }
    const socket = this.socket
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      throw new CTraderExecError("EXEC_SOCKET_NOT_CONNECTED", operation)
    }
    const clientMsgId = this.nextId("req")
    const effectiveTimeout = timeoutMs ?? this.opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(clientMsgId)
        reject(new CTraderExecError("EXEC_REQUEST_TIMEOUT", operation))
      }, effectiveTimeout)
      this.pending.set(clientMsgId, { kind: "once", expected, operation, resolve, reject, timer })
      try {
        this.rawSend({ clientMsgId, payloadType: operation, payload })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(clientMsgId)
        reject(error instanceof CTraderExecError ? error : new CTraderExecError("EXEC_SEND_FAILED", operation))
      }
    })
  }

  /**
   * Send an order-affecting request and collect execution events until the
   * completion condition holds (fill reported for new orders; first event
   * for closes/amends). Rejects on broker error events.
   */
  async requestExecution(
    operation: number,
    payload: Record<string, unknown>,
    wantPosition: boolean,
    timeoutMs: number = EXECUTION_TIMEOUT_MS,
  ): Promise<any[]> {
    if (!EXECUTION_OPERATIONS.has(operation)) {
      throw new CTraderExecError("EXEC_OPERATION_NOT_ALLOWED", operation)
    }
    const socket = this.socket
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      throw new CTraderExecError("EXEC_SOCKET_NOT_CONNECTED", operation)
    }
    const clientMsgId = this.nextId("ord")
    return new Promise<any[]>((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(clientMsgId)
        this.pending.delete(clientMsgId)
        reject(
          new CTraderExecError(
            "EXEC_TIMEOUT",
            operation,
            entry?.kind === "execution" ? [...entry.collected] : null,
          ),
        )
      }, timeoutMs)
      this.pending.set(clientMsgId, {
        kind: "execution",
        operation,
        wantPosition,
        collected: [],
        resolve,
        reject,
        timer,
      })
      try {
        this.rawSend({ clientMsgId, payloadType: operation, payload })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(clientMsgId)
        reject(error instanceof CTraderExecError ? error : new CTraderExecError("EXEC_SEND_FAILED", operation))
      }
    })
  }

  private rawSend(message: Record<string, unknown>): void {
    const socket = this.socket
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      throw new CTraderExecError("EXEC_SOCKET_NOT_CONNECTED", Number(message.payloadType))
    }
    this.lastSendAt = this.now()
    socket.send(JSON.stringify(message))
  }

  private nextId(prefix: string): string {
    this.clientSeq += 1
    return `${prefix}-${this.now()}-${this.clientSeq}`
  }

  private stashOrphan(payload: unknown): void {
    this.orphanEvents.push(payload)
    if (this.orphanEvents.length > MAX_ORPHAN_EVENTS) {
      this.orphanEvents.splice(0, this.orphanEvents.length - MAX_ORPHAN_EVENTS)
    }
  }

  private readonly handleMessage = (event: any): void => {
    let message: any
    try {
      message = JSON.parse(typeof event?.data === "string" ? event.data : String(event?.data ?? ""))
    } catch {
      return
    }
    const type = Number(message?.payloadType)
    if (type === EXEC_PAYLOAD.HEARTBEAT_EVENT) return
    const id = typeof message?.clientMsgId === "string" ? message.clientMsgId : null
    const entry = id ? this.pending.get(id) : undefined

    if (type === EXEC_PAYLOAD.ORDER_ERROR_EVENT) {
      if (!entry) {
        this.stashOrphan(message.payload ?? message)
        return
      }
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      entry.reject(
        new CTraderExecError(
          sanitizeErrorCode(message?.payload?.errorCode),
          entry.operation,
          entry.kind === "execution" ? [...entry.collected] : null,
        ),
      )
      return
    }

    if (!entry) {
      // Unsolicited execution event (e.g. a second fill report): keep it for
      // diagnostics/reconciliation instead of dropping it silently.
      if (type === EXEC_PAYLOAD.EXECUTION_EVENT) this.stashOrphan(message.payload ?? message)
      return
    }

    if (type === EXEC_PAYLOAD.OA_ERROR_RES || type === EXEC_PAYLOAD.ERROR_RES) {
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      entry.reject(
        new CTraderExecError(
          sanitizeErrorCode(message?.payload?.errorCode),
          entry.operation,
          entry.kind === "execution" ? [...entry.collected] : null,
        ),
      )
      return
    }

    if (entry.kind === "once") {
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      if (type !== entry.expected) {
        entry.reject(new CTraderExecError("EXEC_UNEXPECTED_RESPONSE", entry.operation))
        return
      }
      entry.resolve(message.payload ?? {})
      return
    }

    // Execution collector.
    if (type !== EXEC_PAYLOAD.EXECUTION_EVENT) {
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      entry.reject(new CTraderExecError("EXEC_UNEXPECTED_RESPONSE", entry.operation, [...entry.collected]))
      return
    }
    const payload = message.payload ?? {}
    entry.collected.push(payload)

    const errorCode = sanitizeErrorCode(payload.errorCode ?? "")
    const executionType = asInt(payload.executionType)
    if (payload.errorCode) {
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      entry.reject(new CTraderExecError(errorCode, entry.operation, [...entry.collected]))
      return
    }
    if (executionType === EXECUTION_ORDER_REJECTED) {
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      entry.reject(new CTraderExecError("ORDER_REJECTED", entry.operation, [...entry.collected]))
      return
    }
    const done = entry.wantPosition
      ? payload.position != null || executionType === EXECUTION_ORDER_FILLED
      : true
    if (done) {
      this.pending.delete(id!)
      clearTimeout(entry.timer)
      entry.resolve([...entry.collected])
    }
  }

  private readonly handleClosed = (): void => {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(
        new CTraderExecError(
          "EXEC_CONNECTION_CLOSED",
          entry.operation,
          entry.kind === "execution" ? [...entry.collected] : null,
        ),
      )
    }
    this.pending.clear()
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    this.socket = null
  }
}

// ---------------------------------------------------------------------------
// Environment construction + token refresh
// ---------------------------------------------------------------------------

export interface ExecCredentials {
  clientId: string
  clientSecret: string
  accessToken: string
  refreshToken: string | null
}

/** Read cTrader credentials from env. Throws naming the missing keys only. */
export function readExecCredentials(env: Record<string, string | undefined>): ExecCredentials {
  const clientId = env.CTRADER_CLIENT_ID?.trim() ?? ""
  const clientSecret = env.CTRADER_CLIENT_SECRET?.trim() ?? ""
  const accessToken = env.CTRADER_ACCESS_TOKEN?.trim() ?? ""
  const missing = [
    !clientId && "CTRADER_CLIENT_ID",
    !clientSecret && "CTRADER_CLIENT_SECRET",
    !accessToken && "CTRADER_ACCESS_TOKEN",
  ].filter(Boolean) as string[]
  if (missing.length > 0) {
    throw new CTraderExecError(`EXEC_CONFIG_MISSING:${missing.join(",")}`, 0)
  }
  return {
    clientId,
    clientSecret,
    accessToken,
    refreshToken: env.CTRADER_REFRESH_TOKEN?.trim() || null,
  }
}

export function createExecSessionFromEnv(
  env: Record<string, string | undefined> = process.env,
  factory?: SocketFactory,
): { session: CTraderExecSession; credentials: ExecCredentials } {
  const credentials = readExecCredentials(env)
  const session = new CTraderExecSession(
    {
      host: resolveExecHost(env.CTRADER_EXEC_HOST),
      clientId: credentials.clientId,
      clientSecret: credentials.clientSecret,
      accessToken: credentials.accessToken,
    },
    factory,
  )
  return { session, credentials }
}

/**
 * Exchange the refresh token for a fresh access token (in-memory only;
 * Vercel env values are never rewritten at runtime). Throws a sanitized
 * code on failure — broker response bodies are never surfaced.
 */
export async function refreshExecAccessToken(
  credentials: Pick<ExecCredentials, "clientId" | "clientSecret" | "refreshToken">,
  fetchFn: typeof fetch = fetch,
): Promise<string> {
  if (!credentials.refreshToken) {
    throw new CTraderExecError("EXEC_REFRESH_TOKEN_MISSING", 0)
  }
  const body = new URLSearchParams({
    grant_type: "refresh_token",
    refresh_token: credentials.refreshToken,
    client_id: credentials.clientId,
    client_secret: credentials.clientSecret,
  })
  let response: Response
  try {
    response = await fetchFn(CTRADER_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    })
  } catch {
    throw new CTraderExecError("EXEC_TOKEN_REFRESH_FAILED", 0)
  }
  if (!response.ok) {
    throw new CTraderExecError("EXEC_TOKEN_REFRESH_FAILED", 0)
  }
  let data: any
  try {
    data = await response.json()
  } catch {
    throw new CTraderExecError("EXEC_TOKEN_REFRESH_FAILED", 0)
  }
  const token = typeof data?.access_token === "string" ? data.access_token.trim() : ""
  if (!token) {
    throw new CTraderExecError("EXEC_TOKEN_REFRESH_FAILED", 0)
  }
  return token
}
