# 13 — Crons, workflows & scripts report

## Schedules (who fires what)

| Trigger | Target | Cadence | Auth | Notes |
|---|---|---|---|---|
| Vercel schedule (`vercel.json`) | `GET /api/cron/scan-xauusd` | `*/15 * * * *` | `Bearer CRON_SECRET` | `runAllScans`: futures+spot × 1H+4H; DB claims dedupe. `maxDuration 60` |
| cron-job.org (external, manual setup) | `POST /api/cron/ctrader-sync` | every minute | `Bearer CRON_SECRET` header | Vercel can't do sub-minute; route aborts at 25s (cron-job.org 30s cutoff). **Create the recurring job, not just a Test Run** — unverified in-repo (`INTELLIGENCE_OPERATIONS.md`) |
| cron-job.org (external, manual) | `POST /api/gold-intensity/ingest` | q5min | `Bearer CRON_SECRET` | Same pattern; alternative: Supabase pg_cron+pg_net (SQL in `docs/CTRADER_SETUP.md` §7 — pick **one**, never both for cTrader) |
| Manual only | `POST /api/cron/venue-history` | bounded page/call | `CRON_SECRET` **or** service-role key accepted | One page per invocation; caller records cursor. No schedule configured — do not assume it runs |

## Next.js cron/admin routes at a glance

`app/api/scan/route.ts` POST (admin) · `app/api/backtest/route.ts` POST
(admin, 300s) · `app/api/cron/scan-xauusd/route.ts` GET (cron) ·
`app/api/cron/ctrader-sync/route.ts` POST+GET (cron) ·
`app/api/cron/venue-history/route.ts` POST (cron/service) ·
`app/api/gold-intensity/sync/route.ts` POST (admin) ·
`app/api/gold-intensity/ingest/route.ts` POST (cron).
All fail closed: missing `CRON_SECRET` ⇒ 500; mismatch ⇒ 401; admin
cross-origin ⇒ 403 (`lib/admin-auth.ts`, timing-safe compares).

## GitHub workflows (`.github/workflows/`, both manual-only)

1. **`deploy-xauusd-sync.yml`** — `workflow_dispatch` deploy/rollback of the
   Edge Function only. *Deploy*: checks out PR #15 commit
   (`bdb02b7d…` default input) read-only, deploys `xauusd-sync`, asserts
   `verify_jwt=true` post-deploy. *Rollback*: redeploys `main`'s version
   (== currently deployed v1). No migrations/secrets/invocations. Secrets from
   GitHub Actions store, never echoed.
2. **`xauusd-sync-backfill.yml`** — `workflow_dispatch` invoker (deploys
   nothing): modes `h1_test` (22–23 Dec 2026, phone-safe default) ·
   `h4_only` (~6mo) · `full_backfill` (H1+M15+H4 ~6mo + M5 ~30d). Concurrency
   group = one at a time; pauses between windows; stop-on-first-failure;
   idempotent upserts make re-runs safe. Requires repo secrets
   `SUPABASE_PROJECT_REF` + `SUPABASE_SERVICE_ROLE_KEY` and the
   `xauusd_analysis_candles` table to pre-exist. Prints only safe fields.

⚠️ Both assume the **corrected** function (period-separated writer). Deploying
v1 then running higher-period backfill corrupts M1 (report 08 gotcha #1).

## Scripts

| Script | Purpose | Writes? |
|---|---|---|
| `scripts/intelligence-backtest.ts` | Offline hierarchy replay from local `{h4,h1,m15}` JSON export | No |
| `scripts/venue_backfill.py` | Yahoo GC=F/GLD bounded history → Supabase (env: project ref + service key) | DB (non-LBMA) |
| `scripts/check_api_ninjas_history.py` | One bounded API Ninjas probe; `API_NINJAS_KEY` env-only | No |
| `service/scripts/run_walk_forward.py` | Nested WF develop + frozen external eval (report 11) | `.cache/` only |
| `service/scripts/run_factor_audit.py` / `run_causality_audit.py` | Factor sensitivity / prefix-invariance audits | `.cache/` only |
| `service/scripts/run_quant_audit.py` | ⚠️ Exploratory legacy driver — not promotion evidence | `.cache/` only |
| `service/scripts/reconcile_trades.py` / `review_artifacts.py` / `build_audit_report.py` | Artifact reconciliation, null review, report builder | `.cache/` + `docs/audit/` |

Raw market CSVs and trade artifacts live in ignored `.cache/` — never commit
market history, exports, or credentials (`.gitignore` + `service/.gitignore`).
