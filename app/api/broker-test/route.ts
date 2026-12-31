import { NextResponse } from "next/server"
import { authorizeStrategyAdmin } from "@/lib/admin-auth"
import {
  BrokerTestError,
  runBrokerTestClosePosition,
  runBrokerTestProbe,
  runBrokerTestSellOneLot,
} from "@/lib/brokerTest"
import { CTraderExecError } from "@/lib/ctraderExec"

export const runtime = "nodejs"
export const maxDuration = 60
export const dynamic = "force-dynamic"

/**
 * POST /api/broker-test — manual cTrader connection / order test used by the
 * `/broker-test` page. Admin-gated with the same STRATEGY_ADMIN_KEY prompt
 * as the manual scan button (the key never leaves the server; the browser
 * only ever sends it to this admin route).
 *
 * Body: { action: "probe" | "sell_one_lot" | "close_test_position",
 *         confirm?: boolean, positionId?: string }
 *
 *   - probe: read-only (auth + non-live proof + symbol + open positions).
 *   - sell_one_lot: one market SELL of 1 lot XAUUSD, no SL/TP. Requires
 *     confirm:true AND CTRADER_TEST_ORDER_ENABLED=1 on the deployment.
 *   - close_test_position: closes a `xau-test-*` labelled position in full.
 *
 * Responses only ever carry sanitized broker error CODES (never broker
 * response bodies, tokens or credentials).
 */
function json(body: unknown, status: number): Response {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

export async function POST(req: Request) {
  const auth = authorizeStrategyAdmin(req)
  if ("response" in auth) return auth.response

  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  const action = typeof body?.action === "string" ? body.action : ""
  const confirm = body?.confirm === true
  const timestamp = new Date().toISOString()

  try {
    if (action === "probe") {
      const result = await runBrokerTestProbe()
      console.info("[broker-test] action=probe ok=true")
      return json({ ok: true, timestamp, ...result }, 200)
    }
    if (action === "sell_one_lot") {
      const result = await runBrokerTestSellOneLot({}, { confirm })
      console.info("[broker-test] action=sell_one_lot ok=true positionId=%s", result.positionId)
      return json({ ok: true, timestamp, ...result }, 200)
    }
    if (action === "close_test_position") {
      const positionId = typeof body?.positionId === "string" ? body.positionId : ""
      const result = await runBrokerTestClosePosition({}, { confirm, positionId })
      console.info("[broker-test] action=close_test_position ok=true positionId=%s", result.positionId)
      return json({ ok: true, timestamp, ...result }, 200)
    }
    console.warn("[broker-test] action=%s ok=false error=unknown_action", action || "(missing)")
    return json({ ok: false, timestamp, error: "unknown_action" }, 400)
  } catch (error) {
    if (error instanceof BrokerTestError) {
      console.warn("[broker-test] action=%s ok=false error=%s", action, error.code)
      return json({ ok: false, timestamp, error: error.code }, error.status)
    }
    if (error instanceof CTraderExecError) {
      // EXEC_CONFIG_MISSING names the missing env keys (names only, no
      // values) and is a deployment problem (500); everything else is an
      // upstream/broker failure (502). Codes are sanitized enum-like strings.
      const status = error.code.startsWith("EXEC_CONFIG_MISSING") ? 500 : 502
      console.warn(
        "[broker-test] action=%s ok=false error=%s operation=%d",
        action,
        error.code,
        error.operation,
      )
      return json({ ok: false, timestamp, error: error.code, operation: error.operation }, status)
    }
    console.warn("[broker-test] action=%s ok=false error=EXEC_INTERNAL_ERROR", action)
    return json({ ok: false, timestamp, error: "EXEC_INTERNAL_ERROR" }, 500)
  }
}
