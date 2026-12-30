-- Stop NEW GC=F (futures) forward-journal entries; spot journal unaffected.
--
-- Owner decision (2026-12-30): forward testing is XAU/USD spot only. This
-- migration adds a per-market control flag read by sync_paper_positions:
--   * futures (GC=F): new setups are NOT recorded as pending positions and
--     existing pending positions are NOT activated -> no new futures trades.
--   * spot (XAU/USD): unchanged (allow_new_entries = true).
-- Existing history is preserved. Already-open positions (e.g. ids 41/42) are
-- untouched: the exit loop runs exactly as before and closes them under the
-- existing gap/stop/target rules.
--
-- To re-enable futures entries later:
--   update public.strategy_journal_controls set allow_new_entries = true,
--     updated_at = now() where symbol = 'GC=F' and source = 'futures';
--
-- The function patch below uses anchored string surgery on the current
-- pg_get_functiondef (same technique as 20261228000017) and aborts the whole
-- migration if any anchor is missing or ambiguous, so it can never silently
-- half-apply against a drifted function body.

create table if not exists public.strategy_journal_controls (
  symbol text not null,
  source text not null,
  allow_new_entries boolean not null default true,
  updated_at timestamptz not null default now(),
  primary key (symbol, source)
);

alter table public.strategy_journal_controls enable row level security;
revoke all on public.strategy_journal_controls from anon, authenticated;

insert into public.strategy_journal_controls (symbol, source, allow_new_entries)
values ('GC=F', 'futures', false), ('XAU/USD', 'spot', true)
on conflict (symbol, source) do nothing;

do $$
declare
  v_def text := pg_get_functiondef('public.sync_paper_positions(text,text,jsonb,jsonb,timestamptz)'::regprocedure);
  v_anchor text;
  v_count integer;
begin
  -- 1) Declare the control flag next to v_source.
  v_anchor := 'v_source text := case p_symbol';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'journal guard anchor 1 (declare) found % times', v_count;
  end if;
  v_def := replace(v_def, v_anchor, 'v_allow_new_entries boolean;' || v_anchor);

  -- 2) Load the flag immediately after the market-identity assertion.
  v_anchor := 'perform public.assert_market_identity(p_symbol,v_source);';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'journal guard anchor 2 (load flag) found % times', v_count;
  end if;
  v_def := replace(
    v_def, v_anchor,
    v_anchor || 'select coalesce((select c.allow_new_entries from public.strategy_journal_controls c where c.symbol=p_symbol and c.source=v_source),true)into v_allow_new_entries;'
  );

  -- 3) Pending activation gate. Skipping activation also skips the pending
  --    expiry branch inside the same block; futures pendings simply rest.
  --    The separate open-position exit loop below is NOT gated.
  v_anchor := 'if v_position.status=''pending''then';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'journal guard anchor 3 (activation gate) found % times', v_count;
  end if;
  v_def := replace(v_def, v_anchor, 'if v_position.status=''pending''and v_allow_new_entries then');

  -- 4) New-setup gate: setups presented while disabled are counted invalid
  --    and skipped before any account fingerprint or position write.
  v_anchor := 'if v_setup.signal_time is distinct from v_latest_time then v_rejected:=v_rejected+1;continue;end if;';
  select (length(v_def) - length(replace(v_def, v_anchor, ''))) / length(v_anchor) into v_count;
  if v_count <> 1 then
    raise exception 'journal guard anchor 4 (new-setup gate) found % times', v_count;
  end if;
  v_def := replace(
    v_def, v_anchor,
    v_anchor || 'if not v_allow_new_entries then v_invalid:=v_invalid+1;continue;end if;'
  );

  execute v_def;
end $$;
