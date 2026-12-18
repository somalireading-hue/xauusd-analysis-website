-- Canonical market data is XAU/USD spot. Change defaults only: existing
-- candles, futures history, and scan records are deliberately left untouched.
-- The Next.js scanner still verifies symbol + source before every write.

alter table public.candles
    alter column source set default 'spot';

alter table public.scan_runs
    alter column source set default 'spot';

alter table public.cache_meta
    alter column source set default 'spot';
