-- Spot provider identity: accept the cTrader provider for XAU/USD spot.
--
-- Migration 20261220000014 hard-coded the spot provider as 'twelvedata' in
-- assert_candle_rows_identity / assert_snapshot_rows_identity. Since the
-- cTrader-primary spot change, spot scans send provider='ctrader' candles
-- from cTrader database history, so save_spot_scan raised
-- 'candle row symbol/interval/source/provider does not match the requested
-- market' on every spot save (surfaced in the UI as an unhelpful
-- "[object Object]"; see rpcErrorMessage in lib/scan.ts).
--
-- Fix: for source='spot', accept provider 'ctrader' (primary) and legacy
-- 'twelvedata'. Futures remains strictly 'yfinance'. Symbol/source/interval
-- matching is unchanged, so instruments still cannot be mixed.
-- Applied to the live database 2026-12-25 and verified: ctrader spot and
-- yfinance futures pass; an unknown spot provider still raises.

create or replace function public.assert_candle_rows_identity(
    p_candles jsonb,
    p_symbol text,
    p_interval text,
    p_source text
)
returns void
language plpgsql
immutable
as $$
begin
    perform public.assert_market_identity(p_symbol, p_source);
    if jsonb_typeof(p_candles) is distinct from 'array' then
        raise exception 'candle rows must be a JSON array';
    end if;
    if exists (
        select 1 from jsonb_array_elements(p_candles) as entry(value)
        where entry.value ->> 'symbol' is distinct from p_symbol
           or entry.value ->> 'interval' is distinct from p_interval
           or entry.value ->> 'source' is distinct from p_source
           or (entry.value ? 'provider'
               and not (
                   (p_source = 'futures' and entry.value ->> 'provider' = 'yfinance')
                   or (p_source = 'spot' and entry.value ->> 'provider' in ('ctrader', 'twelvedata'))
               ))
    ) then
        raise exception 'candle row symbol/interval/source/provider does not match the requested market';
    end if;
end;
$$;

create or replace function public.assert_snapshot_rows_identity(
    p_payload jsonb,
    p_symbol text,
    p_interval text,
    p_source text
)
returns void
language plpgsql
immutable
as $$
declare
    v_key text;
begin
    perform public.assert_market_identity(p_symbol, p_source);
    foreach v_key in array array[
        'swings', 'bos_choch', 'order_blocks', 'fvgs', 'liquidity_zones',
        'previous_high_low', 'waves', 'signals'
    ] loop
        if p_payload ? v_key and jsonb_typeof(p_payload -> v_key) is distinct from 'array' then
            raise exception 'snapshot % must be a JSON array', v_key;
        end if;
        if exists (
            select 1 from jsonb_array_elements(coalesce(p_payload -> v_key, '[]'::jsonb)) as entry(value)
            where jsonb_typeof(entry.value) is distinct from 'object'
               or (entry.value ? 'symbol'
                   and entry.value ->> 'symbol' is distinct from p_symbol)
               or (entry.value ? 'interval'
                   and entry.value ->> 'interval' is distinct from p_interval)
               or (entry.value ? 'source'
                   and entry.value ->> 'source' is distinct from p_source)
               or (entry.value ? 'provider'
                   and not (
                       (p_source = 'futures' and entry.value ->> 'provider' = 'yfinance')
                       or (p_source = 'spot' and entry.value ->> 'provider' in ('ctrader', 'twelvedata'))
                   ))
        ) then
            raise exception 'snapshot row identity/provider mismatch for %', v_key;
        end if;
    end loop;
end;
$$;

grant execute on function public.assert_candle_rows_identity(jsonb, text, text, text) to service_role;
grant execute on function public.assert_snapshot_rows_identity(jsonb, text, text, text) to service_role;
