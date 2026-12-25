-- Additive, source-safe comparison history metadata.
-- Existing rows remain untouched; NULL means duration/partial unknown.
alter table public.xauusd_analysis_candles
  add column if not exists duration_minutes smallint,
  add column if not exists partial boolean;

-- Licensed benchmark observations ONLY; no synthetic OHLC or volume columns.
create table if not exists public.lbma_gold_benchmarks (
  auction_date date not null,
  auction text not null check (auction in ('AM','PM')),
  currency text not null default 'USD' check (currency='USD'),
  price_usd_per_oz numeric(14,4) not null check (price_usd_per_oz>0),
  published_at timestamptz,
  source text not null check (source in ('ice_iba_licensed')),
  source_reference text,
  fetched_at timestamptz not null default now(),
  primary key (auction_date,auction,currency,source)
);
alter table public.lbma_gold_benchmarks enable row level security;
-- Do not grant anonymous read/redistribution of ICE/IBA-licensed benchmarks.
-- Service role alone can ingest/read until licence terms and RLS are reviewed.
create table if not exists public.comparison_history_sync (
  source text not null check (source in ('comex','gld','lbma')),
  period text not null check (period in ('M5','M15','H1','H4','AM','PM')),
  last_attempt_at timestamptz not null,
  last_market_ts timestamptz,
  rows_returned integer not null default 0,
  rows_inserted integer not null default 0,
  status text not null,
  error_category text,
  primary key (source,period)
);
alter table public.comparison_history_sync enable row level security;
-- Public read of non-sensitive freshness metadata only.
create policy "public read comparison history sync" on public.comparison_history_sync for select using (true);
