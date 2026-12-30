-- Rollbacks for the two Stage 3 migrations. DO NOT apply unless rolling back.
-- Apply a section only if the matching migration was applied.
--
-- Verification performed before approval (2026-12-30, read-only SELECTs
-- against production):
--   * pg_get_functiondef(sync_paper_positions): 18669 chars,
--     md5 1370a26fc2823a3c3654771a7f666057.
--   * All 4 migration anchors occur exactly once in the live definition.
--   * Forward patch simulated in-memory: patched md5 5ec167d184b0ad3f7fef62f9ab77d308.
--   * Inverse patch (this file, section 1) round-trips the patched text back
--     to the original md5 1370a26fc2823a3c3654771a7f666057 exactly.

-- =====================================================================
-- Section 1: rollback 20261230181500_stop_futures_journal_new_entries
-- =====================================================================

-- 1a. Immediate functional rollback (no DDL): re-enable GC=F entries.
update public.strategy_journal_controls
set allow_new_entries = true, updated_at = now()
where symbol = 'GC=F' and source = 'futures';

-- 1b. Full structural rollback: restore the original function body by
--     inverting the four anchored replacements, then drop the control table.
do $$
declare
  v_def text := pg_get_functiondef('public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz)'::regprocedure);
  v_anchor text;
  v_count integer;
begin
  -- Undo 4) new-setup gate.
  v_anchor := 'if v_setup.signal_time is distinct from v_latest_time then v_rejected:=v_rejected+1;continue;end if;if not v_allow_new_entries then v_invalid:=v_invalid+1;continue;end if;';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'rollback anchor 4 found % times', v_count;
  end if;
  v_def := replace(
    v_def, v_anchor,
    'if v_setup.signal_time is distinct from v_latest_time then v_rejected:=v_rejected+1;continue;end if;'
  );

  -- Undo 3) pending activation gate.
  v_anchor := 'if v_position.status=''pending''and v_allow_new_entries then';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'rollback anchor 3 found % times', v_count;
  end if;
  v_def := replace(v_def, v_anchor, 'if v_position.status=''pending''then');

  -- Undo 2) flag load.
  v_anchor := 'perform public.assert_market_identity(p_symbol,v_source);select coalesce((select c.allow_new_entries from public.strategy_journal_controls c where c.symbol=p_symbol and c.source=v_source),true)into v_allow_new_entries;';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'rollback anchor 2 found % times', v_count;
  end if;
  v_def := replace(v_def, v_anchor, 'perform public.assert_market_identity(p_symbol,v_source);');

  -- Undo 1) flag declaration.
  v_anchor := 'v_allow_new_entries boolean;v_source text := case p_symbol';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'rollback anchor 1 found % times', v_count;
  end if;
  v_def := replace(v_def, v_anchor, 'v_source text := case p_symbol');

  execute v_def;
end $$;

drop table if exists public.strategy_journal_controls;

-- =====================================================================
-- Section 2: rollback 20261230193000_spot_backtest_persistence
-- Drops only what the migration added. Saved run rows remain; the app
-- falls back to candle-window-identity dedupe without content_hash.
-- =====================================================================
drop index if exists public.strategy_backtests_content_hash_unique;
drop index if exists public.strategy_backtests_market_run_lookup;

alter table public.strategy_backtests
  drop column if exists content_hash,
  drop column if exists range_start,
  drop column if exists range_end;
