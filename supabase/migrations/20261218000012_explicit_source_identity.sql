-- Source is part of the market identity, not a table-wide default.
-- The previous unapplied spot-default draft could label a GC=F insert as spot.
-- Remove implicit defaults so legacy writers cannot silently relabel a market.
-- Existing rows are deliberately left untouched; readers reject missing or
-- mismatched identities, and all consolidated writers provide source explicitly.

alter table public.candles
    alter column source drop default;

alter table public.scan_runs
    alter column source drop default;

alter table public.cache_meta
    alter column source drop default;
