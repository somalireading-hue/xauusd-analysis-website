import Link from "next/link"
import type { Metadata } from "next"
import BrokerTestPanel from "@/app/components/BrokerTestPanel"

export const metadata: Metadata = {
  title: "cTrader broker test — XAU/USD Terminal",
  description:
    "Manual connection and order test for the cTrader demo/sandbox execution wiring: prove the token, the non-live account and XAUUSD symbol, then optionally send one 1-lot test SELL.",
}

export const dynamic = "force-dynamic"

export default function BrokerTestPage() {
  const adminConfigured = Boolean(process.env.STRATEGY_ADMIN_KEY)
  return (
    <main style={{ maxWidth: 760, margin: "40px auto", padding: "0 16px 48px", display: "flex", flexDirection: "column", gap: 16 }}>
      <Link href="/ctrader" style={{ color: "#89b9f5" }}>
        ← cTrader M1 chart
      </Link>
      <div>
        <h1 style={{ margin: "0 0 6px", fontSize: 24 }}>cTrader connection &amp; order test</h1>
        <p style={{ margin: 0, color: "#8fa0b8", fontSize: 14, lineHeight: 1.55 }}>
          Proves the execution wiring end-to-end on the <strong>demo/sandbox account only</strong> (live hosts and live accounts are refused by construction): token auth → non-live
          account → XAUUSD symbol → optional real test order.
        </p>
      </div>

      <BrokerTestPanel adminConfigured={adminConfigured} />

      <ul style={{ margin: 0, paddingLeft: 18, color: "#aebbd0", fontSize: 13.5, lineHeight: 1.65 }}>
        <li>
          <strong>Test connection</strong> is read-only — it sends no order. It reports which host/account the deployment&apos;s token resolves to (account id masked), the token&apos;s
          permission scope, the XAUUSD volume rules for 1 lot, and every position currently open on the account.
        </li>
        <li>
          <strong>Sell 1 lot</strong> sends one real market SELL of 100 oz XAUUSD with <strong>no stop-loss or take-profit</strong> — it needs the two-click confirm above, your{" "}
          <code>STRATEGY_ADMIN_KEY</code>, and <code>CTRADER_TEST_ORDER_ENABLED=1</code> on the deployment. The position stays open until you close it.
        </li>
        <li>
          <strong>Close test position</strong> only ever closes positions this page opened (label <code>xau-test-…</code>) — never paper-mirror or manual cTrader positions.
        </li>
        <li>
          Sandbox-app tokens must be paired with <code>CTRADER_EXEC_HOST=sandbox</code> <em>and that same Sandbox app&apos;s</em> <code>CTRADER_CLIENT_ID</code> /{" "}
          <code>CTRADER_CLIENT_SECRET</code> (a production app&apos;s pair will be rejected by the sandbox host). Production-app tokens pair with a demo account instead. Credentials live
          only in Vercel env vars.
        </li>
      </ul>
    </main>
  )
}
