import assert from "node:assert/strict"
import test from "node:test"
import { renderToStaticMarkup } from "react-dom/server"
import SignalLog from "../app/components/SignalLog"

test("SignalLog says scan completed (with UTC time) instead of asking to press Run scan when scan already ran and saved 0 rows", () => {
  const html = renderToStaticMarkup(
    <SignalLog signals={[]} scannedAt="2026-12-24T18:13:46Z" interval="1h" />,
  )
  assert.match(html, /\[SCANNED\] Last scan/)
  assert.doesNotMatch(html, /\[AWAITING\]/)
  assert.match(html, /last 20 closed 1H bars/)
  assert.match(html, /UTC/)
})

test("SignalLog shows first-scan prompt only before any scan exists", () => {
  const html = renderToStaticMarkup(<SignalLog signals={[]} scannedAt={null} interval="4h" />)
  assert.match(html, /\[AWAITING\]/)
  assert.match(html, /Run spot scan/)
  assert.doesNotMatch(html, /\[SCANNED\]/)
})
