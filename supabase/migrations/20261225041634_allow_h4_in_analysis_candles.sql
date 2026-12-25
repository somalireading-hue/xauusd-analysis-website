-- Applied out-of-band as Supabase migration 20261225041634 (PR #21).
-- The initial period check permitted M5/M15/H1; the later migration added H4.
-- Reconstituted from the verified live constraint definition; no data changes.
alter table public.xauusd_analysis_candles
  drop constraint if exists xauusd_analysis_candles_period_check;
alter table public.xauusd_analysis_candles
  add constraint xauusd_analysis_candles_period_check
  check (period in ('M5', 'M15', 'H1', 'H4'));
