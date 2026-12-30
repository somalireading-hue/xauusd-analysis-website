-- XAU/USD spot paper journal, persisted with each atomic spot scan.
--
-- The ongoing A01/A02 desk entries are hypothetical XAU/USD/spot paper trades,
-- not GC=F futures. This migration is forward-only: it does not update, close,
-- delete, or relabel any existing paper position or its execution levels.
--
-- The production database has a later setup-identity migration that is not
-- checked into this repository. To avoid reverting that work, the two PL/pgSQL
-- definitions are read with pg_get_functiondef and changed only at the marked
-- identity/save hooks below. Every replacement is guarded by an exact-match
-- count; unexpected drift aborts the migration instead of being overwritten.
-- The definitions are executed in the same migration transaction as the hooks.

-- Generalize the existing journal function without replacing its setup,
-- activation, stop-first, gap, exit-wick, or best-exit logic.
do $migration$
declare
    v_definition text;
    v_pattern text;
begin
    select pg_get_functiondef(
        'public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz)'::regprocedure
    ) into v_definition;
    if v_definition is null then
        raise exception 'sync_paper_positions is missing; spot journal migration aborted';
    end if;

    v_pattern := $$v_source[[:space:]]+text[[:space:]]*:=[[:space:]]*'futures'[[:space:]]*;$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected sync_paper_positions source declaration; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$v_source text := case p_symbol when 'GC=F' then 'futures' when 'XAU/USD' then 'spot' else null end;$$
    );

    v_pattern := $$if[[:space:]]+p_symbol[[:space:]]+is[[:space:]]+distinct[[:space:]]+from[[:space:]]*'GC=F'[[:space:]]*or[[:space:]]+v_seconds[[:space:]]*=[[:space:]]*0[[:space:]]*then$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected sync_paper_positions market guard; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$if v_source is null or v_seconds = 0 then$$
    );

    execute v_definition;
end
$migration$;

-- Add the spot setup payload and call the now market-aware journal from the
-- existing atomic spot scan. The journal call remains inside save_spot_scan's
-- transaction, so a missing/invalid setup rolls back the whole scan snapshot.
do $migration$
declare
    v_definition text;
    v_pattern text;
begin
    select pg_get_functiondef(
        'public.save_spot_scan(uuid,text,text,jsonb)'::regprocedure
    ) into v_definition;
    if v_definition is null then
        raise exception 'save_spot_scan is missing; spot journal migration aborted';
    end if;

    v_pattern := $$v_cleaned[[:space:]]+integer[[:space:]]*:=[[:space:]]*0[[:space:]]*;$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan declaration; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$v_cleaned integer := 0;
    v_paper jsonb;$$
    );

    v_pattern := $$if[[:space:]]+jsonb_typeof[[:space:]]*[(][[:space:]]*p_payload[[:space:]]*->[[:space:]]*'candles'[[:space:]]*[)][[:space:]]*is[[:space:]]+distinct[[:space:]]+from[[:space:]]*'array'[[:space:]]*then$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan candle guard; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$if jsonb_typeof(p_payload -> 'candles') is distinct from 'array'
           or jsonb_typeof(p_payload -> 'strategy_setups') is distinct from 'array' then$$
    );

    v_pattern := $$insert[[:space:]]+into[[:space:]]+public[.]scan_runs[[:space:]]*[(]$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan scan_runs insert; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$v_paper := public.sync_paper_positions(
        p_symbol, p_interval, p_payload -> 'candles', p_payload -> 'strategy_setups', v_now
    );

    insert into public.scan_runs ($$
    );

    v_pattern := $$latest_close[[:space:]]*,[[:space:]]*data_quality$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan scan_runs columns; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$latest_close, strategy_setups, data_quality$$
    );

    v_pattern := $$nullif[[:space:]]*[(][[:space:]]*p_payload[[:space:]]*->>[[:space:]]*'latest_close'[[:space:]]*,[[:space:]]*''[[:space:]]*[)][[:space:]]*::[[:space:]]*double[[:space:]]+precision[[:space:]]*,[[:space:]]*p_payload[[:space:]]*->[[:space:]]*'data_quality'$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan scan_runs values; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$nullif(p_payload ->> 'latest_close', '')::double precision,
        p_payload -> 'strategy_setups', p_payload -> 'data_quality'$$
    );

    v_pattern := $$'rows'[[:space:]]*,[[:space:]]*v_count[[:space:]]*[)][[:space:]]*;$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan return value; migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$'rows', v_count, 'paper', v_paper);$$
    );

    execute v_definition;
end
$migration$;

revoke all on function public.save_spot_scan(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
revoke all on function public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz) from PUBLIC, anon, authenticated;
grant execute on function public.save_spot_scan(uuid,text,text,jsonb) to service_role;
grant execute on function public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz) to service_role;
