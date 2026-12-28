import { backtestModule2, prepareModule2Bars, type M2Bar } from "../lib/module2"

const bars: M2Bar[] = []
let t = Date.UTC(2026, 5, 21, 0, 0, 0) / 1000
let price = 4150
for (let i = 0; i < 36790; i++) {
  const drift = (Math.sin(i / 500) * 8) + (Math.random() - 0.5) * 6
  const o = price
  const c = price + drift
  const h = Math.max(o, c) + Math.random() * 3
  const l = Math.min(o, c) - Math.random() * 3
  bars.push({ time: t, open: o, high: h, low: l, close: c })
  price = c
  t += 300
}
const prepared = prepareModule2Bars(bars)
console.log(`Prepared bars: ${prepared.length}`)

const opts = {}
const t0 = Date.now()
for (let i = 0; i < 5; i++) {
  const r = backtestModule2(prepared, opts)
  if (i === 0) console.log(`Default: trades=${r.tradesTaken} PF=${r.profitFactor} avgR=${r.avgNetR.toFixed(3)}`)
}
const dt = (Date.now() - t0) / 1000
console.log(`5 backtests took ${dt.toFixed(3)}s -> ${(dt / 5 * 1000).toFixed(1)}ms per backtest`)
console.log(`Stage1 (216 combos): ~${(216 * dt / 5).toFixed(1)}s`)
console.log(`Stage2 (~594 combos): ~${(594 * dt / 5).toFixed(1)}s`)
console.log(`Walk-forward (~40): ~${(40 * dt / 5).toFixed(1)}s`)
const total = (216 + 594 + 40) * dt / 5
console.log(`TOTAL estimate: ~${total.toFixed(1)}s`)
