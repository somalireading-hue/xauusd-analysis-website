import assert from "node:assert/strict"
import test from "node:test"

import { dropEmptyRows, sanitizeCell, toMarkdown, toTsv } from "./tableClipboard"

test("sanitizeCell flattens newlines and strips tabs", () => {
  assert.equal(sanitizeCell("A01\nDirection Baseline"), "A01 · Direction Baseline")
  assert.equal(sanitizeCell("29 Dec,\t15:00"), "29 Dec, 15:00")
  assert.equal(sanitizeCell(null), "")
  assert.equal(sanitizeCell(3591.99), "3591.99")
})

test("toTsv keeps every value in its own column", () => {
  const rows = [
    ["Account", "Signal (UTC)", "Status", "P&L"],
    ["A01 · Direction Baseline", "29 Dec, 15:00 · BEARISH", "PENDING", "—"],
    ["A06 · Multi\nline", "24 Dec, 16:30 · BULLISH", "CLOSED", "+$30.13"],
  ]
  assert.equal(
    toTsv(rows),
    [
      "Account\tSignal (UTC)\tStatus\tP&L",
      "A01 · Direction Baseline\t29 Dec, 15:00 · BEARISH\tPENDING\t—",
      "A06 · Multi · line\t24 Dec, 16:30 · BULLISH\tCLOSED\t+$30.13",
    ].join("\n"),
  )
})

test("toMarkdown escapes pipes and adds the separator row", () => {
  const md = toMarkdown([
    ["Account", "R"],
    ["A02 | Trend", "1.25R"],
  ])
  assert.equal(md, ["| Account | R |", "| --- | --- |", "| A02 \\| Trend | 1.25R |"].join("\n"))
  assert.equal(toMarkdown([]), "")
})

test("dropEmptyRows removes only fully empty rows", () => {
  const rows = [
    ["Account", "Status"],
    ["", "  "],
    ["A03", "OPEN"],
  ]
  assert.deepEqual(dropEmptyRows(rows), [
    ["Account", "Status"],
    ["A03", "OPEN"],
  ])
})
