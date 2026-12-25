import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

test("edge handler checks service-role token before dispatching any action",()=>{
  const source=readFileSync("supabase/functions/xauusd-sync/index.ts","utf8")
  const handler=source.indexOf("Deno.serve(async (req) => {")
  const guard=source.indexOf("!(await authorizedServiceRole(req))",handler)
  const action=source.indexOf("const action =",handler)
  assert.ok(guard>handler && guard<action)
  assert.match(source,/return json\(\{ ok: false, error: "UNAUTHORIZED" \}, 401\)/)
  assert.match(source,/periodKey === "M1"\s*\? await upsertCandles\(supabase, closed\)\s*: await upsertAnalysisCandles/)
  assert.match(source,/"M1", "M5", "M15", "H1", "H4"/)
})

test("edge auth accepts sb_secret service keys via admin-API probe, still rejecting anon",()=>{
  const source=readFileSync("supabase/functions/xauusd-sync/index.ts","utf8")
  assert.match(source,/async function authorizedServiceRole/)
  assert.match(source,/auth\.admin\.listUsers\(\{ page: 1, perPage: 1 \}\)/)
  // Constant-time equality fast path against the platform service key stays.
  assert.match(source,/charCodeAt\(i\) \^ token\.charCodeAt\(i\)/)
})
