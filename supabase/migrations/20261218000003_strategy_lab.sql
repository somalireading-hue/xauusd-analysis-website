-- Nine virtual strategy accounts: cached backtests + ongoing paper journal.
-- These tables never represent brokerage executions or real-money positions.

alter table public.scan_runs add column if not exists strategy_setups jsonb;

create table if not exists public.strategy_backtests (
    id                  bigint generated always as identity primary key,
    run_id              uuid not null,
    symbol              text not null,
    interval            text not null,
    strategy_id         text not null,
    strategy_name       text not null,
    account             integer not null,
    rules               jsonb not null,
    summary             jsonb not null,
    trades              jsonb not null default '[]'::jsonb,
    assumptions         jsonb not null default '{}'::jsonb,
    run_at              timestamptz not null default now(),
    candle_count        integer not null default 0,
    first_candle        timestamptz,
    last_candle         timestamptz,
    evaluated_prefixes  integer not null default 0,
    analysis_errors     integer not null default 0,
    excluded_future_candles integer not null default 0,
    error               text,
    created_at          timestamptz not null default now(),
    unique (run_id, strategy_id)
);

create table if not exists public.paper_positions (
    id                  bigint generated always as identity primary key,
    symbol              text not null,
    interval            text not null,
    strategy_id         text not null,
    strategy_name       text not null,
    setup_key           text not null,
    signal_fingerprint  text not null,
    signal_time         timestamptz not null,
    direction           text not null check (direction in ('bullish','bearish')),
    status              text not null check (status in ('pending','open','closed')),
    confluence          jsonb not null default '{}'::jsonb,
    rules               jsonb not null default '{}'::jsonb,
    atr                 double precision not null,
    stop_atrs           double precision not null default 1.5,
    target_r            double precision not null default 2.0,
    entry_time          timestamptz,
    entry_price         double precision,
    stop_price          double precision,
    target_price        double precision,
    quantity            double precision,
    equity_before       double precision,
    risk_amount         double precision,
    last_evaluated_time timestamptz,
    mark_price          double precision,
    exit_time           timestamptz,
    exit_price          double precision,
    exit_reason         text,
    pnl                 double precision,
    pnl_r               double precision,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now(),
    unique (symbol, interval, strategy_id, setup_key)
);

create index if not exists strategy_backtests_lookup_idx
    on public.strategy_backtests (symbol, interval, run_at desc);
create index if not exists paper_positions_lookup_idx
    on public.paper_positions (symbol, interval, created_at desc);
create index if not exists paper_positions_active_idx
    on public.paper_positions (symbol, interval, strategy_id, status);
create unique index if not exists paper_positions_one_active_per_account_idx
    on public.paper_positions (symbol, interval, strategy_id)
    where status in ('pending', 'open');

create table if not exists public.paper_position_events (
    id                  bigint generated always as identity primary key,
    position_id         bigint not null references public.paper_positions(id) on delete restrict,
    event_type          text not null check (event_type in ('setup_recorded','activated','closed')),
    candle_time         timestamptz,
    price               double precision,
    pnl                 double precision,
    details             jsonb not null default '{}'::jsonb,
    created_at          timestamptz not null default now()
);

create index if not exists paper_position_events_position_idx
    on public.paper_position_events (position_id, id);

alter table public.strategy_backtests enable row level security;
alter table public.paper_positions enable row level security;
alter table public.paper_position_events enable row level security;

drop policy if exists "anon read strategy_backtests" on public.strategy_backtests;
create policy "anon read strategy_backtests" on public.strategy_backtests
    for select using (true);

drop policy if exists "anon read paper_positions" on public.paper_positions;
create policy "anon read paper_positions" on public.paper_positions
    for select using (true);

drop policy if exists "anon read paper_position_events" on public.paper_position_events;
create policy "anon read paper_position_events" on public.paper_position_events
    for select using (true);

-- Historical backtests and journal events are append-only, including for the
-- service role. Current paper-position state remains mutable by the scanner.
create or replace function public.reject_append_only_mutation()
returns trigger
language plpgsql
as $$
begin
    raise exception '% is append-only', TG_TABLE_NAME;
end;
$$;

drop trigger if exists strategy_backtests_append_only on public.strategy_backtests;
create trigger strategy_backtests_append_only
    before update or delete on public.strategy_backtests
    for each row execute function public.reject_append_only_mutation();

drop trigger if exists paper_position_events_append_only on public.paper_position_events;
create trigger paper_position_events_append_only
    before update or delete on public.paper_position_events
    for each row execute function public.reject_append_only_mutation();

revoke update, delete on public.paper_position_events from anon, authenticated;
revoke update, delete on public.strategy_backtests from anon, authenticated;
