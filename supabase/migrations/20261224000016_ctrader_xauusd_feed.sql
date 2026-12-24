-- ============================================================
-- cTrader XAUUSD minute feed (2026-12-24)
--
-- Data-only cTrader Open API integration: a Supabase Edge Function
-- (supabase/functions/xauusd-sync) is triggered every minute by
-- cron-job.org via POST /api/cron/ctrader-sync, pulls
-- ProtoOAGetTrendbarsReq and upserts M1 candles here. The table is
-- intentionally separate from public.candles: that table's market-identity
-- checks (20261220000014) only admit GC=F/futures or XAU/USD/spot rows, and
-- a third-party broker feed is a distinct source, not a relabelled one.
--
-- Secrets (clientId/clientSecret/access token) live only in Edge Function
-- secrets — never in these tables. ctrader_meta holds non-sensitive broker
-- metadata (symbol id, digits) plus sync run status.
-- ============================================================

-- 1. cTrader M1 candles for XAUUSD (fixed 1/100000 protocol prices decoded
--    to display precision before write).
create table if not exists public.xauusd_candles (
    ts          timestamptz primary key,
    o           double precision not null,
    h           double precision not null,
    l           double precision not null,
    c           double precision not null,
    volume      bigint,
    fetched_at  timestamptz not null default now(),
    constraint xauusd_candles_ohlc_check check (
        h >= l and h >= o and h >= c and l <= o and l <= c
    )
);

-- 2. Non-sensitive cTrader metadata + sync run status.
--    keys: "symbol" {symbolId, symbolName, digits, pipPosition, ...}
--          "last_sync" / "last_backfill" {at, rows, written, ...}
create table if not exists public.ctrader_meta (
    key         text primary key,
    value       jsonb not null,
    updated_at  timestamptz not null default now()
);

-- ============================================================
-- Row-level security: public read-only (cached market data — not PII).
-- Writes come from the Edge Function service-role client.
-- ============================================================
alter table public.xauusd_candles enable row level security;
alter table public.ctrader_meta enable row level security;

drop policy if exists "anon read xauusd_candles" on public.xauusd_candles;
create policy "anon read xauusd_candles" on public.xauusd_candles
    for select using (true);

drop policy if exists "anon read ctrader_meta" on public.ctrader_meta;
create policy "anon read ctrader_meta" on public.ctrader_meta
    for select using (true);

-- ============================================================
-- Realtime: broadcast every INSERT/UPDATE so the Vercel chart page can
-- subscribe with supabase.channel(...).on('postgres_changes', ...).
-- Idempotent: only adds the table when it is not already published.
-- ============================================================
do $$
begin
    if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'xauusd_candles'
    ) then
        alter publication supabase_realtime add table public.xauusd_candles;
    end if;
end $$;
