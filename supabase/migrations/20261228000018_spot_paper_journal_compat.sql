-- Temporary deployment compatibility for the spot paper journal.
--
-- The previous production app can still call save_spot_scan without the nine
-- setup rows while the new Next.js deployment is building. Removing the old
-- guard outright would make those cron calls fail; silently journaling without
-- setups would be worse. This migration therefore preserves the old snapshot
-- behavior only for payloads that do not request the new journal contract.
--
-- New callers set paper_journal_required=true. For them, missing setups raise
-- and roll back the scan. Any payload that does include setups uses the strict
-- sync_paper_positions path. Legacy snapshots are explicitly marked in
-- data_quality.paper_journal_skipped_legacy and return paper.skipped=true.
-- Once the new app is deployed, that marker makes the strict path unambiguous.

do $migration$
declare
    v_definition text;
    v_pattern text;
begin
    select pg_get_functiondef('public.save_spot_scan(uuid,text,text,jsonb)'::regprocedure)
    into v_definition;
    if v_definition is null then
        raise exception 'save_spot_scan is missing; compatibility migration aborted';
    end if;

    -- Remove only the setup half of the previous combined candle/setup guard.
    v_pattern := $$or[[:space:]]+jsonb_typeof[[:space:]]*[(][[:space:]]*p_payload[[:space:]]*->[[:space:]]*'strategy_setups'[[:space:]]*[)][[:space:]]*is[[:space:]]+distinct[[:space:]]+from[[:space:]]*'array'$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan setup guard; compatibility migration aborted';
    end if;
    v_definition := regexp_replace(v_definition, v_pattern, '');

    -- Replace only the journal call, preserving its original arguments.
    v_pattern := $$v_paper[[:space:]]*:=[[:space:]]*public[.]sync_paper_positions[[:space:]]*[(][[:space:]]*p_symbol[[:space:]]*,[[:space:]]*p_interval[[:space:]]*,[[:space:]]*p_payload[[:space:]]*->[[:space:]]*'candles'[[:space:]]*,[[:space:]]*p_payload[[:space:]]*->[[:space:]]*'strategy_setups'[[:space:]]*,[[:space:]]*v_now[[:space:]]*[)][[:space:]]*;$$;
    if (select count(*) from regexp_matches(v_definition, v_pattern, 'g')) <> 1 then
        raise exception 'unexpected save_spot_scan journal call; compatibility migration aborted';
    end if;
    v_definition := regexp_replace(
        v_definition,
        v_pattern,
        $$if jsonb_typeof(p_payload -> 'strategy_setups') = 'array'
           or coalesce(p_payload ->> 'paper_journal_required', 'false') = 'true' then
            if jsonb_typeof(p_payload -> 'strategy_setups') is distinct from 'array' then
                raise exception 'spot paper journal requires strategy setups';
            end if;
            v_paper := public.sync_paper_positions(
                p_symbol, p_interval, p_payload -> 'candles', p_payload -> 'strategy_setups', v_now
            );
        else
            v_paper := jsonb_build_object(
                'ok', false, 'skipped', true,
                'reason', 'legacy payload without paper journaling'
            );
            p_payload := jsonb_set(
                p_payload, '{data_quality}',
                coalesce(p_payload -> 'data_quality', '{}'::jsonb) ||
                    jsonb_build_object('paper_journal_skipped_legacy', true),
                true
            );
        end if;$$
    );

    execute v_definition;
end
$migration$;

revoke all on function public.save_spot_scan(uuid,text,text,jsonb) from PUBLIC, anon, authenticated;
grant execute on function public.save_spot_scan(uuid,text,text,jsonb) to service_role;
