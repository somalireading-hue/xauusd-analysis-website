-- Transactional ongoing paper journal with persistent equity/fingerprint state.
-- All execution is hypothetical. No brokerage orders or real-money positions.

alter table public.paper_positions drop constraint if exists paper_positions_status_check;
alter table public.paper_positions
    add constraint paper_positions_status_check
    check (status in ('pending','open','closed','expired'));
alter table public.paper_position_events drop constraint if exists paper_position_events_event_type_check;
alter table public.paper_position_events
    add constraint paper_position_events_event_type_check
    check (event_type in ('setup_recorded','activated','closed','expired'));
alter table public.paper_position_events add column if not exists event_key text;
create unique index if not exists paper_position_events_event_key_idx
    on public.paper_position_events (event_key) where event_key is not null;

create table if not exists public.paper_accounts (
    symbol           text not null,
    interval         text not null,
    strategy_id      text not null,
    realized_equity  double precision not null default 10000,
    closed_trades    integer not null default 0 check (closed_trades >= 0),
    last_fingerprint text,
    created_at       timestamptz not null default now(),
    updated_at       timestamptz not null default now(),
    primary key (symbol, interval, strategy_id)
);

-- One-time, idempotent backfill. Summing the complete stored history avoids
-- resetting equity when a dashboard query returns only a truncated page.
insert into public.paper_accounts (
    symbol, interval, strategy_id, realized_equity, closed_trades, last_fingerprint
)
select
    p.symbol,
    p.interval,
    p.strategy_id,
    10000 + coalesce(sum(p.pnl) filter (where p.status = 'closed'), 0),
    (count(*) filter (where p.status = 'closed'))::integer,
    (array_agg(p.signal_fingerprint order by p.created_at desc, p.id desc))[1]
from public.paper_positions p
group by p.symbol, p.interval, p.strategy_id
on conflict (symbol, interval, strategy_id) do nothing;

alter table public.paper_accounts enable row level security;
revoke all on public.paper_accounts from anon, authenticated;

create or replace function public.strategy_candles_json(p_candles jsonb)
returns table (
    "time" timestamptz,
    "open" double precision,
    "high" double precision,
    "low" double precision,
    "close" double precision,
    volume double precision
)
language sql
stable
set search_path = public, pg_temp
as $$
    select x.time, x.open, x.high, x.low, x.close, coalesce(x.volume, 0)
    from jsonb_to_recordset(coalesce(p_candles, '[]'::jsonb)) as x(
        "time" timestamptz,
        "open" double precision,
        "high" double precision,
        "low" double precision,
        "close" double precision,
        volume double precision
    );
$$;

create or replace function public.strategy_setups_json(p_setups jsonb)
returns table (
    strategy_id text,
    strategy_name text,
    account integer,
    valid boolean,
    reason text,
    direction text,
    signal_time timestamptz,
    setup_key text,
    signal_fingerprint text,
    confluence jsonb,
    confluence_score integer,
    momentum text,
    rsi double precision,
    ema20 double precision,
    ema50 double precision,
    atr double precision,
    entry_reference double precision,
    stop_atrs double precision,
    target_r double precision,
    rules jsonb
)
language sql
stable
set search_path = public, pg_temp
as $$
    select * from jsonb_to_recordset(coalesce(p_setups, '[]'::jsonb)) as x(
        strategy_id text,
        strategy_name text,
        account integer,
        valid boolean,
        reason text,
        direction text,
        signal_time timestamptz,
        setup_key text,
        signal_fingerprint text,
        confluence jsonb,
        confluence_score integer,
        momentum text,
        rsi double precision,
        ema20 double precision,
        ema50 double precision,
        atr double precision,
        entry_reference double precision,
        stop_atrs double precision,
        target_r double precision,
        rules jsonb
    );
$$;

