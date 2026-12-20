-- Forward-only explicit market identity enforcement (2026-12-20).
-- Traceability: follows 20261218000012 and 20261218000013; those applied
-- migrations are not edited or resubmitted. No historical row is backfilled,
-- relabelled, deleted, or corrected by this migration.
--
-- New writes must be exactly GC=F/futures or XAU/USD/spot. Existing null,
-- invalid, or ambiguous rows are grandfathered by NOT VALID checks and are
-- not touched by source-scoped refreshes. A later reviewed correction must
-- use a separate reversible dry-run/backup process.

create or replace function public.assert_market_identity(p_symbol text, p_source text)
returns void
language plpgsql
immutable
as $$
begin
    if p_symbol is null or p_source is null or not ((p_symbol = 'GC=F' and p_source = 'futures')
         or (p_symbol = 'XAU/USD' and p_source = 'spot')) then
        raise exception 'invalid market identity: expected GC=F/futures or XAU/USD/spot';
    end if;
end;
$$;

create or replace function public.assert_candle_rows_identity(
    p_candles jsonb,
    p_symbol text,
    p_interval text,
    p_source text
)
returns void
language plpgsql
immutable
as $$
begin
    perform public.assert_market_identity(p_symbol, p_source);
    if jsonb_typeof(p_candles) is distinct from 'array' then
        raise exception 'candle rows must be a JSON array';
    end if;
    if exists (
        select 1 from jsonb_array_elements(p_candles) as entry(value)
        where entry.value ->> 'symbol' is distinct from p_symbol
           or entry.value ->> 'interval' is distinct from p_interval
           or entry.value ->> 'source' is distinct from p_source
           or (entry.value ? 'provider'
               and entry.value ->> 'provider' is distinct from
                   (case p_source when 'futures' then 'yfinance' when 'spot' then 'twelvedata' end))
    ) then
        raise exception 'candle row symbol/interval/source/provider does not match the requested market';
    end if;
end;
$$;

create or replace function public.assert_snapshot_rows_identity(
    p_payload jsonb,
    p_symbol text,
    p_interval text,
    p_source text
)
returns void
language plpgsql
immutable
as $$
declare
    v_key text;
begin
    perform public.assert_market_identity(p_symbol, p_source);
    foreach v_key in array array[
        'swings', 'bos_choch', 'order_blocks', 'fvgs', 'liquidity_zones',
        'previous_high_low', 'waves', 'signals'
    ] loop
        if p_payload ? v_key and jsonb_typeof(p_payload -> v_key) is distinct from 'array' then
            raise exception 'snapshot % must be a JSON array', v_key;
        end if;
        if exists (
            select 1 from jsonb_array_elements(coalesce(p_payload -> v_key, '[]'::jsonb)) as entry(value)
            where jsonb_typeof(entry.value) is distinct from 'object'
               or (entry.value ? 'symbol'
                   and entry.value ->> 'symbol' is distinct from p_symbol)
               or (entry.value ? 'interval'
                   and entry.value ->> 'interval' is distinct from p_interval)
               or (entry.value ? 'source'
                   and entry.value ->> 'source' is distinct from p_source)
               or (entry.value ? 'provider'
                   and entry.value ->> 'provider' is distinct from
                       (case p_source when 'futures' then 'yfinance' when 'spot' then 'twelvedata' end))
        ) then
            raise exception 'snapshot row identity/provider mismatch for %', v_key;
        end if;
    end loop;
end;
$$;

create or replace function public.guard_market_identity_row()
returns trigger
language plpgsql
as $$
begin
    if NEW.symbol is null or NEW.source is null or not ((NEW.symbol = 'GC=F' and NEW.source = 'futures')
         or (NEW.symbol = 'XAU/USD' and NEW.source = 'spot')) then
        raise exception 'invalid market identity on %: expected GC=F/futures or XAU/USD/spot', TG_TABLE_NAME;
    end if;
    return NEW;
end;
$$;

-- The legacy analysis_results table exists in the deployed schema but not in
-- the original migration chain. Create only the missing representative shape;
-- existing deployed rows and defaults are never altered.
create table if not exists public.analysis_results (
    id uuid primary key default gen_random_uuid(),
    timestamp timestamptz default now(),
    data_rows integer,
    structure jsonb,
    liquidity jsonb,
    obs jsonb,
    share_text text
);

alter table public.candles add column if not exists source text;
alter table public.smc_swings add column if not exists source text;
alter table public.bos_choch_events add column if not exists source text;
alter table public.order_blocks add column if not exists source text;
alter table public.fvgs add column if not exists source text;
alter table public.liquidity_zones add column if not exists source text;
alter table public.previous_high_low add column if not exists source text;
alter table public.wave_swings add column if not exists source text;
alter table public.signals add column if not exists source text;
alter table public.scan_runs add column if not exists source text;
alter table public.cache_meta add column if not exists source text;
alter table public.strategy_backtests add column if not exists source text;
alter table public.paper_positions add column if not exists source text;
alter table public.paper_accounts add column if not exists source text;
alter table public.strategy_operation_control add column if not exists source text;
alter table public.analysis_results add column if not exists symbol text;
alter table public.analysis_results add column if not exists source text;
alter table public.paper_position_events add column if not exists symbol text;
alter table public.paper_position_events add column if not exists source text;

-- Staged checks: existing rows are preserved; new/updated rows must pass.
alter table public.candles drop constraint if exists candles_market_identity_check;
alter table public.candles add constraint candles_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.smc_swings drop constraint if exists smc_swings_market_identity_check;
alter table public.smc_swings add constraint smc_swings_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.bos_choch_events drop constraint if exists bos_choch_events_market_identity_check;
alter table public.bos_choch_events add constraint bos_choch_events_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.order_blocks drop constraint if exists order_blocks_market_identity_check;
alter table public.order_blocks add constraint order_blocks_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.fvgs drop constraint if exists fvgs_market_identity_check;
alter table public.fvgs add constraint fvgs_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.liquidity_zones drop constraint if exists liquidity_zones_market_identity_check;
alter table public.liquidity_zones add constraint liquidity_zones_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.previous_high_low drop constraint if exists previous_high_low_market_identity_check;
alter table public.previous_high_low add constraint previous_high_low_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.wave_swings drop constraint if exists wave_swings_market_identity_check;
alter table public.wave_swings add constraint wave_swings_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.signals drop constraint if exists signals_market_identity_check;
alter table public.signals add constraint signals_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.scan_runs drop constraint if exists scan_runs_market_identity_check;
alter table public.scan_runs add constraint scan_runs_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.cache_meta drop constraint if exists cache_meta_market_identity_check;
alter table public.cache_meta add constraint cache_meta_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.strategy_backtests drop constraint if exists strategy_backtests_market_identity_check;
alter table public.strategy_backtests add constraint strategy_backtests_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.paper_positions drop constraint if exists paper_positions_market_identity_check;
alter table public.paper_positions add constraint paper_positions_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.paper_accounts drop constraint if exists paper_accounts_market_identity_check;
alter table public.paper_accounts add constraint paper_accounts_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.strategy_operation_control drop constraint if exists strategy_operation_control_market_identity_check;
alter table public.strategy_operation_control add constraint strategy_operation_control_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.analysis_results drop constraint if exists analysis_results_market_identity_check;
alter table public.analysis_results add constraint analysis_results_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;

alter table public.paper_position_events drop constraint if exists paper_position_events_market_identity_check;
alter table public.paper_position_events add constraint paper_position_events_market_identity_check
    check (symbol is not null and source is not null and
        ((symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot'))) not valid;


-- Trigger defense in depth for direct table writers and RPC internals.
drop trigger if exists candles_market_identity_guard on public.candles;
create trigger candles_market_identity_guard
    before insert or update on public.candles
    for each row execute function public.guard_market_identity_row();

drop trigger if exists smc_swings_market_identity_guard on public.smc_swings;
create trigger smc_swings_market_identity_guard
    before insert or update on public.smc_swings
    for each row execute function public.guard_market_identity_row();

drop trigger if exists bos_choch_events_market_identity_guard on public.bos_choch_events;
create trigger bos_choch_events_market_identity_guard
    before insert or update on public.bos_choch_events
    for each row execute function public.guard_market_identity_row();

drop trigger if exists order_blocks_market_identity_guard on public.order_blocks;
create trigger order_blocks_market_identity_guard
    before insert or update on public.order_blocks
    for each row execute function public.guard_market_identity_row();

drop trigger if exists fvgs_market_identity_guard on public.fvgs;
create trigger fvgs_market_identity_guard
    before insert or update on public.fvgs
    for each row execute function public.guard_market_identity_row();

drop trigger if exists liquidity_zones_market_identity_guard on public.liquidity_zones;
create trigger liquidity_zones_market_identity_guard
    before insert or update on public.liquidity_zones
    for each row execute function public.guard_market_identity_row();

drop trigger if exists previous_high_low_market_identity_guard on public.previous_high_low;
create trigger previous_high_low_market_identity_guard
    before insert or update on public.previous_high_low
    for each row execute function public.guard_market_identity_row();

drop trigger if exists wave_swings_market_identity_guard on public.wave_swings;
create trigger wave_swings_market_identity_guard
    before insert or update on public.wave_swings
    for each row execute function public.guard_market_identity_row();

drop trigger if exists signals_market_identity_guard on public.signals;
create trigger signals_market_identity_guard
    before insert or update on public.signals
    for each row execute function public.guard_market_identity_row();

drop trigger if exists scan_runs_market_identity_guard on public.scan_runs;
create trigger scan_runs_market_identity_guard
    before insert or update on public.scan_runs
    for each row execute function public.guard_market_identity_row();

drop trigger if exists cache_meta_market_identity_guard on public.cache_meta;
create trigger cache_meta_market_identity_guard
    before insert or update on public.cache_meta
    for each row execute function public.guard_market_identity_row();

drop trigger if exists strategy_backtests_market_identity_guard on public.strategy_backtests;
create trigger strategy_backtests_market_identity_guard
    before insert or update on public.strategy_backtests
    for each row execute function public.guard_market_identity_row();

drop trigger if exists paper_positions_market_identity_guard on public.paper_positions;
create trigger paper_positions_market_identity_guard
    before insert or update on public.paper_positions
    for each row execute function public.guard_market_identity_row();

drop trigger if exists paper_accounts_market_identity_guard on public.paper_accounts;
create trigger paper_accounts_market_identity_guard
    before insert or update on public.paper_accounts
    for each row execute function public.guard_market_identity_row();

drop trigger if exists strategy_operation_control_market_identity_guard on public.strategy_operation_control;
create trigger strategy_operation_control_market_identity_guard
    before insert or update on public.strategy_operation_control
    for each row execute function public.guard_market_identity_row();

drop trigger if exists analysis_results_market_identity_guard on public.analysis_results;
create trigger analysis_results_market_identity_guard
    before insert or update on public.analysis_results
    for each row execute function public.guard_market_identity_row();

drop trigger if exists paper_position_events_market_identity_guard on public.paper_position_events;
create trigger paper_position_events_market_identity_guard
    before insert or update on public.paper_position_events
    for each row execute function public.guard_market_identity_row();


-- Source-aware uniqueness replaces keys that could otherwise relabel a row
-- on conflict. Only valid identities participate in the new indexes. Legacy
-- null/invalid rows therefore remain untouched and cannot block a valid row
-- from being inserted alongside them. New rows cannot be null because of the
-- checks/triggers above.
alter table public.candles drop constraint if exists candles_symbol_interval_time_key;
create unique index if not exists candles_symbol_interval_source_time_key
    on public.candles (symbol, interval, source, time)
    where (symbol = 'GC=F' and source = 'futures')
       or (symbol = 'XAU/USD' and source = 'spot');

alter table public.previous_high_low drop constraint if exists previous_high_low_symbol_interval_time_key;
create unique index if not exists previous_high_low_symbol_interval_source_time_key
    on public.previous_high_low (symbol, interval, source, time)
    where (symbol = 'GC=F' and source = 'futures')
       or (symbol = 'XAU/USD' and source = 'spot');

alter table public.cache_meta drop constraint if exists cache_meta_pkey;
create unique index if not exists cache_meta_symbol_interval_source_key
    on public.cache_meta (symbol, interval, source)
    where (symbol = 'GC=F' and source = 'futures')
       or (symbol = 'XAU/USD' and source = 'spot');

alter table public.strategy_operation_control drop constraint if exists strategy_operation_control_pkey;
create unique index if not exists strategy_operation_control_identity_key
    on public.strategy_operation_control (operation, symbol, interval, source)
    where (symbol = 'GC=F' and source = 'futures')
       or (symbol = 'XAU/USD' and source = 'spot');

alter table public.paper_accounts drop constraint if exists paper_accounts_pkey;
create unique index if not exists paper_accounts_identity_key
    on public.paper_accounts (symbol, interval, source, strategy_id)
    where (symbol = 'GC=F' and source = 'futures')
       or (symbol = 'XAU/USD' and source = 'spot');

alter table public.paper_positions drop constraint if exists paper_positions_symbol_interval_strategy_id_setup_key_key;
create unique index if not exists paper_positions_identity_key
    on public.paper_positions (symbol, interval, source, strategy_id, setup_key)
    where (symbol = 'GC=F' and source = 'futures')
       or (symbol = 'XAU/USD' and source = 'spot');
drop index if exists public.paper_positions_one_active_per_account_idx;
create unique index if not exists paper_positions_one_active_per_account_idx
    on public.paper_positions (symbol, interval, source, strategy_id)
    where ((symbol = 'GC=F' and source = 'futures')
        or (symbol = 'XAU/USD' and source = 'spot'))
      and status in ('pending', 'open');

-- Public roles retain their existing read policies but cannot write or
-- truncate operational tables. service_role keeps the existing RPC rights.
revoke insert, update, delete, truncate, references, trigger on public.candles from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.smc_swings from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.bos_choch_events from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.order_blocks from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.fvgs from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.liquidity_zones from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.previous_high_low from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.wave_swings from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.signals from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.scan_runs from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.cache_meta from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.strategy_backtests from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.paper_positions from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.paper_accounts from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.strategy_operation_control from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.analysis_results from anon, authenticated;
revoke insert, update, delete, truncate, references, trigger on public.paper_position_events from anon, authenticated;

-- Preserve the legacy table's existing read policies and grants. Identity
-- hardening must not accidentally make a previously private table public.

revoke all on function public.assert_market_identity(text,text) from PUBLIC, anon, authenticated;
revoke all on function public.assert_candle_rows_identity(jsonb,text,text,text) from PUBLIC, anon, authenticated;
revoke all on function public.assert_snapshot_rows_identity(jsonb,text,text,text) from PUBLIC, anon, authenticated;
revoke all on function public.guard_market_identity_row() from PUBLIC, anon, authenticated;
grant execute on function public.assert_market_identity(text,text) to service_role;
grant execute on function public.assert_candle_rows_identity(jsonb,text,text,text) to service_role;
grant execute on function public.assert_snapshot_rows_identity(jsonb,text,text,text) to service_role;
grant execute on function public.guard_market_identity_row() to service_role;


-- Replace the operational RPCs with source-aware, identity-validating versions.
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
    v_checked_latest timestamptz;
    v_seconds integer := case p_interval when '1h' then 3600 when '4h' then 14400 else 0 end;
    v_source text := case p_symbol when 'GC=F' then 'futures' when 'XAU/USD' then 'spot' else null end;
    v_retry integer;
begin
    if v_seconds = 0 or p_run_id is null or v_source is null
       or p_cache_guard_seconds < 0 or p_force_cooldown_seconds < 0 or p_lease_seconds <= 0 then
        raise exception 'invalid scan claim or market identity';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
    insert into public.strategy_operation_control (operation, symbol, interval, source, updated_at)
    values ('scan', p_symbol, p_interval, v_source, v_now)
    on conflict (operation, symbol, interval, source)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do nothing;

    select c.last_started_at, c.active_run_id
    into v_last_started, v_active
    from public.strategy_operation_control c
    where c.operation = 'scan' and c.symbol = p_symbol and c.interval = p_interval and c.source = v_source
    for update;

    if v_active is not null and (
        v_last_started is null or v_last_started <= v_now - make_interval(secs => p_lease_seconds)
    ) then
        update public.strategy_operation_control c
        set active_run_id = null, last_status = 'error', last_error = 'scan lease expired', updated_at = v_now
        where c.operation = 'scan' and c.symbol = p_symbol and c.interval = p_interval and c.source = v_source;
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
    where cm.symbol = p_symbol and cm.interval = p_interval and cm.source = v_source;

    if p_force and v_last_fetched is not null and coalesce(v_rows, 0) > 0
       and v_last_fetched > v_now - make_interval(secs => p_force_cooldown_seconds) then
        v_retry := greatest(1, ceil(extract(epoch from (
            v_last_fetched + make_interval(secs => p_force_cooldown_seconds) - v_now
        )))::integer);
        return query select 'skipped'::text, v_retry, 'cooldown'::text;
        return;
    end if;

    -- Infer the feed's actual candle phase from the latest stored, fully
    -- elapsed row. GC=F 4h bars need not align to 00/04/08/12 UTC.
    select max(c.time) into v_latest_stored
    from public.candles c
    where c.symbol = p_symbol and c.interval = p_interval and c.source = v_source
      and c.time + make_interval(secs => v_seconds) <= v_now
      and c.open > 0 and c.high > 0 and c.low > 0 and c.close > 0
      and c.high >= c.low and c.high >= c.open and c.high >= c.close
      and c.low <= c.open and c.low <= c.close;

    if not p_force and v_last_fetched is not null and coalesce(v_rows, 0) > 0
       and v_latest_stored is not null
       and v_last_fetched >= v_latest_stored + make_interval(secs => v_seconds)
       and not exists (
        select 1 from public.candles c
        where c.symbol = p_symbol and c.interval = p_interval and c.source = v_source
          and (c.time + make_interval(secs => v_seconds) > v_now
               or c.open is null or c.high is null or c.low is null or c.close is null
               or c.open <= 0 or c.high <= 0 or c.low <= 0 or c.close <= 0
               or c.high < c.low or c.high < c.open or c.high < c.close
               or c.low > c.open or c.low > c.close)
       ) then
        -- Compare the latest potentially closed bar on the stored feed phase
        -- with the latest bar that had already closed at the last successful
        -- fetch. This skips unchanged/gapped markets without skipping a newly
        -- closed bar, including off-grid 4h feeds.
        v_expected_latest := v_latest_stored + make_interval(secs => v_seconds * floor(
            extract(epoch from (v_now - make_interval(secs => v_seconds) - v_latest_stored)) / v_seconds
        )::integer);
        v_checked_latest := v_latest_stored + make_interval(secs => v_seconds * floor(
            extract(epoch from (v_last_fetched - make_interval(secs => v_seconds) - v_latest_stored)) / v_seconds
        )::integer);
        if v_expected_latest <= v_checked_latest then
            v_retry := greatest(1, ceil(extract(epoch from (
                v_checked_latest + make_interval(secs => 2 * v_seconds) - v_now
            )))::integer);
            return query select 'skipped'::text, v_retry, 'fresh — latest closed candle already saved'::text;
            return;
        end if;
    end if;

    update public.strategy_operation_control c
    set active_run_id = p_run_id,
        last_started_at = v_now,
        last_status = 'running',
        last_error = null,
        updated_at = v_now
    where c.operation = 'scan' and c.symbol = p_symbol and c.interval = p_interval and c.source = v_source;
    return query select 'claimed'::text, 0::integer, 'claimed'::text;
end;
$$;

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
    v_source text := 'futures';
begin
    if p_interval not in ('1h','4h') or p_run_id is null or p_symbol is distinct from 'GC=F' then
        raise exception 'invalid backtest claim or market identity';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
    insert into public.strategy_operation_control (operation, symbol, interval, source, updated_at)
    values ('backtest', p_symbol, p_interval, v_source, v_now)
    on conflict (operation, symbol, interval, source)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do nothing;

    select c.last_started_at, c.active_run_id
    into v_last_started, v_active
    from public.strategy_operation_control c
    where c.operation = 'backtest' and c.symbol = p_symbol and c.interval = p_interval and c.source = v_source
    for update;

    if v_active is not null and (
        v_last_started is null or v_last_started <= v_now - make_interval(secs => p_lease_seconds)
    ) then
        update public.strategy_operation_control c
        set active_run_id = null, last_status = 'error', last_error = 'backtest lease expired', updated_at = v_now
        where c.operation = 'backtest' and c.symbol = p_symbol and c.interval = p_interval and c.source = v_source;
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
    where c.operation = 'backtest' and c.symbol = p_symbol and c.interval = p_interval and c.source = v_source;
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
declare
    v_source text := case p_symbol when 'GC=F' then 'futures' when 'XAU/USD' then 'spot' else null end;
begin
    if v_source is null or p_operation not in ('scan','backtest') then
        raise exception 'invalid operation identity';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
    update public.strategy_operation_control c
    set active_run_id = null,
        last_completed_at = now(),
        last_status = case when p_ok then 'ok' else 'error' end,
        last_error = case when p_ok then null else left(coalesce(p_error, 'unknown error'), 500) end,
        updated_at = now()
    where c.operation = p_operation
      and c.symbol = p_symbol
      and c.interval = p_interval
      and c.source = v_source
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
    v_source text := 'futures';
begin
    if p_symbol is distinct from 'GC=F' then
        raise exception 'backtests require GC=F/futures';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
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
           or value ->> 'symbol' is distinct from 'GC=F'
           or value ->> 'interval' is distinct from p_interval
           or value ->> 'source' is distinct from 'futures'
           or (value ? 'provider' and value ->> 'provider' is distinct from 'yfinance')
           or jsonb_typeof(value -> 'rules') is distinct from 'object'
           or jsonb_typeof(value -> 'summary') is distinct from 'object'
           or jsonb_typeof(value -> 'trades') is distinct from 'array'
    ) then
        raise exception 'malformed strategy account row';
    end if;

    select c.symbol, c.interval into v_symbol, v_interval
    from public.strategy_operation_control c
    where c.operation = 'backtest' and c.active_run_id = p_run_id and c.source = v_source
    for update;
    if not found then
        raise exception 'backtest claim is not active for this run';
    end if;
    if v_symbol is distinct from p_symbol or v_interval is distinct from p_interval then
        raise exception 'backtest claim symbol/interval mismatch';
    end if;

    insert into public.strategy_backtests (
        run_id, symbol, interval, source, strategy_id, strategy_name, account, rules,
        summary, trades, assumptions, run_at, candle_count, first_candle,
        last_candle, evaluated_prefixes, analysis_errors,
        excluded_future_candles, excluded_incomplete_candles, error
    )
    select
        p_run_id, p_symbol, p_interval, v_source, x.strategy_id, x.strategy_name, x.account,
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
      and c.source = v_source
      and c.active_run_id = p_run_id;
    if not found then
        raise exception 'backtest claim changed before save';
    end if;
end;
$$;

create or replace function public.save_strategy_scan(
    p_run_id uuid,
    p_symbol text,
    p_interval text,
    p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_now timestamptz := now();
    v_started timestamptz;
    v_seconds integer := case p_interval when '1h' then 3600 when '4h' then 14400 else 0 end;
    v_symbol text;
    v_interval text;
    v_source text := left(p_payload ->> 'source', 100);
    v_latest_time timestamptz;
    v_count integer;
    v_distinct integer;
    v_scan_run_id bigint;
    v_paper jsonb;
    v_cleaned integer := 0;
begin
    if v_seconds = 0 or p_symbol is distinct from 'GC=F' or v_source is distinct from 'futures'
       or jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'invalid futures scan identity or payload';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
    perform public.assert_candle_rows_identity(p_payload -> 'candles', p_symbol, p_interval, v_source);
    perform public.assert_snapshot_rows_identity(p_payload, p_symbol, p_interval, v_source);
    select c.symbol, c.interval into v_symbol, v_interval
    from public.strategy_operation_control c
    where c.operation = 'scan' and c.active_run_id = p_run_id and c.source = v_source
    for update;
    if not found then raise exception 'scan claim is not active for this run'; end if;
    if v_symbol is distinct from p_symbol or v_interval is distinct from p_interval then
        raise exception 'scan claim symbol/interval mismatch';
    end if;

    if jsonb_typeof(p_payload -> 'candles') is distinct from 'array'
       or jsonb_typeof(p_payload -> 'strategy_setups') is distinct from 'array' then
        raise exception 'scan candles and strategy setups are required';
    end if;
    select count(*), count(distinct c.time), max(c.time)
    into v_count, v_distinct, v_latest_time
    from public.strategy_candles_json(p_payload -> 'candles') c;
    if v_count < 1 or v_count > 500 or v_count <> v_distinct then
        raise exception 'scan requires 1–500 unique candles';
    end if;
    if exists (
        select 1 from public.strategy_candles_json(p_payload -> 'candles') c
        where c.time is null or c.time + make_interval(secs => v_seconds) > v_now
           or c.open is null or c.high is null or c.low is null or c.close is null
           or c.open <= 0 or c.high <= 0 or c.low <= 0 or c.close <= 0
           or c.high < c.low or c.high < c.open or c.high < c.close
           or c.low > c.open or c.low > c.close
    ) then
        raise exception 'scan contains an open, future, or invalid candle';
    end if;
    select count(*), count(distinct s.strategy_id) into v_count, v_distinct
    from public.strategy_setups_json(p_payload -> 'strategy_setups') s;
    if v_count <> 9 or v_distinct <> 9 then
        raise exception 'scan requires nine distinct strategy setups';
    end if;
    if exists (
        select 1 from public.strategy_setups_json(p_payload -> 'strategy_setups') s
        where s.signal_time is distinct from v_latest_time
    ) then
        raise exception 'strategy setup and latest candle timestamps differ';
    end if;
    select count(*) into v_count from public.strategy_candles_json(p_payload -> 'candles') c;
    v_started := coalesce((p_payload ->> 'started_at')::timestamptz, v_now);

    -- Legacy writers left forming/future rows in the cache. Remove only stale
    -- or invalid rows for this claimed symbol/interval, in the same transaction
    -- as the validated replacement snapshot; valid older history is retained.
    delete from public.candles c
    where c.symbol = p_symbol and c.interval = p_interval and c.source = v_source
      and (c.time + make_interval(secs => v_seconds) > v_now
           or c.open is null or c.high is null or c.low is null or c.close is null
           or c.open <= 0 or c.high <= 0 or c.low <= 0 or c.close <= 0
           or c.high < c.low or c.high < c.open or c.high < c.close
           or c.low > c.open or c.low > c.close);
    get diagnostics v_cleaned = row_count;
    p_payload := jsonb_set(
        p_payload, '{data_quality}',
        coalesce(p_payload -> 'data_quality', '{}'::jsonb) ||
            jsonb_build_object('removed_stale_cache_rows', v_cleaned),
        true
    );

    insert into public.candles (
        symbol, interval, time, open, high, low, close, volume, source, fetched_at
    )
    select p_symbol, p_interval, c.time, c.open, c.high, c.low, c.close,
           coalesce(c.volume, 0), v_source, v_now
    from public.strategy_candles_json(p_payload -> 'candles') c
    on conflict (symbol, interval, source, time)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do update set
        open = excluded.open, high = excluded.high, low = excluded.low,
        close = excluded.close, volume = excluded.volume,
        source = excluded.source, fetched_at = excluded.fetched_at;

    delete from public.smc_swings where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.bos_choch_events where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.order_blocks where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.fvgs where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.liquidity_zones where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.previous_high_low where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.wave_swings where symbol = p_symbol and interval = p_interval and source = v_source;
    delete from public.signals where symbol = p_symbol and interval = p_interval and source = v_source;

    insert into public.smc_swings (symbol, interval, source, time, direction, level, fetched_at)
    select p_symbol, p_interval, v_source, x.time, x.direction, x.level, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'swings', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, level double precision
    );

    insert into public.bos_choch_events (symbol, interval, source, time, event, direction, level, fetched_at)
    select p_symbol, p_interval, v_source, x.time, x.event, x.direction, x.level, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'bos_choch', '[]'::jsonb)) as x(
        "time" timestamptz, event text, direction text, level double precision
    );

    insert into public.order_blocks (
        symbol, interval, source, time, type, top, bottom, ob_volume, percentage, active, fetched_at
    )
    select p_symbol, p_interval, v_source, x.time, x.type, x.top, x.bottom,
           x.ob_volume, x.percentage, coalesce(x.active, true), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'order_blocks', '[]'::jsonb)) as x(
        "time" timestamptz, "type" text, top double precision, bottom double precision,
        ob_volume double precision, percentage double precision, active boolean
    );

    insert into public.fvgs (symbol, interval, source, time, direction, top, bottom, mitigated, fetched_at)
    select p_symbol, p_interval, v_source, x.time, x.direction, x.top, x.bottom,
           coalesce(x.mitigated, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'fvgs', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, top double precision,
        bottom double precision, mitigated boolean
    );

    insert into public.liquidity_zones (symbol, interval, source, time, direction, level, swept, fetched_at)
    select p_symbol, p_interval, v_source, x.time, x.direction, x.level, coalesce(x.swept, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'liquidity_zones', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, level double precision, swept boolean
    );

    insert into public.previous_high_low (
        symbol, interval, source, time, previous_high, previous_low, broken_high, broken_low, fetched_at
    )
    select p_symbol, p_interval, v_source, x.time, x.previous_high, x.previous_low,
           coalesce(x.broken_high, false), coalesce(x.broken_low, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'previous_high_low', '[]'::jsonb)) as x(
        "time" timestamptz, previous_high double precision, previous_low double precision,
        broken_high boolean, broken_low boolean
    );

    insert into public.wave_swings (symbol, interval, source, time, direction, price, rsi, exhaustion, fetched_at)
    select p_symbol, p_interval, v_source, x.time, x.direction, x.price, x.rsi,
           coalesce(x.exhaustion, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'waves', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, price double precision,
        rsi double precision, exhaustion boolean
    );

    insert into public.signals (
        symbol, interval, source, time, type, direction, message, confluence,
        event_id, event_time, fetched_at
    )
    select p_symbol, p_interval, v_source, x.time, x.type, x.direction, x.message,
           x.confluence, x.event_id, x.event_time, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'signals', '[]'::jsonb)) as x(
        "time" timestamptz, "type" text, direction text, message text,
        confluence jsonb, event_id text, event_time timestamptz
    );

    v_paper := public.sync_paper_positions(
        p_symbol, p_interval, p_payload -> 'candles', p_payload -> 'strategy_setups', v_now
    );

    insert into public.scan_runs (
        symbol, interval, operation_run_id, status, data_rows, source, error, started_at, finished_at,
        momentum, wave_direction, exhaustion, latest_close, strategy_setups, data_quality
    ) values (
        p_symbol, p_interval, p_run_id, 'ok', v_count, v_source, null, v_started, v_now,
        p_payload -> 'momentum', p_payload ->> 'wave_direction', p_payload -> 'exhaustion',
        nullif(p_payload ->> 'latest_close', '')::double precision,
        p_payload -> 'strategy_setups', p_payload -> 'data_quality'
    )
    returning id into v_scan_run_id;

    insert into public.cache_meta (symbol, interval, last_fetched_at, rows, source)
    values (p_symbol, p_interval, v_now, v_count, v_source)
    on conflict (symbol, interval, source)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do update set
        last_fetched_at = excluded.last_fetched_at,
        rows = excluded.rows,
        source = excluded.source;

    update public.strategy_operation_control c
    set active_run_id = null, last_completed_at = v_now,
        last_status = 'ok', last_error = null, updated_at = v_now
    where c.operation = 'scan' and c.symbol = p_symbol
      and c.interval = p_interval and c.source = v_source and c.active_run_id = p_run_id;
    if not found then raise exception 'scan claim changed before save'; end if;

    return jsonb_build_object(
        'ok', true, 'scanRunId', v_scan_run_id, 'rows', v_count, 'paper', v_paper
    );
end;
$$;

create or replace function public.save_spot_scan(
    p_run_id uuid,
    p_symbol text,
    p_interval text,
    p_payload jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_now timestamptz := now();
    v_started timestamptz;
    v_seconds integer := case p_interval when '1h' then 3600 when '4h' then 14400 else 0 end;
    v_symbol text;
    v_interval text;
    v_source text := left(p_payload ->> 'source', 100);
    v_count integer;
    v_distinct integer;
    v_scan_run_id bigint;
    v_cleaned integer := 0;
begin
    if v_seconds = 0 or p_symbol is distinct from 'XAU/USD' or v_source is distinct from 'spot'
       or jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'invalid spot scan identity or payload';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
    perform public.assert_candle_rows_identity(p_payload -> 'candles', p_symbol, p_interval, v_source);
    perform public.assert_snapshot_rows_identity(p_payload, p_symbol, p_interval, v_source);

    select c.symbol, c.interval into v_symbol, v_interval
    from public.strategy_operation_control c
    where c.operation = 'scan' and c.active_run_id = p_run_id and c.source = v_source
    for update;
    if not found then raise exception 'spot scan claim is not active for this run'; end if;
    if v_symbol is distinct from p_symbol or v_interval is distinct from p_interval then
        raise exception 'spot scan claim symbol/interval mismatch';
    end if;

    if jsonb_typeof(p_payload -> 'candles') is distinct from 'array' then
        raise exception 'spot scan candles are required';
    end if;
    select count(*), count(distinct c.time)
    into v_count, v_distinct
    from public.strategy_candles_json(p_payload -> 'candles') c;
    if v_count < 1 or v_count > 500 or v_count <> v_distinct then
        raise exception 'spot scan requires 1–500 unique candles';
    end if;
    if exists (
        select 1 from public.strategy_candles_json(p_payload -> 'candles') c
        where c.time is null or c.time + make_interval(secs => v_seconds) > v_now
           or c.open is null or c.high is null or c.low is null or c.close is null
           or c.open <= 0 or c.high <= 0 or c.low <= 0 or c.close <= 0
           or c.high < c.low or c.high < c.open or c.high < c.close
           or c.low > c.open or c.low > c.close
    ) then
        raise exception 'spot scan contains an open, future, or invalid candle';
    end if;

    v_started := coalesce((p_payload ->> 'started_at')::timestamptz, v_now);

    -- Remove only stale/invalid rows for this claimed spot interval. Valid
    -- older history is retained, and the cleanup is atomic with the snapshot.
    delete from public.candles c
    where c.symbol = p_symbol and c.interval = p_interval and c.source = v_source
      and (c.time + make_interval(secs => v_seconds) > v_now
           or c.open is null or c.high is null or c.low is null or c.close is null
           or c.open <= 0 or c.high <= 0 or c.low <= 0 or c.close <= 0
           or c.high < c.low or c.high < c.open or c.high < c.close
           or c.low > c.open or c.low > c.close);
    get diagnostics v_cleaned = row_count;
    p_payload := jsonb_set(
        p_payload, '{data_quality}',
        coalesce(p_payload -> 'data_quality', '{}'::jsonb) ||
            jsonb_build_object('removed_stale_cache_rows', v_cleaned),
        true
    );

    insert into public.candles (
        symbol, interval, time, open, high, low, close, volume, source, fetched_at
    )
    select p_symbol, p_interval, c.time, c.open, c.high, c.low, c.close,
           coalesce(c.volume, 0), 'spot', v_now
    from public.strategy_candles_json(p_payload -> 'candles') c
    on conflict (symbol, interval, source, time)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do update set
        open = excluded.open, high = excluded.high, low = excluded.low,
        close = excluded.close, volume = excluded.volume,
        source = excluded.source, fetched_at = excluded.fetched_at;

    delete from public.smc_swings where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.bos_choch_events where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.order_blocks where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.fvgs where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.liquidity_zones where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.previous_high_low where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.wave_swings where symbol = p_symbol and interval = p_interval and source = 'spot';
    delete from public.signals where symbol = p_symbol and interval = p_interval and source = 'spot';

    insert into public.smc_swings (symbol, interval, source, time, direction, level, fetched_at)
    select p_symbol, p_interval, 'spot', x.time, x.direction, x.level, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'swings', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, level double precision
    );

    insert into public.bos_choch_events (symbol, interval, source, time, event, direction, level, fetched_at)
    select p_symbol, p_interval, 'spot', x.time, x.event, x.direction, x.level, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'bos_choch', '[]'::jsonb)) as x(
        "time" timestamptz, event text, direction text, level double precision
    );

    insert into public.order_blocks (
        symbol, interval, source, time, type, top, bottom, ob_volume, percentage, active, fetched_at
    )
    select p_symbol, p_interval, 'spot', x.time, x.type, x.top, x.bottom,
           x.ob_volume, x.percentage, coalesce(x.active, true), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'order_blocks', '[]'::jsonb)) as x(
        "time" timestamptz, "type" text, top double precision, bottom double precision,
        ob_volume double precision, percentage double precision, active boolean
    );

    insert into public.fvgs (symbol, interval, source, time, direction, top, bottom, mitigated, fetched_at)
    select p_symbol, p_interval, 'spot', x.time, x.direction, x.top, x.bottom,
           coalesce(x.mitigated, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'fvgs', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, top double precision,
        bottom double precision, mitigated boolean
    );

    insert into public.liquidity_zones (symbol, interval, source, time, direction, level, swept, fetched_at)
    select p_symbol, p_interval, 'spot', x.time, x.direction, x.level, coalesce(x.swept, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'liquidity_zones', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, level double precision, swept boolean
    );

    insert into public.previous_high_low (
        symbol, interval, source, time, previous_high, previous_low, broken_high, broken_low, fetched_at
    )
    select p_symbol, p_interval, 'spot', x.time, x.previous_high, x.previous_low,
           coalesce(x.broken_high, false), coalesce(x.broken_low, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'previous_high_low', '[]'::jsonb)) as x(
        "time" timestamptz, previous_high double precision, previous_low double precision,
        broken_high boolean, broken_low boolean
    );

    insert into public.wave_swings (symbol, interval, source, time, direction, price, rsi, exhaustion, fetched_at)
    select p_symbol, p_interval, 'spot', x.time, x.direction, x.price, x.rsi,
           coalesce(x.exhaustion, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'waves', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, price double precision,
        rsi double precision, exhaustion boolean
    );

    insert into public.signals (
        symbol, interval, source, time, type, direction, message, confluence,
        event_id, event_time, fetched_at
    )
    select p_symbol, p_interval, 'spot', x.time, x.type, x.direction, x.message,
           x.confluence, x.event_id, x.event_time, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'signals', '[]'::jsonb)) as x(
        "time" timestamptz, "type" text, direction text, message text,
        confluence jsonb, event_id text, event_time timestamptz
    );

    insert into public.scan_runs (
        symbol, interval, status, data_rows, source, error, started_at, finished_at,
        operation_run_id, momentum, wave_direction, exhaustion, latest_close, data_quality
    ) values (
        p_symbol, p_interval, 'ok', v_count, 'spot', null, v_started, v_now,
        p_run_id, p_payload -> 'momentum', p_payload ->> 'wave_direction', p_payload -> 'exhaustion',
        nullif(p_payload ->> 'latest_close', '')::double precision, p_payload -> 'data_quality'
    )
    returning id into v_scan_run_id;

    insert into public.cache_meta (symbol, interval, last_fetched_at, rows, source)
    values (p_symbol, p_interval, v_now, v_count, 'spot')
    on conflict (symbol, interval, source)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do update set
        last_fetched_at = excluded.last_fetched_at,
        rows = excluded.rows,
        source = excluded.source;

    update public.strategy_operation_control c
    set active_run_id = null, last_completed_at = v_now,
        last_status = 'ok', last_error = null, updated_at = v_now
    where c.operation = 'scan' and c.symbol = p_symbol
      and c.interval = p_interval and c.source = v_source and c.active_run_id = p_run_id;
    if not found then raise exception 'spot scan claim changed before save'; end if;

    return jsonb_build_object('ok', true, 'scanRunId', v_scan_run_id, 'rows', v_count);
end;
$$;

create or replace function public.sync_paper_positions(
    p_symbol text,
    p_interval text,
    p_candles jsonb,
    p_setups jsonb,
    p_now timestamptz default now()
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_now timestamptz := coalesce(p_now, now());
    v_seconds integer := case p_interval when '1h' then 3600 when '4h' then 14400 else 0 end;
    v_latest_time timestamptz;
    v_latest_close double precision;
    v_first_time timestamptz;
    v_journal_latest timestamptz;
    v_expected timestamptz;
    v_first_later timestamptz;
    v_count integer;
    v_distinct integer;
    v_position public.paper_positions%rowtype;
    v_account public.paper_accounts%rowtype;
    v_active record;
    v_setup record;
    v_candle record;
    v_entry record;
    v_original_status text;
    v_active_id bigint;
    v_position_id bigint;
    v_direction integer;
    v_entry_price double precision;
    v_stop_distance double precision;
    v_stop_price double precision;
    v_target_price double precision;
    v_quantity double precision;
    v_risk_amount double precision;
    v_raw_exit double precision;
    v_exit_price double precision;
    v_price_delta double precision;
    v_pnl double precision;
    v_pnl_r double precision;
    v_reason text;
    v_gap_stop boolean;
    v_gap_target boolean;
    v_stop_hit boolean;
    v_target_hit boolean;
    v_activated boolean;
    v_closed boolean;
    v_expired boolean;
    v_marked boolean;
    v_inserted integer := 0;
    v_activated_count integer := 0;
    v_closed_count integer := 0;
    v_expired_count integer := 0;
    v_rejected integer := 0;
    v_invalid integer := 0;
    v_pending integer;
    v_open integer;
    v_source text := 'futures';
begin
    if p_symbol is distinct from 'GC=F' or v_seconds = 0 then
        raise exception 'invalid paper journal symbol/interval/source';
    end if;
    perform public.assert_market_identity(p_symbol, v_source);
    perform public.assert_candle_rows_identity(p_candles, p_symbol, p_interval, v_source);
    if jsonb_typeof(p_candles) is distinct from 'array' or jsonb_typeof(p_setups) is distinct from 'array' then
        raise exception 'paper candles and setups must be JSON arrays';
    end if;

    -- Serialize journal writers before reading state or transitioning rows.
    perform pg_advisory_xact_lock(hashtext(p_symbol || '|' || p_interval || '|paper-journal'));
    select min(c.time), max(c.time), count(*), count(distinct c.time)
    into v_first_time, v_latest_time, v_count, v_distinct
    from public.strategy_candles_json(p_candles) c;
    if v_latest_time is null or v_count < 1 or v_count > 500 then
        raise exception 'paper journal requires 1–500 closed candles';
    end if;
    if v_count <> v_distinct then
        raise exception 'paper journal received duplicate candle timestamps';
    end if;
    select c.close into v_latest_close
    from public.strategy_candles_json(p_candles) c
    where c.time = v_latest_time;
    if exists (
        select 1 from public.strategy_candles_json(p_candles) c
        where c.time is null
           or c.time + make_interval(secs => v_seconds) > v_now
           or c.open is null or c.high is null or c.low is null or c.close is null
           or c.open <= 0 or c.high <= 0 or c.low <= 0 or c.close <= 0
           or c.high < c.low
           or c.high < c.open or c.high < c.close
           or c.low > c.open or c.low > c.close
    ) then
        raise exception 'paper journal received an open, future, or invalid candle';
    end if;

    select count(*), count(distinct s.strategy_id) into v_count, v_distinct
    from public.strategy_setups_json(p_setups) s;
    if v_count <> 9 or v_distinct <> 9 then
        raise exception 'exactly nine distinct paper setups are required';
    end if;
    with expected(strategy_id, strategy_name, account) as (
        values
            ('direction-baseline', 'Direction Baseline', 1),
            ('two-of-three', '2/3 Agreement', 2),
            ('full-confluence', 'Full 3/3', 3),
            ('full-momentum', '3/3 + Momentum', 4),
            ('two-momentum', '2/3 + Momentum', 5),
            ('full-ema', '3/3 + EMA Trend', 6),
            ('full-rsi', '3/3 + RSI Filter', 7),
            ('two-ema-rsi', '2/3 + Trend Filters', 8),
            ('strict-all', 'Strict Pullback', 9)
    )
    select count(*) into v_count
    from expected e
    join public.strategy_setups_json(p_setups) s
      on s.strategy_id = e.strategy_id and s.strategy_name = e.strategy_name and s.account = e.account;
    if v_count <> 9 then
        raise exception 'paper setups do not match the nine known account IDs/names/numbers';
    end if;
    if exists (
        select 1 from public.strategy_setups_json(p_setups) s
        where s.signal_time is distinct from v_latest_time
    ) then
        raise exception 'every paper setup must match the latest closed candle';
    end if;
    if exists (
        select 1 from public.strategy_setups_json(p_setups) s
        where coalesce(s.valid, false) and (
            s.strategy_name is null or length(s.strategy_name) = 0
            or s.direction not in ('bullish','bearish') or s.direction is null
            or s.atr is null or not (s.atr > 0 and s.atr < 'Infinity'::double precision)
            or s.stop_atrs is distinct from 1.5 or s.target_r is distinct from 2.0
            or s.entry_reference is null or abs(s.entry_reference - v_latest_close) > greatest(0.001, abs(v_latest_close) * 0.00000001)
            or s.setup_key is null or length(s.setup_key) = 0
            or s.signal_fingerprint is null or length(s.signal_fingerprint) = 0
            or jsonb_typeof(s.confluence) is distinct from 'object'
            or jsonb_typeof(s.rules) is distinct from 'object'
            or coalesce(s.rules ->> 'id', '') <> s.strategy_id
        )
    ) then
        raise exception 'valid paper setup has invalid execution fields';
    end if;

    select max(greatest(
        coalesce(p.last_evaluated_time, 'epoch'::timestamptz),
        coalesce(p.exit_time, 'epoch'::timestamptz)
    )) into v_journal_latest
    from public.paper_positions p
    where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source;
    if v_journal_latest is not null and v_latest_time < v_journal_latest then
        raise exception 'stale paper journal snapshot';
    end if;
    if exists (
        select 1 from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source and p.status in ('pending','open')
          and (p.signal_time > v_latest_time or p.entry_time > v_latest_time)
    ) then
        raise exception 'active paper position is newer than the journal snapshot';
    end if;
    if exists (
        select 1 from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source and p.status = 'pending'
          and p.signal_time < v_first_time
          and not exists (
              select 1 from public.strategy_candles_json(p_candles) c
              where c.time = p.signal_time + make_interval(secs => v_seconds)
          )
    ) then
        raise exception 'pending paper history is truncated; refusing to expire or activate blindly';
    end if;
    if exists (
        select 1 from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source and p.status = 'open'
          and (
              (p.last_evaluated_time is null and p.entry_time < v_first_time)
              or (
                  p.last_evaluated_time is not null
                  and p.last_evaluated_time < v_first_time
                  and v_latest_time > p.last_evaluated_time
              )
          )
    ) then
        raise exception 'open paper history is truncated; refusing to skip unevaluated candles';
    end if;

    for v_setup in select * from public.strategy_setups_json(p_setups) s loop
        insert into public.paper_accounts (symbol, interval, source, strategy_id, updated_at)
        values (p_symbol, p_interval, v_source, v_setup.strategy_id, v_now)
        on conflict (symbol, interval, source, strategy_id)
        where (symbol = 'GC=F' and source = 'futures')
         or (symbol = 'XAU/USD' and source = 'spot') do nothing;
    end loop;

    -- Activate/mark/close existing positions first. Account then position lock
    -- order serializes every writer and prevents duplicate transition events.
    for v_active in
        select p.id, p.strategy_id from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source
          and p.status in ('pending','open')
        order by p.strategy_id, p.signal_time, p.id
    loop
        select * into v_account from public.paper_accounts a
        where a.symbol = p_symbol and a.interval = p_interval and a.source = v_source and a.strategy_id = v_active.strategy_id
        for update;
        if not found then raise exception 'missing paper account state'; end if;
        select * into v_position from public.paper_positions p where p.id = v_active.id and p.source = v_source for update;
        v_original_status := v_position.status;
        v_activated := false;
        v_closed := false;
        v_expired := false;
        v_marked := false;
        v_direction := case v_position.direction when 'bullish' then 1 when 'bearish' then -1 else 0 end;
        if v_direction = 0 then raise exception 'invalid paper position direction'; end if;

        if v_position.status = 'pending' then
            v_expected := v_position.signal_time + make_interval(secs => v_seconds);
            select * into v_entry from public.strategy_candles_json(p_candles) c where c.time = v_expected;
            if found then
                if v_account.realized_equity <= 0 then
                    v_position.status := 'expired';
                    v_position.exit_reason := 'nonpositive-equity';
                    v_position.last_evaluated_time := v_expected;
                    v_expired := true;
                    v_expired_count := v_expired_count + 1;
                else
                    v_entry_price := v_entry.open * (1 + v_direction * 0.0002);
                    v_stop_distance := v_position.stop_atrs * v_position.atr;
                    v_stop_price := v_entry_price - v_direction * v_stop_distance;
                    v_target_price := v_entry_price + v_direction * v_stop_distance * v_position.target_r;
                    v_risk_amount := v_account.realized_equity * 0.01;
                    if v_entry_price <= 0 or v_stop_price <= 0 or v_target_price <= 0
                       or v_stop_distance <= 0 or v_position.atr <= 0
                       or v_position.stop_atrs is distinct from 1.5 or v_position.target_r is distinct from 2.0 then
                        raise exception 'invalid paper position execution levels';
                    end if;
                    -- Entry slippage is embedded in entry and derived stop;
                    -- include only the adverse exit slippage on the stop.
                    v_quantity := v_risk_amount / greatest(v_stop_distance + v_stop_price * 0.0002, 1e-12);
                    if v_quantity is null or not (v_quantity > 0 and v_quantity < 'Infinity'::double precision) then
                        raise exception 'invalid paper position sizing';
                    end if;
                    v_position.status := 'open';
                    v_position.entry_time := v_entry.time;
                    v_position.entry_price := v_entry_price;
                    v_position.stop_price := v_stop_price;
                    v_position.target_price := v_target_price;
                    v_position.quantity := v_quantity;
                    v_position.equity_before := v_account.realized_equity;
                    v_position.risk_amount := v_risk_amount;
                    v_position.last_evaluated_time := null;
                    v_position.mark_price := v_entry.open;
                    v_activated := true;
                    v_activated_count := v_activated_count + 1;
                end if;
            else
                select min(c.time) into v_first_later
                from public.strategy_candles_json(p_candles) c
                where c.time > v_position.signal_time;
                -- The latest closed candle must be the one after the expected
                -- entry candle. A later snapshot proves the immediate entry
                -- interval elapsed without activation, but must not move the
                -- deterministic expiry to an arbitrary later observation.
                if v_first_later is not null and v_first_later > v_expected
                   and v_latest_time >= v_expected + make_interval(secs => v_seconds) then
                    v_position.status := 'expired';
                    v_position.exit_reason := 'missing-immediate-next-candle';
                    v_position.last_evaluated_time := v_expected;
                    v_expired := true;
                    v_expired_count := v_expired_count + 1;
                end if;
            end if;
        end if;

        if v_position.status = 'open' then
            if v_position.entry_time is null or v_position.entry_price is null
               or v_position.stop_price is null or v_position.target_price is null
               or v_position.quantity is null then
                raise exception 'open paper position is missing execution fields';
            end if;
            if v_position.last_evaluated_time is null and not exists (
                select 1 from public.strategy_candles_json(p_candles) c where c.time = v_position.entry_time
            ) then
                raise exception 'open position entry candle is missing from history';
            end if;
            v_stop_distance := v_position.stop_atrs * v_position.atr;
            for v_candle in
                select * from public.strategy_candles_json(p_candles) c
                where c.time >= v_position.entry_time
                  and (v_position.last_evaluated_time is null or c.time > v_position.last_evaluated_time)
                order by c.time
            loop
                v_gap_stop := case when v_direction = 1 then v_candle.open <= v_position.stop_price
                                   else v_candle.open >= v_position.stop_price end;
                v_gap_target := case when v_direction = 1 then v_candle.open >= v_position.target_price
                                     else v_candle.open <= v_position.target_price end;
                v_stop_hit := case when v_direction = 1 then v_candle.low <= v_position.stop_price
                                   else v_candle.high >= v_position.stop_price end;
                v_target_hit := case when v_direction = 1 then v_candle.high >= v_position.target_price
                                     else v_candle.low <= v_position.target_price end;
                v_raw_exit := null;
                v_reason := null;
                if v_gap_stop then
                    v_raw_exit := v_candle.open; v_reason := 'gap-stop';
                elsif v_gap_target then
                    v_raw_exit := v_candle.open; v_reason := 'gap-target';
                elsif v_stop_hit and v_target_hit then
                    v_raw_exit := v_position.stop_price; v_reason := 'stop';
                elsif v_stop_hit then
                    v_raw_exit := v_position.stop_price; v_reason := 'stop';
                elsif v_target_hit then
                    v_raw_exit := v_position.target_price; v_reason := 'target';
                end if;

                if v_raw_exit is null then
                    v_position.mark_price := v_candle.close;
                    v_position.last_evaluated_time := v_candle.time;
                    v_marked := true;
                    continue;
                end if;

                v_exit_price := v_raw_exit * (1 - v_direction * 0.0002);
                v_price_delta := v_direction * (v_exit_price - v_position.entry_price);
                v_pnl := v_price_delta * v_position.quantity;
                v_pnl_r := v_price_delta / v_stop_distance;
                v_position.status := 'closed';
                v_position.exit_time := v_candle.time;
                v_position.exit_price := v_exit_price;
                v_position.exit_reason := v_reason;
                v_position.pnl := v_pnl;
                v_position.pnl_r := v_pnl_r;
                v_position.mark_price := v_candle.close;
                v_position.last_evaluated_time := v_candle.time;
                update public.paper_accounts a
                set realized_equity = a.realized_equity + v_pnl,
                    closed_trades = a.closed_trades + 1,
                    updated_at = v_now
                where a.symbol = p_symbol and a.interval = p_interval and a.source = v_source and a.strategy_id = v_position.strategy_id;
                v_account.realized_equity := v_account.realized_equity + v_pnl;
                v_account.closed_trades := v_account.closed_trades + 1;
                v_closed := true;
                v_closed_count := v_closed_count + 1;
                exit;
            end loop;
        end if;

        if v_activated or v_closed or v_expired or v_marked then
            update public.paper_positions p set
                status = v_position.status,
                entry_time = v_position.entry_time,
                entry_price = v_position.entry_price,
                stop_price = v_position.stop_price,
                target_price = v_position.target_price,
                quantity = v_position.quantity,
                equity_before = v_position.equity_before,
                risk_amount = v_position.risk_amount,
                last_evaluated_time = v_position.last_evaluated_time,
                mark_price = v_position.mark_price,
                exit_time = v_position.exit_time,
                exit_price = v_position.exit_price,
                exit_reason = v_position.exit_reason,
                pnl = v_position.pnl,
                pnl_r = v_position.pnl_r,
                updated_at = v_now
            where p.id = v_position.id and p.source = v_source and p.status = v_original_status;
            if not found then raise exception 'paper position changed concurrently'; end if;

            if v_activated then
                insert into public.paper_position_events (
                    position_id, symbol, source, event_type, event_key, candle_time, price, details
                ) values (
                    v_position.id, p_symbol, v_source, 'activated', v_position.id || ':activated:' || v_position.entry_time,
                    v_position.entry_time, v_position.entry_price,
                    jsonb_build_object('setup_key', v_position.setup_key, 'strategy_id', v_position.strategy_id,
                       'quantity', v_position.quantity, 'equity_before', v_position.equity_before, 'hypothetical', true)
                );
            end if;
            if v_closed then
                insert into public.paper_position_events (
                    position_id, symbol, source, event_type, event_key, candle_time, price, pnl, details
                ) values (
                    v_position.id, p_symbol, v_source, 'closed', v_position.id || ':closed:' || v_position.exit_time,
                    v_position.exit_time, v_position.exit_price, v_position.pnl,
                    jsonb_build_object('setup_key', v_position.setup_key, 'strategy_id', v_position.strategy_id,
                       'reason', v_position.exit_reason, 'hypothetical', true)
                );
            end if;
            if v_expired then
                insert into public.paper_position_events (
                    position_id, symbol, source, event_type, event_key, candle_time, details
                ) values (
                    v_position.id, p_symbol, v_source, 'expired', v_position.id || ':expired:' || coalesce(v_expected, v_first_later), coalesce(v_expected, v_first_later),
                    jsonb_build_object('setup_key', v_position.setup_key, 'strategy_id', v_position.strategy_id,
                       'reason', v_position.exit_reason, 'hypothetical', true)
                );
            end if;
        end if;
    end loop;

    -- Evaluate current setups after transitions, matching walk-forward order.
    for v_setup in select * from public.strategy_setups_json(p_setups) s order by s.account, s.strategy_id loop
        if v_setup.strategy_id is null or v_setup.signal_time is null then
            raise exception 'paper setup is missing strategy_id or signal_time';
        end if;
        if v_setup.signal_time is distinct from v_latest_time then
            v_rejected := v_rejected + 1;
            continue;
        end if;

        select * into v_account from public.paper_accounts a
        where a.symbol = p_symbol and a.interval = p_interval and a.source = v_source and a.strategy_id = v_setup.strategy_id
        for update;
        if not found then raise exception 'missing paper account state for setup'; end if;
        v_active_id := null;
        select p.id into v_active_id from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source and p.strategy_id = v_setup.strategy_id
          and p.status in ('pending','open')
        limit 1;

        if not coalesce(v_setup.valid, false) then
            v_invalid := v_invalid + 1;
            if v_active_id is null then
                update public.paper_accounts a set last_fingerprint = null, updated_at = v_now
                where a.symbol = p_symbol and a.interval = p_interval and a.source = v_source and a.strategy_id = v_setup.strategy_id;
            end if;
            continue;
        end if;
        if v_setup.direction is null or v_setup.direction not in ('bullish','bearish')
           or v_setup.atr is null or not (v_setup.atr > 0 and v_setup.atr < 'Infinity'::double precision)
           or v_setup.stop_atrs is distinct from 1.5 or v_setup.target_r is distinct from 2.0
           or v_setup.entry_reference is null or abs(v_setup.entry_reference - v_latest_close) > greatest(0.001, abs(v_latest_close) * 0.00000001)
           or v_setup.setup_key is null or length(v_setup.setup_key) = 0
           or v_setup.signal_fingerprint is null or length(v_setup.signal_fingerprint) = 0
           or jsonb_typeof(v_setup.confluence) is distinct from 'object'
           or jsonb_typeof(v_setup.rules) is distinct from 'object'
           or coalesce(v_setup.rules ->> 'id', '') <> v_setup.strategy_id then
            raise exception 'valid paper setup has invalid execution fields';
        end if;
        if v_active_id is not null then continue; end if;
        if v_account.last_fingerprint is not distinct from v_setup.signal_fingerprint then continue; end if;
        if v_account.realized_equity <= 0 then
            v_rejected := v_rejected + 1;
            continue;
        end if;

        v_position_id := null;
        insert into public.paper_positions (
            symbol, interval, source, strategy_id, strategy_name, setup_key, signal_fingerprint,
            signal_time, direction, status, confluence, rules, atr, stop_atrs, target_r, updated_at
        ) values (
            p_symbol, p_interval, v_source, v_setup.strategy_id, v_setup.strategy_name, v_setup.setup_key,
            v_setup.signal_fingerprint, v_setup.signal_time, v_setup.direction, 'pending',
            coalesce(v_setup.confluence, '{}'::jsonb), coalesce(v_setup.rules, '{}'::jsonb),
            v_setup.atr, v_setup.stop_atrs, v_setup.target_r, v_now
        )
        on conflict (symbol, interval, source, strategy_id, setup_key)
        where (symbol = 'GC=F' and source = 'futures')
           or (symbol = 'XAU/USD' and source = 'spot') do nothing
        returning id into v_position_id;

        if v_position_id is not null then
            update public.paper_accounts a
            set last_fingerprint = v_setup.signal_fingerprint, updated_at = v_now
            where a.symbol = p_symbol and a.interval = p_interval and a.source = v_source and a.strategy_id = v_setup.strategy_id;
            insert into public.paper_position_events (
                position_id, symbol, source, event_type, event_key, candle_time, details
            ) values (
                v_position_id, p_symbol, v_source, 'setup_recorded', v_position_id || ':setup', v_setup.signal_time,
                jsonb_build_object('setup_key', v_setup.setup_key, 'strategy_id', v_setup.strategy_id, 'hypothetical', true)
            );
            v_inserted := v_inserted + 1;
        else
            update public.paper_accounts a
            set last_fingerprint = coalesce(a.last_fingerprint, v_setup.signal_fingerprint), updated_at = v_now
            where a.symbol = p_symbol and a.interval = p_interval and a.source = v_source and a.strategy_id = v_setup.strategy_id;
        end if;
    end loop;

    select
        count(*) filter (where p.status = 'pending'),
        count(*) filter (where p.status = 'open')
    into v_pending, v_open
    from public.paper_positions p
    where p.symbol = p_symbol and p.interval = p_interval and p.source = v_source;

    return jsonb_build_object(
        'ok', true,
        'inserted', v_inserted,
        'activated', v_activated_count,
        'closed', v_closed_count,
        'expired', v_expired_count,
        'pending', coalesce(v_pending, 0),
        'open', coalesce(v_open, 0),
        'rejectedSetups', v_rejected,
        'invalidSetups', v_invalid,
        'excludedFuture', 0,
        'excludedIncomplete', 0
    );
end;
$$;


revoke all on function public.claim_strategy_scan(text,text,uuid,boolean,integer,integer,integer) from PUBLIC, anon, authenticated;
revoke all on function public.claim_strategy_backtest(text,text,uuid,integer,integer) from PUBLIC, anon, authenticated;
revoke all on function public.finish_strategy_operation(text,text,text,uuid,boolean,text) from PUBLIC, anon, authenticated;
revoke all on function public.save_strategy_scan(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
revoke all on function public.save_spot_scan(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
revoke all on function public.save_strategy_backtest(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
revoke all on function public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz) from PUBLIC, anon, authenticated;
grant execute on function public.claim_strategy_scan(text,text,uuid,boolean,integer,integer,integer) to service_role;
grant execute on function public.claim_strategy_backtest(text,text,uuid,integer,integer) to service_role;
grant execute on function public.finish_strategy_operation(text,text,text,uuid,boolean,text) to service_role;
grant execute on function public.save_strategy_scan(uuid,text,text,jsonb) to service_role;
grant execute on function public.save_spot_scan(uuid,text,text,jsonb) to service_role;
grant execute on function public.save_strategy_backtest(uuid,text,text,jsonb) to service_role;
grant execute on function public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz) to service_role;

-- Rollback considerations: this migration is additive apart from replacing
-- uniqueness/RPC definitions. Before any future rollback, restore the prior
-- definitions from migrations 004, 008, 009, 011, and 013 and remove only the
-- new constraints/triggers/indexes after reviewing dependent rows. Do not use
-- rollback as a historical data correction.
