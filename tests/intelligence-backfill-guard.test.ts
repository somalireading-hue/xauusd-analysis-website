import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

// Guard against the historical defect: accepting H1/M15/M5 while writing
// every period to the M1 table keyed only by timestamp.
test("higher-period backfill uses source+environment+period-keyed table, never M1", () => {
  const source=readFileSync(resolve("supabase/functions/xauusd-sync/index.ts"),"utf8")
  const backfill=source.slice(source.indexOf("async function runBackfill"))
  assert.match(backfill,/periodKey === "M1"\s*\? await upsertCandles\(supabase, closed\)\s*: await upsertAnalysisCandles/)
  assert.match(source,/onConflict: "source,environment,symbol,period,ts"/)
  assert.match(source,/activity_unit: "broker_ticks"/)
  assert.match(source,/bar\.tsMs \+ periodMs <= now/)
})
