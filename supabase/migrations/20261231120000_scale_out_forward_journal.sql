-- Scale-out forward journal (PR: timeframe freshness + scale-out exits + Forward Testing tab).
--
-- Adds the scale-out execution state to paper_positions (exit_mode, leg
-- targets, live stop, realized legs) and teaches sync_paper_positions the
-- second exit mode: 50% out at +1R (stop tightens to -0.5R), 25% at +2R
-- (stop to break-even incl. the slippage buffer), 25% runner to +3R or the
-- current stop. Fixed mode (legacy single +2R target) is byte-for-byte the
-- previous behavior for every existing row: exit_mode defaults to 'fixed'
-- and the fixed code paths are untouched.
--
-- Setups carry exit_mode from the Python engine; a missing exit_mode is
-- treated as 'fixed'. Validation accepts (fixed, target_r=2.0) or
-- (scale_out, target_r=3.0) and rejects everything else, mirroring the
-- previous hard requirement of target_r=2.0. Leg fills bank into
-- paper_accounts.realized_equity immediately (closed_trades increments once
-- at final close), matching the Python backtest equity path.
--
-- Prior sync_paper_positions definition md5 (production, pre-migration):
-- 5ec167d184b0ad3f7fef62f9ab77d308. Rollback: ROLLBACK-scaleout-migration.sql
-- restores both functions verbatim and drops the new columns/helper.
--
-- NOTE: apply AFTER merging the accompanying code PR. The code tolerates
-- pre-migration rows (missing exit_mode reads as fixed) but scale_out scans
-- require this migration to be live first.

alter table public.paper_positions
  add column if not exists exit_mode text not null default 'fixed',
  add column if not exists initial_stop_price double precision,
  add column if not exists current_stop_price double precision,
  add column if not exists leg1_target_price double precision,
  add column if not exists leg2_target_price double precision,
  add column if not exists leg3_target_price double precision,
  add column if not exists realized_pnl double precision not null default 0,
  add column if not exists realized_r double precision not null default 0,
  add column if not exists legs jsonb not null default '[]'::jsonb,
  add column if not exists stop_adjustments jsonb not null default '[]'::jsonb;

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'paper_positions_exit_mode_check' and conrelid = 'public.paper_positions'::regclass
  ) then
    alter table public.paper_positions
      add constraint paper_positions_exit_mode_check
      check (exit_mode in ('fixed', 'scale_out'));
  end if;
end $$;

-- strategy_setups_json gains the exit_mode pass-through column. The RETURNS
-- TABLE shape changes, so drop first (plpgsql callers re-resolve at runtime).
drop function if exists public.strategy_setups_json(jsonb);

create or replace function public.strategy_setups_json(p_setups jsonb)
returns table (
    strategy_id text,
    strategy_name text,
    account integer,
    valid boolean,
    reason text,
    direction text,
    signal_time timestamptz,
    setup_key text,
    signal_fingerprint text,
    confluence jsonb,
    confluence_score integer,
    momentum text,
    rsi double precision,
    ema20 double precision,
    ema50 double precision,
    atr double precision,
    entry_reference double precision,
    stop_atrs double precision,
    target_r double precision,
    rules jsonb,
    exit_mode text
)
language sql
stable
set search_path = public, pg_temp
as $$
    select * from jsonb_to_recordset(coalesce(p_setups, '[]'::jsonb)) as x(
        strategy_id text,
        strategy_name text,
        account integer,
        valid boolean,
        reason text,
        direction text,
        signal_time timestamptz,
        setup_key text,
        signal_fingerprint text,
        confluence jsonb,
        confluence_score integer,
        momentum text,
        rsi double precision,
        ema20 double precision,
        ema50 double precision,
        atr double precision,
        entry_reference double precision,
        stop_atrs double precision,
        target_r double precision,
        rules jsonb,
        exit_mode text
    );
$$;

create or replace function public.paper_scale_out_bar(
  p_direction integer,
  p_entry_price double precision,
  p_quantity double precision,
  p_risk_amount double precision,
  p_stop_distance double precision,
  p_open double precision,
  p_high double precision,
  p_low double precision,
  p_close double precision,
  p_time timestamptz,
  p_cur_stop double precision,
  p_leg1_price double precision,
  p_leg2_price double precision,
  p_leg3_price double precision,
  p_legs jsonb,
  p_adjustments jsonb,
  p_realized double precision
)
returns table (
  closed boolean,
  reason text,
  cur_stop double precision,
  legs jsonb,
  adjustments jsonb,
  realized double precision,
  banked double precision,
  mark_price double precision
)
language plpgsql
stable
set search_path = public, pg_temp
as $$
declare
  v_legs jsonb := coalesce(p_legs, '[]'::jsonb);
  v_adj jsonb := coalesce(p_adjustments, '[]'::jsonb);
  v_real double precision := coalesce(p_realized, 0);
  v_banked double precision := 0;
  v_stop double precision := p_cur_stop;
  v_filled double precision := 0;
  v_closed boolean := false;
  v_reason text := null;
  v_leg integer;
  v_legqty double precision;
  v_legprice double precision;
  v_raw double precision;
  v_exit double precision;
  v_pnl double precision;
  v_newstop double precision;
begin
  select coalesce(sum((l->>'quantity')::double precision), 0) into v_filled
  from jsonb_array_elements(v_legs) l;

  if (p_direction = 1 and p_open <= v_stop) or (p_direction = -1 and p_open >= v_stop) then
    -- Gap through the stop in effect: remainder out at the slipped open.
    v_legqty := p_quantity - v_filled;
    v_raw := p_open;
    v_leg := jsonb_array_length(v_legs) + 1;
    v_exit := v_raw * (1 - p_direction * 0.0002);
    v_pnl := p_direction * (v_exit - p_entry_price) * v_legqty;
    v_legs := v_legs || jsonb_build_array(jsonb_build_object(
      'leg', v_leg, 'fraction', case when p_quantity > 0 then v_legqty / p_quantity else 0 end,
      'quantity', v_legqty, 'target_price', null, 'exit_time', p_time,
      'exit_price', v_exit, 'exit_reason', 'gap-stop', 'pnl', v_pnl,
      'pnl_r', case when p_risk_amount > 0 then v_pnl / p_risk_amount else 0 end));
    v_real := v_real + v_pnl; v_banked := v_banked + v_pnl; v_filled := v_filled + v_legqty;
    v_closed := true; v_reason := 'gap-stop';
  else
    -- Legs the open already gaps through fill at the slipped open.
    loop
      v_leg := jsonb_array_length(v_legs) + 1;
      exit when v_leg > 3;
      v_legprice := case v_leg when 1 then p_leg1_price when 2 then p_leg2_price else p_leg3_price end;
      v_legqty := case when v_leg = 3 then p_quantity - v_filled
                       when v_leg = 1 then 0.5 * p_quantity else 0.25 * p_quantity end;
      exit when not ((p_direction = 1 and p_open >= v_legprice) or (p_direction = -1 and p_open <= v_legprice));
      v_raw := p_open;
      v_exit := v_raw * (1 - p_direction * 0.0002);
      v_pnl := p_direction * (v_exit - p_entry_price) * v_legqty;
      v_legs := v_legs || jsonb_build_array(jsonb_build_object(
        'leg', v_leg, 'fraction', case when p_quantity > 0 then v_legqty / p_quantity else 0 end,
        'quantity', v_legqty, 'target_price', v_legprice, 'exit_time', p_time,
        'exit_price', v_exit, 'exit_reason', case when v_leg < 3 then 'gap-target' else 'target' end,
        'pnl', v_pnl, 'pnl_r', case when p_risk_amount > 0 then v_pnl / p_risk_amount else 0 end));
      v_real := v_real + v_pnl; v_banked := v_banked + v_pnl; v_filled := v_filled + v_legqty;
      if v_leg = 3 then v_closed := true; v_reason := 'target'; exit; end if;
      v_newstop := case when v_leg = 1 then p_entry_price - p_direction * 0.5 * p_stop_distance
                        else p_entry_price * (1 + p_direction * 0.0002) end;
      if (p_direction = 1 and v_newstop > v_stop) or (p_direction = -1 and v_newstop < v_stop) then
        v_adj := v_adj || jsonb_build_array(jsonb_build_object(
          'time', p_time, 'from_price', v_stop, 'to_price', v_newstop,
          'reason', case when v_leg = 1 then 'leg1-filled' else 'leg2-filled' end));
        v_stop := v_newstop;
      end if;
    end loop;

    if not v_closed then
      if (p_direction = 1 and p_low <= v_stop) or (p_direction = -1 and p_high >= v_stop) then
        -- Stop first (conservative), remainder out at the stop then in effect.
        v_legqty := p_quantity - v_filled;
        v_raw := v_stop;
        v_leg := jsonb_array_length(v_legs) + 1;
        v_exit := v_raw * (1 - p_direction * 0.0002);
        v_pnl := p_direction * (v_exit - p_entry_price) * v_legqty;
        v_legs := v_legs || jsonb_build_array(jsonb_build_object(
          'leg', v_leg, 'fraction', case when p_quantity > 0 then v_legqty / p_quantity else 0 end,
          'quantity', v_legqty, 'target_price', null, 'exit_time', p_time,
          'exit_price', v_exit, 'exit_reason', 'stop', 'pnl', v_pnl,
          'pnl_r', case when p_risk_amount > 0 then v_pnl / p_risk_amount else 0 end));
        v_real := v_real + v_pnl; v_banked := v_banked + v_pnl; v_filled := v_filled + v_legqty;
        v_closed := true; v_reason := 'stop';
      else
        loop
          v_leg := jsonb_array_length(v_legs) + 1;
          exit when v_leg > 3;
          v_legprice := case v_leg when 1 then p_leg1_price when 2 then p_leg2_price else p_leg3_price end;
          v_legqty := case when v_leg = 3 then p_quantity - v_filled
                           when v_leg = 1 then 0.5 * p_quantity else 0.25 * p_quantity end;
          exit when not ((p_direction = 1 and p_high >= v_legprice) or (p_direction = -1 and p_low <= v_legprice));
          v_raw := v_legprice;
          v_exit := v_raw * (1 - p_direction * 0.0002);
          v_pnl := p_direction * (v_exit - p_entry_price) * v_legqty;
          v_legs := v_legs || jsonb_build_array(jsonb_build_object(
            'leg', v_leg, 'fraction', case when p_quantity > 0 then v_legqty / p_quantity else 0 end,
            'quantity', v_legqty, 'target_price', v_legprice, 'exit_time', p_time,
            'exit_price', v_exit, 'exit_reason', 'target', 'pnl', v_pnl,
            'pnl_r', case when p_risk_amount > 0 then v_pnl / p_risk_amount else 0 end));
          v_real := v_real + v_pnl; v_banked := v_banked + v_pnl; v_filled := v_filled + v_legqty;
          if v_leg = 3 then v_closed := true; v_reason := 'target'; exit; end if;
          v_newstop := case when v_leg = 1 then p_entry_price - p_direction * 0.5 * p_stop_distance
                            else p_entry_price * (1 + p_direction * 0.0002) end;
          if (p_direction = 1 and v_newstop > v_stop) or (p_direction = -1 and v_newstop < v_stop) then
            v_adj := v_adj || jsonb_build_array(jsonb_build_object(
              'time', p_time, 'from_price', v_stop, 'to_price', v_newstop,
              'reason', case when v_leg = 1 then 'leg1-filled' else 'leg2-filled' end));
            v_stop := v_newstop;
          end if;
          if (p_direction = 1 and p_low <= v_stop) or (p_direction = -1 and p_high >= v_stop) then
            v_legqty := p_quantity - v_filled;
            v_raw := v_stop;
            v_leg := jsonb_array_length(v_legs) + 1;
            v_exit := v_raw * (1 - p_direction * 0.0002);
            v_pnl := p_direction * (v_exit - p_entry_price) * v_legqty;
            v_legs := v_legs || jsonb_build_array(jsonb_build_object(
              'leg', v_leg, 'fraction', case when p_quantity > 0 then v_legqty / p_quantity else 0 end,
              'quantity', v_legqty, 'target_price', null, 'exit_time', p_time,
              'exit_price', v_exit, 'exit_reason', 'stop', 'pnl', v_pnl,
              'pnl_r', case when p_risk_amount > 0 then v_pnl / p_risk_amount else 0 end));
            v_real := v_real + v_pnl; v_banked := v_banked + v_pnl; v_filled := v_filled + v_legqty;
            v_closed := true; v_reason := 'stop'; exit;
          end if;
        end loop;
      end if;
    end if;
  end if;

  closed := v_closed;
  reason := v_reason;
  cur_stop := v_stop;
  legs := v_legs;
  adjustments := v_adj;
  realized := v_real;
  banked := v_banked;
  mark_price := p_close;
  return next;
end;
$$;

CREATE OR REPLACE FUNCTION public.sync_paper_positions(p_symbol text, p_interval text, p_candles jsonb, p_setups jsonb, p_now timestamp with time zone DEFAULT now())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$declare v_now timestamptz:=coalesce(p_now,now());v_seconds integer:=case p_interval when'1h'then 3600 when'4h'then 14400 else 0 end;v_latest_time timestamptz;v_latest_close double precision;v_first_time timestamptz;v_journal_latest timestamptz;v_expected timestamptz;v_first_later timestamptz;v_count integer;v_distinct integer;v_position public.paper_positions%rowtype;v_account public.paper_accounts%rowtype;v_active record;v_setup record;v_candle record;v_entry record;v_original_status text;v_active_id bigint;v_position_id bigint;v_direction integer;v_entry_price double precision;v_stop_distance double precision;v_stop_price double precision;v_target_price double precision;v_quantity double precision;v_risk_amount double precision;v_raw_exit double precision;v_exit_price double precision;v_price_delta double precision;v_pnl double precision;v_pnl_r double precision;v_reason text;v_gap_stop boolean;v_gap_target boolean;v_stop_hit boolean;v_target_hit boolean;v_activated boolean;v_closed boolean;v_expired boolean;v_marked boolean;v_inserted integer:=0;v_activated_count integer:=0;v_closed_count integer:=0;v_expired_count integer:=0;v_rejected integer:=0;v_invalid integer:=0;v_pending integer;v_open integer;v_so record;v_so_prev integer;v_legobj jsonb;v_i integer;v_allow_new_entries boolean;v_source text := case p_symbol when 'GC=F' then 'futures' when 'XAU/USD' then 'spot' else null end;begin if v_source is null or v_seconds = 0 then raise exception'invalid paper journal symbol/interval/source';end if;perform public.assert_market_identity(p_symbol,v_source);select coalesce((select c.allow_new_entries from public.strategy_journal_controls c where c.symbol=p_symbol and c.source=v_source),true)into v_allow_new_entries;perform public.assert_candle_rows_identity(p_candles,p_symbol,p_interval,v_source);if jsonb_typeof(p_candles)is distinct from'array'or jsonb_typeof(p_setups)is distinct from'array'then raise exception'paper candles and setups must be JSON arrays';end if;perform pg_advisory_xact_lock(hashtext(p_symbol||'|'||p_interval||'|paper-journal'));select min(c.time),max(c.time),count(*),count(distinct c.time)into v_first_time,v_latest_time,v_count,v_distinct from public.strategy_candles_json(p_candles)c;if v_latest_time is null or v_count<1 or v_count>500 then raise exception'paper journal requires 1–500 closed candles';end if;if v_count<>v_distinct then raise exception'paper journal received duplicate candle timestamps';end if;select c.close into v_latest_close from public.strategy_candles_json(p_candles)c where c.time=v_latest_time;if exists(select 1 from public.strategy_candles_json(p_candles)c where c.time is null or c.time+make_interval(secs=>v_seconds)>v_now or c.open is null or c.high is null or c.low is null or c.close is null or c.open<=0 or c.high<=0 or c.low<=0 or c.close<=0 or c.high<c.low or c.high<c.open or c.high<c.close or c.low>c.open or c.low>c.close)then raise exception'paper journal received an open, future, or invalid candle';end if;select count(*),count(distinct s.strategy_id)into v_count,v_distinct from public.strategy_setups_json(p_setups)s;if v_count<>9 or v_distinct<>9 then raise exception'exactly nine distinct paper setups are required';end if;with expected(strategy_id,strategy_name,account)as(values('direction-baseline','Direction Baseline',1),('two-of-three','2/3 Agreement',2),('full-confluence','Full 3/3',3),('full-momentum','3/3 + Momentum',4),('two-momentum','2/3 + Momentum',5),('full-ema','3/3 + EMA Trend',6),('full-rsi','3/3 + RSI Filter',7),('two-ema-rsi','2/3 + Trend Filters',8),('strict-all','Strict Pullback',9))select count(*)into v_count from expected e join public.strategy_setups_json(p_setups)s on s.strategy_id=e.strategy_id and s.strategy_name=e.strategy_name and s.account=e.account;if v_count<>9 then raise exception'paper setups do not match the nine known account IDs/names/numbers';end if;if exists(select 1 from public.strategy_setups_json(p_setups)s where s.signal_time is distinct from v_latest_time)then raise exception'every paper setup must match the latest closed candle';end if;if exists(select 1 from public.strategy_setups_json(p_setups)s where coalesce(s.valid,false)and(s.strategy_name is null or length(s.strategy_name)=0 or s.direction not in('bullish','bearish')or s.direction is null or s.atr is null or not(s.atr>0 and s.atr<'Infinity'::double precision)or s.stop_atrs is distinct from 1.5 or not(((coalesce(s.exit_mode,'fixed')='fixed') and s.target_r is not distinct from 2.0) or (s.exit_mode='scale_out' and s.target_r is not distinct from 3.0)) or s.entry_reference is null or abs(s.entry_reference-v_latest_close)>greatest(0.001,abs(v_latest_close)*0.00000001)or s.setup_key is null or length(s.setup_key)=0 or s.signal_fingerprint is null or length(s.signal_fingerprint)=0 or jsonb_typeof(s.confluence)is distinct from'object'or jsonb_typeof(s.rules)is distinct from'object'or coalesce(s.rules->>'id','')<>s.strategy_id))then raise exception'valid paper setup has invalid execution fields';end if;select max(greatest(coalesce(p.last_evaluated_time,'epoch'::timestamptz),coalesce(p.exit_time,'epoch'::timestamptz)))into v_journal_latest from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source;if v_journal_latest is not null and v_latest_time<v_journal_latest then raise exception'stale paper journal snapshot';end if;if exists(select 1 from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source and p.status in('pending','open')and(p.signal_time>v_latest_time or p.entry_time>v_latest_time))then raise exception'active paper position is newer than the journal snapshot';end if;if exists(select 1 from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source and p.status='pending'and p.signal_time<v_first_time and not exists(select 1 from public.strategy_candles_json(p_candles)c where c.time=p.signal_time+make_interval(secs=>v_seconds)))then raise exception'pending paper history is truncated; refusing to expire or activate blindly';end if;if exists(select 1 from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source and p.status='open'and((p.last_evaluated_time is null and p.entry_time<v_first_time)or(p.last_evaluated_time is not null and p.last_evaluated_time<v_first_time and v_latest_time>p.last_evaluated_time)))then raise exception'open paper history is truncated; refusing to skip unevaluated candles';end if;for v_setup in select*from public.strategy_setups_json(p_setups)s loop insert into public.paper_accounts(symbol,interval,source,strategy_id,updated_at)values(p_symbol,p_interval,v_source,v_setup.strategy_id,v_now)on conflict(symbol,interval,source,strategy_id)where(symbol='GC=F'and source='futures')or(symbol='XAU/USD'and source='spot')do nothing;end loop;for v_active in select p.id,p.strategy_id from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source and p.status in('pending','open')order by p.strategy_id,p.signal_time,p.id loop select*into v_account from public.paper_accounts a where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_active.strategy_id for update;if not found then raise exception'missing paper account state';end if;select*into v_position from public.paper_positions p where p.id=v_active.id and p.source=v_source for update;v_original_status:=v_position.status;v_activated:=false;v_closed:=false;v_expired:=false;v_marked:=false;v_direction:=case v_position.direction when'bullish'then 1 when'bearish'then-1 else 0 end;if v_direction=0 then raise exception'invalid paper position direction';end if;if v_position.status='pending'and v_allow_new_entries then v_expected:=v_position.signal_time+make_interval(secs=>v_seconds);select*into v_entry from public.strategy_candles_json(p_candles)c where c.time=v_expected;if found then if v_account.realized_equity<=0 then v_position.status:='expired';v_position.exit_reason:='nonpositive-equity';v_position.last_evaluated_time:=v_expected;v_expired:=true;v_expired_count:=v_expired_count+1;else v_entry_price:=v_entry.open*(1+v_direction*0.0002);v_stop_distance:=v_position.stop_atrs*v_position.atr;v_stop_price:=v_entry_price-v_direction*v_stop_distance;v_target_price:=v_entry_price+v_direction*v_stop_distance*v_position.target_r;v_risk_amount:=v_account.realized_equity*0.01;if v_entry_price<=0 or v_stop_price<=0 or v_target_price<=0 or v_stop_distance<=0 or v_position.atr<=0 or v_position.stop_atrs is distinct from 1.5 or not(((v_position.exit_mode='fixed') and v_position.target_r is not distinct from 2.0) or (v_position.exit_mode='scale_out' and v_position.target_r is not distinct from 3.0)) then raise exception'invalid paper position execution levels';end if;v_quantity:=v_risk_amount/greatest(v_stop_distance+v_stop_price*0.0002,1e-12);if v_quantity is null or not(v_quantity>0 and v_quantity<'Infinity'::double precision)then raise exception'invalid paper position sizing';end if;v_position.status:='open';v_position.entry_time:=v_entry.time;v_position.entry_price:=v_entry_price;v_position.stop_price:=v_stop_price;v_position.target_price:=v_target_price;v_position.quantity:=v_quantity;v_position.equity_before:=v_account.realized_equity;v_position.risk_amount:=v_risk_amount;v_position.last_evaluated_time:=null;v_position.mark_price:=v_entry.open;if v_position.exit_mode='scale_out' then v_position.initial_stop_price:=v_stop_price;v_position.current_stop_price:=v_stop_price;v_position.leg1_target_price:=v_entry_price+v_direction*v_stop_distance;v_position.leg2_target_price:=v_entry_price+v_direction*v_stop_distance*2;v_position.leg3_target_price:=v_target_price;v_position.legs:='[]'::jsonb;v_position.stop_adjustments:='[]'::jsonb;v_position.realized_pnl:=0;v_position.realized_r:=0;end if;v_activated:=true;v_activated_count:=v_activated_count+1;end if;else select min(c.time)into v_first_later from public.strategy_candles_json(p_candles)c where c.time>v_position.signal_time;if v_first_later is not null and v_first_later>v_expected and v_latest_time>=v_expected+make_interval(secs=>v_seconds)then v_position.status:='expired';v_position.exit_reason:='missing-immediate-next-candle';v_position.last_evaluated_time:=v_expected;v_expired:=true;v_expired_count:=v_expired_count+1;end if;end if;end if;if v_position.status='open'then if v_position.entry_time is null or v_position.entry_price is null or v_position.stop_price is null or v_position.target_price is null or v_position.quantity is null then raise exception'open paper position is missing execution fields';end if;if v_position.exit_mode='scale_out' and (v_position.risk_amount is null or v_position.leg1_target_price is null or v_position.leg2_target_price is null or v_position.leg3_target_price is null) then raise exception'open scale-out position is missing execution fields';end if;if v_position.last_evaluated_time is null and not exists(select 1 from public.strategy_candles_json(p_candles)c where c.time=v_position.entry_time)then raise exception'open position entry candle is missing from history';end if;v_stop_distance:=v_position.stop_atrs*v_position.atr;for v_candle in select*from public.strategy_candles_json(p_candles)c where c.time>=v_position.entry_time and(v_position.last_evaluated_time is null or c.time>v_position.last_evaluated_time)order by c.time loop if coalesce(v_position.exit_mode,'fixed')='scale_out' then
v_so_prev:=coalesce(jsonb_array_length(coalesce(v_position.legs,'[]'::jsonb)),0);
select*into v_so from public.paper_scale_out_bar(v_direction,v_position.entry_price,v_position.quantity,coalesce(v_position.risk_amount,0),v_stop_distance,v_candle.open,v_candle.high,v_candle.low,v_candle.close,v_candle.time,coalesce(v_position.current_stop_price,v_position.stop_price),v_position.leg1_target_price,v_position.leg2_target_price,v_position.leg3_target_price,coalesce(v_position.legs,'[]'::jsonb),coalesce(v_position.stop_adjustments,'[]'::jsonb),coalesce(v_position.realized_pnl,0));
if not found then raise exception'scale-out bar evaluation returned no result';end if;
v_position.current_stop_price:=v_so.cur_stop;v_position.legs:=v_so.legs;v_position.stop_adjustments:=v_so.adjustments;v_position.realized_pnl:=v_so.realized;v_position.realized_r:=case when coalesce(v_position.risk_amount,0)>0 then v_so.realized/v_position.risk_amount else 0 end;
if v_so.banked is distinct from 0 then
update public.paper_accounts a set realized_equity=a.realized_equity+v_so.banked,updated_at=v_now where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_position.strategy_id;
v_account.realized_equity:=v_account.realized_equity+v_so.banked;v_marked:=true;
for v_i in v_so_prev+1..coalesce(jsonb_array_length(v_so.legs),0) loop
v_legobj:=v_so.legs->(v_i-1);
insert into public.paper_position_events(position_id,symbol,source,event_type,event_key,candle_time,price,pnl,details)values(v_position.id,p_symbol,v_source,'leg_filled',v_position.id||':leg:'||v_i||':'||v_candle.time,v_candle.time,(v_legobj->>'exit_price')::double precision,(v_legobj->>'pnl')::double precision,jsonb_build_object('leg',v_i,'reason',v_legobj->>'exit_reason','quantity',(v_legobj->>'quantity')::double precision,'hypothetical',true))on conflict(event_key)where event_key is not null do nothing;
end loop;
end if;
if v_so.closed then
select sum((l->>'exit_price')::double precision*(l->>'quantity')::double precision)/nullif(sum((l->>'quantity')::double precision),0)into v_exit_price from jsonb_array_elements(v_so.legs)l;
v_position.status:='closed';v_position.exit_time:=v_candle.time;v_position.exit_price:=v_exit_price;v_position.exit_reason:=v_so.reason;v_position.pnl:=v_so.realized;v_position.pnl_r:=case when coalesce(v_position.risk_amount,0)>0 then v_so.realized/v_position.risk_amount else 0 end;v_position.mark_price:=v_candle.close;v_position.last_evaluated_time:=v_candle.time;
update public.paper_accounts a set closed_trades=a.closed_trades+1,updated_at=v_now where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_position.strategy_id;
v_account.closed_trades:=v_account.closed_trades+1;v_closed:=true;v_closed_count:=v_closed_count+1;exit;
else
v_position.mark_price:=v_candle.close;v_position.last_evaluated_time:=v_candle.time;v_marked:=true;continue;
end if;
else v_gap_stop:=case when v_direction=1 then v_candle.open<=v_position.stop_price else v_candle.open>=v_position.stop_price end;v_gap_target:=case when v_direction=1 then v_candle.open>=v_position.target_price else v_candle.open<=v_position.target_price end;v_stop_hit:=case when v_direction=1 then v_candle.low<=v_position.stop_price else v_candle.high>=v_position.stop_price end;v_target_hit:=case when v_direction=1 then v_candle.high>=v_position.target_price else v_candle.low<=v_position.target_price end;v_raw_exit:=null;v_reason:=null;if v_gap_stop then v_raw_exit:=v_candle.open;v_reason:='gap-stop';elsif v_gap_target then v_raw_exit:=v_candle.open;v_reason:='gap-target';elsif v_stop_hit and v_target_hit then v_raw_exit:=v_position.stop_price;v_reason:='stop';elsif v_stop_hit then v_raw_exit:=v_position.stop_price;v_reason:='stop';elsif v_target_hit then v_raw_exit:=v_position.target_price;v_reason:='target';end if;if v_raw_exit is null then v_position.mark_price:=v_candle.close;v_position.last_evaluated_time:=v_candle.time;v_marked:=true;continue;end if;v_exit_price:=v_raw_exit*(1-v_direction*0.0002);v_price_delta:=v_direction*(v_exit_price-v_position.entry_price);v_pnl:=v_price_delta*v_position.quantity;v_pnl_r:=v_price_delta/v_stop_distance;v_position.status:='closed';v_position.exit_time:=v_candle.time;v_position.exit_price:=v_exit_price;v_position.exit_reason:=v_reason;v_position.pnl:=v_pnl;v_position.pnl_r:=v_pnl_r;v_position.mark_price:=v_candle.close;v_position.last_evaluated_time:=v_candle.time;update public.paper_accounts a set realized_equity=a.realized_equity+v_pnl,closed_trades=a.closed_trades+1,updated_at=v_now where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_position.strategy_id;v_account.realized_equity:=v_account.realized_equity+v_pnl;v_account.closed_trades:=v_account.closed_trades+1;v_closed:=true;v_closed_count:=v_closed_count+1;exit;end if;end loop;end if;if v_activated or v_closed or v_expired or v_marked then update public.paper_positions p set status=v_position.status,entry_time=v_position.entry_time,entry_price=v_position.entry_price,stop_price=v_position.stop_price,target_price=v_position.target_price,quantity=v_position.quantity,equity_before=v_position.equity_before,risk_amount=v_position.risk_amount,last_evaluated_time=v_position.last_evaluated_time,mark_price=v_position.mark_price,exit_time=v_position.exit_time,exit_price=v_position.exit_price,exit_reason=v_position.exit_reason,pnl=v_position.pnl,pnl_r=v_position.pnl_r,exit_mode=v_position.exit_mode,initial_stop_price=v_position.initial_stop_price,current_stop_price=v_position.current_stop_price,leg1_target_price=v_position.leg1_target_price,leg2_target_price=v_position.leg2_target_price,leg3_target_price=v_position.leg3_target_price,legs=v_position.legs,stop_adjustments=v_position.stop_adjustments,realized_pnl=v_position.realized_pnl,realized_r=v_position.realized_r,updated_at=v_now where p.id=v_position.id and p.source=v_source and p.status=v_original_status;if not found then raise exception'paper position changed concurrently';end if;if v_activated then insert into public.paper_position_events(position_id,symbol,source,event_type,event_key,candle_time,price,details)values(v_position.id,p_symbol,v_source,'activated',v_position.id||':activated:'||v_position.entry_time,v_position.entry_time,v_position.entry_price,jsonb_build_object('setup_key',v_position.setup_key,'strategy_id',v_position.strategy_id,'quantity',v_position.quantity,'equity_before',v_position.equity_before,'hypothetical',true));end if;if v_closed then insert into public.paper_position_events(position_id,symbol,source,event_type,event_key,candle_time,price,pnl,details)values(v_position.id,p_symbol,v_source,'closed',v_position.id||':closed:'||v_position.exit_time,v_position.exit_time,v_position.exit_price,v_position.pnl,jsonb_build_object('setup_key',v_position.setup_key,'strategy_id',v_position.strategy_id,'reason',v_position.exit_reason,'hypothetical',true));end if;if v_expired then insert into public.paper_position_events(position_id,symbol,source,event_type,event_key,candle_time,details)values(v_position.id,p_symbol,v_source,'expired',v_position.id||':expired:'||coalesce(v_expected,v_first_later),coalesce(v_expected,v_first_later),jsonb_build_object('setup_key',v_position.setup_key,'strategy_id',v_position.strategy_id,'reason',v_position.exit_reason,'hypothetical',true));end if;end if;end loop;for v_setup in select*from public.strategy_setups_json(p_setups)s order by s.account,s.strategy_id loop if v_setup.strategy_id is null or v_setup.signal_time is null then raise exception'paper setup is missing strategy_id or signal_time';end if;if v_setup.signal_time is distinct from v_latest_time then v_rejected:=v_rejected+1;continue;end if;if not v_allow_new_entries then v_invalid:=v_invalid+1;continue;end if;select*into v_account from public.paper_accounts a where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_setup.strategy_id for update;if not found then raise exception'missing paper account state for setup';end if;v_active_id:=null;select p.id into v_active_id from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source and p.strategy_id=v_setup.strategy_id and p.status in('pending','open')limit 1;if not coalesce(v_setup.valid,false)then v_invalid:=v_invalid+1;if v_active_id is null then update public.paper_accounts a set last_fingerprint=null,updated_at=v_now where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_setup.strategy_id;end if;continue;end if;if v_setup.direction is null or v_setup.direction not in('bullish','bearish')or v_setup.atr is null or not(v_setup.atr>0 and v_setup.atr<'Infinity'::double precision)or v_setup.stop_atrs is distinct from 1.5 or not(((coalesce(v_setup.exit_mode,'fixed')='fixed') and v_setup.target_r is not distinct from 2.0) or (v_setup.exit_mode='scale_out' and v_setup.target_r is not distinct from 3.0)) or v_setup.entry_reference is null or abs(v_setup.entry_reference-v_latest_close)>greatest(0.001,abs(v_latest_close)*0.00000001)or v_setup.setup_key is null or length(v_setup.setup_key)=0 or v_setup.signal_fingerprint is null or length(v_setup.signal_fingerprint)=0 or jsonb_typeof(v_setup.confluence)is distinct from'object'or jsonb_typeof(v_setup.rules)is distinct from'object'or coalesce(v_setup.rules->>'id','')<>v_setup.strategy_id then raise exception'valid paper setup has invalid execution fields';end if;if v_active_id is not null then continue;end if;if v_account.last_fingerprint is not distinct from v_setup.signal_fingerprint then continue;end if;if v_account.realized_equity<=0 then v_rejected:=v_rejected+1;continue;end if;v_position_id:=null;insert into public.paper_positions(symbol,interval,source,strategy_id,strategy_name,setup_key,signal_fingerprint,signal_time,direction,status,confluence,rules,atr,stop_atrs,target_r,exit_mode,updated_at)values(p_symbol,p_interval,v_source,v_setup.strategy_id,v_setup.strategy_name,v_setup.setup_key,v_setup.signal_fingerprint,v_setup.signal_time,v_setup.direction,'pending',coalesce(v_setup.confluence,'{}'::jsonb),coalesce(v_setup.rules,'{}'::jsonb),v_setup.atr,v_setup.stop_atrs,v_setup.target_r,coalesce(v_setup.exit_mode,'fixed'),v_now)on conflict(symbol,interval,source,strategy_id,setup_key)where(symbol='GC=F'and source='futures')or(symbol='XAU/USD'and source='spot')do nothing returning id into v_position_id;if v_position_id is not null then update public.paper_accounts a set last_fingerprint=v_setup.signal_fingerprint,updated_at=v_now where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_setup.strategy_id;insert into public.paper_position_events(position_id,symbol,source,event_type,event_key,candle_time,details)values(v_position_id,p_symbol,v_source,'setup_recorded',v_position_id||':setup',v_setup.signal_time,jsonb_build_object('setup_key',v_setup.setup_key,'strategy_id',v_setup.strategy_id,'hypothetical',true));v_inserted:=v_inserted+1;else update public.paper_accounts a set last_fingerprint=coalesce(a.last_fingerprint,v_setup.signal_fingerprint),updated_at=v_now where a.symbol=p_symbol and a.interval=p_interval and a.source=v_source and a.strategy_id=v_setup.strategy_id;end if;end loop;select count(*)filter(where p.status='pending'),count(*)filter(where p.status='open')into v_pending,v_open from public.paper_positions p where p.symbol=p_symbol and p.interval=p_interval and p.source=v_source;return jsonb_build_object('ok',true,'inserted',v_inserted,'activated',v_activated_count,'closed',v_closed_count,'expired',v_expired_count,'pending',coalesce(v_pending,0),'open',coalesce(v_open,0),'rejectedSetups',v_rejected,'invalidSetups',v_invalid,'excludedFuture',0,'excludedIncomplete',0);end;$function$;
