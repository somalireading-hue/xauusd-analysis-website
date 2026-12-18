-- Indicator columns on scan_runs — the dashboard's HMS/wave panels read these.
alter table public.scan_runs add column if not exists momentum jsonb;
alter table public.scan_runs add column if not exists wave_direction text;
alter table public.scan_runs add column if not exists exhaustion jsonb;
alter table public.scan_runs add column if not exists latest_close double precision;
