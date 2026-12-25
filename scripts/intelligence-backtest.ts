// Offline, read-only replay of an approved historical export. No DB writes.
// Usage: npx tsx scripts/intelligence-backtest.ts path/to/history.json
// Input: { h4: OhlcBar[], h1: OhlcBar[], m15: OhlcBar[] }.
// Do not commit exported market history or credentials.
import { readFileSync } from "node:fs"
import { replayHierarchy } from "../lib/intelligence/hierarchyBacktest"
import type { OhlcBar } from "../lib/indicators"

interface ExportedHistory {h4:OhlcBar[];h1:OhlcBar[];m15:OhlcBar[]}
const path=process.argv[2]
if(!path) throw new Error("Provide a local JSON export path; no remote data is fetched")
const data=JSON.parse(readFileSync(path,"utf8")) as ExportedHistory
for(const key of ["h4","h1","m15"] as const){
  if(!Array.isArray(data[key]) || data[key].some(b=>!Number.isFinite(b.time))) throw new Error(`Invalid ${key} export`)
}
for(const spread of [.2,.35,.5]){
  const report=replayHierarchy(data.h4,data.h1,data.m15,spread)
  const {trades,...summary}=report
  console.log(JSON.stringify({...summary,tradeCount:trades.length}))
}
