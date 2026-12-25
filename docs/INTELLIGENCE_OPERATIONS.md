# Intelligence operations — status and phone setup

## Production status (do not mistake readiness for completion)

Approved additive migration `intelligence_history_source_separated` was submitted through Supabase and verified: four new tables exist. It adds only new tables/index/policies; existing data and tables are untouched. No backfill was run. The Edge Function has **not** been deployed with the period-keyed writer: the available Supabase connector accepts a single function body, while the existing deployment bundles a separate transport module. No supported deployment mechanism with authenticated multi-file upload was available in this session. Never call the old deployed backfill with H1/M15/M5: it would write into the M1 table. Do not merge PR #15 to deploy without user approval.

To deploy safely later, use an authenticated Supabase multi-file function deployment for `supabase/functions/xauusd-sync/`, preserving `verify_jwt=true`. Verify function version increments and that H1/M15/M5 write exclusively to `public.xauusd_analysis_candles`. Only then run bounded sequential backfills with `source+environment+symbol+period+ts` uniqueness; compare row counts/first+last timestamps and per-session expected gaps. The market is closed for Christmas; missing new candles are expected. Backfilled rows are history, **not** live verification.

GC=F and GLD provider adapters currently return limited intraday history; six months of five-minute Yahoo history is not generally available. Report actual availability rather than inventing a 20-day baseline. Keep broker tick activity, COMEX futures contracts, GLD ETF shares/estimated ounces and LBMA benchmark events source-separated. LBMA has no volume without a real feed. Signal and alert processing must run server-side per open market, not on page view; currently **not scheduled**.

## Telegram setup from a phone (no secrets in chat)

1. In the official Telegram app, open the verified **@BotFather** chat and send `/newbot`. Give the bot a name and a unique username ending in `bot`.
2. BotFather gives a token. Keep it private; do not paste it into this conversation, a PR, a browser URL, or the site's client configuration.
3. Open your new bot's chat and send `/start`. If notifying a private group, add the bot to the group and allow it to post.
4. Obtain the numeric chat ID using a trusted, authenticated server-side setup procedure after a message to the bot. Do not expose the bot token in a URL or screenshot. Restrict accepted chat IDs to the intended destination.
5. In the Supabase project dashboard on your phone, add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID` as **Edge Function secrets** (or use Vercel server-side environment settings if delivery runs there). Do not prefix them with `NEXT_PUBLIC_`. Never put their values in chat or Git.
6. Only after the scheduled server-side sender and persistent de-duplication are implemented, send a dry-run test to your own chat and verify delivery, errors and cooldown; disable or rotate the bot token if it leaks. No Telegram sender is live yet.

## Scheduling from a phone

1. Sign into cron-job.org in your mobile browser. Create a **recurring** POST job (not just Test Run) targeting the protected site route after the deployment is verified.
2. For the existing M1 feed, set a 1-minute interval and `Authorization: Bearer <CRON_SECRET>` using the job's secure header setting. Obtain the existing secret from its secure environment configuration, not this chat. Do not paste it in a URL. Verify the actual job is enabled and its run history; a successful HTTP response alone is not fresh data.
3. For H1/M15/M5 history updates and alerts, do not schedule until protected routes, quote freshness, service-role writes, rate limits, idempotency and market calendars have been implemented and tested. Different provider schedules are independent: GLD regular NY hours only; LBMA AM/PM auctions only; cTrader/COMEX across their open Asia/London/NY sessions. Confirm holiday and daylight-saving behavior after markets reopen.
4. On the phone dashboard, check last *market-data* timestamp separately from last sync. Verify UTC and EAT time labels, source delays, and no duplicates or alerts while closed. Review sessions and backtest results separately from live observations.

Migration version in Supabase: `20261225012215` (`intelligence_history_source_separated`).
