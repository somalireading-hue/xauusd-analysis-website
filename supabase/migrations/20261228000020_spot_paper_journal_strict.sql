-- Finalize the spot paper journal with one strict contract.
--
-- Migration 20261228000018 temporarily kept the old production scanner alive
-- while the new app was building. The new app is now deployed, so remove that
-- compatibility branch: every spot scan must supply a strategy_setups array and
-- must call sync_paper_positions in the same transaction as the snapshot.
--
-- This migration deliberately accepts either the temporary or already-strict
-- function shape. That keeps a fresh migration run valid after 20261228000017
-- and makes this migration safe to apply to the current live database.

do $migration$
declare
    v_definition text;
    v_start integer;
    v_end integer;
    v_candle_guard text := $$if jsonb_typeof(p_payload -> 'candles') is distinct from 'array'$$;
    v_strict_guard text := $$or jsonb_typeof(p_payload -> 'strategy_setups') is distinct from 'array'$$;
begin
    select pg_get_functiondef('public.save_spot_scan(uuid,text,text,jsonb)'::regprocedure)
    into v_definition;
    if v_definition is null then
        raise exception 'save_spot_scan is missing; strict journal migration aborted';
    end if;

    -- Replace only the temporary conditional block, bounded by its first line
    -- and the following scan_runs insert. No execution or identity logic is
    -- replaced, and existing GC=F positions are untouched.
    if strpos(v_definition, $$paper_journal_skipped_legacy$$) > 0 then
        v_start := strpos(v_definition, $$if jsonb_typeof(p_payload -> 'strategy_setups') = 'array'$$);
        v_end := strpos(v_definition, $$insert into public.scan_runs$$);
        if v_start < 1 or v_end <= v_start then
            raise exception 'unexpected temporary journal block; strict migration aborted';
        end if;
        v_definition := left(v_definition, v_start - 1) ||
$$            v_paper := public.sync_paper_positions(
                p_symbol, p_interval, p_payload -> 'candles', p_payload -> 'strategy_setups', v_now
            );

    $$ || substr(v_definition, v_end);
    end if;

    -- Add the setup requirement to the existing candle guard only when the
    -- database is not already strict. The length check prevents a partial or
    -- duplicate replacement if the live definition has drifted.
    if strpos(v_definition, v_strict_guard) = 0 then
        if (length(v_definition) - length(replace(v_definition, v_candle_guard, ''))) <> length(v_candle_guard) then
            raise exception 'unexpected candle guard; strict migration aborted';
        end if;
        v_definition := replace(
            v_definition,
            v_candle_guard,
            v_candle_guard || $$
           or jsonb_typeof(p_payload -> 'strategy_setups') is distinct from 'array'$$
        );
    end if;

    if strpos(v_definition, $$paper_journal_skipped_legacy$$) > 0
       or strpos(v_definition, $$paper_journal_required$$) > 0 then
        raise exception 'temporary journal compatibility remains; strict migration aborted';
    end if;
    if strpos(v_definition, v_strict_guard) = 0
       or strpos(v_definition, $$v_paper := public.sync_paper_positions$$) = 0 then
        raise exception 'strict setup guard or journal call is missing; strict migration aborted';
    end if;

    execute v_definition;
end
$migration$;

revoke all on function public.save_spot_scan(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
grant execute on function public.save_spot_scan(uuid,text,text,jsonb) to service_role;
