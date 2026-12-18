-- Atomic pending/open/closed/expired journal transitions, hardened snapshot
-- validation, exact nine-account identity, and round-trip risk sizing.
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
begin
    if p_symbol is null or length(p_symbol) = 0 or length(p_symbol) > 32 or v_seconds = 0 then
        raise exception 'invalid paper journal symbol/interval';
    end if;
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
    where p.symbol = p_symbol and p.interval = p_interval;
    if v_journal_latest is not null and v_latest_time < v_journal_latest then
        raise exception 'stale paper journal snapshot';
    end if;
    if exists (
        select 1 from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.status in ('pending','open')
          and (p.signal_time > v_latest_time or p.entry_time > v_latest_time)
    ) then
        raise exception 'active paper position is newer than the journal snapshot';
    end if;
    if exists (
        select 1 from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.status = 'pending'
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
        where p.symbol = p_symbol and p.interval = p_interval and p.status = 'open'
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
        insert into public.paper_accounts (symbol, interval, strategy_id, updated_at)
        values (p_symbol, p_interval, v_setup.strategy_id, v_now)
        on conflict (symbol, interval, strategy_id) do nothing;
    end loop;

    -- Activate/mark/close existing positions first. Account then position lock
    -- order serializes every writer and prevents duplicate transition events.
    for v_active in
        select p.id, p.strategy_id from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval
          and p.status in ('pending','open')
        order by p.strategy_id, p.signal_time, p.id
    loop
        select * into v_account from public.paper_accounts a
        where a.symbol = p_symbol and a.interval = p_interval and a.strategy_id = v_active.strategy_id
        for update;
        if not found then raise exception 'missing paper account state'; end if;
        select * into v_position from public.paper_positions p where p.id = v_active.id for update;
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
                where a.symbol = p_symbol and a.interval = p_interval and a.strategy_id = v_position.strategy_id;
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
            where p.id = v_position.id and p.status = v_original_status;
            if not found then raise exception 'paper position changed concurrently'; end if;

            if v_activated then
                insert into public.paper_position_events (
                    position_id, event_type, event_key, candle_time, price, details
                ) values (
                    v_position.id, 'activated', v_position.id || ':activated:' || v_position.entry_time,
                    v_position.entry_time, v_position.entry_price,
                    jsonb_build_object('setup_key', v_position.setup_key, 'strategy_id', v_position.strategy_id,
                       'quantity', v_position.quantity, 'equity_before', v_position.equity_before, 'hypothetical', true)
                );
            end if;
            if v_closed then
                insert into public.paper_position_events (
                    position_id, event_type, event_key, candle_time, price, pnl, details
                ) values (
                    v_position.id, 'closed', v_position.id || ':closed:' || v_position.exit_time,
                    v_position.exit_time, v_position.exit_price, v_position.pnl,
                    jsonb_build_object('setup_key', v_position.setup_key, 'strategy_id', v_position.strategy_id,
                       'reason', v_position.exit_reason, 'hypothetical', true)
                );
            end if;
            if v_expired then
                insert into public.paper_position_events (
                    position_id, event_type, event_key, candle_time, details
                ) values (
                    v_position.id, 'expired', v_position.id || ':expired:' || coalesce(v_expected, v_first_later), coalesce(v_expected, v_first_later),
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
        where a.symbol = p_symbol and a.interval = p_interval and a.strategy_id = v_setup.strategy_id
        for update;
        if not found then raise exception 'missing paper account state for setup'; end if;
        v_active_id := null;
        select p.id into v_active_id from public.paper_positions p
        where p.symbol = p_symbol and p.interval = p_interval and p.strategy_id = v_setup.strategy_id
          and p.status in ('pending','open')
        limit 1;

        if not coalesce(v_setup.valid, false) then
            v_invalid := v_invalid + 1;
            if v_active_id is null then
                update public.paper_accounts a set last_fingerprint = null, updated_at = v_now
                where a.symbol = p_symbol and a.interval = p_interval and a.strategy_id = v_setup.strategy_id;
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
            symbol, interval, strategy_id, strategy_name, setup_key, signal_fingerprint,
            signal_time, direction, status, confluence, rules, atr, stop_atrs, target_r, updated_at
        ) values (
            p_symbol, p_interval, v_setup.strategy_id, v_setup.strategy_name, v_setup.setup_key,
            v_setup.signal_fingerprint, v_setup.signal_time, v_setup.direction, 'pending',
            coalesce(v_setup.confluence, '{}'::jsonb), coalesce(v_setup.rules, '{}'::jsonb),
            v_setup.atr, v_setup.stop_atrs, v_setup.target_r, v_now
        )
        on conflict (symbol, interval, strategy_id, setup_key) do nothing
        returning id into v_position_id;

        if v_position_id is not null then
            update public.paper_accounts a
            set last_fingerprint = v_setup.signal_fingerprint, updated_at = v_now
            where a.symbol = p_symbol and a.interval = p_interval and a.strategy_id = v_setup.strategy_id;
            insert into public.paper_position_events (
                position_id, event_type, event_key, candle_time, details
            ) values (
                v_position_id, 'setup_recorded', v_position_id || ':setup', v_setup.signal_time,
                jsonb_build_object('setup_key', v_setup.setup_key, 'strategy_id', v_setup.strategy_id, 'hypothetical', true)
            );
            v_inserted := v_inserted + 1;
        else
            update public.paper_accounts a
            set last_fingerprint = coalesce(a.last_fingerprint, v_setup.signal_fingerprint), updated_at = v_now
            where a.symbol = p_symbol and a.interval = p_interval and a.strategy_id = v_setup.strategy_id;
        end if;
    end loop;

    select
        count(*) filter (where p.status = 'pending'),
        count(*) filter (where p.status = 'open')
    into v_pending, v_open
    from public.paper_positions p
    where p.symbol = p_symbol and p.interval = p_interval;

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

revoke all on function public.strategy_candles_json(jsonb) from PUBLIC, anon, authenticated;
revoke all on function public.strategy_setups_json(jsonb) from PUBLIC, anon, authenticated;
revoke all on function public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz) from PUBLIC, anon, authenticated;
grant execute on function public.strategy_candles_json(jsonb) to service_role;
grant execute on function public.strategy_setups_json(jsonb) to service_role;
grant execute on function public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz) to service_role;
