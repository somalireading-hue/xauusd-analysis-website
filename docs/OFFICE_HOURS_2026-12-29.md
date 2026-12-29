# Office Hours — 3-WAY CONFLUENCE engine, decision memo (2026-12-29)

**Skill:** gstack `/office-hours` (YC mode) · **Hard gate honored:** no code written in this session.

## Answers on record

| Question | Answer |
|---|---|
| What is this for? | **My own trading capital** |
| Which engine gets the next 30 days? | **Brk10_Slope_Spread_2R only** |
| How many live paper accounts? | **Keep all 9** (confluence board) |
| Kill rule | *Not given* — "planning a $6k 2-step FundedNext account soon" |

## The contradiction I will not paper over

"Brk10 only" and "keep all 9 accounts" cannot both be the trading plan. The nine accounts **are** the
confluence engine. Resolution: the nine stay as a **research/display board with zero capital
authorised**, and the funded account trades **one** rule set — Brk10. If a Friday review cannot show
you a deduplicated, cost-adjusted number from that board, it is costing attention and nothing else.

## Reality check before the account is bought

`strategy_backtests` has **0 rows**. The confluence engine has never been backtested, and its live
journal deduplicates to **−3.40R over 12 setups**. Brk10 has **382 non-overlapping trades, PF 1.31,
+0.132R/trade over two years**, and survives `$1.20/oz` cost stress at PF 1.20. Only one of these has
earned attention. That is the whole basis for the decision above.

## FundedNext $6,000 Stellar 2-Step — the numbers that actually bind

| Constraint | Value |
|---|---|
| Phase 1 target | $480 (8%) |
| Phase 2 target | $300 (5%) |
| Daily loss limit | $300 (5%) |
| Max loss | $600 (10%, static from initial balance) |
| Min trading days | 5 per phase, no time limit |
| Funded-stage open risk cap | 3% at any time |
| News window | 5 min before/after high-impact → only 40% of profit counts, losses full |
| Swap | commodities charged 3× on Wednesdays |

**Brk10 at its measured 0.132R/trade and 382 trades / 2 years (≈16 trades per month):**

| Risk per trade | Phase 1 needs | Trades needed | Calendar time | A 10R drawdown costs |
|---|---|---|---|---|
| 0.25% ($15) | 32R | ~242 | ~15 months | 2.5% |
| 0.5% ($30) | 16R | ~121 | ~7.6 months | 5.0% |
| 1.0% ($60) | 8R | ~61 | ~3.8 months | **10% = breach** |
| 1.5% ($90) | 5.3R | ~40 | ~2.5 months | **15% = breach** |

Five straight losses use the whole daily limit at 1% risk. **The binding constraint is not the signal,
it is trade frequency versus an 8% target inside a 10% loss budget.** At 1% risk the math works on
paper and the drawdown rule kills the account in practice.

## What would make this plan honest

1. **Frequency first.** Re-run Brk10 unchanged on the same 140k stored M5 bars at M15 and M30. If PF
   holds ≥ 1.25 with 3–4× the trades, Phase 1 becomes reachable in 1–2 months at 0.5% risk. If PF
   collapses, the 7-month path is the real answer and the $59.99 fee should wait.
2. **One cost model, measured, not assumed.** Log the broker's live XAU/USD spread and Wednesday swap
   for 20 setups. Brk10 survives `$1.20/oz`; confirm the actual number is below that.
3. **Risk panel wired to the prop rules** — 0.5% per trade, −2R daily stop, 3% open-risk cap, ±5 min
   news blackout, hard stop at **−5% ($5,700)**.
4. **The nine accounts stop pretending to be tradable** — labelled research, no capital, no leader
   crown until 5+ closed setups each.

## Proposed kill rule (needs an explicit yes)

- **Paper gate:** do not buy the challenge until **20 deduplicated Brk10 setups** are logged on the
  desk with measured spread/swap.
- **Live kill:** equity ≤ **$5,700** (−5%, = 10R at 0.5% risk, below half the daily limit) → stop,
  reset, no renegotiation.
- **Engine kill:** if Brk10's live paper expectancy after costs is **below +0.05R over 100 setups**,
  archive it with its numbers intact.

## Assignment (this week, one thing)

Run Brk10 on M15 and M30 over the stored M5 history and report PF, expectancy, max drawdown and
trades/month for each. Nothing else. If M15 keeps PF ≥ 1.25, the $6k plan is a 1–2 month plan; if it
does not, the plan is 7 months and you should know that before paying $59.99.

## What would change my mind

- A deduplicated confluence sample of 100+ setups above **+0.10R after costs** → the board earns
  capital back.
- A measured broker spread above **$1.20/oz** → Brk10's cost-stress margin is gone and both engines
  need a cheaper execution path.
