-- Broker execution journal for cTrader demo order mirroring.
--
-- One row per paper position (unique paper_position_id). The execution
-- engine (lib/brokerExec.ts, invoked after spot scans) mirrors activated
-- paper positions onto the cTrader DEMO account through the Open API:
-- dry-run passes record the exact intended orders (status 'pending',
-- mode 'dry_run') and send nothing; live passes record broker ids and
-- mirror scale-out leg closes / stop amendments as the paper journal
-- fills them.
--
-- Safety: this table is service-role only — RLS is enabled with NO anon
-- policies, so broker order/position identifiers are never publicly
-- readable. The application writes only with the service-role key, and
-- only when CTRADER_EXEC_ENABLED=1 (dry-run unless CTRADER_EXEC_DRY_RUN=0).
-- Demo-only enforcement lives in the engine (hardcoded demo host +
-- isLive=false assertion), not in this schema.

create table if not exists public.broker_executions (
    id                  bigint generated always as identity primary key,
    paper_position_id   bigint not null unique
                        references public.paper_positions (id) on delete cascade,
    mode                text not null check (mode in ('dry_run', 'live')),
    status              text not null check (status in ('pending', 'open', 'closed', 'error', 'skipped')),
    side                text,
    broker_order_id     bigint,
    broker_position_id  bigint,
    symbol_id           bigint,
    volume_cents        bigint,
    closed_volume_cents bigint not null default 0,
    entry_price         double precision,
    stop_loss           double precision,
    take_profit         double precision,
    legs_closed         integer not null default 0,
    last_stop_sent      double precision,
    intended_payload    jsonb,
    last_event          jsonb,
    error               text,
    created_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now()
);

alter table public.broker_executions enable row level security;

create index if not exists broker_executions_status_idx
    on public.broker_executions (status);

comment on table public.broker_executions is
  'One row per paper position mirrored (or intended, in dry-run) onto the cTrader demo account via the Open API. Service-role only; no anon policy.';
comment on column public.broker_executions.mode is
  'dry_run = intended orders recorded, nothing sent to the broker. live = real demo orders placed.';
comment on column public.broker_executions.volume_cents is
  'Broker protocol volume in cents (0.01 unit): oz quantity x 100, rounded down to symbol stepVolume.';
comment on column public.broker_executions.intended_payload is
  'Exact planned broker payloads (dry-run) or last sent action set (live), for audit.';
