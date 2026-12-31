import assert from "node:assert/strict"
import test from "node:test"

import {
  CTraderExecError,
  CTraderExecSession,
  CTRADER_DEMO_WS_HOST,
  CTRADER_SANDBOX_WS_HOST,
  resolveExecHost,
  EXEC_PAYLOAD,
  pickExecAccount,
  protocolVolumeForQuantity,
  refreshExecAccessToken,
  type SocketLike,
} from "./ctraderExec"
import {
  brokerLabel,
  paperLabelDescriptor,
  planExecActions,
  readBrokerExecConfig,
  runBrokerExecPass,
} from "./brokerExec"
import { strategyCode } from "./strategies"
import type { BrokerExecutionRow, PaperPositionRow } from "./types"

/* ------------------------------------------------------------------ fakes */

class FakeSocket implements SocketLike {
  readyState = 0
  sent: any[] = []
  private handlers = new Map<string, Set<(event: any) => void>>()

  constructor(private responder: (msg: any) => any | any[] | null) {
    queueMicrotask(() => {
      this.readyState = 1
      this.emit("open", {})
    })
  }

  send(data: string): void {
    const msg = JSON.parse(data)
    this.sent.push(msg)
    const res = this.responder(msg)
    if (res == null) return
    for (const envelope of Array.isArray(res) ? res : [res]) {
      this.emit("message", { data: JSON.stringify(envelope) })
    }
  }

  close(): void {
    this.readyState = 3
  }

  addEventListener(type: string, handler: (event: any) => void): void {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set())
    this.handlers.get(type)!.add(handler)
  }

  removeEventListener(type: string, handler: (event: any) => void): void {
    this.handlers.get(type)?.delete(handler)
  }

  private emit(type: string, event: any): void {
    for (const handler of this.handlers.get(type) ?? []) handler(event)
  }

  sentTypes(): number[] {
    return this.sent.map((m) => Number(m.payloadType))
  }

  inject(type: string, event: any): void {
    this.emit(type, event)
  }
}

function envelope(msg: any, payloadType: number, payload: any): any {
  return { clientMsgId: msg.clientMsgId, payloadType, payload }
}

interface BrokerScriptOptions {
  accounts?: any[]
  authFailuresBeforeSuccess?: number
  newOrder?: "filled" | "twoStep" | "orderError" | "rejected"
  symbols?: any[]
  reconcilePositions?: any[]
}

function brokerResponder(opts: BrokerScriptOptions = {}) {
  const accounts = opts.accounts ?? [
    { ctidTraderAccountId: 777001, isLive: false, brokerTitleShort: "Demo", traderLogin: 4242 },
  ]
  let authAttempts = 0
  return (msg: any): any => {
    const type = Number(msg.payloadType)
    const p = msg.payload ?? {}
    switch (type) {
      case EXEC_PAYLOAD.APP_AUTH_REQ:
        return envelope(msg, EXEC_PAYLOAD.APP_AUTH_RES, {})
      case EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ:
        return envelope(msg, EXEC_PAYLOAD.GET_ACCOUNTS_BY_TOKEN_RES, {
          ctidTraderAccount: accounts,
          permissionScope: "SCOPE_TRADE",
        })
      case EXEC_PAYLOAD.ACCOUNT_AUTH_REQ: {
        authAttempts += 1
        if (authAttempts <= (opts.authFailuresBeforeSuccess ?? 0)) {
          return envelope(msg, EXEC_PAYLOAD.OA_ERROR_RES, { errorCode: "UNAUTHORIZED" })
        }
        return envelope(msg, EXEC_PAYLOAD.ACCOUNT_AUTH_RES, { ctidTraderAccountId: p.ctidTraderAccountId })
      }
      case EXEC_PAYLOAD.SYMBOLS_LIST_REQ:
        return envelope(msg, EXEC_PAYLOAD.SYMBOLS_LIST_RES, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          symbol: opts.symbols ?? [
            { symbolId: 41, symbolName: "XAUUSD", enabled: true },
            { symbolId: 99, symbolName: "EURUSD", enabled: true },
          ],
        })
      case EXEC_PAYLOAD.SYMBOL_BY_ID_REQ:
        return envelope(msg, EXEC_PAYLOAD.SYMBOL_BY_ID_RES, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          symbol: [
            {
              symbolId: 41,
              digits: 2,
              pipPosition: 2,
              lotSize: 10000,
              minVolume: 100,
              maxVolume: 1000000,
              stepVolume: 100,
            },
          ],
        })
      case EXEC_PAYLOAD.NEW_ORDER_REQ: {
        if (opts.newOrder === "orderError") {
          return envelope(msg, EXEC_PAYLOAD.ORDER_ERROR_EVENT, { errorCode: "INSUFFICIENT_MARGIN" })
        }
        if (opts.newOrder === "rejected") {
          return envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
            ctidTraderAccountId: p.ctidTraderAccountId,
            executionType: 7,
            errorCode: "INVALID_VOLUME",
          })
        }
        const filled = envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          executionType: 3,
          order: { orderId: 5551, positionId: 9001 },
          position: {
            positionId: 9001,
            tradeData: { symbolId: 41, volume: p.volume, tradeSide: p.tradeSide, label: p.label },
            price: 4000.5,
            stopLoss: p.stopLoss ?? null,
          },
          deal: { orderId: 5551, positionId: 9001, executionPrice: 4000.5 },
        })
        if (opts.newOrder === "twoStep") {
          const accepted = envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
            ctidTraderAccountId: p.ctidTraderAccountId,
            executionType: 2,
            order: { orderId: 5551 },
          })
          return [accepted, filled]
        }
        return filled
      }
      case EXEC_PAYLOAD.CLOSE_POSITION_REQ:
        return envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          executionType: 3,
          order: { orderId: 5552 },
          deal: { orderId: 5552, positionId: p.positionId, executionPrice: 4010 },
        })
      case EXEC_PAYLOAD.AMEND_POSITION_SLTP_REQ:
        return envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          executionType: 2,
          order: { orderId: 5553 },
        })
      case EXEC_PAYLOAD.RECONCILE_REQ:
        return envelope(msg, EXEC_PAYLOAD.RECONCILE_RES, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          position: opts.reconcilePositions ?? [],
          order: [],
        })
      default:
        return null
    }
  }
}

class FakeQuery {
  private filters: Array<(row: any) => boolean> = []
  private limitN: number | null = null
  private mode: "select" | "upsert" | "insert" | "update" = "select"
  private upsertRow: any = null
  private insertRow: any = null
  private updateRow: any = null
  private conflictCol: string | null = null
  private conflictDoNothing = false
  private singleMode = false

  constructor(private db: FakeDb, private table: string) {}

  select(): this {
    return this
  }
  eq(col: string, value: unknown): this {
    this.filters.push((row) => row[col] === value)
    return this
  }
  in(col: string, values: unknown[]): this {
    this.filters.push((row) => values.includes(row[col]))
    return this
  }
  not(col: string, _op: string, value: unknown): this {
    this.filters.push((row) => (value === null ? row[col] != null : row[col] !== value))
    return this
  }
  is(col: string, value: unknown): this {
    this.filters.push((row) => (value === null ? row[col] == null : row[col] === value))
    return this
  }
  lt(col: string, value: unknown): this {
    this.filters.push((row) => String(row[col]) < String(value))
    return this
  }
  insert(row: any): this {
    this.mode = "insert"
    this.insertRow = row
    return this
  }
  onConflict(col: string): this {
    this.conflictCol = col
    return this
  }
  doNothing(): this {
    this.conflictDoNothing = true
    return this
  }
  update(row: any): this {
    this.mode = "update"
    this.updateRow = row
    return this
  }
  maybeSingle(): this {
    this.limitN = 1
    this.singleMode = true
    return this
  }
  order(): this {
    return this
  }
  limit(n: number): this {
    this.limitN = n
    return this
  }
  upsert(row: any): this {
    this.mode = "upsert"
    this.upsertRow = row
    return this
  }

  then(onFulfilled?: any, onRejected?: any): Promise<any> {
    return Promise.resolve()
      .then(() => this.execute())
      .then(onFulfilled, onRejected)
  }
  catch(onRejected?: any): Promise<any> {
    return Promise.resolve()
      .then(() => this.execute())
      .then(undefined, onRejected)
  }

  private execute(): { data: any; error: null } {
    this.db.queries += 1
    const rows = this.db.tables[this.table]
    if (this.mode === "upsert") {
      const key = "paper_position_id"
      const idx = rows.findIndex((r: any) => r[key] === this.upsertRow[key])
      const stored = { ...this.upsertRow }
      if (idx >= 0) rows[idx] = stored
      else rows.push(stored)
      return { data: null, error: null }
    }
    if (this.mode === "insert") {
      // Enforce the paper_position_id UNIQUE constraint like Postgres.
      const key = this.conflictCol ?? "paper_position_id"
      const clash = rows.some((r: any) => r[key] === this.insertRow[key])
      if (clash && this.conflictDoNothing) return { data: [], error: null }
      if (clash) return { data: [], error: { message: "duplicate key" } as any }
      const stored = { ...this.insertRow }
      rows.push(stored)
      return { data: [stored], error: null }
    }
    if (this.mode === "update") {
      const matched = rows.filter((row: any) => this.filters.every((f) => f(row)))
      for (const row of matched) Object.assign(row, this.updateRow)
      return { data: matched.map((r: any) => ({ ...r })), error: null }
    }
    let selected = rows.filter((row: any) => this.filters.every((f) => f(row)))
    if (this.limitN != null) selected = selected.slice(0, this.limitN)
    if (this.singleMode) {
      return { data: selected.length > 0 ? selected[0] : null, error: null }
    }
    return { data: selected.map((r: any) => ({ ...r })), error: null }
  }
}

class FakeDb {
  tables: Record<string, any[]> = { paper_positions: [], broker_executions: [] }
  queries = 0
  from(table: string): FakeQuery {
    return new FakeQuery(this, table)
  }
}

/* --------------------------------------------------------------- fixtures */

const SYMBOL = {
  symbolId: 41,
  symbolName: "XAUUSD",
  digits: 2,
  lotSizeCents: 10000,
  minVolumeCents: 100,
  maxVolumeCents: 1000000,
  stepVolumeCents: 100,
}

function paperRow(over: Partial<PaperPositionRow> = {}): PaperPositionRow {
  return {
    id: 101,
    symbol: "XAU/USD",
    interval: "1h",
    strategy_id: "direction-baseline",
    strategy_name: "Direction Baseline",
    setup_key: "k1",
    signal_fingerprint: "f1",
    signal_time: "2026-12-30T00:00:00.000Z",
    direction: "bullish",
    status: "open",
    confluence: {},
    rules: {},
    atr: 20,
    stop_atrs: 1.5,
    target_r: 3,
    entry_time: "2026-12-30T01:00:00.000Z",
    entry_price: 4000,
    stop_price: 3970,
    target_price: 4090,
    quantity: 3.33,
    equity_before: 10000,
    risk_amount: 99.9,
    last_evaluated_time: null,
    mark_price: 4000,
    exit_time: null,
    exit_price: null,
    exit_reason: null,
    pnl: null,
    pnl_r: null,
    exit_mode: "scale_out",
    initial_stop_price: 3970,
    current_stop_price: 3970,
    leg1_target_price: 4030,
    leg2_target_price: 4060,
    leg3_target_price: 4090,
    legs: [],
    stop_adjustments: [],
    realized_pnl: 0,
    realized_r: 0,
    ...over,
  }
}

function execRow(over: Partial<BrokerExecutionRow> = {}): BrokerExecutionRow {
  return {
    paper_position_id: 101,
    mode: "live",
    status: "open",
    side: "BUY",
    broker_order_id: 5551,
    broker_position_id: 9001,
    symbol_id: 41,
    volume_cents: 300,
    closed_volume_cents: 0,
    entry_price: 4000,
    stop_loss: 3970,
    take_profit: null,
    legs_closed: 0,
    last_stop_sent: 3970,
    intended_payload: null,
    last_event: null,
    error: null,
    attempts: 0,
    claim_token: null,
    ...over,
  }
}

const BASE_CONFIG = { maxOpen: 12, maxNewPerPass: 3, labelPrefix: "xau-lab" }

async function makeSession(script: BrokerScriptOptions = {}) {
  const socket = new FakeSocket(brokerResponder(script))
  const session = new CTraderExecSession(
    {
      host: CTRADER_DEMO_WS_HOST,
      clientId: "cid",
      clientSecret: "csec",
      accessToken: "tok",
    },
    () => socket,
  )
  await session.open()
  return { session, socket }
}

const EXEC_ENV = {
  CTRADER_EXEC_ENABLED: "1",
  CTRADER_CLIENT_ID: "cid",
  CTRADER_CLIENT_SECRET: "csec",
  CTRADER_ACCESS_TOKEN: "tok",
}

/* ------------------------------------------------------------ config/init */

test("readBrokerExecConfig: disabled unless CTRADER_EXEC_ENABLED=1, dry-run unless explicitly 0", () => {
  assert.equal(readBrokerExecConfig({}).enabled, false)
  assert.equal(readBrokerExecConfig({ CTRADER_EXEC_ENABLED: "1" }).enabled, true)
  assert.equal(readBrokerExecConfig({ CTRADER_EXEC_ENABLED: "1" }).dryRun, true)
  assert.equal(readBrokerExecConfig({ CTRADER_EXEC_ENABLED: "1", CTRADER_EXEC_DRY_RUN: "0" }).dryRun, false)
  assert.equal(readBrokerExecConfig({ CTRADER_EXEC_ENABLED: "1", CTRADER_EXEC_MAX_NEW_PER_PASS: "99" }).maxNewPerPass, 20)
})

test("exec session refuses live hosts but allows sandbox", () => {
  assert.throws(
    () =>
      new CTraderExecSession(
        { host: "wss://live.ctraderapi.com:5036", clientId: "a", clientSecret: "b", accessToken: "t" },
        () => {
          throw new Error("unused")
        },
      ),
    (error: unknown) => error instanceof CTraderExecError && error.code === "EXEC_HOST_NOT_ALLOWED",
  )
  const sandbox = new CTraderExecSession(
    { host: CTRADER_SANDBOX_WS_HOST, clientId: "a", clientSecret: "b", accessToken: "t" },
    () => {
      throw new Error("unused")
    },
  )
  assert.ok(sandbox)
})

test("resolveExecHost: demo default, sandbox selectable, live/garbage refused", () => {
  assert.equal(resolveExecHost(undefined), CTRADER_DEMO_WS_HOST)
  assert.equal(resolveExecHost(""), CTRADER_DEMO_WS_HOST)
  assert.equal(resolveExecHost("demo"), CTRADER_DEMO_WS_HOST)
  // No sandbox proxy exists; the keyword resolves to the demo endpoint.
  assert.equal(resolveExecHost(" sandbox "), CTRADER_DEMO_WS_HOST)
  assert.equal(resolveExecHost(CTRADER_SANDBOX_WS_HOST), CTRADER_DEMO_WS_HOST)
  assert.throws(() => resolveExecHost("wss://live.ctraderapi.com:5036"), /EXEC_HOST_NOT_ALLOWED/)
  assert.throws(() => resolveExecHost("live"), /EXEC_HOST_NOT_ALLOWED/)
  assert.throws(() => resolveExecHost("https://example.com"), /EXEC_HOST_NOT_ALLOWED/)
})

test("pickExecAccount: demo-only selection rules", () => {
  const demo = { id: "1", isLive: false, broker: "D", login: null }
  const live = { id: "2", isLive: true, broker: "L", login: null }
  assert.equal(pickExecAccount([demo, live], {}).id, "1")
  assert.throws(() => pickExecAccount([live], { explicitId: "2" }), /EXEC_LIVE_ACCOUNT_REFUSED/)
  assert.throws(() => pickExecAccount([live], {}), /EXEC_DEMO_ACCOUNT_NOT_FOUND/)
  assert.throws(() => pickExecAccount([demo, { ...demo, id: "3" }], {}), /EXEC_DEMO_ACCOUNT_AMBIGUOUS/)
  assert.throws(() => pickExecAccount([demo], { explicitId: "9" }), /EXEC_ACCOUNT_NOT_IN_TOKEN/)
})

test("protocolVolumeForQuantity: oz -> cents rounded down to step, min/max honored", () => {
  assert.deepEqual(protocolVolumeForQuantity(3.33, SYMBOL), { volumeCents: 300, belowMin: false })
  assert.deepEqual(protocolVolumeForQuantity(0.5, SYMBOL), { volumeCents: 0, belowMin: true })
  assert.deepEqual(protocolVolumeForQuantity(10, SYMBOL), { volumeCents: 1000, belowMin: false })
  const capped = protocolVolumeForQuantity(100000, SYMBOL)
  assert.equal(capped.volumeCents, 1000000)
})

/* -------------------------------------------------------------- wire level */

test("newOrder sends MARKET payload and parses ids from the execution event", async () => {
  const { session, socket } = await makeSession()
  const result = await session.newOrder({
    accountId: "777001",
    symbolId: 41,
    side: "BUY",
    volumeCents: 300,
    stopLoss: 3970,
    takeProfit: null,
    label: "xau-lab-101",
    comment: "xau-lab direction-baseline #101",
  })
  assert.equal(result.positionId, "9001")
  assert.equal(result.orderId, "5551")
  const sent = socket.sent.find((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ)
  assert.equal(sent.payload.orderType, 1)
  assert.equal(sent.payload.tradeSide, 1)
  assert.equal(sent.payload.volume, 300)
  assert.equal(sent.payload.stopLoss, 3970)
  assert.equal(sent.payload.label, "xau-lab-101")
  assert.equal("takeProfit" in sent.payload, false)
  await session.close()
})

test("newOrder waits through ACCEPTED for the FILLED event carrying the position", async () => {
  const { session } = await makeSession({ newOrder: "twoStep" })
  const result = await session.newOrder({
    accountId: "777001",
    symbolId: 41,
    side: "SELL",
    volumeCents: 100,
    stopLoss: 4030,
    label: "xau-lab-102",
  })
  assert.equal(result.positionId, "9001")
  assert.equal(result.executionType, 3)
  await session.close()
})

test("order errors reject with the sanitized broker error code", async () => {
  const { session } = await makeSession({ newOrder: "orderError" })
  await assert.rejects(
    session.newOrder({ accountId: "777001", symbolId: 41, side: "BUY", volumeCents: 100, label: "x" }),
    (error: unknown) => error instanceof CTraderExecError && error.code === "INSUFFICIENT_MARGIN",
  )
  await session.close()

  const rejected = await makeSession({ newOrder: "rejected" })
  await assert.rejects(
    rejected.session.newOrder({ accountId: "777001", symbolId: 41, side: "BUY", volumeCents: 100, label: "x" }),
    (error: unknown) => error instanceof CTraderExecError && error.code === "INVALID_VOLUME",
  )
  await rejected.session.close()
})

test("discoverSymbol parses digits and volume rules; ambiguity is an error", async () => {
  const { session } = await makeSession()
  const accountId = (await session.resolveAccounts()).accounts[0].id
  await session.accountAuth(accountId)
  const symbol = await session.discoverSymbol(accountId)
  assert.equal(symbol.symbolId, 41)
  assert.equal(symbol.digits, 2)
  assert.equal(symbol.minVolumeCents, 100)
  assert.equal(symbol.stepVolumeCents, 100)
  await session.close()

  const ambiguous = await makeSession({
    symbols: [
      { symbolId: 41, symbolName: "XAUUSD", enabled: true },
      { symbolId: 42, symbolName: "XAUUSD", enabled: true },
    ],
  })
  const ambId = (await ambiguous.session.resolveAccounts()).accounts[0].id
  await assert.rejects(ambiguous.session.discoverSymbol(ambId), /EXEC_SYMBOL_AMBIGUOUS/)
  await ambiguous.session.close()
})

test("close/amend send absolute payloads; reconcile parses positions defensively", async () => {
  const { session, socket } = await makeSession({
    reconcilePositions: [
      {
        positionId: 9001,
        positionStatus: 1,
        swap: 0,
        price: 4000.5,
        stopLoss: 3970,
        tradeData: { symbolId: 41, volume: 300, tradeSide: "BUY", label: "xau-lab-101" },
      },
      { bogus: true },
    ],
  })
  await session.accountAuth("777001")
  await session.closePosition({ accountId: "777001", positionId: "9001", volumeCents: 200 })
  await session.amendPositionSltp({ accountId: "777001", positionId: "9001", stopLoss: 3985 })
  const closeMsg = socket.sent.find((m) => m.payloadType === EXEC_PAYLOAD.CLOSE_POSITION_REQ)
  assert.equal(closeMsg.payload.volume, 200)
  assert.equal(closeMsg.payload.positionId, 9001)
  const amendMsg = socket.sent.find((m) => m.payloadType === EXEC_PAYLOAD.AMEND_POSITION_SLTP_REQ)
  assert.equal(amendMsg.payload.stopLoss, 3985)

  const positions = await session.reconcilePositions("777001")
  assert.equal(positions.length, 1)
  assert.equal(positions[0].side, "BUY")
  assert.equal(positions[0].label, "xau-lab-101")
  await session.close()
})

test("refreshExecAccessToken: success, http failure, missing refresh token", async () => {
  const okFetch = (async () => ({ ok: true, json: async () => ({ access_token: "tok2" }) })) as any
  assert.equal(
    await refreshExecAccessToken({ clientId: "cid", clientSecret: "s", refreshToken: "r1" }, okFetch),
    "tok2",
  )
  const badFetch = (async () => ({ ok: false, json: async () => ({}) })) as any
  await assert.rejects(
    refreshExecAccessToken({ clientId: "cid", clientSecret: "s", refreshToken: "r1" }, badFetch),
    /EXEC_TOKEN_REFRESH_FAILED/,
  )
  await assert.rejects(
    refreshExecAccessToken({ clientId: "cid", clientSecret: "s", refreshToken: null }, okFetch),
    /EXEC_REFRESH_TOKEN_MISSING/,
  )
})

/* ------------------------------------------------------------ broker labels */

test("strategyCode maps all nine strategies to A01..A09, unknown -> null", () => {
  assert.equal(strategyCode("direction-baseline"), "A01")
  assert.equal(strategyCode("two-of-three"), "A02")
  assert.equal(strategyCode("full-confluence"), "A03")
  assert.equal(strategyCode("full-momentum"), "A04")
  assert.equal(strategyCode("two-momentum"), "A05")
  assert.equal(strategyCode("full-ema"), "A06")
  assert.equal(strategyCode("full-rsi"), "A07")
  assert.equal(strategyCode("two-ema-rsi"), "A08")
  assert.equal(strategyCode("strict-all"), "A09")
  assert.equal(strategyCode("no-such-strategy"), null)
})

test("brokerLabel: prefix + strategy/timeframe descriptor + paper id, sanitized", () => {
  assert.equal(brokerLabel({ labelPrefix: "xau-lab" }, 101), "xau-lab-101")
  assert.equal(brokerLabel({ labelPrefix: "xau-lab" }, 101, "a01-1h"), "xau-lab-a01-1h-101")
  assert.equal(brokerLabel({ labelPrefix: "xau-lab" }, 101, " A08_4H "), "xau-lab-a08-4h-101")
  assert.equal(
    paperLabelDescriptor({ strategy_id: "direction-baseline", interval: "1h" }),
    "a01-1h",
  )
  assert.equal(paperLabelDescriptor({ strategy_id: "two-ema-rsi", interval: "4h" }), "a08-4h")
  assert.equal(paperLabelDescriptor({ strategy_id: "mystery", interval: "4h" }), "unknown-4h")
})

/* ----------------------------------------------------------------- planner */

test("planner: fresh scale-out activation has SL only; fixed gets SL+2R TP", () => {
  const scaleOut = planExecActions({
    paper: paperRow(),
    exec: null,
    symbol: SYMBOL,
    brokerPosition: undefined,
    openLiveCount: 0,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.equal(scaleOut.actions.length, 1)
  assert.equal(scaleOut.actions[0].kind, "new_order")
  assert.equal(scaleOut.actions[0].volumeCents, 300)
  assert.equal(scaleOut.actions[0].payload.stopLoss, 3970)
  assert.equal("takeProfit" in scaleOut.actions[0].payload, false)
  assert.equal(scaleOut.actions[0].payload.label, "xau-lab-a01-1h-101")

  const fixed = planExecActions({
    paper: paperRow({ exit_mode: "fixed", target_r: 2, target_price: 4060 }),
    exec: null,
    symbol: SYMBOL,
    brokerPosition: undefined,
    openLiveCount: 0,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.equal(fixed.actions[0].payload.takeProfit, 4060)
})

test("planner: limits and below-min skips", () => {
  const base = {
    paper: paperRow(),
    exec: null,
    symbol: SYMBOL,
    brokerPosition: undefined,
    openLiveCount: 0,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  }
  assert.equal(planExecActions({ ...base, openLiveCount: 12, newOrdersUsedThisPass: 0 }).skipReason, "MAX_OPEN_REACHED")
  assert.equal(planExecActions({ ...base, openLiveCount: 0, newOrdersUsedThisPass: 3 }).skipReason, "PASS_NEW_ORDER_LIMIT")
  assert.equal(
    planExecActions({ ...base, paper: paperRow({ quantity: 0.5 }) }).skipReason,
    "BELOW_MIN_VOLUME",
  )
})

test("planner: live leg sync closes filled legs then amends the stop", () => {
  const paper = paperRow({
    current_stop_price: 3985,
    legs: [
      { leg: 1, fraction: 0.5, quantity: 1.665, target_price: 4030, exit_time: "2026-12-30T05:00:00.000Z", exit_price: 4030, exit_reason: "target", pnl: 50, pnl_r: 1 },
    ],
  })
  const brokerPos = {
    positionId: "9001",
    symbolId: 41,
    side: "BUY" as const,
    volumeCents: 300,
    entryPrice: 4000,
    stopLoss: 3970,
    takeProfit: null,
    label: "xau-lab-101",
    openTimestamp: null,
  }
  const plan = planExecActions({
    paper,
    exec: execRow(),
    symbol: SYMBOL,
    brokerPosition: brokerPos,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.deepEqual(plan.actions.map((a) => a.kind), ["close_leg", "amend_sltp"])
  assert.equal(plan.actions[0].volumeCents, 100)
  assert.equal(plan.actions[1].stopLoss, 3985)

  const settled = planExecActions({
    paper,
    exec: execRow({ legs_closed: 1, last_stop_sent: 3985 }),
    symbol: SYMBOL,
    brokerPosition: brokerPos,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.deepEqual(settled.actions, [])
})

test("planner: closed paper closes broker remainder; absent broker is terminal/missing", () => {
  const closed = paperRow({ status: "closed", exit_time: "2026-12-30T09:00:00.000Z", exit_price: 3970, exit_reason: "stop-loss", pnl: -99.9, pnl_r: -1 })
  const brokerPos = {
    positionId: "9001",
    symbolId: 41,
    side: "BUY" as const,
    volumeCents: 200,
    entryPrice: 4000,
    stopLoss: 3985,
    takeProfit: null,
    label: "xau-lab-101",
    openTimestamp: null,
  }
  const remainder = planExecActions({
    paper: closed,
    exec: execRow({ legs_closed: 1, closed_volume_cents: 100 }),
    symbol: SYMBOL,
    brokerPosition: brokerPos,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.equal(remainder.actions[0].kind, "close_remainder")
  assert.equal(remainder.actions[0].volumeCents, 200)

  const gone = planExecActions({
    paper: closed,
    exec: execRow(),
    symbol: SYMBOL,
    brokerPosition: null,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.equal(gone.terminalClosed, true)

  const missing = planExecActions({
    paper: paperRow(),
    exec: execRow(),
    symbol: SYMBOL,
    brokerPosition: null,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  // The paper is open but the broker position is absent from reconcile:
  // the broker exited it (SL/TP or manual close) — a clean, expected event.
  assert.equal(missing.skipReason, "BROKER_CLOSED_EXTERNALLY")
})

/* ------------------------------------------------------------------ engine */

function makeEngineDeps(
  script: BrokerScriptOptions,
  env: Record<string, string | undefined>,
  expectedHost: string = CTRADER_DEMO_WS_HOST,
) {
  const db = new FakeDb()
  const sockets: FakeSocket[] = []
  const sessionFactory = (url: string) => {
    assert.equal(url, expectedHost)
    const socket = new FakeSocket(brokerResponder(script))
    sockets.push(socket)
    return socket
  }
  return { db, sockets, deps: { env, sessionFactory } }
}

test("engine: disabled config is a complete no-op (no socket, no DB)", async () => {
  const { db, sockets, deps } = makeEngineDeps({}, {})
  db.tables.paper_positions.push(paperRow())
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "disabled")
  assert.equal(sockets.length, 0)
  assert.equal(db.queries, 0)
})

test("engine dry-run: connects read-only, sends no orders, records intended payload", async () => {
  const { db, sockets, deps } = makeEngineDeps({}, { ...EXEC_ENV })
  db.tables.paper_positions.push(paperRow({ exit_mode: "fixed", target_r: 2, target_price: 4060 }))
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "ok")
  assert.equal(summary.mode, "dry_run")
  assert.equal(summary.dryRunActions, 1)
  assert.equal(sockets.length, 1)
  const sent = sockets[0].sentTypes()
  assert.equal(sent.includes(EXEC_PAYLOAD.NEW_ORDER_REQ), false)
  assert.equal(db.tables.broker_executions.length, 1)
  const row = db.tables.broker_executions[0]
  assert.equal(row.mode, "dry_run")
  assert.equal(row.status, "pending")
  assert.equal(row.intended_payload[0].kind, "new_order")
  assert.equal(row.intended_payload[0].payload.takeProfit, 4060)
  assert.equal(row.volume_cents, 300)
  assert.equal(row.broker_position_id, null)
})

test("engine live: places the demo order and records broker ids", async () => {
  const { db, sockets, deps } = makeEngineDeps({}, { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" })
  db.tables.paper_positions.push(paperRow())
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "ok")
  assert.equal(summary.opened, 1)
  assert.equal(sockets[0].sentTypes().includes(EXEC_PAYLOAD.NEW_ORDER_REQ), true)
  const row = db.tables.broker_executions[0]
  assert.equal(row.mode, "live")
  assert.equal(row.status, "open")
  assert.equal(row.broker_order_id, 5551)
  assert.equal(row.broker_position_id, 9001)
  assert.equal(row.last_stop_sent, 3970)
})

test("engine: live-only token accounts abort the pass before any order", async () => {
  const { db, sockets, deps } = makeEngineDeps(
    { accounts: [{ ctidTraderAccountId: 777002, isLive: true, brokerTitleShort: "Live", traderLogin: 9 }] },
    { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" },
  )
  db.tables.paper_positions.push(paperRow())
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "error")
  assert.ok(summary.errors.includes("EXEC_DEMO_ACCOUNT_NOT_FOUND"))
  assert.equal(sockets[0].sentTypes().includes(EXEC_PAYLOAD.NEW_ORDER_REQ), false)
  // The atomic claim inserted the reservation row before the session failed;
  // the outer catch released the claim so the next pass can reclaim it.
  assert.equal(db.tables.broker_executions.length, 1)
  const claimed = db.tables.broker_executions[0]
  assert.equal(claimed.status, "pending")
  assert.equal(claimed.claim_token, null)
  assert.equal(claimed.broker_position_id ?? null, null)
})

test("engine live leg sync: partial close then stop amend after a paper leg fill", async () => {
  const brokerPosition = {
    positionId: 9001,
    positionStatus: 1,
    swap: 0,
    price: 4000,
    stopLoss: 3970,
    tradeData: { symbolId: 41, volume: 300, tradeSide: 1, label: "xau-lab-a01-1h-101" },
  }
  const { db, sockets, deps } = makeEngineDeps(
    { reconcilePositions: [brokerPosition] },
    { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" },
  )
  db.tables.paper_positions.push(
    paperRow({
      current_stop_price: 3985,
      legs: [
        { leg: 1, fraction: 0.5, quantity: 1.665, target_price: 4030, exit_time: "2026-12-30T05:00:00.000Z", exit_price: 4030, exit_reason: "target", pnl: 50, pnl_r: 1 },
      ],
    }),
  )
  db.tables.broker_executions.push(execRow())
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "ok")
  const sent = sockets[0].sent
  const closeMsg = sent.find((m) => m.payloadType === EXEC_PAYLOAD.CLOSE_POSITION_REQ)
  const amendMsg = sent.find((m) => m.payloadType === EXEC_PAYLOAD.AMEND_POSITION_SLTP_REQ)
  assert.equal(closeMsg.payload.volume, 100)
  assert.equal(amendMsg.payload.stopLoss, 3985)
  assert.ok(sent.indexOf(closeMsg) < sent.indexOf(amendMsg))
  const row = db.tables.broker_executions[0]
  assert.equal(row.legs_closed, 1)
  assert.equal(row.last_stop_sent, 3985)
  assert.equal(row.closed_volume_cents, 100)
})

test("engine: expired access token triggers one refresh and retry", async () => {
  const { db, sockets, deps } = makeEngineDeps(
    { authFailuresBeforeSuccess: 1 },
    { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0", CTRADER_REFRESH_TOKEN: "refresh-1" },
  )
  db.tables.paper_positions.push(paperRow())
  let fetchCalls = 0
  const fetchFn = (async () => {
    fetchCalls += 1
    return { ok: true, json: async () => ({ access_token: "tok2" }) }
  }) as any
  const summary = await runBrokerExecPass(db, { ...deps, fetchFn })
  assert.equal(summary.status, "ok")
  assert.equal(fetchCalls, 1)
  const authMsgs = sockets[0].sent.filter((m) => m.payloadType === EXEC_PAYLOAD.ACCOUNT_AUTH_REQ)
  assert.equal(authMsgs.length, 2)
  assert.equal(authMsgs[1].payload.accessToken, "tok2")
})

test("engine dry-run on sandbox host: CTRADER_EXEC_HOST selects the sandbox endpoint", async () => {
  const { db, sockets, deps } = makeEngineDeps(
    {},
    { ...EXEC_ENV, CTRADER_EXEC_HOST: "sandbox" },
    CTRADER_SANDBOX_WS_HOST,
  )
  db.tables.paper_positions.push(paperRow())
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "ok")
  assert.equal(summary.dryRunActions, 1)
  assert.equal(sockets.length, 1)
})

test("engine: a broker order error aborts the pass and records the failed row", async () => {
  const { db, sockets, deps } = makeEngineDeps(
    { newOrder: "orderError" },
    { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" },
  )
  db.tables.paper_positions.push(paperRow())
  db.tables.paper_positions.push(paperRow({ id: 102, setup_key: "k2" }))
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.status, "error")
  assert.ok(summary.errors.includes("INSUFFICIENT_MARGIN"))
  const newOrders = sockets[0].sent.filter((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ)
  assert.equal(newOrders.length, 1)
  const row = db.tables.broker_executions.find((r: any) => r.paper_position_id === 101)
  assert.equal(row.status, "error")
  assert.equal(row.error, "INSUFFICIENT_MARGIN")
})

/* ----------------------------------------------------- audit remediation */

test("engine: atomic claim prevents duplicate orders across overlapping passes", async () => {
  // Pass A claims the paper and places the order.
  const { db, sockets, deps } = makeEngineDeps({}, { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" })
  db.tables.paper_positions.push(paperRow())
  const summaryA = await runBrokerExecPass(db, deps)
  assert.equal(summaryA.opened, 1)
  assert.equal(
    sockets[0].sent.filter((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ).length,
    1,
  )

  // Pass B (a second invocation — e.g. manual click + cron overlap): the row
  // is already mirrored with broker ids, so no new order is sent.
  const { db: db2, sockets: sockets2, deps: deps2 } = makeEngineDeps(
    {},
    { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" },
  )
  db2.tables.paper_positions.push(paperRow())
  db2.tables.broker_executions.push(db.tables.broker_executions[0])
  const summaryB = await runBrokerExecPass(db2, deps2)
  assert.equal(summaryB.opened, 0)
  assert.equal(
    sockets2[0].sent.filter((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ).length,
    0,
  )

  // Pass C: the row is claimed by ANOTHER in-flight pass (claim_token set,
  // no broker ids yet). The atomic gate must refuse the claim and send
  // nothing — the duplicate-order window is closed.
  const { db: db3, sockets: sockets3, deps: deps3 } = makeEngineDeps(
    {},
    { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" },
  )
  db3.tables.paper_positions.push(paperRow())
  db3.tables.broker_executions.push({
    ...execRow(),
    status: "pending",
    broker_order_id: null,
    broker_position_id: null,
    attempts: 1,
    claim_token: "other-in-flight-pass",
  })
  const summaryC = await runBrokerExecPass(db3, deps3)
  assert.equal(summaryC.opened, 0)
  assert.equal(
    sockets3[0].sent.filter((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ).length,
    0,
  )
})

test("engine: late fill (orphan event) reconciles a timed-out send", async () => {
  const db = new FakeDb()
  db.tables.paper_positions.push(paperRow())
  // Row from a previous pass whose new-order send timed out (EXEC_TIMEOUT),
  // currently owned by another in-flight pass so this pass cannot retry it.
  db.tables.broker_executions.push({
    ...execRow(),
    status: "error",
    error: "EXEC_TIMEOUT",
    broker_order_id: null,
    broker_position_id: null,
    attempts: 1,
    claim_token: "other-in-flight-pass",
  })

  let orphanSocket: FakeSocket | null = null
  const sessionFactory = (url: string) => {
    orphanSocket = new FakeSocket((msg: any) => {
      if (msg.payloadType === EXEC_PAYLOAD.ACCOUNT_AUTH_REQ) {
        const sock = orphanSocket!
        // A late FILLED event for the paper's label arrives after the local
        // request already timed out — the broker DID fill the order.
        queueMicrotask(() =>
          sock.inject("message", {
            data: JSON.stringify({
              clientMsgId: "late-fill-1",
              payloadType: EXEC_PAYLOAD.EXECUTION_EVENT,
              payload: {
                executionType: 3,
                position: {
                  positionId: 9001,
                  tradeData: { symbolId: 41, volume: 300, tradeSide: 1, label: "xau-lab-a01-1h-101" },
                },
                deal: { orderId: 5551, positionId: 9001, executionPrice: 4000.5 },
              },
            }),
          }),
        )
        return envelope(msg, EXEC_PAYLOAD.ACCOUNT_AUTH_RES, { ctidTraderAccountId: msg.payload.ctidTraderAccountId })
      }
      return brokerResponder({})(msg)
    })
    return orphanSocket
  }

  const summary = await runBrokerExecPass(db, {
    env: { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" },
    sessionFactory,
  })
  assert.equal(summary.status, "ok")
  assert.equal(summary.opened, 0)
  assert.equal(summary.reconciled, 1)
  const row = db.tables.broker_executions[0]
  assert.equal(row.status, "open")
  assert.equal(row.broker_order_id, 5551)
  assert.equal(row.broker_position_id, 9001)
  assert.equal(row.error, null)
})

test("engine: max attempts cut-off prevents indefinite retries", async () => {
  const { db, sockets, deps } = makeEngineDeps({}, { ...EXEC_ENV, CTRADER_EXEC_DRY_RUN: "0" })
  db.tables.paper_positions.push(paperRow())
  // Two failed sends already (attempts = 2): the claim must refuse and the
  // row must be flagged permanently instead of re-sending every scan.
  db.tables.broker_executions.push({
    ...execRow(),
    status: "error",
    error: "EXEC_TIMEOUT",
    broker_order_id: null,
    broker_position_id: null,
    attempts: 2,
  })
  const summary = await runBrokerExecPass(db, deps)
  assert.equal(summary.opened, 0)
  assert.equal(
    sockets[0].sent.filter((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ).length,
    0,
  )
  const row = db.tables.broker_executions[0]
  assert.equal(row.status, "error")
  assert.equal(row.error, "MAX_ATTEMPTS_EXCEEDED")
})

test("planner: closed paper replays unacknowledged leg closes before remainder", () => {
  const paper = paperRow({
    status: "closed",
    exit_time: "2026-12-30T09:00:00.000Z",
    exit_price: 4015,
    exit_reason: "stop",
    legs: [
      { leg: 1, fraction: 0.5, quantity: 1.665, target_price: 4030, exit_time: "2026-12-30T09:00:00.000Z", exit_price: 4030, exit_reason: "target", pnl: 50, pnl_r: 1 },
    ],
  })
  const brokerPos = {
    positionId: "9001",
    symbolId: 41,
    side: "BUY" as const,
    volumeCents: 300,
    entryPrice: 4000,
    stopLoss: 3970,
    takeProfit: null,
    label: "xau-lab-a01-1h-101",
    openTimestamp: null,
  }
  const plan = planExecActions({
    paper,
    exec: execRow({ legs_closed: 0 }),
    symbol: SYMBOL,
    brokerPosition: brokerPos,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.deepEqual(
    plan.actions.map((a) => a.kind),
    ["close_leg", "close_remainder"],
  )
  assert.equal(plan.actions[0].leg, 1)
  assert.equal(plan.actions[0].volumeCents, 100)
  assert.equal(plan.actions[1].volumeCents, 300)

  // Once leg 1 is acknowledged, only the remainder close remains.
  const settled = planExecActions({
    paper,
    exec: execRow({ legs_closed: 1, closed_volume_cents: 100 }),
    symbol: SYMBOL,
    brokerPosition: brokerPos,
    openLiveCount: 1,
    newOrdersUsedThisPass: 0,
    config: BASE_CONFIG,
  })
  assert.deepEqual(
    settled.actions.map((a) => a.kind),
    ["close_remainder"],
  )
})
