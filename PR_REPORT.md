# Futures-only fail-closed hardening — quick report

**Branch:** `arena/84174a0a-xauusd-analysis-website`  
**Date:** 2026-12-18

## What changed

- Hardened scanner recovery so an otherwise authorized run treats missing or non-futures `cache_meta` as unverified and uses the existing forced **GC=F futures** claim, cooldown, service validation, and atomic save path. It does not relabel spot data or authorize a new run by itself.
- Added backtest snapshot preflight before the claim RPC, a second check after claiming, and a final same-window check before saving. Mixed sources, duplicates, stale/non-current candles, inconsistent scan/cache metadata, and incomplete or mismatched nine-account snapshots fail closed.
- Added feed-phase-aware latest-closed-candle checks, including off-grid 4H bars, and required every strategy setup to reference the same latest candle before a plan can be authorized.
- Required explicit futures labels at the paper-journal RPC boundary and exactly nine setup rows during lost-save confirmation. Unknown dashboard feed sources now show **Feed unverified** rather than being presented as futures.
- Updated `README.md` with the current behavior, audit context, and limitations.

## Verification

- `npm test` — **32/32 passed**
- `npm run typecheck` — passed
- `npm run build` — passed
- `.venv/bin/python -m pytest service/tests -q` — **26/26 passed**
- `git diff --check` — passed

The regression tests use mocked I/O and explicit fixture timestamps. They cover mixed sources, duplicate timestamps, missing default setups, incomplete/mismatched accounts, stale snapshots, spot metadata, lost saves, and snapshot replacement before or during backtest service calls.

## Scope and remaining limitations

No live scan, backtest, cache cleanup, migration, Schedule change, deployment promotion, or production action was performed for this report. Existing legacy spot scan rows 64–69 were left untouched. Automatic recovery applies only to scanner runs that are already authorized; no recovery run was executed here.

Authenticated Preview/browser behavior remains unverified because anonymous requests reach Vercel SSO. SQL audits and mocked tests are not live-market or authenticated-runtime proof. The branch-scoped service URL was not retargeted, and production was not promoted.
