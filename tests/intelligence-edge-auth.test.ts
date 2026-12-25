import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

test("edge handler checks service-role token before dispatching any action",()=>{
  const source=readFileSync("supabase/functions/xauusd-sync/index.ts","utf8")
  const handler=source.indexOf("Deno.serve(async (req) => {")
  const guard=source.indexOf("!authorizedServiceRole(req)",handler)
  const action=source.indexOf("const action =",handler)
  assert.ok(guard>handler && guard<action)
  assert.match(source,/return json\(\{ ok: false, error: "UNAUTHORIZED" \}, 401\)/)
  assert.match(source,/periodKey === "M1"\s*\? await upsertCandles\(supabase, closed\)\s*: await upsertAnalysisCandles/)
  assert.match(source,/"M1", "M5", "M15", "H1", "H4"/)
})
