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
    <main id="main-content" className="ui-shell bt-shell">
      <header>
        <p className="ui-eyebrow">Diagnostics · Admin only · Demo/sandbox account</p>
        <h1>cTrader connection &amp; order test</h1>
        <p className="ui-note">
          Proves the execution wiring end-to-end on the <strong>demo/sandbox account only</strong> (live hosts and live accounts are refused by construction): token auth → non-live
          account → XAUUSD symbol → optional real test order.
        </p>
      </header>

      <BrokerTestPanel adminConfigured={adminConfigured} />

      <section className="ui-panel bt-notes" aria-labelledby="bt-notes-heading">
        <h2 id="bt-notes-heading">How each action behaves</h2>
        <ul>
          <li>
            <strong>Test connection</strong> is read-only — it sends no order. It reports which host/account the deployment&apos;s token resolves to (account id masked), the token&apos;s
            permission scope, the XAUUSD volume rules for 1 lot, and every position currently open on the account.
          </li>
          <li>
            <strong>Sell 1 lot</strong> sends one real market SELL of 100 oz XAUUSD with <strong>no stop-loss or take-profit</strong> — it needs the two-click confirm, your
            <code className="ui-code">STRATEGY_ADMIN_KEY</code>, and <code className="ui-code">CTRADER_TEST_ORDER_ENABLED=1</code> on the deployment. The position stays open until you close it.
          </li>
          <li>
            <strong>Close test position</strong> only ever closes positions this page opened (label <code className="ui-code">xau-test-…</code>) — never paper-mirror or manual cTrader positions.
          </li>
        </ul>
        <details className="bt-technical">
          <summary>Environment &amp; credential setup</summary>
          <p>
            Sandbox/Playground trading tokens connect through the <strong>demo</strong> endpoint (<code className="ui-code">demo.ctraderapi.com</code> — Spotware has no separate sandbox proxy){" "}
            <em>and must be paired with the issuing app&apos;s</em> <code className="ui-code">CTRADER_CLIENT_ID</code> / <code className="ui-code">CTRADER_CLIENT_SECRET</code>. Credentials live only in Vercel env vars.
          </p>
        </details>
      </section>
    </main>
  )
}
