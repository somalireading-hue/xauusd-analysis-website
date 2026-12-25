# Read-only cTrader history audit (2026-12-25)

Source=ctrader, environment=demo, symbol=XAUUSD. Actual production migration history:
`20261225012215 intelligence_history_source_separated` and
`20261225041634 allow_h4_in_analysis_candles`. SQL is recorded under
`supabase/migrations/` on PR #15; it has **already been applied** out of band.
The existing M1 table is not touched by these migrations.

| Period | Count | UTC first | UTC last | Duplicate timestamps |
|---|---:|---|---|---:|
| H4 | 784 | 2026-06-25 05:00 | 2026-12-24 18:00 | 0 |
| H1 | 2,992 | 2026-06-25 04:00 | 2026-12-24 18:00 | 0 |
| M15 | 11,961 | 2026-06-25 04:00 | 2026-12-24 18:30 | 0 |
| M5 | 8,955 | 2026-11-10 03:50 | 2026-12-24 18:40 | 0 |

The composite primary key prevents same-source/environment/symbol/period/time duplicates. Every stored H4 open is at 17, 21, 01, 05, 09 or 13 America/New_York (0 bad boundaries). The DST shift is visible: 2026-10-29 21:00 NY = Oct 30 01:00 UTC; 2026-11-01 17:00 NY = Nov 1 22:00 UTC, followed by Nov 2 02:00 UTC (21:00 NY). Against the four H1 bars in each H4 window: **646 fully covered**, **138 with fewer than four H1 bars**, **0 OHLC differences** on fully covered windows (max |open/high/low/close difference| all zero). Missing H1 bars commonly coincide with daily broker maintenance; do not fabricate them. The dashboard uses **stored H4 consistently**; H1 aggregation remains an audit-only reference.

Consecutive-series gaps larger than one interval (not automatically errors; market closures are included): H1 130 (99 two-hour, 26 >12-hour); H4 26 (25 × 52-hour, 1 × 53-hour); M15 130 (99 × 75-minute, 26 >12-hour); M5 32 (25 × 65-minute, 6 >12-hour). Remaining longer gaps include weekends, holiday closures and partial backfill edges. Calendar-aware gap audit and source continuity checks are required before treating every interval as missing data.

**Security finding:** `verify_jwt=true` at the gateway is not a service-role authorization check. The deployed handler currently does not check token role before dispatching `sync` or `backfill`; anon JWTs may be accepted. PR #15 contains a service-role-only POST guard, **not deployed**. Do not invoke write-capable requests with an anon key. Request approval before deploying the guard. A successful M1 sync via the protected Vercel cron route was previously verified with 10 fetched/0 changed during Christmas; no new live candle was claimed. No fresh sync or anon denial was run in this audit.

## Walk-forward status

An offline, read-only replay runner is provided at `scripts/intelligence-backtest.ts`.
It requires a complete source-separated JSON export (`h4`, `h1`, `m15`) that is
not available inside this sandbox; no production backtest statistics have been
computed or claimed. The split is chronological 70/30, with an 8h purge before
the untouched test period, spread sensitivity 0.20/0.35/0.50 USD, stop-first
intrabar ordering, and session breakdown. Zero historical bid/ask is available:
all spreads are assumptions, never described as real execution prices. Do not
use the prior M15/M5/PO3 walk-forward report as evidence for this hierarchy.
