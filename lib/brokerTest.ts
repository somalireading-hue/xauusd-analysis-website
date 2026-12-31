/**
 * Broker connection / order test — manual, admin-gated diagnostics for the
 * cTrader execution wiring (`lib/ctraderExec.ts`), exposed at
 * `/broker-test` (see `app/api/broker-test/route.ts`).
 *
 * Three operations:
 *   - probe: read-only — app auth, accounts-by-token (proves the picked
 *     account is non-live), account auth, XAUUSD symbol discovery and a
 *     reconcile of open positions. Nothing is sent that can move money.
 *   - sell_one_lot: places ONE market SELL of exactly 1 lot XAUUSD
 *     (the symbol's `lotSize`, 100 oz) with NO stop-loss/take-profit —
 *     a pure "does the order go through" test on the demo/sandbox account.
 *     The position stays open until the operator closes it (in cTrader or
 *     with the close action below). Requires BOTH an explicit confirm from
 *     the UI and `CTRADER_TEST_ORDER_ENABLED=1` on the deployment.
 *   - close_test_position: closes a previously opened test position in
 *     full. Only positions whose broker label starts with `xau-test-` can
 *     be closed through this endpoint, so it can never close paper-mirror
 *     or manual positions by accident.
 *
 * Safety mirrors the execution engine: the session client refuses live
 * hosts by construction, the picked account must report `isLive=false`,
 * broker error bodies are never surfaced (sanitized codes only), and the
 * account id is only ever returned masked.
 */

import {
  CTraderExecError,
  createExecSessionFromEnv,
  pickExecAccount,
  refreshExecAccessToken,
  resolveExecHost,
  EXEC_PAYLOAD,
  type BrokerPositionInfo,
  type CTraderExecSession,
  type ExecSymbolInfo,
  type ExecTokenAccount,
  type SocketFactory,
} from "./ctraderExec"

export const TEST_LABEL_PREFIX = "xau-test-"
/** 1 lot of XAUUSD in ounces when the symbol metadata has no lotSize. */
export const FALLBACK_ONE_LOT_OZ = 100

export interface BrokerTestConfig {
  testOrdersEnabled: boolean
  hostName: "demo" | "sandbox"
  accountId: string | null
}

export function readBrokerTestConfig(
  env: Record<string, string | undefined> = process.env,
): BrokerTestConfig {
  const host = resolveExecHost(env.CTRADER_EXEC_HOST)
  return {
    // Fail-closed: test orders need their own explicit deployment switch,
    // independent of the paper-mirror engine's CTRADER_EXEC_* switches.
    testOrdersEnabled: env.CTRADER_TEST_ORDER_ENABLED?.trim() === "1",
    hostName: host.includes("sandbox") ? "sandbox" : "demo",
    accountId: env.CTRADER_ACCOUNT_ID?.trim() || null,
  }
}

export class BrokerTestError extends Error {
  readonly code: string
  readonly status: number

  constructor(code: string, status: number) {
    super(code)
    this.name = "BrokerTestError"
    this.code = code
    this.status = status
  }
}

/** "••••7001" — enough to confirm WHICH account, never the full id. */
export function maskAccountId(id: string): string {
  const clean = String(id ?? "")
  return clean.length > 4 ? `••••${clean.slice(-4)}` : "••••"
}

/** Broker scope values are enums/strings; accept only tame shapes. */
export function sanitizePermissionScope(raw: unknown): string | null {
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw)
  if (typeof raw !== "string") return null
  const trimmed = raw.trim()
  return /^[A-Za-z0-9_ |.,-]{1,80}$/.test(trimmed) ? trimmed : null
}

/**
 * Volume for exactly 1 lot: the symbol's lotSize (protocol cents), rounded
 * DOWN to the symbol step and clamped to its max. `belowMin` means even
 * 1 lot cannot be expressed within the symbol's rules (should not happen
 * for XAUUSD) — callers must refuse rather than round up.
 */
export function volumeForOneLot(symbol: ExecSymbolInfo): { volumeCents: number; belowMin: boolean } {
  const step = symbol.stepVolumeCents > 0 ? symbol.stepVolumeCents : 100
  const lot =
    symbol.lotSizeCents != null && symbol.lotSizeCents > 0
      ? symbol.lotSizeCents
      : FALLBACK_ONE_LOT_OZ * 100
  let volume = Math.floor(lot / step) * step
  if (symbol.maxVolumeCents != null && volume > symbol.maxVolumeCents) {
    volume = Math.floor(symbol.maxVolumeCents / step) * step
  }
  return { volumeCents: volume, belowMin: volume < symbol.minVolumeCents || volume <= 0 }
}

export function testLabel(now: number = Date.now()): string {
  return `${TEST_LABEL_PREFIX}${now.toString(36)}`.slice(0, 100)
}

export interface BrokerTestDeps {
  env?: Record<string, string | undefined>
  sessionFactory?: SocketFactory
  fetchFn?: typeof fetch
  now?: () => number
}

export interface BrokerTestPositionSummary {
  positionId: string
  side: "BUY" | "SELL"
  volumeCents: number
  volumeOz: number
  entryPrice: number | null
  label: string | null
}

export function summarizeBrokerPosition(position: BrokerPositionInfo): BrokerTestPositionSummary {
  return {
    positionId: position.positionId,
    side: position.side,
    volumeCents: position.volumeCents,
    volumeOz: position.volumeCents / 100,
    entryPrice: position.entryPrice,
    label: position.label,
  }
}

interface ConnectedBroker {
  session: CTraderExecSession
  config: BrokerTestConfig
  account: ExecTokenAccount
  permissionScope: unknown
  symbol: ExecSymbolInfo
}

/**
 * Open a session, prove the account behind the token is non-live, authorise
 * it and discover XAUUSD — with the same one-shot token-refresh retry the
 * execution engine uses. Closes the session and rethrows on any failure.
 */
async function connectBroker(deps: BrokerTestDeps): Promise<ConnectedBroker> {
  const env = deps.env ?? process.env
  const config = readBrokerTestConfig(env)
  const { session, credentials } = createExecSessionFromEnv(env, deps.sessionFactory)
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
    const { accounts, permissionScope } = await withTokenRetry(() => session.resolveAccounts())
    const account = pickExecAccount(accounts, { explicitId: config.accountId })
    if (account.isLive) {
      // pickExecAccount already refuses live accounts; belt and braces.
      throw new CTraderExecError("EXEC_LIVE_ACCOUNT_REFUSED", 0)
    }
    await withTokenRetry(() => session.accountAuth(account.id))
    const symbol = await session.discoverSymbol(account.id)
    return { session, config, account, permissionScope, symbol }
  } catch (error) {
    await session.close().catch(() => undefined)
    throw error
  }
}

function requireTestOrdersEnabled(config: BrokerTestConfig): void {
  if (!config.testOrdersEnabled) {
    throw new BrokerTestError("TEST_ORDERS_DISABLED", 409)
  }
}

export interface BrokerProbeResult {
  action: "probe"
  hostName: "demo" | "sandbox"
  accountIdMasked: string
  broker: string
  permissionScope: string | null
  symbol: {
    symbolId: number
    symbolName: string
    digits: number
    lotSizeCents: number | null
    minVolumeCents: number
    maxVolumeCents: number | null
    stepVolumeCents: number
  }
  oneLotVolumeCents: number
  oneLotVolumeOz: number
  testOrdersEnabled: boolean
  openPositionCount: number
  positions: BrokerTestPositionSummary[]
}

/** Read-only connection check: auth + demo proof + symbol + open positions. */
export async function runBrokerTestProbe(deps: BrokerTestDeps = {}): Promise<BrokerProbeResult> {
  const { session, config, account, permissionScope, symbol } = await connectBroker(deps)
  try {
    const positions = await session.reconcilePositions(account.id)
    const oneLot = volumeForOneLot(symbol)
    return {
      action: "probe",
      hostName: config.hostName,
      accountIdMasked: maskAccountId(account.id),
      broker: account.broker,
      permissionScope: sanitizePermissionScope(permissionScope),
      symbol: {
        symbolId: symbol.symbolId,
        symbolName: symbol.symbolName,
        digits: symbol.digits,
        lotSizeCents: symbol.lotSizeCents,
        minVolumeCents: symbol.minVolumeCents,
        maxVolumeCents: symbol.maxVolumeCents,
        stepVolumeCents: symbol.stepVolumeCents,
      },
      oneLotVolumeCents: oneLot.volumeCents,
      oneLotVolumeOz: oneLot.volumeCents / 100,
      testOrdersEnabled: config.testOrdersEnabled,
      openPositionCount: positions.length,
      positions: positions.slice(0, 50).map(summarizeBrokerPosition),
    }
  } finally {
    await session.close().catch(() => undefined)
  }
}

export interface BrokerSellOneLotResult {
  action: "sell_one_lot"
  hostName: "demo" | "sandbox"
  side: "SELL"
  volumeCents: number
  volumeOz: number
  orderId: string | null
  positionId: string
  executionPrice: number | null
  executionType: number | null
  label: string
}

/**
 * Place ONE test market SELL of 1 lot XAUUSD (no SL/TP). Gated twice:
 * the caller must pass `confirm === true` (the UI's two-click confirm) and
 * the deployment must set CTRADER_TEST_ORDER_ENABLED=1.
 */
export async function runBrokerTestSellOneLot(
  deps: BrokerTestDeps = {},
  args: { confirm: boolean },
): Promise<BrokerSellOneLotResult> {
  if (!args.confirm) throw new BrokerTestError("TEST_CONFIRM_REQUIRED", 400)
  const preConfig = readBrokerTestConfig(deps.env ?? process.env)
  requireTestOrdersEnabled(preConfig)
  const { session, config, account, symbol } = await connectBroker(deps)
  try {
    const oneLot = volumeForOneLot(symbol)
    if (oneLot.belowMin) throw new BrokerTestError("TEST_VOLUME_BELOW_MIN", 409)
    const label = testLabel(deps.now?.() ?? Date.now())
    const result = await session.newOrder({
      accountId: account.id,
      symbolId: symbol.symbolId,
      side: "SELL",
      volumeCents: oneLot.volumeCents,
      stopLoss: null,
      takeProfit: null,
      label,
      comment: "broker-test sell 1 lot",
    })
    if (!result.positionId) {
      throw new CTraderExecError("EXEC_FILL_WITHOUT_POSITION", EXEC_PAYLOAD.NEW_ORDER_REQ)
    }
    return {
      action: "sell_one_lot",
      hostName: config.hostName,
      side: "SELL",
      volumeCents: oneLot.volumeCents,
      volumeOz: oneLot.volumeCents / 100,
      orderId: result.orderId,
      positionId: result.positionId,
      executionPrice: result.executionPrice,
      executionType: result.executionType,
      label,
    }
  } finally {
    await session.close().catch(() => undefined)
  }
}

export interface BrokerCloseTestResult {
  action: "close_test_position"
  hostName: "demo" | "sandbox"
  positionId: string
  closedVolumeCents: number
  closedVolumeOz: number
  orderId: string | null
  executionPrice: number | null
  executionType: number | null
  label: string
}

/**
 * Close a test position opened by `sell_one_lot`, in full. Refuses any
 * position whose broker label does not start with `xau-test-`, so this
 * endpoint can never close paper-mirror or manual cTrader positions.
 */
export async function runBrokerTestClosePosition(
  deps: BrokerTestDeps = {},
  args: { confirm: boolean; positionId: string },
): Promise<BrokerCloseTestResult> {
  if (!args.confirm) throw new BrokerTestError("TEST_CONFIRM_REQUIRED", 400)
  const preConfig = readBrokerTestConfig(deps.env ?? process.env)
  requireTestOrdersEnabled(preConfig)
  const positionId = String(args.positionId ?? "").trim()
  if (!/^\d{1,20}$/.test(positionId)) {
    throw new BrokerTestError("TEST_POSITION_ID_INVALID", 400)
  }
  const { session, config, account } = await connectBroker(deps)
  try {
    const positions = await session.reconcilePositions(account.id)
    const target = positions.find((p) => p.positionId === positionId)
    if (!target) throw new BrokerTestError("TEST_POSITION_NOT_FOUND", 404)
    if (!target.label || !target.label.startsWith(TEST_LABEL_PREFIX)) {
      throw new BrokerTestError("TEST_POSITION_LABEL_MISMATCH", 403)
    }
    const result = await session.closePosition({
      accountId: account.id,
      positionId: target.positionId,
      volumeCents: target.volumeCents,
    })
    return {
      action: "close_test_position",
      hostName: config.hostName,
      positionId: target.positionId,
      closedVolumeCents: target.volumeCents,
      closedVolumeOz: target.volumeCents / 100,
      orderId: result.orderId,
      executionPrice: result.executionPrice,
      executionType: result.executionType,
      label: target.label,
    }
  } finally {
    await session.close().catch(() => undefined)
  }
}
