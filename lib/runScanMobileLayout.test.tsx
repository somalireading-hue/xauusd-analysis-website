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
        message: "Saved closed candles: GC=F 1H 451 · 4H 121 | XAU/USD 1H 500 · 4H 120",
        details: "GC=F 1H: Saved 451 closed candles",
      }}
    />,
  )
  assert.match(ok, /class="run-scan-ok run-scan-feedback"/)
  assert.match(ok, /role="status"/)
  assert.match(ok, /title="GC=F 1H: Saved 451 closed candles"/)
  assert.match(ok, /Saved closed candles: GC=F 1H 451 · 4H 121/)

  const skipped = renderToStaticMarkup(
    <ScanFeedbackNote feedback={{ kind: "skipped", message: "No new scan needed — all 4 snapshots are fresh or on cooldown." }} />,
  )
  assert.match(skipped, /class="run-scan-skip run-scan-feedback"/)
  assert.match(skipped, /role="status"/)

  const error = renderToStaticMarkup(
    <ScanFeedbackNote feedback={{ kind: "error", message: "Scan failed: spot verification failed" }} />,
  )
  assert.match(error, /class="run-scan-error run-scan-feedback"/)
  assert.match(error, /role="alert"/)
})

test("RefreshButton renders feedback outside the run-scan button flex row", () => {
  const src = readFileSync("app/components/RefreshButton.tsx", "utf8")
  const runDiv = src.indexOf('<div className="run-scan">')
  const runDivEnd = src.indexOf("</div>", runDiv)
  const feedbackRender = src.indexOf("<ScanFeedbackNote feedback={feedback} />")
  assert.ok(runDiv >= 0 && runDivEnd > runDiv && feedbackRender > runDivEnd, "feedback must be a sibling after .run-scan, not nested beside the button inside it")
  // Also confirm we did not wrap RefreshButton in legacy header-controls in page.tsx
  const page = readFileSync("app/page.tsx", "utf8")
  assert.match(page, /refreshSlot=\{<RefreshButton /)
})

test("mobile CSS keeps Run scan button on one line, keeps 1H/4H visible, and wraps feedback below within card width", () => {
  const css = readFileSync("app/globals.css", "utf8")
  assert.ok(css.length > 80_000, `globals.css must keep full styles (${css.length} bytes)`)

  const lastMobileMedia = css.lastIndexOf("@media (max-width: 720px)")
  assert.ok(lastMobileMedia >= 0)

  const actions = declarationsFor(css, ".desk-topbar-main .desk-topbar-actions")
  assert.ok(css.lastIndexOf(".desk-topbar-main .desk-topbar-actions {") > lastMobileMedia, "actions override must live in the final max-width: 720px block")
  assert.match(actions, /flex-wrap:\s*wrap/)
  assert.match(actions, /min-width:\s*0/)
  assert.match(actions, /max-width:\s*100%/)

  const toggle = declarationsFor(css, ".desk-topbar-main .desk-topbar-actions .interval-toggle")
  assert.match(toggle, /order:\s*0/)
  assert.match(toggle, /margin-left:\s*0/)

  const runWrap = declarationsFor(css, ".desk-topbar-main .desk-topbar-actions .run-scan")
  assert.match(runWrap, /flex:\s*0 0 auto/)
  assert.match(runWrap, /min-width:\s*0/)

  const btn = declarationsFor(css, ".desk-topbar-main .desk-topbar-actions .run-scan > button")
  assert.match(btn, /white-space:\s*nowrap/)
  assert.match(btn, /flex:\s*0 0 auto/)

  const note = declarationsFor(css, ".desk-topbar-main .desk-topbar-actions > .run-scan-feedback")
  assert.match(note, /flex:\s*0 0 100%/)
  assert.match(note, /max-width:\s*100%/)
  assert.match(note, /min-width:\s*0/)
  assert.match(note, /overflow-wrap:\s*anywhere/)
  assert.match(note, /text-align:\s*left/)
  assert.doesNotMatch(note, /position:\s*absolute/)
})
