-- Applied through Supabase connector as migration 20261225012215.
-- Historical record of the SQL already applied; do not re-run manually.
-- Existing M1 xauusd_candles stays untouched. Higher TF source identity is explicit.
create table if not exists public.xauusd_analysis_candles (
  source text not null check (source in ('ctrader','comex','gld')),
  environment text not null check (environment in ('demo','live','independent')),
  symbol text not null,
  period text not null check (period in ('M5','M15','H1')),
  ts timestamptz not null,
  o double precision not null, h double precision not null,
  l double precision not null, c double precision not null,
  activity bigint,
  activity_unit text check (activity_unit in ('broker_ticks','futures_contracts','etf_shares')),
  fetched_at timestamptz not null default now(),
  primary key (source,environment,symbol,period,ts),
  constraint intelligence_ohlc check (h>=greatest(o,c,l) and l<=least(o,c,h))
);
create index if not exists intelligence_history_time on public.xauusd_analysis_candles (source,period,ts desc);
alter table public.xauusd_analysis_candles enable row level security;
create policy "public read intelligence candles" on public.xauusd_analysis_candles for select using (true);

create table if not exists public.intelligence_signals (
  id text primary key, kind text not null check (kind in ('main','po3')),
  source text not null, environment text not null,
  confirmed_at timestamptz not null, calculation_version text not null,
  original_decision jsonb not null, created_at timestamptz not null default now()
);
alter table public.intelligence_signals enable row level security;
create policy "public read intelligence signals" on public.intelligence_signals for select using (true);
create table if not exists public.intelligence_signal_events (
  id bigint generated always as identity primary key,
  signal_id text not null references public.intelligence_signals(id),
  state text not null, occurred_at timestamptz not null,
  evidence jsonb not null, recorded_at timestamptz not null default now(),
  unique(signal_id,state,occurred_at)
);
alter table public.intelligence_signal_events enable row level security;
create policy "public read intelligence events" on public.intelligence_signal_events for select using (true);
create table if not exists public.intelligence_alerts (
  id text primary key, source text not null, kind text not null,
  data_at timestamptz not null, delay_seconds integer not null,
  value double precision not null, baseline double precision not null,
  multiple double precision not null, unit text not null,
  created_at timestamptz not null default now()
);
alter table public.intelligence_alerts enable row level security;
create policy "public read intelligence alerts" on public.intelligence_alerts for select using (true);
-- No client write policies. Only service role may write. Rollback: remove new
-- tables after exporting them, in reverse FK order; never alter old candles.
