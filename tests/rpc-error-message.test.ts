import assert from "node:assert/strict"
import test from "node:test"

import { rpcErrorMessage } from "../lib/scan"

test("rpcErrorMessage extracts message and code from PostgREST plain-object errors", () => {
  // Supabase RPC errors are plain objects, not Error instances; String(err)
  // used to render "[object Object]" in scan feedback / scan_runs rows.
  assert.equal(
    rpcErrorMessage({ message: "candle row identity mismatch", code: "P0001", details: "", hint: "" }),
    "candle row identity mismatch [P0001]",
  )
  assert.equal(rpcErrorMessage({ message: "plain failure" }), "plain failure")
})

test("rpcErrorMessage handles Error instances and fallbacks", () => {
  assert.equal(rpcErrorMessage(new Error("boom")), "boom")
  assert.equal(rpcErrorMessage("already a string"), "already a string")
  assert.equal(rpcErrorMessage({ code: "42P01" }), "[object Object]")
})
