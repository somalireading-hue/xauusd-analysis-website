# Consolidated integration report

**Integration branch:** `arena/b370f942-xauusd-analysis-website`
**Base:** `main` at `cfd80bf73b42c4321d48820ff2550c916258be7a`
**Date:** 2026-12-20
**Consolidated PR:** #6 — https://github.com/somalireading-hue/xauusd-analysis-website/pull/6

**Audit outcome:** schema-only migrations `012` and `013` were applied successfully. **Production runtime sign-off is withheld.** The final authorized scope was migrations only: no scan, backtest, deployment, promotion, merge, or historical correction/deletion was performed.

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
| Spot and PO3 | `XAU/USD` / `spot` candles, PO3 engine/panel, chart markers, timezone controls, and responsive label layout | Spot and futures code paths are separate; the new spot RPC does not call paper-journal synchronization. Live historical data remains a separate blocker. |
| Futures strategy | `GC=F` / `futures` scans, nine virtual accounts, authorized cached backtests, and ongoing paper journal | Futures plans require a successful futures scan and matching futures candles/metadata. Spot data cannot authorize a futures entry or exit. |
| Current quotes | Independent current-only `XAU/USD` and `GC=F` cards and server routes | Provider/check timestamps are distinguished; unavailable providers are not replaced with cached closes or another instrument. |
| Signals and chart | Full UTC event/scan timestamps, distinct same-bar events, duplicate suppression, and collision-aware labels | Signal visibility and mobile/chart fixes are retained without dropping distinct events. |
| Research audit | Causal backtest, walk-forward selector, feed-alignment diagnostics, audit artifacts, and reproduction scripts | Research and operational backtests are separate; the audit's no-promotion decision remains in force. |
| Atomic persistence | Claims, response identity/timestamp validation, `save_spot_scan`, run-ID confirmation, and cleanup | Migration `013` is installed, but no live RPC was invoked under the final migrations-only scope. |
| Combined refresh | Cron and manual routes refresh both markets at 1H and 4H | Existing `runScan` remains futures-compatible by default; `runAllScans` is the explicit combined entry point. No combined refresh was run. |

### Migration decision and applied versions

The unapplied draft `20261218000012_spot_source_defaults.sql` was replaced by `20261218000012_explicit_source_identity.sql`. A global spot default could label a `GC=F` insert as spot. The replacement removes implicit source defaults so writers must provide an identity; existing rows are not rewritten by that migration.

The following reviewed migrations were applied to Supabase project `znkaokppjiwqnkhsxuav` in order:

| Local migration | Applied remote version | Remote name | Verification |
|---|---|---|---|
| `20261218000012_explicit_source_identity.sql` | `20261220193607` | `20261218000012_explicit_source_identity` | The `source` defaults on `candles`, `scan_runs`, and `cache_meta` are now `NULL`/absent. |
| `20261218000013_spot_scan_atomic.sql` | `20261220193618` | `20261218000013_spot_scan_atomic` | `save_spot_scan(uuid,text,text,jsonb)` exists, is security-definer, and its ACL contains only `postgres` and `service_role` execute privileges. |

Post-application read-only checks found 1,534 candles, 90 scan runs, two paper positions, two paper-position events, and two operation-control rows—the same data/control counts as before migration. The two control rows remain the `GC=F` 1H/4H rows with no active run. The new spot function contains no `sync_paper_positions` call and no `yfinance` fallback. **No RPC, scan, or backtest was invoked.**

Schema caveats remain: `source` is still nullable on `candles`, `scan_runs`, and `cache_meta`; no symbol/source check constraints were found; and the pre-existing `save_strategy_scan` function still defaults a missing payload source to `yfinance`. The consolidated TypeScript validates futures identity before calling that RPC, but the database function itself does not enforce the futures identity. These require a separately reviewed follow-up migration; they were not changed under the migrations-only authorization.

## Production data isolation audit (read-only)

The live database was inspected without updating or deleting historical rows. Candle counts by stored identity were:

| Symbol | Interval | Stored source | Rows | First time (UTC) | Last time (UTC) |
|---|---|---:|---:|---|---|
| `GC=F` | 1h | `futures` | 337 | 2026-11-18 18:00 | 2026-12-10 21:00 |
| `GC=F` | 1h | `spot` | 245 | 2026-12-10 22:00 | 2026-12-21 02:00 |
| `GC=F` | 4h | `futures` | 126 | 2026-11-18 17:00 | 2026-12-18 13:00 |
| `GC=F` | 4h | `spot` | 214 | 2026-11-15 11:00 | 2026-12-20 23:00 |
| `XAU/USD` | 1h | `spot` | 212 | 2026-12-10 11:00 | 2026-12-19 06:00 |
| `XAU/USD` | 4h | `spot` | 400 | 2026-11-15 12:00 | 2026-12-19 03:00 |

Similarity checks against `XAU/USD` spot rows produced the following read-only evidence. Counts are not additive because a row can match more than one comparison:

| Stored `GC=F`/`spot` interval | Rows | Any exact OHLC match to XAU/USD | Same-time XAU/USD row | Exact OHLC match at same time | Nearest exact-OHLC match offset | No exact OHLC match |
|---|---:|---:|---:|---:|---|---:|
| 1h | 245 | 200 | 201 | 10 | 190 rows matched 11 hours earlier; 10 at offset 0 | 45 |
| 4h | 214 | 199 | 200 | 199 | 199 at offset 0 | 15 |

The 1H pattern is consistent with time-shifted copied values, while the 4H pattern is strong same-time duplication evidence. These queries do **not** establish the original provider, prove that every nonmatching row is valid, or authorize rewriting history. Eleven 1H rows and three 4H rows were forming/future relative to the database clock at inspection; they remain unclassified for recovery purposes.

Additional live evidence:

- `cache_meta` contains `GC=F`/`spot` rows for 1H and 4H, each reporting 200 rows and fetched at `2026-12-20 15:59:58.015+00` / `2026-12-20 15:59:57.914+00`; `XAU/USD`/`spot` rows report 200 rows each and were fetched on 2026-12-18.
- Scan runs include 36 `GC=F`/`spot` rows per interval, one `GC=F`/`futures` row per interval, and eight `XAU/USD`/`spot` rows per interval.
- `strategy_backtests=0`; there are two `GC=F` pending paper positions and two paper-position events, with no `XAU/USD` paper position returned. Both pending rows remained unchanged after migration.
- Snapshot tables (`smc_swings`, `bos_choch_events`, `order_blocks`, `fvgs`, `liquidity_zones`, `wave_swings`, `signals`, and `previous_high_low`) have no `source` column. Symbol counts alone cannot prove ownership or isolation for every historical row.

No historical correction, deletion, relabeling, snapshot replacement, or paper-journal transition was performed.

## Validation results

| Check | Result |
|---|---|
| `npm ci --no-audit --no-fund` | Previously passed; 69 packages installed. |
| `npm run typecheck` | **Passed** in the final audit. |
| `npm test` | **106/106 passed, 0 failed** in the final audit. Covers PO3, chart labels, feed/provider identity, quotes, scanner validation, atomic persistence mocks, dashboard source scoping, strategy authorization, journal behavior, and reconciliation. |
| `.venv/bin/python -m pytest service/tests -q` | **104/104 passed** in the final audit, including authorized legacy cache OHLCV, explicit null/conflicting cache identity, and provider regressions. |
| `npm run build` | **Passed** with Next.js 15.5.31. Routes present: `/`, `/api/backtest`, `/api/cron/scan-xauusd`, `/api/quotes`, and `/api/scan`. |
| PostgreSQL syntax review | **14/14** migration files parsed successfully with `pglast`. This is syntax validation, not a live RPC test. |
| Local PGlite identity behavior | **Passed** with seeded null/invalid legacy rows, source-aware conflict keys, and local futures/spot scan, backtest, and paper-journal RPC calls. Migration `20261220000014_enforce_market_identity.sql` remains unapplied remotely. |
| Supabase schema verification | **Passed for schema application only.** Both new migration versions are present; defaults are removed and the spot RPC has the expected signature/privileges. No live RPC was called. |
| HTTP smoke checks | Previously passed for `/`, `/?interval=4h`, and unconfigured `/api/quotes`. |
| Authorization smoke checks | Previously passed: missing/invalid cron and admin credentials returned 401; a cross-origin admin request returned 403. No authorized scan or backtest was invoked. |
| GitHub PR checks | Prior Vercel Preview checks passed for commit `ad51f16`. No new deployment was created for this report update. |
| Diff review | No conflict markers or whitespace errors in the reviewed diff; final `git diff --check` is recorded with the report update. |
| Responsive browser E2E | **Fixture-backed Chromium passed** at 390×844, 768×1024, and 1440×1000, plus mobile 4H. Five panes, 35 chart canvases, two quote cards, three signal rows, nine strategy cards, working journal tabs, zero horizontal overflow, and no page/console errors or external/write requests were observed. The fixture was loaded in a temporary copy with dummy configuration; it did not use live market data. A direct browser request to the Vercel Preview failed with `ERR_CONNECTION_CLOSED`, so live Preview browser verification remains blocked. |

## A–H production-readiness sign-off

| Phase | Status | Evidence and remaining gate |
|---|---|---|
| **A — Source consolidation and static quality** | **PASS** | Source PR inventory, composed diff, typecheck, 106 JS tests, 104 Python tests, build, and SQL parsing passed. |
| **B — Market/source isolation** | **BLOCKED** | Code paths are separated, but live `GC=F`/`spot` contamination and nullable/unenforced database identity prevent production isolation sign-off. Snapshot tables also lack `source`. |
| **C — Migration compatibility and application** | **PASS (schema only for `012`/`013`)** | Reviewed `012`/`013` applied in order as versions `20261220193607` and `20261220193618`; schema and privileges verified, with no data/control changes. Follow-up `014` is locally parsed and behavior-tested but **not applied**; legacy live RPC/source caveats remain documented. |
| **D — Authenticated scan/runtime verification** | **BLOCKED** | Final scope was migrations only; no scan was invoked. Effective Preview service routing and production-linked shared configuration remain unverified. |
| **E — Backtest and paper-journal runtime verification** | **BLOCKED** | No backtest or journal-mutating RPC was invoked. Zero backtests and two pending paper positions remain historical state, not a successful runtime test. |
| **F — Browser and responsive E2E** | **PASS (fixture-backed); LIVE PREVIEW BLOCKED** | Real Chromium fixture run passed at mobile/tablet/desktop and 4H widths. Live Preview could not be reached from the sandbox browser. |
| **G — Recovery and legacy-data governance** | **BLOCKED** | Supabase returned no database branches and no backup/restore tool was available. Historical corrections/deletions require a separate audited approval; none was given or performed. |
| **H — Deployment, PR, and report sign-off** | **OPEN / NOT SIGNED OFF** | This report is updated, but no deployment, promotion, or merge occurred. PR #6 remains open; production runtime and isolation gates must be resolved before promotion. |

**Overall sign-off:** A, C, and the fixture-backed portion of F pass within their stated scope. The PR is **not production-ready and is not signed off for runtime deployment or merge**.

## Remaining blockers and required next actions

1. **Verify Preview routing before any scan:** the Vercel project shares the production-linked Supabase URL across production, preview, and development, and contains branch-scoped Preview service overrides for older source branches. Confirm the effective service URL for the consolidated Preview deployment rather than assuming the ready Python deployment is the one being called.
2. **Review and separately authorize database identity hardening:** migration `014` now enforces non-null/source-valid identities and constrains the legacy futures RPC's fallback in the local draft, with PGlite behavior tests passing. It has not been applied remotely; do not silently alter the already-applied `012`/`013` history or treat the local draft as production remediation.
3. **Establish recovery and a historical-data plan:** provide a verified backup/restore method and a separate audited approval before correcting, relabeling, deleting, or replacing historical rows. The read-only similarity evidence above is not a recovery script.
4. **Runtime verification remains pending:** after explicit scan/backtest scope and side-effect approval, verify the effective Preview service, run the authorized scan/backtest, inspect resulting rows and journal transitions, and perform live browser E2E.
5. **Deployment remains pending:** no production deployment, promotion, or merge has been performed. PR #6 remains open for review; the source PRs were closed only as replacements, not merged.

## Follow-up identity hardening (local, unapplied)

The working tree now contains a separate forward-only migration,
`supabase/migrations/20261220000014_enforce_market_identity.sql`; migrations
`012` and `013` were not edited or resubmitted. The migration adds explicit
symbol/source checks and write guards, source-aware partial unique indexes,
and source-scoped RPC definitions. Existing null, invalid, or ambiguous rows
are preserved and excluded from the new valid-identity indexes; no historical
relabeling, deletion, or correction is performed. The migration also revokes
public write privileges without changing existing read policies or grants.

The Python boundary now requires symbol/source pairs, verifies live provider
identity, labels the verified legacy spot fallback with its actual identity,
and accepts authorized legacy GC=F/futures cache OHLCV only when any supplied
row identity is consistent. Response candles and backtest rows carry the
verified symbol/source/interval/provider identity; explicit null or conflicting
values are rejected rather than treated as omitted legacy fields. TypeScript
scanner, backtest, cache, and dashboard boundaries require exact candle/row
identity and reject provider or market mismatches, including derived snapshot
rows and invalid explicit market selectors. Regression coverage includes
legacy cache input, missing/conflicting identity, provider mismatch, normalized
spot RPC rows, and dashboard scoping.

These are local source and PGlite results only. No new Supabase migration,
RPC, scan, backtest, deployment, promotion, merge, or historical write was
performed. Live contamination and authenticated runtime gates therefore remain
blocked as described above.

## Replacement relationship

PR #6 is the single consolidated replacement for source PRs #3, #4, and #5. Its complete 111-file diff was verified against the local branch, and the static checks described above passed. Replacement comments link each original PR to #6, and #3–#5 were then closed without merging or deleting their source branches. PR #6 remains open and unmerged.
