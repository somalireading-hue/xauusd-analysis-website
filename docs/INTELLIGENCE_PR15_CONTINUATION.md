# PR #15 continuation — review before any production action

## Conflicts found in the preceding implementation

The original PR #15 page used M15 for direction, M5 for entry and PO3 as the gate. This is superseded on `/intelligence`: main signals now use NY-17:00-aligned H4, H1 and M15; PO3 is a separate optional card. The old exported M15/M5 code remains for compatibility/tests but is not a main signal. **The old `walkForward` module still measures the superseded model and must not be represented as the new model's performance.** No new-model backtest result exists.

Existing cTrader backfill accepted H1/M15/M5 parameters but upserted ALL periods into the *M1-only* `xauusd_candles` table keyed solely by timestamp. That would overwrite M1 bars. This PR blocks non-M1 periods until the additive period-keyed storage proposal is approved and the Edge Function is adapted, tested and deployed. **Do not invoke higher-period backfill on the existing deployed function.** The current M1 chart remains unchanged. No production backfill was run.

## Current implementation

- `/intelligence` reads public cTrader connection metadata for the environment label; an authenticated recorded demo host displays DEMO even without a Vercel `CTRADER_ENV` value. Unknown remains honest if metadata is unavailable. UI separates last actual candle timestamp from last fetched timestamp, labels UTC and displays conservative Christmas/weekend market-closed status.
- Pure `hierarchy.ts`: completed H1 → H4 at NY 17:00 (DST-safe), closed H4/H1 swing structure, completed M15 sweep/reclaim or break/retest with displacement, quote/spread gate, structure stop and only supported 1H/4H liquidity targets. No quote means NO VALID SETUP. M1 is only shown for monitoring; no M1 entry logic.
- Pure `alerts.ts`: per-source same-slot median trigger (20 observations max, minimum 5) or >=2×ATR14 range; source and unit included; two-source simultaneous flag; suppress stale/closed data; deterministic window IDs. LBMA benchmark change is NOT volume.
- Proposed additive migration `docs/sql/intelligence_history_proposal.sql` provides period/source-separated history, immutable original signal records, append-only events and alerts with public read/service-role write. **Not applied.** It is intentionally a proposal: review RLS/data retention and service authentication before using it.

## Work NOT done (do not claim success)

1. No approved migration, H1/M15/M5 cTrader backfill, COMEX/GLD baseline backfill, date-range/gap report or deployed revised Edge Function. Existing hosted Edge Function still needs revision and deployment **after approval**; this branch's safety guard is not deployed.
2. No short-lived bid/ask fetch or quote timestamp persistence. The quote gate prevents a live entry. No durable signal lifecycle, scheduled server-side alerts, Telegram notifications, scheduler verification, or alert delivery. Existing cron-job.org job status has not been independently confirmed; do not infer it from a Test Run.
3. No new-model untouched test-period backtest or spread-sensitivity, TP/stop/R/MFE/MAE/drawdown figures. Zero performance evidence; no live validation during Christmas closure.
4. Market-closed detection is approximate (Christmas/weekends and general UTC close windows), not broker holiday authority. Displayed environment metadata may be stale; verify on reconnect. The new H1/M15 history table is absent until approved; the page will correctly report NO VALID SETUP.

## Actions requiring user authorization/setup

- Approve the SQL migration and production historical backfills explicitly before execution. After approval, implement and test the period-specific writer and rate-limited authenticated backfill orchestration; report actual UTC ranges, bar counts and gaps before using it for decisions.
- Supply Telegram bot token and chat ID through server-side environment settings (never chat or client bundle), approve its delivery channel, then configure server-side schedule and cooldown persistence. Confirm COMEX/GLD schedules and provider freshness separately.
- After market reopens: verify cTrader DEMO/LIVE account identity, actual market bar and sync timestamps, quote age/spread, historical gap report, per-provider delay, alert de-duplication and delivery, and an untouched out-of-sample evaluation. Never claim a new candle on Christmas.

No existing `/`, `/ctrader`, or `/gold-intensity` frontend behavior was intentionally changed. The Edge Function safety guard is a backend correction and must be deployed only as part of the approved period-storage work.

## Approval update (2026-12-25)

The user approved an additive migration after a plain-language review. Supabase
migration `20261225012215_intelligence_history_source_separated` was applied and
all four new tables were verified by query. The SQL is recorded at
`docs/sql/intelligence_history_proposal.sql`. This supersedes the earlier
"not applied" statement above. **No cTrader/COMEX/GLD production backfill was
run**, because the corrected Edge Function cannot be safely deployed using
only a single-body connector for its existing multi-module bundle and no
Supabase CLI authentication is available. Do not merge PR #15 as a workaround.
See `INTELLIGENCE_OPERATIONS.md` for remaining work and phone setup.
