-- Persist XAU/USD spot backtest runs immutably with idempotent re-runs.
--
-- Owner decision (2026-12-30): the Strategy Lab is spot-only. Every spot
-- backtest run is saved to strategy_backtests (one row per strategy account,
-- sharing a run_id) with its trades, rules, assumptions, and the exact candle
-- window used. Runs are INSERT-only — the application never updates or
-- deletes a saved run.
--
-- Idempotency: `content_hash` is a SHA-256 over the interval, requested
-- range, every candle (time, OHLC) and the rule set. Re-running the same
-- data produces the same hash; the unique partial index below makes the
-- second insert a no-op conflict instead of a duplicate. The application
-- also pre-checks by hash (and, before this migration, by the candle-window
-- identity first_candle/last_candle/candle_count) so behaviour is correct
-- with or without these columns.
--
-- `range_start` / `range_end` record the user-requested window (null when
-- the run used the default latest-history window); first_candle/last_candle
-- already record the candles actually consumed.
--
-- Existing GC=F rows are untouched. Anon read access already exists
-- ("anon read strategy_backtests"), so saved runs show on any device;
-- writes happen only server-side with the service-role key.

alter table public.strategy_backtests
  add column if not exists content_hash text,
  add column if not exists range_start timestamptz,
  add column if not exists range_end timestamptz;

create unique index if not exists strategy_backtests_content_hash_unique
  on public.strategy_backtests (content_hash)
  where content_hash is not null;

create index if not exists strategy_backtests_market_run_lookup
  on public.strategy_backtests (source, symbol, interval, run_at desc);

comment on column public.strategy_backtests.content_hash is
  'SHA-256 of interval + requested range + all candles + rules; identical re-runs collide here and never duplicate or overwrite.';
comment on column public.strategy_backtests.range_start is
  'User-requested backtest window start (null = default latest history).';
comment on column public.strategy_backtests.range_end is
  'User-requested backtest window end (null = default latest history).';
