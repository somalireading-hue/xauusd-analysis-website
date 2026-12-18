-- Atomic scan/backtest claims and all-nine backtest persistence.
-- Service-role only writes; public dashboard policies remain read-only.

alter table public.strategy_backtests
    add column if not exists excluded_incomplete_candles integer not null default 0;
alter table public.scan_runs add column if not exists data_quality jsonb;

create table if not exists public.strategy_operation_control (
    operation        text not null check (operation in ('scan','backtest')),
    symbol           text not null,
    interval         text not null,
    active_run_id    uuid,
    last_started_at  timestamptz,
    last_completed_at timestamptz,
    last_status      text,
    last_error       text,
    updated_at       timestamptz not null default now(),
    primary key (operation, symbol, interval)
);

alter table public.strategy_operation_control enable row level security;
revoke all on public.strategy_operation_control from anon, authenticated;
revoke insert, update, delete on public.strategy_backtests from anon, authenticated;
revoke insert, update, delete on public.paper_positions from anon, authenticated;
revoke insert, update, delete on public.paper_position_events from anon, authenticated;

create or replace function public.claim_strategy_backtest(
    p_symbol text,
    p_interval text,
    p_run_id uuid,
    p_cooldown_seconds integer default 60,
    p_lease_seconds integer default 330
)
returns table (status text, retry_after integer, reason text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_now timestamptz := now();
    v_last_started timestamptz;
    v_active uuid;
    v_retry integer;
begin
    if p_interval not in ('1h','4h') or p_run_id is null then
        raise exception 'invalid backtest claim';
    end if;
    insert into public.strategy_operation_control (operation, symbol, interval, updated_at)
    values ('backtest', p_symbol, p_interval, v_now)
    on conflict (operation, symbol, interval) do nothing;

    select c.last_started_at, c.active_run_id
    into v_last_started, v_active
    from public.strategy_operation_control c
    where c.operation = 'backtest' and c.symbol = p_symbol and c.interval = p_interval
    for update;

    if v_active is not null and (
        v_last_started is null or v_last_started <= v_now - make_interval(secs => p_lease_seconds)
    ) then
        update public.strategy_operation_control c
        set active_run_id = null, last_status = 'error', last_error = 'backtest lease expired', updated_at = v_now
        where c.operation = 'backtest' and c.symbol = p_symbol and c.interval = p_interval;
        v_active := null;
    end if;

    if v_active is not null then
        v_retry := greatest(1, ceil(extract(epoch from (
            v_last_started + make_interval(secs => p_lease_seconds) - v_now
        )))::integer);
        return query select 'running'::text, v_retry, 'another backtest is active'::text;
        return;
    end if;

    if v_last_started is not null and v_last_started > v_now - make_interval(secs => p_cooldown_seconds) then
        v_retry := greatest(1, ceil(extract(epoch from (
            v_last_started + make_interval(secs => p_cooldown_seconds) - v_now
        )))::integer);
        return query select 'cooldown'::text, v_retry, 'backtest cooldown is active'::text;
        return;
    end if;

    update public.strategy_operation_control c
    set active_run_id = p_run_id,
        last_started_at = v_now,
        last_status = 'running',
        last_error = null,
        updated_at = v_now
    where c.operation = 'backtest' and c.symbol = p_symbol and c.interval = p_interval;
    return query select 'claimed'::text, 0::integer, 'claimed'::text;
end;
$$;

create or replace function public.claim_strategy_scan(
    p_symbol text,
    p_interval text,
    p_run_id uuid,
    p_force boolean default false,
    p_cache_guard_seconds integer default 1800,
    p_force_cooldown_seconds integer default 20,
    p_lease_seconds integer default 90
)
returns table (status text, retry_after integer, reason text)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_now timestamptz := now();
    v_last_started timestamptz;
    v_active uuid;
    v_last_fetched timestamptz;
    v_rows integer;
    v_retry integer;
begin
    if p_interval not in ('1h','4h') or p_run_id is null then
        raise exception 'invalid scan claim';
    end if;
    insert into public.strategy_operation_control (operation, symbol, interval, updated_at)
    values ('scan', p_symbol, p_interval, v_now)
    on conflict (operation, symbol, interval) do nothing;

    select c.last_started_at, c.active_run_id
    into v_last_started, v_active
    from public.strategy_operation_control c
    where c.operation = 'scan' and c.symbol = p_symbol and c.interval = p_interval
    for update;

    if v_active is not null and (
        v_last_started is null or v_last_started <= v_now - make_interval(secs => p_lease_seconds)
    ) then
        update public.strategy_operation_control c
        set active_run_id = null, last_status = 'error', last_error = 'scan lease expired', updated_at = v_now
        where c.operation = 'scan' and c.symbol = p_symbol and c.interval = p_interval;
        v_active := null;
    end if;

    if v_active is not null then
        v_retry := greatest(1, ceil(extract(epoch from (
            v_last_started + make_interval(secs => p_lease_seconds) - v_now
        )))::integer);
        return query select 'running'::text, v_retry, 'another scan is active'::text;
        return;
    end if;

    select cm.last_fetched_at, cm.rows
    into v_last_fetched, v_rows
    from public.cache_meta cm
    where cm.symbol = p_symbol and cm.interval = p_interval;

    if v_last_fetched is not null and coalesce(v_rows, 0) > 0 then
        if not p_force and v_last_fetched > v_now - make_interval(secs => p_cache_guard_seconds) then
            v_retry := greatest(1, ceil(extract(epoch from (
                v_last_fetched + make_interval(secs => p_cache_guard_seconds) - v_now
            )))::integer);
            return query select 'skipped'::text, v_retry, 'fresh'::text;
            return;
        end if;
        if p_force and v_last_fetched > v_now - make_interval(secs => p_force_cooldown_seconds) then
            v_retry := greatest(1, ceil(extract(epoch from (
                v_last_fetched + make_interval(secs => p_force_cooldown_seconds) - v_now
            )))::integer);
            return query select 'skipped'::text, v_retry, 'cooldown'::text;
            return;
        end if;
    end if;

    update public.strategy_operation_control c
    set active_run_id = p_run_id,
        last_started_at = v_now,
        last_status = 'running',
        last_error = null,
        updated_at = v_now
    where c.operation = 'scan' and c.symbol = p_symbol and c.interval = p_interval;
    return query select 'claimed'::text, 0::integer, 'claimed'::text;
end;
$$;

create or replace function public.finish_strategy_operation(
    p_operation text,
    p_symbol text,
    p_interval text,
    p_run_id uuid,
    p_ok boolean,
    p_error text default null
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    update public.strategy_operation_control c
    set active_run_id = null,
        last_completed_at = now(),
        last_status = case when p_ok then 'ok' else 'error' end,
        last_error = case when p_ok then null else left(coalesce(p_error, 'unknown error'), 500) end,
        updated_at = now()
    where c.operation = p_operation
      and c.symbol = p_symbol
      and c.interval = p_interval
      and c.active_run_id = p_run_id;
    if not found then
        raise exception 'operation claim is not active for this run';
    end if;
end;
$$;

create or replace function public.save_strategy_backtest(
    p_run_id uuid,
    p_symbol text,
    p_interval text,
    p_rows jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_symbol text;
    v_interval text;
    v_count integer;
    v_distinct integer;
    v_inserted integer;
begin
    if jsonb_typeof(p_rows) is distinct from 'array' then
        raise exception 'backtest rows must be a JSON array';
    end if;
    select count(*), count(distinct value ->> 'strategy_id')
    into v_count, v_distinct
    from jsonb_array_elements(p_rows);
    if v_count <> 9 or v_distinct <> 9 then
        raise exception 'exactly nine distinct strategy accounts are required';
    end if;
    if exists (
        select 1 from jsonb_array_elements(p_rows) as entry
        where value ->> 'strategy_id' is null
           or jsonb_typeof(value -> 'rules') is distinct from 'object'
           or jsonb_typeof(value -> 'summary') is distinct from 'object'
           or jsonb_typeof(value -> 'trades') is distinct from 'array'
    ) then
        raise exception 'malformed strategy account row';
    end if;

    select c.symbol, c.interval into v_symbol, v_interval
    from public.strategy_operation_control c
    where c.operation = 'backtest' and c.active_run_id = p_run_id
    for update;
    if not found then
        raise exception 'backtest claim is not active for this run';
    end if;
    if v_symbol is distinct from p_symbol or v_interval is distinct from p_interval then
        raise exception 'backtest claim symbol/interval mismatch';
    end if;

    insert into public.strategy_backtests (
        run_id, symbol, interval, strategy_id, strategy_name, account, rules,
        summary, trades, assumptions, run_at, candle_count, first_candle,
        last_candle, evaluated_prefixes, analysis_errors,
        excluded_future_candles, excluded_incomplete_candles, error
    )
    select
        p_run_id, p_symbol, p_interval, x.strategy_id, x.strategy_name, x.account,
        x.rules, x.summary, coalesce(x.trades, '[]'::jsonb), coalesce(x.assumptions, '{}'::jsonb),
        coalesce(x.run_at, now()), x.candle_count, x.first_candle, x.last_candle,
        coalesce(x.evaluated_prefixes, 0), coalesce(x.analysis_errors, 0),
        coalesce(x.excluded_future_candles, 0), coalesce(x.excluded_incomplete_candles, 0), x.error
    from jsonb_to_recordset(p_rows) as x(
        strategy_id text,
        strategy_name text,
        account integer,
        rules jsonb,
        summary jsonb,
        trades jsonb,
        assumptions jsonb,
        run_at timestamptz,
        candle_count integer,
        first_candle timestamptz,
        last_candle timestamptz,
        evaluated_prefixes integer,
        analysis_errors integer,
        excluded_future_candles integer,
        excluded_incomplete_candles integer,
        error text
    );
    get diagnostics v_inserted = row_count;
    if v_inserted <> 9 then
        raise exception 'nine account rows were not saved';
    end if;

    update public.strategy_operation_control c
    set active_run_id = null,
        last_completed_at = now(),
        last_status = 'ok',
        last_error = null,
        updated_at = now()
    where c.operation = 'backtest'
      and c.symbol = p_symbol
      and c.interval = p_interval
      and c.active_run_id = p_run_id;
    if not found then
        raise exception 'backtest claim changed before save';
    end if;
end;
$$;

revoke all on function public.claim_strategy_backtest(text,text,uuid,integer,integer) from PUBLIC, anon, authenticated;
revoke all on function public.claim_strategy_scan(text,text,uuid,boolean,integer,integer,integer) from PUBLIC, anon, authenticated;
revoke all on function public.finish_strategy_operation(text,text,text,uuid,boolean,text) from PUBLIC, anon, authenticated;
revoke all on function public.save_strategy_backtest(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
grant execute on function public.claim_strategy_backtest(text,text,uuid,integer,integer) to service_role;
grant execute on function public.claim_strategy_scan(text,text,uuid,boolean,integer,integer,integer) to service_role;
grant execute on function public.finish_strategy_operation(text,text,text,uuid,boolean,text) to service_role;
grant execute on function public.save_strategy_backtest(uuid,text,text,jsonb) to service_role;
