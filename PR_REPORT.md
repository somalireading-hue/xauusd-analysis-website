# Consolidated integration report

**Integration branch:** `arena/b370f942-xauusd-analysis-website`
**Base:** `main` at `cfd80bf73b42c4321d48820ff2550c916258be7a`
**Date:** 2026-12-20
**Consolidated PR:** #6 — https://github.com/somalireading-hue/xauusd-analysis-website/pull/6

## Scope and source inventory

The three open source PRs were inspected and merged into this integration branch without force-pushing, rewriting shared history, deleting source branches, or changing `main`:

| Source | Preserved functionality |
|---|---|
| PR #4 / `arena/f7b9a538-xauusd-analysis-website` | Causal 1H Power of 3 engine and panel, responsive chart labels, verified `XAU/USD` / `spot` ingestion, spot tests, and timezone handling. |
| PR #5 / `arena/84174a0a-xauusd-analysis-website` | Fail-closed futures-only scanner and backtest authorization, nine-account Strategy Lab, paper journal, reconciliation safeguards, and migrations `003`–`011`. |
| PR #3 / `arena/d62cbb3f-xauusd-analysis-website` | Research/backtest/walk-forward artifacts, causal audit documentation, signal visibility and timestamp fixes, current spot/futures quote UI and APIs, and tests. |

Shared dashboard, chart, scanner, loader, service feed/API, package, and documentation files were composed deliberately rather than duplicated. The operational strategy backtest is `service/lib/strategy_backtest.py`; the independent research engine remains `service/lib/backtest.py`.

## Feature coverage and overlap decisions

| Area | Consolidated implementation | Decision / evidence |
|---|---|---|
| Spot and PO3 | `XAU/USD` / `spot` candles, PO3 engine/panel, chart markers, timezone controls, and responsive label layout | Spot and futures snapshots remain separate; spot scans do not create futures strategy setups or paper positions. |
| Futures strategy | `GC=F` / `futures` scans, nine virtual accounts, authorized cached backtests, and ongoing paper journal | Futures plans require a successful futures scan and matching futures candles/metadata. Spot data cannot authorize a futures entry or exit. |
| Current quotes | Independent current-only `XAU/USD` and `GC=F` cards and server routes | Provider/check timestamps are distinguished; unavailable providers are not replaced with cached closes or another instrument. |
| Signals and chart | Full UTC event/scan timestamps, distinct same-bar events, duplicate suppression, and collision-aware labels | Signal visibility and mobile/chart fixes are retained without dropping distinct events. |
| Research audit | Causal backtest, walk-forward selector, feed-alignment diagnostics, audit artifacts, and reproduction scripts | Research and operational backtests are separate; the audit's no-promotion decision remains in force. |
| Atomic persistence | Claims, response identity/timestamp validation, `save_spot_scan`, run-ID confirmation, and cleanup | A lost save response is confirmed by `operation_run_id`; no blind retry or direct delete/upsert sequence is used. |
| Combined refresh | Cron and manual routes refresh both markets at 1H and 4H | Existing `runScan` remains futures-compatible by default; `runAllScans` is the explicit combined entry point. |

### Migration decision

The unapplied draft `20261218000012_spot_source_defaults.sql` was replaced by `20261218000012_explicit_source_identity.sql`. A global spot default could label a `GC=F` insert as spot. The replacement removes implicit source defaults so writers must provide an identity; existing rows are not rewritten. `20261218000013_spot_scan_atomic.sql` adds the service-role-only atomic spot save and removes only forming/future/invalid rows for the claimed spot interval in the same transaction.

The connected Supabase project was inspected read-only. Its migration history ends at `011`; neither replacement migration has been applied. No cache cleanup, scan, backtest, or production migration was performed during this integration.

## Validation results

| Check | Result |
|---|---|
| `npm ci --no-audit --no-fund` | Passed; 69 packages installed. |
| `npm run typecheck` | Passed. |
| `npm test` | **96/96 passed, 0 failed.** Covers PO3, chart labels, feed identity, quotes, scanner validation, atomic persistence mocks, strategy authorization, journal behavior, and reconciliation. |
| `.venv/bin/python -m pytest service/tests -q` | **90/90 passed.** Covers API boundaries, feed parsing, closed-candle quality, quotes, causal research, walk-forward analysis, and operational strategy backtests. |
| `npm run build` | Passed with Next.js 15.5.31. Routes present: `/`, `/api/backtest`, `/api/cron/scan-xauusd`, `/api/quotes`, and `/api/scan`. |
| PostgreSQL syntax review | All **13/13** migration files parsed successfully with `pglast`. This is syntax validation, not application or a live RPC test. |
| Supabase schema review | Read-only checks confirmed the expected tables, columns, claim/save helper functions, and migration history through `011`. No write query was executed. |
| HTTP smoke checks | `/` and `/?interval=4h` returned 200 with all dashboard sections and honest no-configuration state. `/api/quotes` returned 200 with two unavailable identities when unconfigured. |
| Authorization smoke checks | Missing/invalid cron and admin credentials returned 401; a cross-origin admin request returned 403. No authorized scan or backtest was invoked. |
| GitHub PR checks | PR #6 Vercel Preview Comments, dashboard preview, and Python service preview checks all passed. |
| Diff review | No conflict markers or whitespace errors; source-path coverage audit found no missing feature files except the intentionally renamed unapplied migration draft. |
| Responsive static review | CSS braces are balanced and 13 media queries are present. **Browser-based responsive E2E was not run.** |

## Remaining blockers and runtime sign-off

1. **Migration application:** apply `20261218000012_explicit_source_identity.sql` and `20261218000013_spot_scan_atomic.sql` in order only with explicit authorization, then test the RPCs against the real schema. They remain unapplied here.
2. **Authenticated runtime:** configure and verify the dashboard/service environment and run an authorized Preview scan. Local route checks intentionally stopped at missing/invalid credentials; no live provider or database write was tested.
3. **Responsive browser E2E:** verify the chart, PO3 table, Strategy Lab, quote cards, and signal log at mobile/tablet/desktop widths in a real browser. No browser runtime is available in this sandbox.
4. **Legacy data:** the read-only audit found historical `GC=F` rows with old `spot` labels. They were left untouched. Any recovery or cleanup requires a separate audited, authorized scan/migration plan; the new code excludes mismatched reads and fails closed.
5. **Deployment:** no production deployment, promotion, or merge has been performed. PR #6 remains open for review; the source PRs were closed only as replacements, not merged.

## Replacement relationship

PR #6 is the single consolidated replacement for source PRs #3, #4, and #5. Its complete 111-file diff was verified against the local branch, and all of its checks passed. Replacement comments link each original PR to #6, and #3–#5 were then closed without merging or deleting their source branches. PR #6 remains open and unmerged.
