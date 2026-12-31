import assert from "node:assert/strict"
import test from "node:test"

import {
  CTRADER_DEMO_WS_HOST,
  CTRADER_SANDBOX_WS_HOST,
  EXEC_PAYLOAD,
  type ExecSymbolInfo,
  type SocketLike,
} from "./ctraderExec"
import {
  BrokerTestError,
  maskAccountId,
  readBrokerTestConfig,
  runBrokerTestClosePosition,
  runBrokerTestProbe,
  runBrokerTestSellOneLot,
  sanitizePermissionScope,
  testLabel,
  volumeForOneLot,
} from "./brokerTest"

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
}

function envelope(msg: any, payloadType: number, payload: any): any {
  return { clientMsgId: msg.clientMsgId, payloadType, payload }
}

interface BrokerScriptOptions {
  accounts?: any[]
  newOrderError?: string
  reconcilePositions?: any[]
}

function brokerResponder(opts: BrokerScriptOptions = {}) {
  const accounts = opts.accounts ?? [
    { ctidTraderAccountId: 777001, isLive: false, brokerTitleShort: "SandboxBroker", traderLogin: 4242 },
  ]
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
      case EXEC_PAYLOAD.ACCOUNT_AUTH_REQ:
        return envelope(msg, EXEC_PAYLOAD.ACCOUNT_AUTH_RES, { ctidTraderAccountId: p.ctidTraderAccountId })
      case EXEC_PAYLOAD.SYMBOLS_LIST_REQ:
        return envelope(msg, EXEC_PAYLOAD.SYMBOLS_LIST_RES, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          symbol: [{ symbolId: 41, symbolName: "XAUUSD", enabled: true }],
        })
      case EXEC_PAYLOAD.SYMBOL_BY_ID_REQ:
        return envelope(msg, EXEC_PAYLOAD.SYMBOL_BY_ID_RES, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          symbol: [
            {
              symbolId: 41,
              digits: 2,
              lotSize: 10000,
              minVolume: 100,
              maxVolume: 1000000,
              stepVolume: 100,
            },
          ],
        })
      case EXEC_PAYLOAD.NEW_ORDER_REQ: {
        if (opts.newOrderError) {
          return envelope(msg, EXEC_PAYLOAD.ORDER_ERROR_EVENT, { errorCode: opts.newOrderError })
        }
        return envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          executionType: 3,
          order: { orderId: 5551, positionId: 9001 },
          position: {
            positionId: 9001,
            tradeData: { symbolId: 41, volume: p.volume, tradeSide: p.tradeSide, label: p.label },
            price: 4000.5,
          },
          deal: { orderId: 5551, positionId: 9001, executionPrice: 4000.5 },
        })
      }
      case EXEC_PAYLOAD.CLOSE_POSITION_REQ:
        return envelope(msg, EXEC_PAYLOAD.EXECUTION_EVENT, {
          ctidTraderAccountId: p.ctidTraderAccountId,
          executionType: 3,
          order: { orderId: 5552 },
          deal: { orderId: 5552, positionId: p.positionId, executionPrice: 4010 },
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

const BASE_ENV = {
  CTRADER_CLIENT_ID: "cid",
  CTRADER_CLIENT_SECRET: "csec",
  CTRADER_ACCESS_TOKEN: "tok",
  CTRADER_TEST_ORDER_ENABLED: "1",
}

function makeDeps(
  script: BrokerScriptOptions,
  env: Record<string, string | undefined> = BASE_ENV,
  expectedHost: string = CTRADER_DEMO_WS_HOST,
) {
  const sockets: FakeSocket[] = []
  const sessionFactory = (url: string) => {
    assert.equal(url, expectedHost)
    const socket = new FakeSocket(brokerResponder(script))
    sockets.push(socket)
    return socket
  }
  return { sockets, deps: { env, sessionFactory } }
}

const SYMBOL: ExecSymbolInfo = {
  symbolId: 41,
  symbolName: "XAUUSD",
  digits: 2,
  lotSizeCents: 10000,
  minVolumeCents: 100,
  maxVolumeCents: 1000000,
  stepVolumeCents: 100,
}

/* --------------------------------------------------------------- helpers */

test("readBrokerTestConfig: test orders disabled unless explicitly 1", () => {
  assert.equal(readBrokerTestConfig({}).testOrdersEnabled, false)
  assert.equal(readBrokerTestConfig({ CTRADER_TEST_ORDER_ENABLED: "0" }).testOrdersEnabled, false)
  assert.equal(readBrokerTestConfig({ CTRADER_TEST_ORDER_ENABLED: "1" }).testOrdersEnabled, true)
  assert.equal(readBrokerTestConfig({}).hostName, "demo")
  // "sandbox" is an alias: there is no sandbox proxy, tokens use demo.
  assert.equal(readBrokerTestConfig({ CTRADER_EXEC_HOST: "sandbox" }).hostName, "demo")
  assert.throws(() => readBrokerTestConfig({ CTRADER_EXEC_HOST: "wss://live.ctraderapi.com:5036" }))
})

test("volumeForOneLot: lotSize in cents, step-rounded down, clamped, below-min flagged", () => {
  assert.deepEqual(volumeForOneLot(SYMBOL), { volumeCents: 10000, belowMin: false })
  assert.deepEqual(volumeForOneLot({ ...SYMBOL, lotSizeCents: null }), {
    volumeCents: 10000,
    belowMin: false,
  })
  assert.deepEqual(volumeForOneLot({ ...SYMBOL, lotSizeCents: 10050, stepVolumeCents: 100 }), {
    volumeCents: 10000,
    belowMin: false,
  })
  assert.deepEqual(volumeForOneLot({ ...SYMBOL, maxVolumeCents: 500 }), {
    volumeCents: 500,
    belowMin: false,
  })
  assert.equal(volumeForOneLot({ ...SYMBOL, minVolumeCents: 20000 }).belowMin, true)
})

test("maskAccountId and sanitizePermissionScope only ever expose safe shapes", () => {
  assert.equal(maskAccountId("777001"), "••••7001")
  assert.equal(maskAccountId("12"), "••••")
  assert.equal(sanitizePermissionScope("SCOPE_TRADE"), "SCOPE_TRADE")
  assert.equal(sanitizePermissionScope({ nested: true }), null)
  assert.equal(sanitizePermissionScope("x".repeat(200)), null)
})

test("testLabel uses the xau-test- prefix", () => {
  assert.match(testLabel(1700000000000), /^xau-test-[a-z0-9]+$/)
})

/* ------------------------------------------------------------------ probe */

test("probe: connects, proves non-live, discovers XAUUSD and lists open positions", async () => {
  const { deps, sockets } = makeDeps(
    {
      reconcilePositions: [
        {
          positionId: 9001,
          price: 4000.5,
          tradeData: { symbolId: 41, volume: 10000, tradeSide: 2, label: "xau-test-abc" },
        },
      ],
    },
    { ...BASE_ENV, CTRADER_EXEC_HOST: "sandbox" },
    CTRADER_SANDBOX_WS_HOST,
  )
  const result = await runBrokerTestProbe(deps)
  assert.equal(result.action, "probe")
  assert.equal(result.hostName, "demo")
  assert.equal(result.accountIdMasked, "••••7001")
  assert.equal(result.permissionScope, "SCOPE_TRADE")
  assert.equal(result.symbol.symbolId, 41)
  assert.equal(result.oneLotVolumeCents, 10000)
  assert.equal(result.oneLotVolumeOz, 100)
  assert.equal(result.testOrdersEnabled, true)
  assert.equal(result.openPositionCount, 1)
  assert.deepEqual(result.positions[0], {
    positionId: "9001",
    side: "SELL",
    volumeCents: 10000,
    volumeOz: 100,
    entryPrice: 4000.5,
    label: "xau-test-abc",
  })
  assert.equal(sockets.length, 1)
  assert.ok(!sockets[0].sentTypes().includes(EXEC_PAYLOAD.NEW_ORDER_REQ))
})

test("probe: refuses when the token has no non-live account", async () => {
  const { deps } = makeDeps({
    accounts: [{ ctidTraderAccountId: 777001, isLive: true, brokerTitleShort: "Live", traderLogin: 1 }],
  })
  // A live-only token yields no demo account to pick — refused either way.
  await assert.rejects(() => runBrokerTestProbe(deps), /EXEC_DEMO_ACCOUNT_NOT_FOUND/)
})

/* ------------------------------------------------------------ sell/close */

test("sell_one_lot: confirm + deployment switch are both required before any socket opens", async () => {
  const unconfirmed = makeDeps({})
  await assert.rejects(
    () => runBrokerTestSellOneLot(unconfirmed.deps, { confirm: false }),
    (error: unknown) => error instanceof BrokerTestError && error.code === "TEST_CONFIRM_REQUIRED",
  )
  assert.equal(unconfirmed.sockets.length, 0)

  const disabled = makeDeps({}, { ...BASE_ENV, CTRADER_TEST_ORDER_ENABLED: "" })
  await assert.rejects(
    () => runBrokerTestSellOneLot(disabled.deps, { confirm: true }),
    (error: unknown) => error instanceof BrokerTestError && error.code === "TEST_ORDERS_DISABLED",
  )
  assert.equal(disabled.sockets.length, 0)
})

test("sell_one_lot: sends a 1-lot market SELL with the test label and returns the fill", async () => {
  const { deps, sockets } = makeDeps({})
  const result = await runBrokerTestSellOneLot(deps, { confirm: true })
  assert.equal(result.action, "sell_one_lot")
  assert.equal(result.side, "SELL")
  assert.equal(result.volumeCents, 10000)
  assert.equal(result.volumeOz, 100)
  assert.equal(result.positionId, "9001")
  assert.equal(result.orderId, "5551")
  assert.equal(result.executionPrice, 4000.5)
  assert.match(result.label, /^xau-test-/)
  const orderMsg = sockets[0].sent.find((m) => m.payloadType === EXEC_PAYLOAD.NEW_ORDER_REQ)
  assert.equal(orderMsg.payload.tradeSide, 2)
  assert.equal(orderMsg.payload.volume, 10000)
  assert.equal(orderMsg.payload.orderType, 1)
  assert.equal(orderMsg.payload.label, result.label)
  assert.ok(!("stopLoss" in orderMsg.payload))
  assert.ok(!("takeProfit" in orderMsg.payload))
})

test("sell_one_lot: surfaces sanitized broker order errors", async () => {
  const { deps } = makeDeps({ newOrderError: "INSUFFICIENT_MARGIN" })
  await assert.rejects(() => runBrokerTestSellOneLot(deps, { confirm: true }), /INSUFFICIENT_MARGIN/)
})

test("close_test_position: closes only xau-test- labelled positions, in full", async () => {
  const { deps, sockets } = makeDeps({
    reconcilePositions: [
      {
        positionId: 9001,
        price: 4000.5,
        tradeData: { symbolId: 41, volume: 10000, tradeSide: 2, label: "xau-test-abc" },
      },
    ],
  })
  const result = await runBrokerTestClosePosition(deps, { confirm: true, positionId: "9001" })
  assert.equal(result.action, "close_test_position")
  assert.equal(result.closedVolumeCents, 10000)
  assert.equal(result.label, "xau-test-abc")
  const closeMsg = sockets[0].sent.find((m) => m.payloadType === EXEC_PAYLOAD.CLOSE_POSITION_REQ)
  assert.equal(closeMsg.payload.positionId, 9001)
  assert.equal(closeMsg.payload.volume, 10000)
})

test("close_test_position: refuses non-test labels and unknown positions without sending a close", async () => {
  const foreign = makeDeps({
    reconcilePositions: [
      {
        positionId: 8001,
        price: 3999,
        tradeData: { symbolId: 41, volume: 300, tradeSide: 1, label: "xau-lab-101" },
      },
    ],
  })
  await assert.rejects(
    () => runBrokerTestClosePosition(foreign.deps, { confirm: true, positionId: "8001" }),
    (error: unknown) => error instanceof BrokerTestError && error.code === "TEST_POSITION_LABEL_MISMATCH",
  )
  assert.ok(!foreign.sockets[0].sentTypes().includes(EXEC_PAYLOAD.CLOSE_POSITION_REQ))

  const missing = makeDeps({ reconcilePositions: [] })
  await assert.rejects(
    () => runBrokerTestClosePosition(missing.deps, { confirm: true, positionId: "424242" }),
    (error: unknown) => error instanceof BrokerTestError && error.code === "TEST_POSITION_NOT_FOUND",
  )
  await assert.rejects(
    () => runBrokerTestClosePosition(missing.deps, { confirm: true, positionId: "not-a-number" }),
    (error: unknown) => error instanceof BrokerTestError && error.code === "TEST_POSITION_ID_INVALID",
  )
})
