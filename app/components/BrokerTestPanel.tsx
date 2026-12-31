"use client"

import { useState } from "react"
import { AdminKeyCancelledError, fetchWithStrategyAdmin } from "@/lib/admin-client"
import type { BrokerProbeResult } from "@/lib/brokerTest"

type BusyAction = "probe" | "sell" | "close" | null
type Message = { kind: "ok" | "error" | "warn"; text: string } | null

const panelStyle: React.CSSProperties = {
  background: "#131b2a",
  border: "1px solid #263449",
  borderRadius: 16,
  padding: 20,
  color: "#e8edf5",
}
const buttonBase: React.CSSProperties = {
  borderRadius: 10,
  padding: "12px 18px",
  fontSize: 14,
  fontWeight: 700,
  cursor: "pointer",
  whiteSpace: "nowrap",
}
const probeButtonStyle: React.CSSProperties = {
  ...buttonBase,
  background: "#1d3a5f",
  border: "1px solid #3b82f6",
  color: "#dbeafe",
}
const sellButtonStyle: React.CSSProperties = {
  ...buttonBase,
  background: "#7f1d2d",
  border: "1px solid #fb7185",
  color: "#ffe4e6",
}
const closeButtonStyle: React.CSSProperties = {
  ...buttonBase,
  background: "#3a2c10",
  border: "1px solid #f5c542",
  color: "#fef3c7",
}

function hintFor(code: string): string {
  if (code === "TEST_ORDERS_DISABLED") {
    return "This deployment has test orders switched off. Set CTRADER_TEST_ORDER_ENABLED=1 (Preview environment) in Vercel, then redeploy."
  }
  if (code.startsWith("EXEC_CONFIG_MISSING")) {
    return `Missing Vercel environment variable(s): ${code.replace("EXEC_CONFIG_MISSING:", "")}. Add them (Preview environment) and redeploy — values stay in Vercel, never in code.`
  }
  if (code === "EXEC_DEMO_ACCOUNT_NOT_FOUND") {
    return "No demo/sandbox account exists behind the configured token. Sandbox-app tokens must be paired with CTRADER_EXEC_HOST=sandbox; production-app tokens with a demo account."
  }
  if (code === "EXEC_DEMO_ACCOUNT_AMBIGUOUS") {
    return "The token sees several demo/sandbox accounts. Set CTRADER_ACCOUNT_ID to the one you want to test with."
  }
  if (/CLIENT/.test(code)) {
    return "The broker rejected the Client ID/Secret. Sandbox-app tokens only work with THAT Sandbox app's own Client ID and Client Secret — set CTRADER_CLIENT_ID / CTRADER_CLIENT_SECRET (Preview environment) to the values from the same Sandbox application that issued these tokens, keep CTRADER_EXEC_HOST=sandbox, then redeploy."
  }
  if (/UNAUTHORIZED|TOKEN/.test(code)) {
    return "The access token was rejected (expired, wrong app, or wrong host for the token type). Check CTRADER_ACCESS_TOKEN / CTRADER_REFRESH_TOKEN and CTRADER_EXEC_HOST (sandbox for Sandbox-app tokens), and that the Client ID/Secret belong to the same app as the tokens."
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

  const messageStyle: React.CSSProperties = {
    padding: "12px 14px",
    borderRadius: 10,
    border: "1px solid",
    fontSize: 13.5,
    lineHeight: 1.5,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    ...(message?.kind === "ok"
      ? { borderColor: "#34f5c5", background: "rgba(52,245,197,0.08)", color: "#a7f3d0" }
      : message?.kind === "warn"
        ? { borderColor: "#f5c542", background: "rgba(245,197,66,0.08)", color: "#fde68a" }
        : { borderColor: "#ff5f7e", background: "rgba(255,95,126,0.08)", color: "#fecdd3" }),
  }

  return (
    <div style={panelStyle}>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, marginBottom: 16 }}>
        <button type="button" onClick={onProbe} disabled={busy !== null || !adminConfigured} style={{ ...probeButtonStyle, opacity: busy !== null || !adminConfigured ? 0.55 : 1 }}>
          {busy === "probe" ? "Testing connection…" : "Test connection"}
        </button>
        <button type="button" onClick={onSell} disabled={busy !== null || !adminConfigured} style={{ ...sellButtonStyle, opacity: busy !== null || !adminConfigured ? 0.55 : 1 }}>
          {busy === "sell" ? "Sending order…" : armedSell ? "⚠ Confirm: SELL 1 LOT" : "Sell 1 lot"}
        </button>
        <button
          type="button"
          onClick={onClose}
          disabled={busy !== null || !adminConfigured || !closeTargetId}
          title={closeTargetId ? `Close test position ${closeTargetId}` : "Run the connection test (or sell) first so a test position is known"}
          style={{ ...closeButtonStyle, opacity: busy !== null || !adminConfigured || !closeTargetId ? 0.55 : 1 }}
        >
          {busy === "close" ? "Closing…" : armedClose ? "⚠ Confirm close" : "Close test position"}
        </button>
      </div>

      {!adminConfigured && (
        <p style={{ color: "#f5c542", fontSize: 13.5, margin: "0 0 14px" }}>
          Set <code>STRATEGY_ADMIN_KEY</code> on this deployment to enable the buttons (you will be prompted for it, like the manual scan button).
        </p>
      )}

      {message && (
        <div role={message.kind === "error" ? "alert" : "status"} style={{ ...messageStyle, marginBottom: 16 }}>
          {message.text}
        </div>
      )}

      {probe && (
        <div style={{ fontSize: 13.5, lineHeight: 1.6, marginBottom: 16 }}>
          <div>
            <strong>Host:</strong> {probe.hostName} · <strong>Account:</strong> {probe.accountIdMasked} · <strong>Broker:</strong> {probe.broker || "—"}
          </div>
          <div>
            <strong>Token scope:</strong> {probe.permissionScope ?? "unknown"} · <strong>Symbol:</strong> {probe.symbol.symbolName} (id {probe.symbol.symbolId}, digits {probe.symbol.digits})
          </div>
          <div>
            <strong>1 lot:</strong> {probe.oneLotVolumeOz} oz ({probe.oneLotVolumeCents} cents; min {probe.symbol.minVolumeCents}, step {probe.symbol.stepVolumeCents}
            {probe.symbol.maxVolumeCents != null ? `, max ${probe.symbol.maxVolumeCents}` : ""}) · <strong>Test orders on this deployment:</strong>{" "}
            {probe.testOrdersEnabled ? "enabled ✓" : "disabled — Sell/Close will refuse"}
          </div>
          <div style={{ marginTop: 8 }}>
            <strong>Open positions ({probe.openPositionCount}):</strong>
            {probe.positions.length === 0 ? (
              <span style={{ color: "#8fa0b8" }}> none</span>
            ) : (
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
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
        </div>
      )}

      <details>
        <summary style={{ cursor: "pointer", color: "#89b9f5", fontSize: 13 }}>Raw response</summary>
        <pre style={{ marginTop: 8, fontSize: 11.5, overflowX: "auto", color: "#aebbd0", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          {raw === null ? "No request sent yet." : JSON.stringify(raw, null, 2)}
        </pre>
      </details>
    </div>
  )
}
