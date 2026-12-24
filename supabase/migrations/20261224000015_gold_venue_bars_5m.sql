-- 4-Venue Gold Volume & Trading Intensity Engine (5-minute bars).
-- Additive migration — does not touch or alter any existing tables or RPCs.
-- Storage budget: ~35 days * <= 288 bars/day <= ~10,080 rows (~2-3 MB max),
-- well inside the Supabase 500 MB free-tier quota.

create table if not exists public.gold_venue_bars_5m (
  bucket_ts timestamptz primary key,
  check (extract(epoch from bucket_ts) = floor(extract(epoch from bucket_ts) / 300) * 300),

  -- Price & basis columns
  spot_open double precision,
  spot_high double precision,
  spot_low double precision,
  spot_close double precision,
  futures_open double precision,
  futures_high double precision,
  futures_low double precision,
  futures_close double precision,
  gld_close double precision,
  basis_usd double precision,
  basis_delta double precision,

  -- Raw venue inputs & flags
  futures_contracts double precision,
  futures_trade_count integer,
  spot_tick_count integer,
  gld_shares double precision,
  gld_trade_count integer,
  size_mode text check (size_mode is null or size_mode in ('EXACT_PRINT', 'BAR_PROXY')),
  gld_active boolean not null default false,
  lbma_window text check (lbma_window is null or lbma_window in ('AM', 'PM')),

  -- Computed normalized metrics & AMD regime
  futures_vol_oz double precision,
  futures_intensity double precision,
  futures_rel_intensity double precision,
  spot_tick_intensity double precision,
  spot_rel_intensity double precision,
  gld_vol_oz double precision,
  gld_intensity double precision,
  gld_rel_intensity double precision,
  avg_size_oz double precision,
  regime text not null default 'NEUTRAL'
    check (regime in ('ACCUMULATION', 'MANIPULATION', 'DISTRIBUTION', 'NEUTRAL')),

  ingested_at timestamptz not null default now()
);

-- Fast 20-day same UTC 5-minute clock-slot baseline lookups.
create index if not exists idx_gold_venue_bars_5m_utc_slot
  on public.gold_venue_bars_5m (
    (extract(hour from bucket_ts at time zone 'UTC')),
    (extract(minute from bucket_ts at time zone 'UTC')),
    bucket_ts desc
  );

-- Row Level Security: public read-only, writes strictly restricted to service_role.
alter table public.gold_venue_bars_5m enable row level security;

revoke all on table public.gold_venue_bars_5m from public, anon, authenticated;
grant select on table public.gold_venue_bars_5m to anon, authenticated;
grant select, insert, update, delete on table public.gold_venue_bars_5m to service_role;

drop policy if exists gold_venue_bars_5m_select_public on public.gold_venue_bars_5m;
create policy gold_venue_bars_5m_select_public
  on public.gold_venue_bars_5m
  for select
  to anon, authenticated
  using (true);

drop policy if exists gold_venue_bars_5m_service_role_all on public.gold_venue_bars_5m;
create policy gold_venue_bars_5m_service_role_all
  on public.gold_venue_bars_5m
  for all
  to service_role
  using (true)
  with check (true);

-- Retention guardrail: deletes rows older than 35 days so table stays tiny on free tier.
create or replace function public.prune_gold_venue_bars_5m()
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_deleted integer := 0;
begin
  delete from public.gold_venue_bars_5m
  where bucket_ts < now() - interval '35 days';
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

revoke all on function public.prune_gold_venue_bars_5m() from public, anon, authenticated;
grant execute on function public.prune_gold_venue_bars_5m() to service_role;
