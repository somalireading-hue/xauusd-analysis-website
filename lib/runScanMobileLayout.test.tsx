import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"

import { ScanFeedbackNote } from "../app/components/RefreshButton"

function declarationsFor(css: string, selector: string): string {
  const needle = `${selector} {`
  const start = css.lastIndexOf(needle)
  assert.ok(start >= 0, `rule not found: ${selector}`)
  const open = css.indexOf("{", start)
  const close = css.indexOf("}", open)
  return css.slice(open + 1, close)
}

test("ScanFeedbackNote renders ok/skipped/error as wrapping status spans with details in title", () => {
  const ok = renderToStaticMarkup(
    <ScanFeedbackNote
      feedback={{
        kind: "ok",
        message: "Saved closed candles: XAU/USD 1H 500 · 4H 120",
        details: "XAU/USD 1H: Saved 500 closed spot candles",
      }}
    />,
  )
  assert.match(ok, /class="run-scan-ok run-scan-feedback"/)
  assert.match(ok, /role="status"/)
  assert.match(ok, /title="XAU\/USD 1H: Saved 500 closed spot candles"/)
  assert.match(ok, /Saved closed candles: XAU\/USD 1H 500 · 4H 120/)

  const skipped = renderToStaticMarkup(
    <ScanFeedbackNote feedback={{ kind: "skipped", message: "No new scan needed — all 2 XAU/USD spot snapshots are fresh or on cooldown." }} />,
  )
  assert.match(skipped, /class="run-scan-skip run-scan-feedback"/)
  assert.match(skipped, /role="status"/)

  const error = renderToStaticMarkup(
    <ScanFeedbackNote feedback={{ kind: "error", message: "Scan failed: spot verification failed" }} />,
  )
  assert.match(error, /class="run-scan-error run-scan-feedback"/)
  assert.match(error, /role="alert"/)
})

test("RefreshButton renders feedback as a sibling outside .run-scan", () => {
  const src = readFileSync("app/components/RefreshButton.tsx", "utf8")
  const runDiv = src.indexOf('<div className="run-scan">')
  const runDivEnd = src.indexOf("</div>", runDiv)
  const feedbackRender = src.indexOf("<ScanFeedbackNote feedback={feedback} />")
  assert.ok(runDiv >= 0 && runDivEnd > runDiv && feedbackRender > runDivEnd, "feedback must be a sibling after .run-scan, not nested beside the button inside it")
})

test("mobile topbar uses explicit grid rows so brand, 1H/4H, Run spot scan, ticker, and feedback never collide or clip", () => {
  const css = readFileSync("app/globals.css", "utf8")
  assert.ok(css.length > 80_000, `globals.css must keep full styles (${css.length} bytes)`)

  const lastMobileMedia = css.lastIndexOf("@media (max-width: 720px)")
  assert.ok(lastMobileMedia >= 0)
  assert.ok(css.lastIndexOf(".desk-topbar-main {") > lastMobileMedia, "mobile header grid must be in the final max-width: 720px block")

  const main = declarationsFor(css, ".desk-topbar-main")
  assert.match(main, /display:\s*grid/)
  assert.match(main, /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto\s+auto/)

  // .desk-topbar-actions has display: contents on mobile so toggle, run-scan, and feedback become direct grid items
  const actionsWrap = declarationsFor(css, ".desk-topbar-main > .desk-topbar-actions")
  assert.match(actionsWrap, /display:\s*contents/)

  const brand = declarationsFor(css, ".desk-topbar-main .desk-brand")
  assert.match(brand, /grid-column:\s*1/)
  assert.match(brand, /grid-row:\s*1/)

  const toggle = declarationsFor(css, ".desk-topbar-main .interval-toggle")
  assert.match(toggle, /grid-column:\s*2/)
  assert.match(toggle, /grid-row:\s*1/)
  assert.match(toggle, /margin-left:\s*0/)

  const runWrap = declarationsFor(css, ".desk-topbar-main .run-scan")
  assert.match(runWrap, /grid-column:\s*3/)
  assert.match(runWrap, /grid-row:\s*1/)

  const btn = declarationsFor(css, ".desk-topbar-main .run-scan > button")
  assert.match(btn, /white-space:\s*nowrap/)
  assert.match(btn, /flex:\s*0 0 auto/)

  // Ticker always gets its own full-width row (row 2) — never squeezed beside buttons or price-clipped
  const ticker = declarationsFor(css, ".desk-topbar-main .desk-header-ticker")
  assert.match(ticker, /grid-column:\s*1\s*\/\s*-1/)
  assert.match(ticker, /grid-row:\s*2/)

  // Feedback uses implicit row 3 so no empty row gap exists before any scan, and wraps inside full topbar width
  const note = declarationsFor(css, ".desk-topbar-main .run-scan-feedback")
  assert.match(note, /grid-column:\s*1\s*\/\s*-1/)
  assert.match(note, /grid-row:\s*3/)
  assert.match(note, /max-width:\s*100%/)
  assert.match(note, /min-width:\s*0/)
  assert.match(note, /overflow-wrap:\s*anywhere/)
  assert.match(note, /text-align:\s*left/)
  assert.doesNotMatch(note, /position:\s*absolute/)
})
