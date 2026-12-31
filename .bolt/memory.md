# Project memory

## Product intent & audience

- Next.js project: a gold (XAU/USD) trading-strategy backtesting/analysis tool.
- User ("jos") is a trader evaluating a strategy suite (A01–A09) across timeframes (1H, 4H), exit modes, and data-freshness settings; iterates via backtest result reports.
- Goal: improve strategy profitability from current losing results.

## Brand personality & voice

- Honest, analytical, no-hype. Willing to say results are bad and flag curve-fitting risk rather than tune until numbers look green.

## Visual design & UX direction

- Not yet established (no UI work requested so far). Domain likely warrants tabular/monospace-friendly result display (strategy × mode × metric rows like PnL, PF, MaxDD, win%).

## Decisions, constraints & rationale

- Strategy suite (named internally A01–A09): Direction Baseline, 2/3 Agreement, Full 3/3, 3/3 + Momentum, 2/3 + Momentum, 3/3 + EMA Trend, 3/3 + RSI Filter, 2/3 + Trend Filters, Strict Pullback.
- Three exit/profile modes compared per strategy: Fixed 2R, Scale-Out, and Auto (per-strategy assigned profile).
- Scale-Out confirmed as the better exit mode overall (1H total losses roughly halved vs Fixed); Auto defaults are per-strategy assigned profiles.
- Freshness default changed from 2 bars to 3 bars (4H); December-only diagnostic with full-history warm-up supersedes an earlier December slice without warm-up.
- Key findings so far: only A09 Strict Pullback was net positive but on just 4 trades (statistically weak); all 2/3-loose strategies bleed; strict 3/3 variants lose less per trade but often fire zero trades; 4H loses far less than 1H — preferred working timeframe.
- Agreed next direction: reduce trade frequency via tighter filters rather than tune exits — session filter (London/NY only) and stricter entry confirmation as first two experiments.
- Methodology constraint: change one variable at a time and validate out-of-sample to avoid curve-fitting.

## Open questions & assumptions

- Is the backtest data synthetic/historical gold data over ~6 months? Range and source format (e.g., source file keys `1h_fixed`, `4h_scale_out`) not yet fully specified.
- Whether the deliverable is a live trading tool, a backtest lab, or both.
- Whether session filtering and stricter confirmation actually improve results — first candidates to test, unverified.
- Small sample sizes (A09: 4 trades; strict 3/3 variants: 0 trades on 4H) make most strategies statistically inconclusive.
- No `.bolt/prompt` present yet; no auth or storage requirements recorded.