import { backtestModule2, prepareModule2Bars, type M2Bar } from "../lib/module2"
import { bootstrapNetRci } from "../lib/strategySynthesis"

const bars: M2Bar[] = []
let t = 1782079200
let price = 4150
for (let i = 0; i < 36790; i++) {
  const o = price
  const drift = (Math.sin(i / 500) * 8) + (Math.random() - 0.5) * 3
  const h = o + Math.abs(Math.random() - 0.4) * 6 + 1
  const l = o - Math.abs(Math.random() - 0.4) * 6 - 1
  const c = o + drift
  price = c
  bars.push({ time: t, open: o, high: h, low: l, close: c })
  t += 300
}

const prepared = prepareModule2Bars(bars)
console.log(`Prepared bars: ${prepared.length}`)

const t0 = Date.now()
const bt = backtestModule2(prepared, { biasSource: "prev-daily", models: "both", fvgTimeframe: "15m", fvgSweepMode: "asian-pool", stTrigger: "mss", requireOpenCross: true, costPerOz: 0.45 })
const t1 = Date.now()
console.log(`Single backtest: ${t1 - t0}ms, trades=${bt.tradesTaken}, days=${bt.daysTested}`)

const t2 = Date.now()
const boot = bootstrapNetRci(bt.trades, 2000)
const t3 = Date.now()
console.log(`Bootstrap (2000 reps): ${t3 - t2}ms, trades=${bt.trades.length}`)

const estBacktests = 2856
const estTime = estBacktests * (t1 - t0)
console.log(`Estimated swarm backtest time: ${(estTime / 1000).toFixed(1)}s (${estBacktests} backtests x ${t1 - t0}ms)`)
