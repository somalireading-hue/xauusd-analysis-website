-- Audit remediation: idempotency, retry bounding, and orphan indexing for
-- the cTrader execution mirror (public.broker_executions).
--
-- Addresses the systems-reliability audit findings on `main`:
--   1. Critical: the paper_position_id UNIQUE constraint was enforced only
--      at upsert time (after the broker socket had already sent the order).
--      The engine now claims a paper position with an atomic INSERT ... ON
--      CONFLICT DO NOTHING before any broker mutation; `claim_token` marks
--      the row as owned by one in-flight pass.
--   2. Critical: EXEC_TIMEOUT dropped late fills; `attempts` bounds retries
--      so a timed-out send cannot re-order forever.
--   3. Medium: rows in 'error'/'skipped' are now loaded by the planner and
--      evaluated against `attempts` instead of being invisible.
--
-- Backwards compatible: both columns are nullable-safe defaults; existing
-- rows keep attempts = 0 (they already have broker ids or are terminal).

alter table public.broker_executions
    add column if not exists attempts integer not null default 0,
    add column if not exists claim_token text;

-- Index for orphan sweeps / audit lookups by broker-side position id.
create index if not exists broker_executions_broker_position_idx
    on public.broker_executions (broker_position_id);

comment on column public.broker_executions.attempts is
  'Number of order-send attempts for this paper position. A new-order claim increments it; attempts >= 2 fails the position permanently with MAX_ATTEMPTS_EXCEEDED. Sync actions (leg closes, stop amends, close_remainder) never increment it.';
comment on column public.broker_executions.claim_token is
  'Owns the row for one in-flight pass. Set by the atomic claim before any broker mutation; cleared when the pass finishes (success, skip, or terminal). Stale claims (> 10 minutes) are reclaimable by the next pass.';
