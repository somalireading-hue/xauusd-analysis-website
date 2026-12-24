import assert from "node:assert/strict"
import test from "node:test"

import {
  CTraderError,
  CTraderSession,
  MAX_TRENDBARS_PER_REQUEST,
  PAYLOAD,
  PERIOD,
  PERIOD_MS,
  PRICE_SCALE,
  decodeTrendbar,
  isViewOnlyScope,
  normalizeSymbolKey,
  pickAccount,
  pickLightSymbol,
  type LightSymbol,
  type SocketLike,
  type TokenAccount,
} from "../supabase/functions/xauusd-sync/ctrader.ts"

// ---------------------------------------------------------------------------
// Trendbar decoding
// ---------------------------------------------------------------------------

test("PRICE_SCALE is the fixed 1/100000 protocol scale, not 10^digits", () => {
  assert.equal(PRICE_SCALE, 100_000)
  // XAUUSD digits=2: raw low 204550000 → 2045.50, NOT 204550000/100.
  const bar = decodeTrendbar(
    { utcTimestampInMinutes: 29_500_000, low: 204_550_000, deltaOpen: 25_000, deltaHigh: 40_000, deltaClose: 10_000, volume: 42 },
    2,
  )
  assert.equal(bar.l, 2045.5)
  assert.equal(bar.o, 2045.75)
  assert.equal(bar.h, 2045.9)
  assert.equal(bar.c, 2045.6)
  assert.equal(bar.volume, 42)
  assert.equal(bar.tsMs, 29_500_000 * 60_000)
})

test("decodeTrendbar rounds to the symbol display digits", () => {
  // 1.085434 at digits=5 stays; at digits=2 it rounds to 1.09-ish scale.
  const five = decodeTrendbar({ utcTimestampInMinutes: 29_500_000, low: 108_543, deltaOpen: 4, deltaHigh: 6, deltaClose: 1 }, 5)
  assert.equal(five.l, 1.08543)
  assert.equal(five.o, 1.08547)
  const two = decodeTrendbar({ utcTimestampInMinutes: 29_500_000, low: 204_554_999, deltaOpen: 1, deltaHigh: 2, deltaClose: 1 }, 2)
  assert.equal(two.l, 2045.55)
})

test("decodeTrendbar accepts int64 values delivered as strings", () => {
  const bar = decodeTrendbar(
    { utcTimestampInMinutes: "29500000", low: "204550000", deltaOpen: "25000", deltaHigh: "40000", deltaClose: "10000", volume: "7" },
    2,
  )
  assert.equal(bar.o, 2045.75)
  assert.equal(bar.volume, 7)
})

test("decodeTrendbar rejects malformed broker bars instead of repairing them", () => {
  const base = { utcTimestampInMinutes: 29_500_000, low: 204_550_000, deltaOpen: 1, deltaHigh: 40_000, deltaClose: 10_000 }
  assert.throws(() => decodeTrendbar({ ...base, utcTimestampInMinutes: 0 }, 2), (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_INVALID_TRENDAR")
  assert.throws(() => decodeTrendbar({ ...base, low: 0 }, 2), (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_INVALID_TRENDAR")
  assert.throws(() => decodeTrendbar({ ...base, low: 204_550_000.5 }, 2), (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_INVALID_TRENDAR")
  // deltaOpen above deltaHigh is inconsistent OHLC.
  assert.throws(() => decodeTrendbar({ ...base, deltaOpen: 50_000 }, 2), (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_INVALID_TRENDAR")
  assert.throws(() => decodeTrendbar({ ...base, deltaHigh: -5 }, 2), (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_INVALID_TRENDAR")
  assert.throws(() => decodeTrendbar({ ...base, volume: -1 }, 2), (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_INVALID_TRENDAR")
})

// ---------------------------------------------------------------------------
// Symbol matching
// ---------------------------------------------------------------------------

function light(symbolId: number, symbolName: string, enabled = true): LightSymbol {
  return { symbolId, symbolName, enabled }
}

test("normalizeSymbolKey strips separators and case", () => {
  assert.equal(normalizeSymbolKey("XAU/USD"), "XAUUSD")
  assert.equal(normalizeSymbolKey("xauusd"), "XAUUSD")
  assert.equal(normalizeSymbolKey("XAU-USD.Pro"), "XAUUSDPRO")
})

test("pickLightSymbol prefers the exact match, then a plain suffix", () => {
  const symbols = [light(1, "XAUUSDm"), light(2, "XAU/USD"), light(3, "EURUSD")]
  assert.equal(pickLightSymbol(symbols, "XAUUSD").symbolId, 2)
  assert.equal(pickLightSymbol([light(1, "XAUUSDm"), light(3, "EURUSD")], "XAUUSD").symbolId, 1)
})

test("pickLightSymbol errors on not-found and ambiguity", () => {
  assert.throws(
    () => pickLightSymbol([light(3, "EURUSD")], "XAUUSD"),
    (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_SYMBOL_NOT_FOUND",
  )
  assert.throws(
    () => pickLightSymbol([light(1, "XAUUSDm"), light(2, "XAUUSD.PRO")], "XAUUSD"),
    (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_SYMBOL_AMBIGUOUS",
  )
  // Disabled symbols are ignored.
  assert.throws(
    () => pickLightSymbol([light(1, "XAUUSD", false)], "XAUUSD"),
    (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_SYMBOL_NOT_FOUND",
  )
})

// ---------------------------------------------------------------------------
// Account selection + scope
// ---------------------------------------------------------------------------

const ACCOUNTS: TokenAccount[] = [
  { id: "111", isLive: false, broker: "DEMO", login: "1001" },
  { id: "222", isLive: true, broker: "LIVE", login: "2002" },
]

test("pickAccount auto-selects the single account matching the host environment", () => {
  assert.equal(pickAccount(ACCOUNTS, { host: "wss://demo.ctraderapi.com:5036" }).id, "111")
  assert.equal(pickAccount(ACCOUNTS, { host: "wss://live.ctraderapi.com:5036" }).id, "222")
})

test("pickAccount honors an explicit CTRADER_ACCOUNT_ID and rejects unknown ids", () => {
  assert.equal(pickAccount(ACCOUNTS, { explicitId: "222", host: "wss://demo.ctraderapi.com:5036" }).id, "222")
  assert.throws(
    () => pickAccount(ACCOUNTS, { explicitId: "999", host: "wss://demo.ctraderapi.com:5036" }),
    (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_ACCOUNT_NOT_IN_TOKEN",
  )
})

test("pickAccount errors when the environment is ambiguous", () => {
  const twoDemo = [ACCOUNTS[0], { ...ACCOUNTS[0], id: "333" }]
  assert.throws(
    () => pickAccount(twoDemo, { host: "wss://demo.ctraderapi.com:5036" }),
    (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_ACCOUNT_AMBIGUOUS",
  )
  assert.throws(
    () => pickAccount([ACCOUNTS[1]], { host: "wss://demo.ctraderapi.com:5036" }),
    (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_ACCOUNT_NOT_FOUND",
  )
})

test("isViewOnlyScope accepts the view-only grant forms", () => {
  assert.equal(isViewOnlyScope(null), true)
  assert.equal(isViewOnlyScope(undefined), true)
  assert.equal(isViewOnlyScope(0), true)
  assert.equal(isViewOnlyScope("0"), true)
  assert.equal(isViewOnlyScope("SCOPE_VIEW"), true)
  assert.equal(isViewOnlyScope(1), false)
  assert.equal(isViewOnlyScope("SCOPE_TRADE"), false)
})

test("period constants match the official ProtoOATrendbarPeriod enum", () => {
  assert.equal(PERIOD.M1, 1)
  assert.equal(PERIOD.M15, 7)
  assert.equal(PERIOD.H1, 9)
  assert.equal(PERIOD.D1, 12)
  assert.equal(PERIOD_MS[PERIOD.M1], 60_000)
  assert.equal(PERIOD_MS[PERIOD.H4], 14_400_000)
  assert.equal(MAX_TRENDBARS_PER_REQUEST, 1000)
})

// ---------------------------------------------------------------------------
// Session over a mock socket (full read-only flow)
// ---------------------------------------------------------------------------

class MockSocket implements SocketLike {
  readyState = 0
  readonly sent: Array<{ clientMsgId: string; payloadType: number; payload: any }> = []
  private readonly listeners = new Map<string, Set<(event: any) => void>>()

  constructor(private readonly onSend?: (message: any, socket: MockSocket) => void) {}

  addEventListener(type: string, handler: (event: any) => void): void {
    let set = this.listeners.get(type)
    if (!set) {
      set = new Set()
      this.listeners.set(type, set)
    }
    set.add(handler)
  }

  removeEventListener(type: string, handler: (event: any) => void): void {
    this.listeners.get(type)?.delete(handler)
  }

  send(data: string): void {
    const message = JSON.parse(data)
    this.sent.push(message)
    this.onSend?.(message, this)
  }

  close(): void {
    if (this.readyState === 3) return
    this.readyState = 3
    this.emit("close", {})
  }

  emit(type: string, event: any): void {
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event)
  }

  /** Simulate the TCP connection opening (fires after listeners attach). */
  simulateOpen(): void {
    this.readyState = 1
    this.emit("open", {})
  }

  reply(message: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(message) })
  }
}

interface ServerScript {
  onSend?: (message: any, socket: MockSocket) => void
}

function makeSession(script: ServerScript = {}): { session: CTraderSession; socket: MockSocket } {
  const socket = new MockSocket(script.onSend)
  const session = new CTraderSession(
    {
      host: "wss://demo.ctraderapi.com:5036",
      clientId: "client-id",
      clientSecret: "client-secret",
      accessToken: "access-token",
      historySpacingMs: 0,
      requestTimeoutMs: 2_000,
    },
    () => {
      queueMicrotask(() => socket.simulateOpen())
      return socket
    },
  )
  return { session, socket }
}

function autoServer(message: any, socket: MockSocket): void {
  queueMicrotask(() => {
    const reply = (payload: Record<string, unknown> = {}) =>
      socket.reply({ clientMsgId: message.clientMsgId, payloadType: message.payloadType + 1, payload })
    switch (message.payloadType) {
      case PAYLOAD.APP_AUTH_REQ:
        reply()
        break
      case PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ:
        reply({
          permissionScope: "SCOPE_VIEW",
          ctidTraderAccount: [{ ctidTraderAccountId: 111, isLive: false, brokerTitleShort: "DEMO", traderLogin: 1001 }],
        })
        break
      case PAYLOAD.ACCOUNT_AUTH_REQ:
        reply({ ctidTraderAccountId: message.payload.ctidTraderAccountId })
        break
      case PAYLOAD.SYMBOLS_LIST_REQ:
        reply({
          ctidTraderAccountId: message.payload.ctidTraderAccountId,
          symbol: [
            { symbolId: 7, symbolName: "EURUSD", enabled: true },
            { symbolId: 123, symbolName: "XAU/USD", enabled: true },
          ],
        })
        break
      case PAYLOAD.SYMBOL_BY_ID_REQ:
        reply({
          ctidTraderAccountId: message.payload.ctidTraderAccountId,
          symbol: [{ symbolId: 123, digits: 2, pipPosition: 1 }],
        })
        break
      case PAYLOAD.GET_TRENDBARS_REQ:
        reply({
          ctidTraderAccountId: message.payload.ctidTraderAccountId,
          symbolId: message.payload.symbolId,
          period: message.payload.period,
          trendbar: [
            { utcTimestampInMinutes: 29_500_002, low: 204_550_000, deltaOpen: 30_000, deltaHigh: 45_000, deltaClose: 20_000, volume: 11 },
            { utcTimestampInMinutes: 29_500_001, low: 204_540_000, deltaOpen: 10_000, deltaHigh: 55_000, deltaClose: 40_000, volume: 9 },
            { utcTimestampInMinutes: 29_500_000, low: 204_530_000, deltaOpen: 0, deltaHigh: 30_000, deltaClose: 5_000, volume: 12 },
          ],
        })
        break
      default:
        socket.reply({
          clientMsgId: message.clientMsgId,
          payloadType: PAYLOAD.OA_ERROR_RES,
          payload: { errorCode: "UNSUPPORTED_MESSAGE" },
        })
    }
  })
}

test("session runs the full read-only flow and decodes bars", async () => {
  const { session, socket } = makeSession({ onSend: autoServer })
  try {
    await session.open()
    const { permissionScope, accounts } = await session.resolveAccounts()
    assert.equal(isViewOnlyScope(permissionScope), true)
    assert.deepEqual(
      accounts.map((a) => a.id),
      ["111"],
    )

    await session.accountAuth(accounts[0].id)
    const symbol = await session.discoverSymbol(accounts[0].id)
    assert.deepEqual(symbol, { symbolId: 123, symbolName: "XAU/USD", digits: 2, pipPosition: 1 })

    const bars = await session.trendbars(accounts[0].id, symbol.symbolId, { period: PERIOD.M1, count: 5 })
    assert.equal(bars.length, 3)
    // Sorted ascending by open time; deltas decoded at 1/100000, digits=2.
    assert.deepEqual(
      bars.map((b) => b.tsMs),
      [29_500_000 * 60_000, 29_500_001 * 60_000, 29_500_002 * 60_000],
    )
    assert.equal(bars[2].o, 2045.8) // 204550000 + 30000 → 2045.80
    assert.equal(bars[2].c, 2045.7)
    assert.equal(bars[0].h, 2045.6)

    // Every frame on the wire was a whitelisted read-only request.
    const allowed = new Set<number>(Object.values(PAYLOAD).filter((v) => typeof v === "number"))
    for (const message of socket.sent) {
      assert.ok(allowed.has(message.payloadType), `unexpected payloadType ${message.payloadType}`)
      assert.notEqual(message.payloadType, PAYLOAD.HEARTBEAT_EVENT)
    }
    const types = socket.sent.map((m) => m.payloadType)
    assert.deepEqual(types.slice(0, 6), [
      PAYLOAD.APP_AUTH_REQ,
      PAYLOAD.GET_ACCOUNTS_BY_TOKEN_REQ,
      PAYLOAD.ACCOUNT_AUTH_REQ,
      PAYLOAD.SYMBOLS_LIST_REQ,
      PAYLOAD.SYMBOL_BY_ID_REQ,
      PAYLOAD.GET_TRENDBARS_REQ,
    ])
  } finally {
    await session.close()
  }
})

test("session refuses non-whitelisted (trading) payload types before they hit the wire", async () => {
  const { session, socket } = makeSession({ onSend: autoServer })
  try {
    await session.open()
    await assert.rejects(
      () => session.request(2106 /* ProtoOANewOrderReq */, { symbolId: 123 }), // 2106 is not in the whitelist
      (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_OPERATION_NOT_ALLOWED",
    )
    assert.equal(socket.sent.length, 1) // only the app-auth frame went out
  } finally {
    await session.close()
  }
})

test("session maps broker error responses to coded errors without descriptions", async () => {
  const { session } = makeSession({
    onSend: (message, socket) => {
      queueMicrotask(() => {
        if (message.payloadType === PAYLOAD.GET_TRENDBARS_REQ) {
          socket.reply({
            clientMsgId: message.clientMsgId,
            payloadType: PAYLOAD.OA_ERROR_RES,
            payload: { errorCode: "INCORRECT_BOUNDARIES", description: "account detail that must not leak" },
          })
          return
        }
        autoServer(message, socket)
      })
    },
  })
  try {
    await session.open()
    const { accounts } = await session.resolveAccounts()
    await session.accountAuth(accounts[0].id)
    const symbol = await session.discoverSymbol(accounts[0].id)
    await assert.rejects(
      () => session.trendbars(accounts[0].id, symbol.symbolId, { period: PERIOD.M1, count: 5 }),
      (e: unknown) => {
        assert.ok(e instanceof CTraderError)
        assert.equal(e.code, "INCORRECT_BOUNDARIES")
        assert.ok(!e.message.includes("must not leak"))
        return true
      },
    )
  } finally {
    await session.close()
  }
})

test("session rejects a trendbar response from another account (provenance)", async () => {
  const { session } = makeSession({
    onSend: (message, socket) => {
      queueMicrotask(() => {
        if (message.payloadType === PAYLOAD.GET_TRENDBARS_REQ) {
          socket.reply({
            clientMsgId: message.clientMsgId,
            payloadType: PAYLOAD.GET_TRENDBARS_RES,
            payload: {
              ctidTraderAccountId: 999, // not our account
              symbolId: message.payload.symbolId,
              period: message.payload.period,
              trendbar: [],
            },
          })
          return
        }
        autoServer(message, socket)
      })
    },
  })
  try {
    await session.open()
    const { accounts } = await session.resolveAccounts()
    await session.accountAuth(accounts[0].id)
    const symbol = await session.discoverSymbol(accounts[0].id)
    await assert.rejects(
      () => session.trendbars(accounts[0].id, symbol.symbolId, {}),
      (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_PROVENANCE_MISMATCH",
    )
  } finally {
    await session.close()
  }
})

test("session account auth rejects a mismatched account id", async () => {
  const { session } = makeSession({
    onSend: (message, socket) => {
      queueMicrotask(() => {
        if (message.payloadType === PAYLOAD.ACCOUNT_AUTH_REQ) {
          socket.reply({
            clientMsgId: message.clientMsgId,
            payloadType: PAYLOAD.ACCOUNT_AUTH_RES,
            payload: { ctidTraderAccountId: 424242 },
          })
          return
        }
        autoServer(message, socket)
      })
    },
  })
  try {
    await session.open()
    await assert.rejects(
      () => session.accountAuth("111"),
      (e: unknown) => e instanceof CTraderError && e.code === "CTRADER_ACCOUNT_MISMATCH",
    )
  } finally {
    await session.close()
  }
})
