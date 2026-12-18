-- Candle-aware scan cadence, scan reconciliation identity, and read-only equity.

alter table public.scan_runs add column if not exists operation_run_id uuid;
create unique index if not exists scan_runs_operation_run_id_idx
    on public.scan_runs (operation_run_id) where operation_run_id is not null;

-- Virtual account equity is public research data, never brokerage information.
-- Fingerprints remain in the row but are not selected by the dashboard client.
drop policy if exists "anon read paper_accounts" on public.paper_accounts;
create policy "anon read paper_accounts" on public.paper_accounts
    for select using (true);
grant select on public.paper_accounts to anon, authenticated;
revoke insert, update, delete on public.paper_accounts from anon, authenticated;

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
    v_latest_stored timestamptz;
    v_expected_latest timestamptz;
    v_seconds integer := case p_interval when '1h' then 3600 when '4h' then 14400 else 0 end;
    v_retry integer;
begin
    if v_seconds = 0 or p_run_id is null or p_symbol is null or length(p_symbol) = 0
       or p_cache_guard_seconds < 0 or p_force_cooldown_seconds < 0 or p_lease_seconds <= 0 then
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

    if p_force and v_last_fetched is not null and coalesce(v_rows, 0) > 0
       and v_last_fetched > v_now - make_interval(secs => p_force_cooldown_seconds) then
        v_retry := greatest(1, ceil(extract(epoch from (
            v_last_fetched + make_interval(secs => p_force_cooldown_seconds) - v_now
        )))::integer);
        return query select 'skipped'::text, v_retry, 'cooldown'::text;
        return;
    end if;

    -- A time-only guard can skip a newly closed candle or refetch an unchanged
    -- 4h candle. Instead, identify the latest interval that has fully elapsed.
    v_expected_latest := to_timestamp((
        floor(extract(epoch from v_now) / v_seconds) * v_seconds - v_seconds
    )::double precision);
    select max(c.time) into v_latest_stored
    from public.candles c
    where c.symbol = p_symbol and c.interval = p_interval
      and c.time <= v_expected_latest
      and c.open > 0 and c.high > 0 and c.low > 0 and c.close > 0
      and c.high >= c.low and c.high >= c.open and c.high >= c.close
      and c.low <= c.open and c.low <= c.close;

    if not p_force and v_last_fetched is not null and coalesce(v_rows, 0) > 0
       and v_latest_stored = v_expected_latest
       and v_last_fetched >= v_expected_latest + make_interval(secs => v_seconds) then
        -- p_cache_guard_seconds remains in the signature for compatibility;
        -- freshness is deliberately based on candle identity, not elapsed time.
        v_retry := greatest(1, ceil(extract(epoch from (
            v_expected_latest + make_interval(secs => 2 * v_seconds) - v_now
        )))::integer);
        return query select 'skipped'::text, v_retry, 'fresh — latest closed candle already saved'::text;
        return;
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

revoke all on function public.claim_strategy_scan(text,text,uuid,boolean,integer,integer,integer) from PUBLIC, anon, authenticated;
grant execute on function public.claim_strategy_scan(text,text,uuid,boolean,integer,integer,integer) to service_role;
