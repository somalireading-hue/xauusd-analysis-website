-- The spot dashboard separates paper accounts by market and therefore selects
-- source. The earlier column-level grant predates that column and otherwise
-- returns permission denied even though the read-only RLS policy allows it.
-- Keep the existing least-privilege column grants and add only this read field.
grant select (source) on public.paper_accounts to anon, authenticated;
