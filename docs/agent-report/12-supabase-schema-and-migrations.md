# 12 — Supabase schema & migrations report

19 migration files in `supabase/migrations/`, apply in filename order.
`20261218000001_init.sql` is never rewritten (applied history). Remote state
notes come from `PR_REPORT.md` (2026-12-20) + `INTELLIGENCE_HISTORY_AUDIT.md`
(2026-12-25) — **verify remotely before assuming**; flagged where ambiguous.

## Tables (26)

**Core scan cache (01+02):** `candles` (PK incl. symbol+interval+time; source
identity hardened by 014) · `smc_swings` · `bos_choch_events` · `order_blocks`
· `fvgs` · `liquidity_zones` · `previous_high_low` · `wave_swings` ·
`signals` · `scan_runs` (+02 cols: `momentum`, `wave_direction`, `exhaustion`,
`latest_close`) · `cache_meta`. ⚠️ Snapshot tables have **no `source` column**
— ownership of pre-014 rows cannot be proven by symbol alone.

**Strategy Lab (03–05):** `strategy_backtests` · `paper_positions` ·
`paper_position_events` (append-only via `reject_append_only_mutation`) ·
`paper_accounts` · `strategy_operation_control` (claims/leases).

**Identity (014):** `analysis_results` + `assert_market_identity` /
`assert_candle_rows_identity` / `assert_snapshot_rows_identity` /
`guard_market_identity_row` triggers enforcing `(GC=F,futures)|(XAU/USD,spot)`.

**Feeds (15/16):** `gold_venue_bars_5m` (+ `prune_gold_venue_bars_5m()`) ·
`xauusd_candles` (cTrader M1) · `ctrader_meta` (symbol id/digits/last_sync).

**Intelligence (20261225012215 + …041634):** `xauusd_analysis_candles`
(PK source+env+symbol+period+ts; 041634 allows H4; 20261225044949 adds
`duration_minutes`, `partial`) · `intelligence_signals` ·
`intelligence_signal_events` · `intelligence_alerts`.

**Benchmarks (20261225044949):** `lbma_gold_benchmarks` (PK date+auction+
currency+source; source=`ice_iba_licensed` only; **RLS on, no public select**
— service-role only until licence reviewed) · `comparison_history_sync`
(public-read freshness metadata for comex/gld/lbma).

## RPCs (service-role only unless noted)

`claim_strategy_scan` (004→008 cadence→011 phase/lease→014 identity) ·
`save_strategy_scan` (007 atomic snapshot →010 reconciliation →011 →014) ·
`save_spot_scan` (013: requires active XAU/USD claim + `source=spot`, closed
unique candles, **no** paper sync, no setups) · `claim_strategy_backtest` /
`save_strategy_backtest` / `finish_strategy_operation` (004/014) ·
`sync_paper_positions` (006→009 correctness) · `strategy_candles_json` /
`strategy_setups_json` (005) · `prune_gold_venue_bars_5m` (015).

## Migration-by-migration

| File | Lines | What |
|---|---:|---|
| `20261218000001_init` | 217 | Core cache tables |
| `20261218000002_scan_runs_indicator_columns` | 5 | momentum/wave/exhaustion/latest_close |
| `20261218000003_strategy_lab` | 127 | backtests, paper positions/events, append-only guard |
| `20261218000004_strategy_operations_atomic` | 315 | operation control + claim/finish/save RPCs |
| `20261218000005_paper_journal_schema` | 120 | paper_accounts, candles/setups JSON helpers |
| `20261218000006_paper_journal_sync` | 401 | `sync_paper_positions` v1 |
| `20261218000007_scan_snapshot_atomic` | 200 | `save_strategy_scan` v1 |
| `20261218000008_strategy_cadence_and_reads` | 122 | claim cadence/reads |
| `20261218000009_paper_journal_correctness` | 505 | paper sync v2 |
| `20261218000010_scan_run_reconciliation` | 201 | save_strategy_scan v2 |
| `20261218000011_scan_phase_and_cache_cleanup` | 348 | claim/save v3 (phase + cleanup) |
| `20261218000012_explicit_source_identity` | 14 | **Applied remotely** (`20261220193607`): removes source defaults (replaces unsafe spot-default draft); no row rewrites |
| `20261218000013_spot_scan_atomic` | 195 | **Applied remotely** (`20261220193618`): `save_spot_scan(…)` security-definer, ACL postgres+service_role |
| `20261220000014_enforce_market_identity` | 1692 | Identity guards + redefined claim/save RPCs. PR_REPORT says *unapplied remotely* at its writing — **verify live** before relying on either state |
| `20261224000015_gold_venue_bars_5m` | 97 | Venue bars + prune fn |
| `20261224000016_ctrader_xauusd_feed` | 72 | M1 feed tables/RLS/Realtime |
| `20261225012215_intelligence_history_source_separated` | 49 | **Applied** (verified): 4 intelligence tables |
| `20261225041634_allow_h4_in_analysis_candles` | 8 | **Applied**: H4 period allowed |
| `20261225044949_comparison_history_…` | 35 | duration/partial cols, LBMA licensed table, sync metadata |

Also: `docs/sql/intelligence_history_proposal.sql` — the reviewed proposal
record for `…12215` (historical artifact; the migration file is canonical now).

## RLS / Realtime / access notes

Anon: select-only on public market data (`candles`+snapshots, `xauusd_candles`,
`gold_venue_bars_5m`, `comparison_history_sync`, intelligence tables per
proposal). Service-role: all writers/RPCs. `supabase_realtime` publication
includes `xauusd_candles`. LBMA licensed table deliberately has **no** anon
policy. `source` remains nullable on legacy tables (014 guards new writes) —
schema caveats from PR_REPORT still apply to historical rows.

**Clients:** `lib/supabase.ts:getAnonClient` (browser-safe) /
`getServiceClient` (server-only; `SUPABASE_URL || NEXT_PUBLIC_SUPABASE_URL`).
