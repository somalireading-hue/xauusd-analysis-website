/**
 * cTrader Open API — read-only JSON transport (WebSocket port 5036).
 *
 * Pure TypeScript: no Deno or Node APIs, so the exact same module runs inside
 * the Supabase Edge Function (`index.ts`) and under the repo test runner.
 *
 * Protocol facts verified against Spotware's official proto definitions
 * (github.com/spotware/openapi-proto-messages) and independent working
 * JSON-transport implementations:
 *
 *   - Envelope:  { clientMsgId, payloadType, payload } in both directions.
 *   - payloadType is the numeric ProtoOAPayloadType enum value (2100, 2137, …).
 *   - Only read-only request types are whitelisted below — this transport can
 *     never emit an order/execution message, regardless of caller.
 *   - Prices in trendbars are integers in 1/100000 of a price unit
 *     (PRICE_SCALE). The symbol's `digits` is the DISPLAY precision used for
 *     rounding, not the divisor: e.g. XAUUSD raw low 204550000 → 2045.50 at
 *     digits=2, while EURUSD raw 108543 → 1.08543 at digits=5. Several
 *     production feeds (and a documented 100× USDJPY scaling bug) confirm the
 *     fixed 1/100000 scale.
 *   - OHLC is delta-encoded: open = low + deltaOpen, high = low + deltaHigh,
 *     close = low + deltaClose, all in the same 1/100000 units.
 *   - Bar open time is `utcTimestampInMinutes * 60000` (ms).
 *   - Historical requests (2137) are rate-limited to ~5/s by the broker; we
 *     space them ≥250ms.
 */

// ---------------------------------------------------------------------------
// Payload types (ProtoOAPayloadType) — read-only subset.
// ---------------------------------------------------------------------------

export const PAYLOAD = {
  ERROR_RES: 50,
  HEARTBEAT_EVENT: 51,
  APP_AUTH_REQ: 2100,
  APP_AUTH_RES: 2101,
  ACCOUNT_AUTH_REQ: 2102,
  ACCOUNT_AUTH_RES: 2103,
  SYMBOLS_LIST_REQ: 2114,
  SYMBOLS_LIST_RES: 2115,
  SYMBOL_BY_ID_REQ: 2116,
  SYMBOL_BY_ID_RES: 2117,
  GET_TRENDBARS_REQ: 2137,
  GET_TRENDBARS_RES: 2138,
  OA_ERROR_RES: 2142,
  GET_ACCOUNTS_BY_TOKEN_REQ: 2149,
  GET_ACCOUNTS_BY_TOKEN_RES: 2150,
} as const

/** request payloadType → expected response payloadType. Read-only only. */
const REQUEST_RESPONSE: Readonly<Record<number, number>> = {
  [PAYLOAD.APP_AUTH_REQ]: PAYLOAD.APP_AUTH_RES,
  [PAYLOAD.ACCOUNT_AUTH_REQ]: PAYLOAD.ACCOUNT_AUTH_RES,
  [PAYLOAD.SYMBOLS_LIST_REQ]: PAYLOAD.SYMBOLS_LIST_RES,
  [PAYLOAD.SYMBOL_BY_ID_REQ]: PAYLOAD.SYMBOL_BY_ID_RES,
  [PAYLOAD.GET_TRENDBARS_REQ]: PAYLOAD.GET_TRENDBARS_RES,
  [PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ]: PAYLOAD.GET_ACCOUNTS_BY_TOKEN_RES,
}

/** ProtoOATrendbarPeriod enum values (official OpenApiModelMessages.proto). */
export const PERIOD = {
  M1: 1,
  M2: 2,
  M3: 3,
  M4: 4,
  M5: 5,
  M10: 6,
  M15: 7,
  M30: 8,
  H1: 9,
  H4: 10,
  H12: 11,
  D1: 12,
  W1: 13,
  MN1: 14,
} as const

export type PeriodKey = keyof typeof PERIOD

/** Milliseconds per period for the periods the backfill supports. */
export const PERIOD_MS: Readonly<Partial<Record<number, number>>> = {
  [PERIOD.M1]: 60_000,
  [PERIOD.M5]: 300_000,
  [PERIOD.M15]: 900_000,
  [PERIOD.M30]: 1_800_000,
  [PERIOD.H1]: 3_600_000,
  [PERIOD.H4]: 14_400_000,
  [PERIOD.D1]: 86_400_000,
}

/**
 * cTrader prices (trendbar low + deltas, spot bid/ask) are integers in
 * 1/100000 of a price unit — a fixed protocol scale, independent of the
 * symbol's `digits`.
 */
export const PRICE_SCALE = 100_000

/** Max `count` on ProtoOAGetTrendbarsReq we ever request. */
export const MAX_TRENDBARS_PER_REQUEST = 1000

/** Broker upper bound for toTimestamp (19 Jan 2038), from the proto docs. */
export const MAX_TIMESTAMP_MS = 2_147_483_646_000

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export class CTraderError extends Error {
  readonly code: string
  readonly operation: number

  constructor(code: string, operation: number, message?: string) {
    super(message ?? `${code} (operation ${operation})`)
    this.name = "CTraderError"
    this.code = code
    this.operation = operation
  }
}

// ---------------------------------------------------------------------------
// Socket abstraction (Deno WebSocket and Node undici WebSocket both match).
// ---------------------------------------------------------------------------

export interface SocketLike {
  readyState: number
  send(data: string): void
  close(): void
  addEventListener(type: string, handler: (event: any) => void): void
  removeEventListener(type: string, handler: (event: any) => void): void
}

export type SocketFactory = (url: string) => SocketLike

const SOCKET_OPEN = 1

// ---------------------------------------------------------------------------
// Symbol matching
// ---------------------------------------------------------------------------

/** Uppercase + strip everything non-alphanumeric: "XAU/USD" → "XAUUSD". */
export function normalizeSymbolKey(name: string | null | undefined): string {
  return String(name ?? "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
}

export interface LightSymbol {
  symbolId: number
  symbolName: string
  enabled: boolean
}

/**
 * Find the broker's light symbol for a target key (default XAUUSD).
 * Exact normalized matches win; then prefix matches where only an alnum
 * suffix follows (XAUUSDm, XAUUSD.PRO → XAUUSDPRO). Ambiguity is an error —
 * the operator resolves it with CTRADER_SYMBOL_NAME.
 */
export function pickLightSymbol(
  symbols: readonly LightSymbol[],
  targetKey: string,
): LightSymbol {
  const enabled = symbols.filter((s) => s.enabled !== false && normalizeSymbolKey(s.symbolName))
  const exact = enabled.filter((s) => normalizeSymbolKey(s.symbolName) === targetKey)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) {
    throw new CTraderError("CTRADER_SYMBOL_AMBIGUOUS", PAYLOAD.SYMBOLS_LIST_REQ)
  }
  const suffix = enabled.filter((s) => {
    const key = normalizeSymbolKey(s.symbolName)
    return key.startsWith(targetKey) && /^[A-Z0-9]+$/.test(key.slice(targetKey.length))
  })
  if (suffix.length === 1) return suffix[0]
  if (suffix.length > 1) {
    throw new CTraderError("CTRADER_SYMBOL_AMBIGUOUS", PAYLOAD.SYMBOLS_LIST_REQ)
  }
  throw new CTraderError("CTRADER_SYMBOL_NOT_FOUND", PAYLOAD.SYMBOLS_LIST_REQ)
}

// ---------------------------------------------------------------------------
// Account selection
// ---------------------------------------------------------------------------

export interface TokenAccount {
  id: string
  isLive: boolean
  broker: string
  login: string | null
}

/**
 * SCOPE_VIEW = 0 (view only). Null/absent scope is treated as view-only —
 * the transport is read-only either way; this only reports the grant.
 */
export function isViewOnlyScope(scope: unknown): boolean {
  return (
    scope == null ||
    scope === 0 ||
    scope === "0" ||
    scope === "SCOPE_VIEW" ||
    scope === "PROTO_OA_CLIENT_PERMISSION_SCOPE.SCOPE_VIEW"
  )
}

/**
 * Pick the account for this token: an explicit CTRADER_ACCOUNT_ID wins,
 * otherwise exactly one account matching the host environment (demo/live).
 * Anything else is an error that names the candidates.
 */
export function pickAccount(
  accounts: readonly TokenAccount[],
  options: { explicitId?: string | null; host: string },
): TokenAccount {
  const explicit = options.explicitId?.trim()
  if (explicit) {
    const found = accounts.find((a) => a.id === explicit)
    if (!found) throw new CTraderError("CTRADER_ACCOUNT_NOT_IN_TOKEN", PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
    return found
  }
  const wantLive = !options.host.includes("demo")
  const matching = accounts.filter((a) => a.isLive === wantLive)
  if (matching.length === 1) return matching[0]
  if (matching.length === 0) throw new CTraderError("CTRADER_ACCOUNT_NOT_FOUND", PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
  throw new CTraderError("CTRADER_ACCOUNT_AMBIGUOUS", PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ)
}

// ---------------------------------------------------------------------------
// Trendbar decoding
// ---------------------------------------------------------------------------

export interface DecodedBar {
  /** Bar open time, ms since epoch. */
  tsMs: number
  o: number
  h: number
  l: number
  c: number
  volume: number | null
}

function asInt(value: unknown): number | null {
  // int64/uint64 fields may arrive as JSON numbers OR strings.
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null
  if (typeof value === "string" && /^-?\d+$/.test(value)) {
    const n = Number(value)
    return Number.isSafeInteger(n) ? n : null
  }
  return null
}

/**
 * Decode one ProtoOATrendbar into OHLC prices.
 *
 * Prices: fixed 1/100000 scale (PRICE_SCALE), then rounded to the symbol's
 * display `digits`. Timestamps: utcTimestampInMinutes × 60000.
 * Malformed broker bars are rejected — never repaired with guessed values.
 */
export function decodeTrendbar(raw: any, digits: number): DecodedBar {
  const minutes = asInt(raw?.utcTimestampInMinutes)
  const lowRaw = asInt(raw?.low)
  const deltaOpen = asInt(raw?.deltaOpen ?? 0) ?? 0
  const deltaHigh = asInt(raw?.deltaHigh ?? 0) ?? 0
  const deltaClose = asInt(raw?.deltaClose ?? 0) ?? 0
  const volumeRaw = raw?.volume == null ? null : asInt(raw.volume)

  if (minutes == null || minutes <= 0) throw new CTraderError("CTRADER_INVALID_TRENDAR", PAYLOAD.GET_TRENDBARS_RES)
  if (lowRaw == null || lowRaw <= 0) throw new CTraderError("CTRADER_INVALID_TRENDAR", PAYLOAD.GET_TRENDBARS_RES)
  if (
    deltaOpen < 0 ||
    deltaHigh < 0 ||
    deltaClose < 0 ||
    deltaOpen > deltaHigh ||
    deltaClose > deltaHigh
  ) {
    throw new CTraderError("CTRADER_INVALID_TRENDAR", PAYLOAD.GET_TRENDBARS_RES)
  }
  if (volumeRaw != null && (volumeRaw < 0 || !Number.isSafeInteger(volumeRaw))) {
    throw new CTraderError("CTRADER_INVALID_TRENDAR", PAYLOAD.GET_TRENDBARS_RES)
  }

  const tsMs = minutes * 60_000
  if (!Number.isSafeInteger(tsMs) || tsMs > MAX_TIMESTAMP_MS) {
    throw new CTraderError("CTRADER_INVALID_TRENDAR", PAYLOAD.GET_TRENDBARS_RES)
  }

  const scale = (rawValue: number): number => Number((rawValue / PRICE_SCALE).toFixed(digits))
  const low = scale(lowRaw)
  const open = scale(lowRaw + deltaOpen)
  const high = scale(lowRaw + deltaHigh)
  const close = scale(lowRaw + deltaClose)

  if (!(low > 0) || !(high >= open && high >= close && low <= open && low <= close)) {
    throw new CTraderError("CTRADER_INVALID_TRENDAR", PAYLOAD.GET_TRENDBARS_RES)
  }

  return { tsMs, o: open, h: high, l: low, c: close, volume: volumeRaw }
}

// ---------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------

export interface SymbolInfo {
  symbolId: number
  symbolName: string
  digits: number
  pipPosition: number
}

export interface CTraderSessionOptions {
  host: string
  clientId: string
  clientSecret: string
  accessToken: string
  /** Overrides XAUUSD matching (e.g. a broker that lists GOLD). */
  symbolName?: string
  requestTimeoutMs?: number
  /** ms between historical (2137) requests — broker allows ~5/s. */
  historySpacingMs?: number
  now?: () => number
}

interface PendingRequest {
  expected: number
  operation: number
  resolve: (payload: any) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000
const TRENDBAR_TIMEOUT_MS = 25_000
const HEARTBEAT_INTERVAL_MS = 8_000

export class CTraderSession {
  private readonly opts: CTraderSessionOptions
  private readonly factory: SocketFactory
  private readonly now: () => number
  private socket: SocketLike | null = null
  private readonly pending = new Map<string, PendingRequest>()
  private clientSeq = 0
  private lastSendAt = 0
  private heartbeat: ReturnType<typeof setInterval> | null = null
  private nextHistoryAt = 0
  private symbol: SymbolInfo | null = null

  constructor(opts: CTraderSessionOptions, factory: SocketFactory) {
    this.opts = opts
    this.factory = factory
    this.now = opts.now ?? (() => Date.now())
  }

  /** Load a previously discovered symbol (from ctrader_meta) to skip discovery. */
  setSymbol(symbol: SymbolInfo): void {
    this.symbol = symbol
  }

  getSymbol(): SymbolInfo | null {
    return this.symbol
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
        reject(new CTraderError("CTRADER_SOCKET_UNAVAILABLE", 0))
      }
      socket.addEventListener("open", onOpen)
      socket.addEventListener("error", onError)
    })

    socket.addEventListener("message", this.handleMessage)
    socket.addEventListener("close", this.handleClosed)
    socket.addEventListener("error", this.handleClosed)

    this.lastSendAt = this.now()
    this.heartbeat = setInterval(() => {
      // Spotware drops idle connections; keep the wire moving while we wait.
      if (this.socket === socket && socket.readyState === SOCKET_OPEN && this.now() - this.lastSendAt >= HEARTBEAT_INTERVAL_MS) {
        this.rawSend({ clientMsgId: this.nextId("hb"), payloadType: PAYLOAD.HEARTBEAT_EVENT, payload: {} })
      }
    }, HEARTBEAT_INTERVAL_MS)

    await this.request(PAYLOAD.APP_AUTH_REQ, {
      clientId: this.opts.clientId,
      clientSecret: this.opts.clientSecret,
    })
  }

  /**
   * List the accounts this access token grants (2149). Returns the raw
   * permissionScope plus normalized accounts; does not authorize any
   * account on the socket.
   */
  async resolveAccounts(): Promise<{ permissionScope: unknown; accounts: TokenAccount[] }> {
    const res = await this.request(PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ, {
      accessToken: this.opts.accessToken,
    })
    const list = Array.isArray(res?.ctidTraderAccount) ? res.ctidTraderAccount : []
    const accounts: TokenAccount[] = []
    for (const entry of list) {
      const id = asInt(entry?.ctidTraderAccountId)
      if (id == null || id <= 0) continue
      accounts.push({
        id: String(id),
        isLive: entry?.isLive === true || entry?.isLive === "true",
        broker: String(entry?.brokerTitleShort ?? ""),
        login: asInt(entry?.traderLogin) != null ? String(asInt(entry?.traderLogin)) : null,
      })
    }
    return { permissionScope: res?.permissionScope, accounts }
  }

  /** Authorize one trading account on this socket (2102). */
  async accountAuth(accountId: string): Promise<void> {
    const numericId = Number(accountId)
    const res = await this.request(PAYLOAD.ACCOUNT_AUTH_REQ, {
      ctidTraderAccountId: numericId,
      accessToken: this.opts.accessToken,
    })
    if (String(res?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderError("CTRADER_ACCOUNT_MISMATCH", PAYLOAD.ACCOUNT_AUTH_RES)
    }
  }

  /**
   * One-time discovery: light symbol list (2114) → match the target name →
   * full symbol details (2116) for `digits`/`pipPosition`.
   */
  async discoverSymbol(accountId: string): Promise<SymbolInfo> {
    const numericId = Number(accountId)
    const res = await this.request(PAYLOAD.SYMBOLS_LIST_REQ, {
      ctidTraderAccountId: numericId,
      includeArchivedSymbols: false,
    })
    if (String(res?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderError("CTRADER_SYMBOL_ACCOUNT_MISMATCH", PAYLOAD.SYMBOLS_LIST_RES)
    }
    const rawList = Array.isArray(res?.symbol) ? res.symbol : []
    const light: LightSymbol[] = []
    for (const entry of rawList) {
      const id = asInt(entry?.symbolId)
      if (id == null) continue
      light.push({
        symbolId: id,
        symbolName: String(entry?.symbolName ?? ""),
        enabled: entry?.enabled !== false,
      })
    }
    const targetKey = normalizeSymbolKey(this.opts.symbolName ?? "XAUUSD")
    const match = pickLightSymbol(light, targetKey)

    const details = await this.request(PAYLOAD.SYMBOL_BY_ID_REQ, {
      ctidTraderAccountId: numericId,
      symbolId: [match.symbolId],
    })
    if (String(details?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderError("CTRADER_SYMBOL_ACCOUNT_MISMATCH", PAYLOAD.SYMBOL_BY_ID_RES)
    }
    const full = (Array.isArray(details?.symbol) ? details.symbol : []).find(
      (s: any) => Number(s?.symbolId) === match.symbolId,
    )
    const digits = asInt(full?.digits)
    const pipPosition = asInt(full?.pipPosition)
    if (digits == null || digits < 0 || digits > 10 || pipPosition == null || pipPosition < 0 || pipPosition > 10) {
      throw new CTraderError("CTRADER_SYMBOL_METADATA_INVALID", PAYLOAD.SYMBOL_BY_ID_RES)
    }

    const info: SymbolInfo = {
      symbolId: match.symbolId,
      symbolName: match.symbolName,
      digits,
      pipPosition,
    }
    this.symbol = info
    return info
  }

  /**
   * Fetch trendbars (2137). Count-back mode (no `fromTimestamp`) returns the
   * most recent `count` bars ending at `to` — used by the minute sync.
   * With `fromTimestamp`, the returned chunk is anchored at `toTimestamp`
   * counting back, which the backfill paginates.
   */
  async trendbars(
    accountId: string,
    symbolId: number,
    options: {
      period?: number
      count?: number
      from?: number
      to?: number
    } = {},
  ): Promise<DecodedBar[]> {
    if (!this.symbol) {
      throw new CTraderError("CTRADER_SYMBOL_UNKNOWN", PAYLOAD.GET_TRENDBARS_REQ)
    }
    const period = options.period ?? PERIOD.M1
    const count = Math.min(Math.max(Math.trunc(options.count ?? 5), 1), MAX_TRENDBARS_PER_REQUEST)
    const to = options.to ?? this.now()
    if (!Number.isSafeInteger(to) || to <= 0 || to > MAX_TIMESTAMP_MS) {
      throw new CTraderError("CTRADER_INVALID_TIME_RANGE", PAYLOAD.GET_TRENDBARS_REQ)
    }
    if (options.from != null) {
      const from = options.from
      if (!Number.isSafeInteger(from) || from < 0 || from > to) {
        throw new CTraderError("CTRADER_INVALID_TIME_RANGE", PAYLOAD.GET_TRENDBARS_REQ)
      }
    }

    const payload: Record<string, unknown> = {
      ctidTraderAccountId: Number(accountId),
      symbolId,
      period,
      toTimestamp: to,
      count,
    }
    if (options.from != null) payload.fromTimestamp = options.from

    await this.waitForHistorySlot()
    const res = await this.request(PAYLOAD.GET_TRENDBARS_REQ, payload, TRENDBAR_TIMEOUT_MS)

    // Provenance: never accept a response for another account/symbol/period.
    if (String(res?.ctidTraderAccountId) !== String(accountId)) {
      throw new CTraderError("CTRADER_PROVENANCE_MISMATCH", PAYLOAD.GET_TRENDBARS_RES)
    }
    if (res?.symbolId != null && Number(res.symbolId) !== Number(symbolId)) {
      throw new CTraderError("CTRADER_PROVENANCE_MISMATCH", PAYLOAD.GET_TRENDBARS_RES)
    }
    if (res?.period != null && Number(res.period) !== period) {
      throw new CTraderError("CTRADER_PROVENANCE_MISMATCH", PAYLOAD.GET_TRENDBARS_RES)
    }
    const rawBars = Array.isArray(res?.trendbar) ? res.trendbar : []

    const digits = this.symbol.digits
    const bars: DecodedBar[] = []
    for (const raw of rawBars) {
      const bar = decodeTrendbar(raw, digits)
      if (options.from != null && bar.tsMs < options.from) continue
      if (bar.tsMs > to) continue
      bars.push(bar)
    }
    bars.sort((a, b) => a.tsMs - b.tsMs)
    return bars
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
      entry.reject(new CTraderError("CTRADER_CONNECTION_CLOSED", entry.operation))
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

  /** Sends a whitelisted request and awaits its matching response. */
  async request(operation: number, payload: Record<string, unknown>, timeoutMs?: number): Promise<any> {
    const expected = REQUEST_RESPONSE[operation]
    if (expected == null) {
      throw new CTraderError("CTRADER_OPERATION_NOT_ALLOWED", operation)
    }
    const socket = this.socket
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      throw new CTraderError("CTRADER_SOCKET_NOT_CONNECTED", operation)
    }
    const clientMsgId = this.nextId("req")
    const effectiveTimeout = timeoutMs ?? this.opts.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS

    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(clientMsgId)
        reject(new CTraderError("CTRADER_REQUEST_TIMEOUT", operation))
      }, effectiveTimeout)
      this.pending.set(clientMsgId, { expected, operation, resolve, reject, timer })
      try {
        this.rawSend({ clientMsgId, payloadType: operation, payload })
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(clientMsgId)
        reject(error instanceof CTraderError ? error : new CTraderError("CTRADER_SEND_FAILED", operation))
      }
    })
  }

  private rawSend(message: Record<string, unknown>): void {
    const socket = this.socket
    if (!socket || socket.readyState !== SOCKET_OPEN) {
      throw new CTraderError("CTRADER_SOCKET_NOT_CONNECTED", Number(message.payloadType))
    }
    this.lastSendAt = this.now()
    socket.send(JSON.stringify(message))
  }

  private nextId(prefix: string): string {
    this.clientSeq += 1
    return `${prefix}-${this.now()}-${this.clientSeq}`
  }

  private readonly handleMessage = (event: any): void => {
    let message: any
    try {
      message = JSON.parse(typeof event?.data === "string" ? event.data : String(event?.data ?? ""))
    } catch {
      return
    }
    const type = Number(message?.payloadType)
    if (type === PAYLOAD.HEARTBEAT_EVENT) return // server keepalive; nothing to do
    const id = typeof message?.clientMsgId === "string" ? message.clientMsgId : null
    if (!id) return
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)

    if (type === PAYLOAD.OA_ERROR_RES || type === PAYLOAD.ERROR_RES) {
      // Only the enum-like errorCode is surfaced: broker descriptions may
      // contain account details and must not leak into logs or responses.
      const rawCode = String(message?.payload?.errorCode ?? "")
      const code = /^[A-Z0-9_]{1,64}$/.test(rawCode) ? rawCode : "CTRADER_UPSTREAM_ERROR"
      entry.reject(new CTraderError(code, entry.operation))
      return
    }
    if (type !== entry.expected) {
      entry.reject(new CTraderError("CTRADER_UNEXPECTED_RESPONSE", entry.operation))
      return
    }
    entry.resolve(message.payload ?? {})
  }

  private readonly handleClosed = (): void => {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(new CTraderError("CTRADER_CONNECTION_CLOSED", entry.operation))
    }
    this.pending.clear()
    if (this.heartbeat) {
      clearInterval(this.heartbeat)
      this.heartbeat = null
    }
    this.socket = null
  }

  private async waitForHistorySlot(): Promise<void> {
    const spacing = this.opts.historySpacingMs ?? 250
    const wait = this.nextHistoryAt - this.now()
    if (wait > 0) {
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
    this.nextHistoryAt = this.now() + spacing
  }
}
