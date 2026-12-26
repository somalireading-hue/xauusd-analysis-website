-- Tier-1 COMEX GC roll metadata on the comparison-history store.
--
-- Yahoo's GC=F is a continuous front-month series: when volume migrates to
-- the next delivery month (Feb/Apr/Jun/Aug/Oct/Dec cycle), the inter-contract
-- spread appears in the stored series as an artificial jump. These columns
-- track which delivery month each bar belongs to so roll switches are
-- visible instead of masquerading as price moves.
--
-- contract_month is INFERRED from the COMEX first-notice calendar (front
-- month switches on the first business day of a delivery month), not from
-- exchange prints: Yahoo rolls by volume, which can precede first notice by
-- a few days. roll_source records the method so inferred values are never
-- mistaken for exchange truth. Only source='comex' rows carry these values;
-- ctrader/gld rows keep NULL.

alter table public.xauusd_analysis_candles
  add column if not exists contract_month text,
  add column if not exists is_roll boolean not null default false,
  add column if not exists roll_source text;

comment on column public.xauusd_analysis_candles.contract_month is
  'COMEX GC front delivery month (YYYY-MM) inferred from the first-notice calendar; comex rows only, NULL otherwise.';
comment on column public.xauusd_analysis_candles.is_roll is
  'True on the first bar of each inferred contract month within a series (the roll switch bar).';
comment on column public.xauusd_analysis_candles.roll_source is
  'How contract_month was derived: inferred_calendar (CME first-notice rule) until an exact per-contract source is wired.';
