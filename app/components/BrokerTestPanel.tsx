"use client"

import { useState } from "react"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"
import type { BrokerProbeResult } from "@/lib/brokerTest"

type BusyAction = "probe" | "sell" | "close" | null
type Message = { kind: "ok" | "error" | "warn"; text: string } | null



function hintFor(code: string): string {
  if (code === "TEST_ORDERS_DISABLED") {
    return "This deployment has test orders switched off. Set CTRADER_TEST_ORDER_ENABLED=1 (Preview environment) in Vercel, then redeploy."
  }
  if (code.startsWith("EXEC_CONFIG_MISSING")) {
    return `Missing Vercel environment variable(s): ${code.replace("EXEC_CONFIG_MISSING:", "")}. Add them (Preview environment) and redeploy — values stay in Vercel, never in code.`
  }
  if (code === "EXEC_DEMO_ACCOUNT_NOT_FOUND") {
    return "No demo account exists behind the configured token. Sandbox/Playground trading tokens connect via the demo endpoint to the demo account selected when the token was generated — re-check that selection and the token pair in Vercel."
  }
  if (code === "EXEC_DEMO_ACCOUNT_AMBIGUOUS") {
    return "The token sees several demo/sandbox accounts. Set CTRADER_ACCOUNT_ID to the one you want to test with."
  }
  if (/CLIENT/.test(code)) {
    return "The broker rejected the Client ID/Secret. Tokens only work with the issuing app's own Client ID and Client Secret — set CTRADER_CLIENT_ID / CTRADER_CLIENT_SECRET (Preview environment) to the values from the same application that issued these tokens, then redeploy."
  }
  if (/UNAUTHORIZED|TOKEN/.test(code)) {
    return "The access token was rejected (expired, wrong app, or issued for a different account selection). Check CTRADER_ACCESS_TOKEN / CTRADER_REFRESH_TOKEN, and that the Client ID/Secret belong to the same app as the tokens."
  }
  if (code === "INSUFFICIENT_MARGIN") {
    return "The account does not have enough margin for 1 lot (100 oz) of XAUUSD. Top up the sandbox/demo balance or test with a smaller size later."
  }
  if (code === "TEST_POSITION_LABEL_MISMATCH") {
    return "That position was not opened by this test button (label does not start with xau-test-), so this page refuses to close it. Close it in cTrader instead."
  }
  if (code === "TEST_POSITION_NOT_FOUND") {
    return "That position is no longer open on the account (already closed?). Run the connection test again to refresh the list."
  }
  return "See the raw response below for the exact broker code."
}

export default function BrokerTestPanel({ adminConfigured }: { adminConfigured: boolean }) {
  const [busy, setBusy] = useState<BusyAction>(null)
  const [armedSell, setArmedSell] = useState(false)
  const [armedClose, setArmedClose] = useState(false)
  const [probe, setProbe] = useState<BrokerProbeResult | null>(null)
  const [soldPositionId, setSoldPositionId] = useState<string | null>(null)
  const [message, setMessage] = useState<Message>(null)
  const [raw, setRaw] = useState<unknown>(null)

  const probeTestPosition = probe?.positions.find((p) => p.label?.startsWith("xau-test-")) ?? null
  const closeTargetId = soldPositionId ?? probeTestPosition?.positionId ?? null

  async function callApi(action: string, extra: Record<string, unknown> = {}): Promise<{ status: number; data: any }> {
    const resp = await fetchWithStrategyAdmin("/api/broker-test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action, ...extra }),
    })
    const data = await resp.json().catch(() => null)
    setRaw(data)
    return { status: resp.status, data }
  }

  function reportFailure(status: number, data: any): void {
    if (status === 401) {
      setMessage({ kind: "error", text: "Admin key incorrect — nothing was sent. Press the button again and enter the correct STRATEGY_ADMIN_KEY." })
      return
    }
    if (status === 503) {
      setMessage({ kind: "error", text: "Manual admin actions are not enabled on this deployment (STRATEGY_ADMIN_KEY is not configured)." })
      return
    }
    const code = typeof data?.error === "string" ? data.error : "UNKNOWN_ERROR"
    const stageByOperation: Record<number, string> = {
      2100: "app authentication (Client ID/Secret)",
      2102: "account authentication (access token)",
      2106: "placing the order",
      2110: "amending the position",
      2111: "closing the position",
      2114: "listing symbols",
      2116: "loading symbol details",
      2124: "listing open positions",
      2149: "listing accounts behind the token",
    }
    const stage =
      typeof data?.operation === "number" ? stageByOperation[data.operation] : undefined
    setMessage({
      kind: "error",
      text: `${code}${stage ? ` (step failed: ${stage})` : ""} — ${hintFor(code)}`,
    })
  }

  async function runProbe(): Promise<boolean> {
    const { status, data } = await callApi("probe")
    if (status === 200 && data?.ok) {
      setProbe(data as BrokerProbeResult)
      return true
    }
    reportFailure(status, data)
    return false
  }

  async function onProbe() {
    if (busy || !adminConfigured) return
    setBusy("probe")
    setArmedSell(false)
    setArmedClose(false)
    setMessage(null)
    try {
      if (await runProbe()) {
        setMessage({ kind: "ok", text: "Connected ✓ — app auth, non-live account proof, account auth and XAUUSD discovery all succeeded. No order was sent." })
      }
    } catch (e) {
      setMessage({ kind: e instanceof AdminKeyCancelledError ? "warn" : "error", text: e instanceof AdminKeyCancelledError ? e.message : String(e).slice(0, 240) })
    } finally {
      setBusy(null)
    }
  }

  async function onSell() {
    if (busy || !adminConfigured) return
    if (!armedSell) {
      setArmedSell(true)
      setArmedClose(false)
      setMessage({
        kind: "warn",
        text: "⚠ This sends a REAL market SELL of 1 lot (100 oz) XAUUSD on the demo/sandbox account, with NO stop-loss or take-profit. The position stays open until you close it. Press “Sell 1 lot” again to confirm.",
      })
      return
    }
    setBusy("sell")
    setArmedSell(false)
    setMessage(null)
    try {
      const { status, data } = await callApi("sell_one_lot", { confirm: true })
      if (status === 200 && data?.ok) {
        setSoldPositionId(String(data.positionId))
        setMessage({
          kind: "ok",
          text: `Order went through ✓ — SELL 1 lot filled at ${data.executionPrice ?? "—"} (position ${data.positionId}). It stays open: use “Close test position” below or close it in cTrader.`,
        })
        await runProbe()
      } else {
        reportFailure(status, data)
      }
    } catch (e) {
      setMessage({ kind: e instanceof AdminKeyCancelledError ? "warn" : "error", text: e instanceof AdminKeyCancelledError ? e.message : String(e).slice(0, 240) })
    } finally {
      setBusy(null)
    }
  }

  async function onClose() {
    if (busy || !adminConfigured || !closeTargetId) return
    if (!armedClose) {
      setArmedClose(true)
      setArmedSell(false)
      setMessage({ kind: "warn", text: `⚠ Press “Close test position” again to confirm closing position ${closeTargetId} in full.` })
      return
    }
    setBusy("close")
    setArmedClose(false)
    setMessage(null)
    try {
      const { status, data } = await callApi("close_test_position", { confirm: true, positionId: closeTargetId })
      if (status === 200 && data?.ok) {
        setSoldPositionId(null)
        setMessage({ kind: "ok", text: `Closed ✓ — position ${data.positionId} closed (${data.closedVolumeOz} oz) at ${data.executionPrice ?? "—"}.` })
        await runProbe()
      } else {
        reportFailure(status, data)
      }
    } catch (e) {
      setMessage({ kind: e instanceof AdminKeyCancelledError ? "warn" : "error", text: e instanceof AdminKeyCancelledError ? e.message : String(e).slice(0, 240) })
    } finally {
      setBusy(null)
    }
  }

  const setupHintId = "broker-test-setup-hint"

  return (
    <div className="ui-panel bt-panel">
      <section className="bt-section" aria-labelledby="bt-probe-heading">
        <div className="bt-section-head">
          <h2 id="bt-probe-heading">1 · Read-only connection check</h2>
          <span className="ui-badge ui-badge-ok">No order sent</span>
        </div>
        <p className="ui-note">Verifies token auth, non-live account, XAUUSD symbol rules, and any open test positions.</p>
        <button
          type="button"
          className="ui-btn ui-btn-primary"
          onClick={onProbe}
          disabled={busy !== null || !adminConfigured}
          aria-describedby={!adminConfigured ? setupHintId : undefined}
        >
          {busy === "probe" ? "Testing connection…" : "Test connection"}
        </button>
      </section>

      {!adminConfigured && (
        <div id={setupHintId} className="ui-banner ui-banner-warn bt-setup-hint">
          <div className="ui-banner-copy">
            <strong className="ui-banner-title">Administrator setup required</strong>
            <span className="ui-banner-message">Manual diagnostics are disabled on this deployment. Configure <code className="ui-code">STRATEGY_ADMIN_KEY</code> on the server, then you will be prompted for it when you press a button.</span>
          </div>
        </div>
      )}

      <section className="bt-section bt-order-section" aria-labelledby="bt-order-heading">
        <div className="bt-section-head">
          <h2 id="bt-order-heading">2 · Demo order actions</h2>
          <span className="ui-badge ui-badge-danger">Places a real demo-market order</span>
        </div>
        <p className="ui-note">These actions are separated from the read-only probe. <strong>Sell 1 lot</strong> requires a second click to confirm and sends one 100 oz market SELL with no stop-loss or take-profit.</p>
        <div className="bt-order-actions">
          <button
            type="button"
            className="ui-btn ui-btn-danger"
            onClick={onSell}
            disabled={busy !== null || !adminConfigured}
            aria-describedby={!adminConfigured ? setupHintId : undefined}
          >
            {busy === "sell" ? "Sending order…" : armedSell ? "⚠ Confirm: SELL 1 LOT" : "Sell 1 lot"}
          </button>
          <button
            type="button"
            className="ui-btn ui-btn-warn"
            onClick={onClose}
            disabled={busy !== null || !adminConfigured || !closeTargetId}
            title={closeTargetId ? `Close test position ${closeTargetId}` : "Run the connection test (or sell) first so a test position is known"}
            aria-describedby={!adminConfigured ? setupHintId : undefined}
          >
            {busy === "close" ? "Closing…" : armedClose ? "⚠ Confirm close" : "Close test position"}
          </button>
        </div>
      </section>

      {message && (
        <div role={message.kind === "error" ? "alert" : "status"} aria-live={message.kind === "error" ? "assertive" : "polite"} className={`ui-banner ${message.kind === "error" ? "ui-banner-error" : message.kind === "warn" ? "ui-banner-warn" : "ui-banner-info"} bt-message`}>
          {message.text}
        </div>
      )}

      {probe && (
        <section className="bt-probe-result" aria-label="Connection details">
          <dl className="bt-kv">
            <div><dt>Host</dt><dd>{probe.hostName}</dd></div>
            <div><dt>Account</dt><dd>{probe.accountIdMasked}</dd></div>
            <div><dt>Broker</dt><dd>{probe.broker || "—"}</dd></div>
            <div><dt>Token scope</dt><dd>{probe.permissionScope ?? "unknown"}</dd></div>
            <div><dt>Symbol</dt><dd>{probe.symbol.symbolName} (id {probe.symbol.symbolId}, digits {probe.symbol.digits})</dd></div>
            <div><dt>1 lot</dt><dd>{probe.oneLotVolumeOz} oz ({probe.oneLotVolumeCents} cents; min {probe.symbol.minVolumeCents}, step {probe.symbol.stepVolumeCents}{probe.symbol.maxVolumeCents != null ? `, max ${probe.symbol.maxVolumeCents}` : ""})</dd></div>
            <div><dt>Test orders</dt><dd>{probe.testOrdersEnabled ? "enabled ✓" : "disabled — Sell/Close will refuse"}</dd></div>
          </dl>
          <div className="bt-positions">
            <strong>Open positions ({probe.openPositionCount}):</strong>
            {probe.positions.length === 0 ? (
              <span> none</span>
            ) : (
              <ul>
                {probe.positions.map((p) => (
                  <li key={p.positionId}>
                    #{p.positionId} {p.side} {p.volumeOz} oz @ {p.entryPrice ?? "—"}
                    {p.label ? ` · ${p.label}` : ""}
                    {p.label?.startsWith("xau-test-") ? " · ← test position" : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
      )}

      <details className="bt-raw">
        <summary>Raw response</summary>
        <pre>{raw === null ? "No request sent yet." : JSON.stringify(raw, null, 2)}</pre>
      </details>
    </div>
  )
}
