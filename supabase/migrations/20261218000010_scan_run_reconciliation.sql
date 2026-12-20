-- Atomic market-cache snapshot + ongoing paper journal + freshness marker.
-- Reconcile each successful/error scan row to its claimed operation run ID.
-- A failure in any part rolls back the whole scan for this interval.

alter table public.signals add column if not exists event_id text;
alter table public.signals add column if not exists event_time timestamptz;
create index if not exists signals_event_identity_idx
    on public.signals (symbol, interval, event_id, time desc);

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
    v_source text := coalesce(left(p_payload ->> 'source', 100), 'yfinance');
    v_latest_time timestamptz;
    v_count integer;
    v_distinct integer;
    v_scan_run_id bigint;
    v_paper jsonb;
begin
    if v_seconds = 0 or jsonb_typeof(p_payload) is distinct from 'object' then
        raise exception 'invalid scan payload';
    end if;
    select c.symbol, c.interval into v_symbol, v_interval
    from public.strategy_operation_control c
    where c.operation = 'scan' and c.active_run_id = p_run_id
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

    insert into public.candles (
        symbol, interval, time, open, high, low, close, volume, source, fetched_at
    )
    select p_symbol, p_interval, c.time, c.open, c.high, c.low, c.close,
           coalesce(c.volume, 0), v_source, v_now
    from public.strategy_candles_json(p_payload -> 'candles') c
    on conflict (symbol, interval, time) do update set
        open = excluded.open, high = excluded.high, low = excluded.low,
        close = excluded.close, volume = excluded.volume,
        source = excluded.source, fetched_at = excluded.fetched_at;

    delete from public.smc_swings where symbol = p_symbol and interval = p_interval;
    delete from public.bos_choch_events where symbol = p_symbol and interval = p_interval;
    delete from public.order_blocks where symbol = p_symbol and interval = p_interval;
    delete from public.fvgs where symbol = p_symbol and interval = p_interval;
    delete from public.liquidity_zones where symbol = p_symbol and interval = p_interval;
    delete from public.previous_high_low where symbol = p_symbol and interval = p_interval;
    delete from public.wave_swings where symbol = p_symbol and interval = p_interval;
    delete from public.signals where symbol = p_symbol and interval = p_interval;

    insert into public.smc_swings (symbol, interval, time, direction, level, fetched_at)
    select p_symbol, p_interval, x.time, x.direction, x.level, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'swings', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, level double precision
    );

    insert into public.bos_choch_events (symbol, interval, time, event, direction, level, fetched_at)
    select p_symbol, p_interval, x.time, x.event, x.direction, x.level, v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'bos_choch', '[]'::jsonb)) as x(
        "time" timestamptz, event text, direction text, level double precision
    );

    insert into public.order_blocks (
        symbol, interval, time, type, top, bottom, ob_volume, percentage, active, fetched_at
    )
    select p_symbol, p_interval, x.time, x.type, x.top, x.bottom,
           x.ob_volume, x.percentage, coalesce(x.active, true), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'order_blocks', '[]'::jsonb)) as x(
        "time" timestamptz, "type" text, top double precision, bottom double precision,
        ob_volume double precision, percentage double precision, active boolean
    );

    insert into public.fvgs (symbol, interval, time, direction, top, bottom, mitigated, fetched_at)
    select p_symbol, p_interval, x.time, x.direction, x.top, x.bottom,
           coalesce(x.mitigated, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'fvgs', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, top double precision,
        bottom double precision, mitigated boolean
    );

    insert into public.liquidity_zones (symbol, interval, time, direction, level, swept, fetched_at)
    select p_symbol, p_interval, x.time, x.direction, x.level, coalesce(x.swept, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'liquidity_zones', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, level double precision, swept boolean
    );

    insert into public.previous_high_low (
        symbol, interval, time, previous_high, previous_low, broken_high, broken_low, fetched_at
    )
    select p_symbol, p_interval, x.time, x.previous_high, x.previous_low,
           coalesce(x.broken_high, false), coalesce(x.broken_low, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'previous_high_low', '[]'::jsonb)) as x(
        "time" timestamptz, previous_high double precision, previous_low double precision,
        broken_high boolean, broken_low boolean
    );

    insert into public.wave_swings (symbol, interval, time, direction, price, rsi, exhaustion, fetched_at)
    select p_symbol, p_interval, x.time, x.direction, x.price, x.rsi,
           coalesce(x.exhaustion, false), v_now
    from jsonb_to_recordset(coalesce(p_payload -> 'waves', '[]'::jsonb)) as x(
        "time" timestamptz, direction text, price double precision,
        rsi double precision, exhaustion boolean
    );

    insert into public.signals (
        symbol, interval, time, type, direction, message, confluence,
        event_id, event_time, fetched_at
    )
    select p_symbol, p_interval, x.time, x.type, x.direction, x.message,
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
    on conflict (symbol, interval) do update set
        last_fetched_at = excluded.last_fetched_at,
        rows = excluded.rows,
        source = excluded.source;

    update public.strategy_operation_control c
    set active_run_id = null, last_completed_at = v_now,
        last_status = 'ok', last_error = null, updated_at = v_now
    where c.operation = 'scan' and c.symbol = p_symbol
      and c.interval = p_interval and c.active_run_id = p_run_id;
    if not found then raise exception 'scan claim changed before save'; end if;

    return jsonb_build_object(
        'ok', true, 'scanRunId', v_scan_run_id, 'rows', v_count, 'paper', v_paper
    );
end;
$$;

revoke all on function public.save_strategy_scan(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
grant execute on function public.save_strategy_scan(uuid,text,text,jsonb) to service_role;
