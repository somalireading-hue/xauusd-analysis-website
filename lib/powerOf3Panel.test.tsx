import test from "node:test"
import assert from "node:assert/strict"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"

import PowerOf3Panel from "@/app/components/PowerOf3Panel"
import { analyzePowerOf3 } from "./powerOf3"
import { powerOf3Fixture } from "./powerOf3.fixtures"

test("nonempty PO3 panel renders its chart, LONG trade levels and session table", () => {
  const { bars, asOf } = powerOf3Fixture()
  const result = analyzePowerOf3(bars, { asOf })
  const trade = result.sessions.find((item) => item.key === "2026-12-14")?.trade
  assert.ok(trade)

  const html = renderToStaticMarkup(
    <PowerOf3Panel candles={bars} result={result} selectedInterval="1h" />,
  )
  const text = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")

  assert.match(html, /chart-container/)
  assert.match(html, /height:420px/)
  assert.match(html, /po3-session-table/)
  assert.match(text, /10 AM Power of 3 · Trade Map/)
  assert.match(text, /Open → Low → High/)
  assert.match(text, /LONG/)
  assert.match(text, new RegExp(trade.price.toFixed(2)))
  assert.match(text, new RegExp(trade.stop.toFixed(2)))
  assert.match(text, new RegExp(trade.target!.toFixed(2)))
  assert.match(text, /D CONFIRMED/)
  assert.doesNotMatch(text, /No complete session open/)
})
