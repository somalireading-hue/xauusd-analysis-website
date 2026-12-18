-- ============================================================
-- xauusd-analysis-website — Cloud-native XAU/USD SMC scanner
-- Schema: candles, SMC zones, signals, scan runs, cache metadata.
-- Idempotent: uses IF NOT EXISTS / DROP POLICY IF EXISTS.
-- ============================================================

-- 1. Candles (cached OHLCV per symbol/interval)
create table if not exists public.candles (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    open        double precision not null,
    high        double precision not null,
    low         double precision not null,
    close       double precision not null,
    volume      double precision default 0,
    source      text default 'spot',
    fetched_at  timestamptz default now(),
    unique (symbol, interval, time)
);

-- 2. Swing highs/lows
create table if not exists public.smc_swings (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    direction   text not null check (direction in ('high','low')),
    level       double precision not null,
    fetched_at  timestamptz default now()
);

-- 3. BOS/CHOCH events
create table if not exists public.bos_choch_events (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    event       text not null check (event in ('BOS','CHOCH')),
    direction   text not null check (direction in ('bullish','bearish')),
    level       double precision,
    fetched_at  timestamptz default now()
);

-- 4. Order blocks
create table if not exists public.order_blocks (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    type        text not null check (type in ('bullish','bearish')),
    top         double precision,
    bottom      double precision,
    ob_volume   double precision,
    percentage  double precision,
    active      boolean default true,
    fetched_at  timestamptz default now()
);

-- 5. Fair value gaps
create table if not exists public.fvgs (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    direction   text not null check (direction in ('bullish','bearish')),
    top         double precision,
    bottom      double precision,
    mitigated   boolean default false,
    fetched_at  timestamptz default now()
);

-- 6. Liquidity zones
create table if not exists public.liquidity_zones (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    direction   text not null check (direction in ('high','low')),
    level       double precision not null,
    end_time    timestamptz,
    swept       boolean default false,
    fetched_at  timestamptz default now()
);

-- 7. Previous high/low (PDH/PDL)
create table if not exists public.previous_high_low (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    previous_high double precision,
    previous_low  double precision,
    broken_high boolean default false,
    broken_low  boolean default false,
    fetched_at  timestamptz default now(),
    unique (symbol, interval, time)
);

-- 8. Wave swings (momentum wave records)
create table if not exists public.wave_swings (
    id          bigint generated always as identity primary key,
    symbol      text not null,
    interval    text not null,
    time        timestamptz not null,
    direction   text not null check (direction in ('up','down')),
    price       double precision,
    rsi         double precision,
    exhaustion  boolean default false,
    fetched_at  timestamptz default now()
);

-- 9. Signals — SCAN/SWEEP/SIGNAL + the 3-way confluence log
create table if not exists public.signals (
    id            bigint generated always as identity primary key,
    symbol        text not null,
    interval      text not null,
    time          timestamptz not null,
    type          text not null check (type in ('SCAN','SWEEP','SIGNAL')),
    direction     text check (direction in ('bullish','bearish')),
    message       text,
    confluence    jsonb,
    fetched_at    timestamptz default now()
);

-- 10. Scan runs (cron metadata + rate-limit timestamps)
create table if not exists public.scan_runs (
    id            bigint generated always as identity primary key,
    symbol        text not null,
    interval      text not null,
    status        text not null check (status in ('ok','error','skipped')),
    data_rows     integer default 0,
    source        text default 'spot',
    error         text,
    started_at    timestamptz,
    finished_at   timestamptz,
    created_at    timestamptz default now()
);

-- 11. Cache metadata (last-successful fetch per symbol/interval)
create table if not exists public.cache_meta (
    symbol      text not null,
    interval    text not null,
    last_fetched_at timestamptz,
    rows        integer default 0,
    source      text default 'spot',
    primary key (symbol, interval)
);

-- ============================================================
-- Indexes
-- ============================================================
create index if not exists candles_symbol_interval_time_idx
    on public.candles (symbol, interval, time desc);
create index if not exists signals_symbol_interval_time_idx
    on public.signals (symbol, interval, time desc);
create index if not exists bos_choch_symbol_interval_time_idx
    on public.bos_choch_events (symbol, interval, time desc);
create index if not exists order_blocks_symbol_interval_time_idx
    on public.order_blocks (symbol, interval, time desc);
create index if not exists liquidity_zones_symbol_interval_time_idx
    on public.liquidity_zones (symbol, interval, time desc);
create index if not exists wave_swings_symbol_interval_time_idx
    on public.wave_swings (symbol, interval, time desc);
create index if not exists scan_runs_symbol_interval_idx
    on public.scan_runs (symbol, interval, created_at desc);

-- ============================================================
-- Row-level security: public read-only cache, no public writes.
-- Writes come from the service_role key (bypasses RLS).
-- ============================================================
alter table public.candles enable row level security;
alter table public.smc_swings enable row level security;
alter table public.bos_choch_events enable row level security;
alter table public.order_blocks enable row level security;
alter table public.fvgs enable row level security;
alter table public.liquidity_zones enable row level security;
alter table public.previous_high_low enable row level security;
alter table public.wave_swings enable row level security;
alter table public.signals enable row level security;
alter table public.scan_runs enable row level security;
alter table public.cache_meta enable row level security;

-- Read-only anon access for the dashboard (cached market data — not PII)
drop policy if exists "anon read candles" on public.candles;
create policy "anon read candles" on public.candles for select using (true);

drop policy if exists "anon read swings" on public.smc_swings;
create policy "anon read swings" on public.smc_swings for select using (true);

drop policy if exists "anon read bos_choch_events" on public.bos_choch_events;
create policy "anon read bos_choch_events" on public.bos_choch_events for select using (true);

drop policy if exists "anon read order_blocks" on public.order_blocks;
create policy "anon read order_blocks" on public.order_blocks for select using (true);

drop policy if exists "anon read fvgs" on public.fvgs;
create policy "anon read fvgs" on public.fvgs for select using (true);

drop policy if exists "anon read liquidity_zones" on public.liquidity_zones;
create policy "anon read liquidity_zones" on public.liquidity_zones for select using (true);

drop policy if exists "anon read previous_high_low" on public.previous_high_low;
create policy "anon read previous_high_low" on public.previous_high_low for select using (true);

drop policy if exists "anon read wave_swings" on public.wave_swings;
create policy "anon read wave_swings" on public.wave_swings for select using (true);

drop policy if exists "anon read signals" on public.signals;
create policy "anon read signals" on public.signals for select using (true);

drop policy if exists "anon read scan_runs" on public.scan_runs;
create policy "anon read scan_runs" on public.scan_runs for select using (true);

drop policy if exists "anon read cache_meta" on public.cache_meta;
create policy "anon read cache_meta" on public.cache_meta for select using (true);
