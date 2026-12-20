#!/usr/bin/env python3
"""Reproducible rolling XAU/USD SMC audit.

Example (data is deliberately not committed):
  PYTHONPATH=service python service/scripts/run_quant_audit.py \
    --data /secure/research/XAU_15m_data.csv --timeframes 1h 4h

The input is the BaseMax/XAUUSD-LSTM 15-minute CSV (semicolon delimiter).
Modern 2022-2024 timestamps are converted from the inferred fixed UTC+2 broker
clock, which is not broker-confirmed. Candidate selection uses rolling
2022H2/2023 development folds. Calendar 2024 has already been inspected during
earlier exploratory runs, so every result is labelled exploratory and no new
untouched holdout is claimed.
"""

from __future__ import annotations

import argparse
from dataclasses import replace
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time
from typing import Any, Iterable

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.backtest import (  # noqa: E402
    BASE_COSTS,
    LOW_COSTS,
    STRESS_COSTS,
    CostModel,
    StrategyConfig,
    Trade,
    bootstrap_metrics,
    metrics,
    run_backtest,
)
from lib.causal_smc import (  # noqa: E402
    ENGINE_VERSION,
    SMCResult,
    completed_bar_resample,
    compute_smc,
    generate_signals,
    localize_fixed_offset,
)


FOLDS = [
    {"name": "WF1", "train_start": "2022-01-01", "train_end": "2022-07-01", "start": "2022-07-01", "end": "2023-01-01"},
    {"name": "WF2", "train_start": "2022-01-01", "train_end": "2023-01-01", "start": "2023-01-01", "end": "2023-07-01"},
    {"name": "WF3", "train_start": "2022-01-01", "train_end": "2023-07-01", "start": "2023-07-01", "end": "2024-01-01"},
]
FINAL_FOLD = {"name": "FINAL", "train_start": "2022-01-01", "train_end": "2024-01-01", "start": "2024-01-01", "end": "2025-01-01"}

STOP_VARIANTS = [
    {"stop_mode": "atr", "atr_stop_multiple": 1.0},
    {"stop_mode": "atr", "atr_stop_multiple": 1.5},
    {"stop_mode": "atr", "atr_stop_multiple": 2.0},
    {"stop_mode": "sweep", "stop_buffer_atr": 0.10},
    {"stop_mode": "sweep", "stop_buffer_atr": 0.25},
    {"stop_mode": "sweep", "stop_buffer_atr": 0.50},
    {"stop_mode": "ob", "stop_buffer_atr": 0.10},
    {"stop_mode": "ob", "stop_buffer_atr": 0.25},
    {"stop_mode": "ob", "stop_buffer_atr": 0.50},
    {"stop_mode": "structural", "stop_buffer_atr": 0.25},
]
TP_VARIANTS = [
    {"tp_mode": "fixed", "target_r": 1.0},
    {"tp_mode": "fixed", "target_r": 2.0},
    {"tp_mode": "fixed", "target_r": 3.0},
    {"tp_mode": "partial", "partial_r": 1.5, "partial_fraction": 0.5, "final_target_r": 2.5, "move_to_breakeven": True},
    {"tp_mode": "partial", "partial_r": 1.5, "partial_fraction": 0.5, "final_target_r": 3.0, "move_to_breakeven": True},
    {"tp_mode": "partial", "partial_r": 1.5, "partial_fraction": 0.5, "final_target_r": 3.0, "move_to_breakeven": False},
    {"tp_mode": "liquidity", "liquidity_min_r": 1.5, "liquidity_fallback_r": 3.0},
    {"tp_mode": "liquidity", "liquidity_min_r": 1.5, "liquidity_fallback_r": None},
    {"tp_mode": "liquidity_partial", "partial_r": 1.5, "partial_fraction": 0.5, "liquidity_min_r": 2.5, "liquidity_fallback_r": 3.0},
]
SESSION_VARIANTS = ["24h", "london_ny", "overlap", "london", "ny"]
QUALITY_VARIANTS = [
    {},
    {"min_ob_volume_ratio": 1.0},
    {"min_ob_percentage": 50.0},
    {"require_fvg_after_sweep": True, "min_fvg_displacement_atr": 0.8},
    {"require_fvg_after_sweep": True, "min_fvg_displacement_atr": 1.2},
    {"min_ob_volume_ratio": 1.0, "require_fvg_after_sweep": True, "min_fvg_displacement_atr": 0.8},
]
SIGNAL_FIELDS = (
    "swing_length",
    "lookback",
    "wave_mode",
    "exhaustion_min_atr",
    "mtf_mode",
    "min_ob_volume_ratio",
    "min_ob_percentage",
    "min_fvg_displacement_atr",
    "require_fvg_after_sweep",
)


def baseline_config(timeframe: str) -> StrategyConfig:
    return StrategyConfig(max_holding_bars=120 if timeframe == "1h" else 60)


def load_input(path: Path, offset_hours: float) -> tuple[pd.DataFrame, dict[str, Any]]:
    raw = pd.read_csv(path, sep=";")
    raw = raw.rename(columns={"Date": "time", "Open": "open", "High": "high", "Low": "low", "Close": "close", "Volume": "volume"})
    raw["time"] = pd.to_datetime(raw["time"], format="%Y.%m.%d %H:%M")
    raw = localize_fixed_offset(raw, offset_hours)
    raw = raw[(raw["time"] >= "2022-01-01") & (raw["time"] < "2025-01-01")].reset_index(drop=True)
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    gaps = raw["time"].diff().dt.total_seconds() / 3600
    provenance = {
        "path_name": path.name,
        "sha256": digest,
        "rows_modern": len(raw),
        "start_utc": raw["time"].min().isoformat(),
        "end_utc": raw["time"].max().isoformat(),
        "fixed_offset_hours_subtracted": offset_hours,
        "timezone_status": "inferred from weekly reopens; not broker-confirmed",
        "duplicate_timestamps": int(raw["time"].duplicated().sum()),
        "gaps_over_6h": int((gaps > 6).sum()),
        "max_gap_hours": float(gaps.max()),
        "source_url": "https://github.com/BaseMax/XAUUSD-LSTM/blob/main/XAU_15m_data.csv",
        "upstream_dataset": "Kaggle novandraanugrah XAU/USD MetaTrader export; upstream license/timezone unverified; repository MIT license does not establish data rights",
    }
    return raw, provenance


def build_mtf_arrays(base: SMCResult, higher: SMCResult) -> tuple[np.ndarray, np.ndarray]:
    """Map last closed 4H structure/EMA state to each 1H signal close."""

    n_higher = len(higher.df)
    structure_state = np.zeros(n_higher, dtype=np.int8)
    events = sorted(higher.structure, key=lambda event: event.index)
    event_index = 0
    current = 0
    for i in range(n_higher):
        while event_index < len(events) and events[event_index].index == i:
            current = events[event_index].direction
            event_index += 1
        structure_state[i] = current
    ema_state = higher.features["wave_dir_ema"].fillna(0).to_numpy(dtype=np.int8)
    close_times = pd.DatetimeIndex(higher.df["time"] + higher.interval)
    base_close = pd.DatetimeIndex(base.df["time"] + base.interval)
    positions = close_times.searchsorted(base_close, side="right") - 1
    valid = positions >= 0
    structure = np.zeros(len(base.df), dtype=np.int8)
    ema = np.zeros(len(base.df), dtype=np.int8)
    structure[valid] = structure_state[positions[valid]]
    ema[valid] = ema_state[positions[valid]]
    return structure, ema


def config_key(config: StrategyConfig) -> str:
    return json.dumps(config.to_dict(), sort_keys=True, separators=(",", ":"))


def signal_subset(config: StrategyConfig) -> dict[str, Any]:
    return {field: getattr(config, field) for field in SIGNAL_FIELDS}


def rank_record(record: dict[str, Any]) -> dict[str, Any]:
    aggregate = record["aggregate"]
    folds = record["folds"]
    expectancy = aggregate.get("expectancy_r")
    pf = aggregate.get("profit_factor")
    count = int(aggregate.get("trades") or 0)
    positive_folds = sum(1 for fold in folds if (fold["metrics"].get("expectancy_r") or -math.inf) > 0)
    fold_counts = [int(fold["metrics"].get("trades") or 0) for fold in folds]
    pf_capped = min(float(pf), 5.0) if pf is not None and math.isfinite(float(pf)) else (5.0 if pf == math.inf else 0.0)
    expectancy_value = float(expectancy) if expectancy is not None else -999.0
    consistency = positive_folds / max(1, len(folds))
    sample_factor = min(1.0, count / 60.0)
    if expectancy_value > 0:
        score = expectancy_value * pf_capped * consistency * sample_factor
    else:
        # Never let PF=0 turn a losing config into a misleading zero rank.
        score = expectancy_value * (1.0 + sample_factor)
    eligible = bool(
        count >= 60
        and min(fold_counts or [0]) >= 5
        and positive_folds >= 2
        and expectancy_value > 0
        and pf is not None
        and float(pf) > 1.0
    )
    record["selection"] = {
        "score": float(score),
        "positive_folds": positive_folds,
        "min_fold_trades": min(fold_counts or [0]),
        "eligible": eligible,
    }
    return record


def evaluate(
    result: SMCResult,
    config: StrategyConfig,
    signals: list[dict[str, Any]],
    *,
    costs: CostModel = BASE_COSTS,
    include_trades: bool = False,
) -> dict[str, Any]:
    fold_records = []
    all_trades: list[Trade] = []
    for fold in FOLDS:
        trades, skipped = run_backtest(
            result,
            config,
            costs,
            start=fold["start"],
            end=fold["end"],
            signals=signals,
        )
        all_trades.extend(trades)
        fold_records.append({"name": fold["name"], "start": fold["start"], "end": fold["end"], "metrics": metrics(trades), "skipped": skipped})
    record = {
        "config": config.to_dict(),
        "cost_model": costs.name,
        "folds": fold_records,
        "aggregate": metrics(all_trades),
    }
    if include_trades:
        record["trades"] = all_trades
    return rank_record(record)


def evaluate_period(
    result: SMCResult,
    config: StrategyConfig,
    signals: list[dict[str, Any]],
    start: str,
    end: str,
    costs: CostModel = BASE_COSTS,
) -> tuple[dict[str, Any], list[Trade], dict[str, int]]:
    trades, skipped = run_backtest(result, config, costs, start=start, end=end, signals=signals)
    return metrics(trades), trades, skipped


def select_records(records: list[dict[str, Any]], count: int, baseline: dict[str, Any]) -> list[dict[str, Any]]:
    viable = [record for record in records if record["aggregate"].get("trades", 0) >= 20]
    # Underpowered timeframes still need every lever evaluated.  The sample
    # factor lowers their rank, but must not hide the other rule families.
    pool = viable if viable else records
    ordered = sorted(pool, key=lambda record: record["selection"]["score"], reverse=True)
    selected = ordered[:count]
    keys = {config_key_from_dict(record["config"]) for record in selected}
    baseline_key = config_key_from_dict(baseline["config"])
    if baseline_key not in keys:
        selected.append(baseline)
    # Deduplicate configs that appeared in more than one stage.
    unique = {}
    for record in selected:
        unique[config_key_from_dict(record["config"])] = record
    return list(unique.values())


def config_key_from_dict(config: dict[str, Any]) -> str:
    return json.dumps(config, sort_keys=True, separators=(",", ":"))


def make_signals(result: SMCResult, config: StrategyConfig, mtf: tuple[np.ndarray, np.ndarray] | None) -> list[dict[str, Any]]:
    return generate_signals(
        result,
        lookback=config.lookback,
        wave_mode=config.wave_mode,
        exhaustion_min_atr=config.exhaustion_min_atr,
        mtf_mode=config.mtf_mode,
        mtf_structure=mtf[0] if mtf else None,
        mtf_ema=mtf[1] if mtf else None,
        min_ob_volume_ratio=config.min_ob_volume_ratio,
        min_ob_percentage=config.min_ob_percentage,
        min_fvg_displacement_atr=config.min_fvg_displacement_atr,
        require_fvg_after_sweep=config.require_fvg_after_sweep,
        cooldown=0,
    )


def stripped_record(record: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in record.items() if key != "trades"}


def run_timeframe(timeframe: str, raw: pd.DataFrame, cache_dir: Path, top_k: int) -> dict[str, Any]:
    started = time.time()
    minutes = 60 if timeframe == "1h" else 240
    candles = completed_bar_resample(raw, 15, timeframe, minutes)
    swing_values = [2, 3, 5, 8]
    results = {swing: compute_smc(candles, timeframe, swing_length=swing) for swing in swing_values}
    mtf = None
    if timeframe == "1h":
        higher_candles = completed_bar_resample(raw, 15, "4h", 240)
        higher = compute_smc(higher_candles, "4h", swing_length=5)
        # 4H EMA features become known only at the completed 4H close. The
        # mapping must not sample the current, still-forming higher-timeframe bar.
        # Use the matching base result only for timestamp mapping; arrays have
        # the same completed 1H index for every swing-length variant.
        mtf = build_mtf_arrays(results[5], higher)
    baseline = baseline_config(timeframe)
    signal_cache: dict[str, list[dict[str, Any]]] = {}

    def signals_for(config: StrategyConfig) -> list[dict[str, Any]]:
        key = json.dumps(signal_subset(config), sort_keys=True)
        if key not in signal_cache:
            result = results[config.swing_length]
            signal_cache[key] = make_signals(result, config, mtf)
        return signal_cache[key]

    def evaluate_config(config: StrategyConfig) -> dict[str, Any]:
        return evaluate(results[config.swing_length], config, signals_for(config))

    print(f"[{timeframe}] bars={len(candles)}; stage 1 signal/MTF grid", flush=True)
    stage1: list[dict[str, Any]] = []
    baseline_record = evaluate_config(baseline)
    stage1.append(baseline_record)
    mtf_modes = ["off", "structure", "ema", "structure_ema"] if timeframe == "1h" else ["off"]
    for swing in swing_values:
        for lookback in [20, 40, 60]:
            for wave_mode in ["exhaustion", "ema"]:
                for mtf_mode in mtf_modes:
                    config = replace(
                        baseline,
                        swing_length=swing,
                        lookback=lookback,
                        wave_mode=wave_mode,
                        mtf_mode=mtf_mode,
                    )
                    if config_key(config) == config_key(baseline):
                        continue
                    record = evaluate_config(config)
                    stage1.append(record)
    print(f"[{timeframe}] stage 1 configs={len(stage1)}", flush=True)
    stage1_selected = select_records(stage1, top_k, baseline_record)

    print(f"[{timeframe}] stage 2 stop/TP grid from {len(stage1_selected)} signal configs", flush=True)
    stage2: list[dict[str, Any]] = [baseline_record]
    seen = {config_key(baseline)}
    for parent in stage1_selected:
        parent_config = StrategyConfig(**parent["config"])
        for stop in STOP_VARIANTS:
            for tp in TP_VARIANTS:
                config = replace(parent_config, **stop, **tp)
                key = config_key(config)
                if key in seen:
                    continue
                seen.add(key)
                stage2.append(evaluate_config(config))
    print(f"[{timeframe}] stage 2 configs={len(stage2)}", flush=True)
    stage2_selected = select_records(stage2, top_k, baseline_record)

    print(f"[{timeframe}] stage 3 session/quality grid from {len(stage2_selected)} execution configs", flush=True)
    stage3: list[dict[str, Any]] = [baseline_record]
    seen = {config_key(baseline)}
    for parent in stage2_selected:
        parent_config = StrategyConfig(**parent["config"])
        for session in SESSION_VARIANTS:
            for quality in QUALITY_VARIANTS:
                config = replace(parent_config, session_mode=session, **quality)
                key = config_key(config)
                if key in seen:
                    continue
                seen.add(key)
                stage3.append(evaluate_config(config))
    print(f"[{timeframe}] stage 3 configs={len(stage3)}", flush=True)

    all_records = {}
    for record in stage1 + stage2 + stage3:
        all_records[config_key_from_dict(record["config"])] = record
    eligible = [record for record in all_records.values() if record["selection"]["eligible"]]
    pool = eligible if eligible else list(all_records.values())
    selected = max(pool, key=lambda record: record["selection"]["score"])
    selected_config = StrategyConfig(**selected["config"])
    print(
        f"[{timeframe}] selected score={selected['selection']['score']:.4f} "
        f"eligible={selected['selection']['eligible']} config={config_key(selected_config)}",
        flush=True,
    )

    # Final holdout is touched only here, after selection is frozen.
    final = {}
    trade_frames = []
    for label, config in (("baseline", baseline), ("selected", selected_config)):
        result = results[config.swing_length]
        signals = signals_for(config)
        train_metrics, _, train_skipped = evaluate_period(
            result, config, signals, FINAL_FOLD["train_start"], FINAL_FOLD["train_end"]
        )
        test_metrics, trades, test_skipped = evaluate_period(
            result, config, signals, FINAL_FOLD["start"], FINAL_FOLD["end"]
        )
        cost_sensitivity = {}
        for costs in (LOW_COSTS, BASE_COSTS, STRESS_COSTS):
            cost_metrics, _, _ = evaluate_period(
                result, config, signals, FINAL_FOLD["start"], FINAL_FOLD["end"], costs
            )
            cost_sensitivity[costs.name] = cost_metrics
        session_sensitivity = {}
        if timeframe == "1h" and config.session_mode != "24h":
            for shift in (-1, 1):
                shifted = replace(config, session_shift_hours=shift)
                shift_metrics, _, _ = evaluate_period(
                    result, shifted, signals, FINAL_FOLD["start"], FINAL_FOLD["end"]
                )
                session_sensitivity[str(shift)] = shift_metrics
        final[label] = {
            "config": config.to_dict(),
            "in_sample": train_metrics,
            "in_sample_skipped": train_skipped,
            "out_of_sample": test_metrics,
            "out_of_sample_skipped": test_skipped,
            "bootstrap_out_of_sample": bootstrap_metrics(trades),
            "cost_sensitivity_out_of_sample": cost_sensitivity,
            "session_shift_sensitivity_out_of_sample": session_sensitivity,
        }
        for trade in trades:
            row = trade.to_dict(include_exits=False)
            row.pop("config", None)
            row.pop("costs", None)
            row["timeframe"] = timeframe
            row["variant"] = label
            trade_frames.append(row)

    # Training and validation metrics for the exact selected config in each fold.
    walk_forward = {}
    for label, config in (("baseline", baseline), ("selected", selected_config)):
        result = results[config.swing_length]
        signals = signals_for(config)
        rows = []
        for fold in FOLDS:
            train_metrics, _, _ = evaluate_period(result, config, signals, fold["train_start"], fold["train_end"])
            valid_metrics, _, _ = evaluate_period(result, config, signals, fold["start"], fold["end"])
            rows.append({"fold": fold["name"], "in_sample": train_metrics, "development_out_of_sample": valid_metrics})
        walk_forward[label] = rows

    top_records = sorted(all_records.values(), key=lambda record: record["selection"]["score"], reverse=True)[:25]
    summary = {
        "timeframe": timeframe,
        "engine_version": ENGINE_VERSION,
        "bars": len(candles),
        "candle_start": candles["time"].iloc[0].isoformat(),
        "candle_end": candles["time"].iloc[-1].isoformat(),
        "baseline_config": baseline.to_dict(),
        "selected_config": selected_config.to_dict(),
        "selected_eligible": selected["selection"]["eligible"],
        "selected_validation": stripped_record(selected),
        "baseline_validation": stripped_record(baseline_record),
        "final": final,
        "walk_forward": walk_forward,
        "top_validation_configs": [stripped_record(record) for record in top_records],
        "counts": {"stage1": len(stage1), "stage2": len(stage2), "stage3": len(stage3), "unique": len(all_records)},
        "eligible_config_count": len(eligible),
        "runtime_seconds": time.time() - started,
    }
    cache_dir.mkdir(parents=True, exist_ok=True)
    (cache_dir / f"{timeframe}_summary.json").write_text(json.dumps(sanitize(summary), indent=2, allow_nan=False))
    (cache_dir / f"{timeframe}_trades.json").write_text(json.dumps(sanitize(trade_frames), indent=2, allow_nan=False))
    return summary


def sanitize(value: Any) -> Any:
    if isinstance(value, dict):
        return {str(key): sanitize(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [sanitize(item) for item in value]
    if isinstance(value, (np.integer,)):
        return int(value)
    if isinstance(value, (np.floating,)):
        value = float(value)
    if isinstance(value, float):
        if math.isnan(value):
            return None
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
        return value
    if isinstance(value, (pd.Timestamp,)):
        return value.isoformat()
    if isinstance(value, Path):
        return str(value)
    return value


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--timeframes", nargs="+", choices=["1h", "4h"], default=["1h", "4h"])
    parser.add_argument("--offset-hours", type=float, default=2.0)
    parser.add_argument("--top-k", type=int, default=6)
    parser.add_argument("--cache-dir", type=Path, default=Path(".cache/quant_audit"))
    parser.add_argument("--output", type=Path, default=Path("docs/quant_audit_results.json"))
    parser.add_argument("--trades-output", type=Path, default=Path("docs/quant_audit_trades.csv"))
    args = parser.parse_args()

    raw, provenance = load_input(args.data, args.offset_hours)
    summaries = {}
    all_trades = []
    for timeframe in args.timeframes:
        summary = run_timeframe(timeframe, raw, args.cache_dir, args.top_k)
        summaries[timeframe] = summary
        trade_path = args.cache_dir / f"{timeframe}_trades.json"
        all_trades.extend(json.loads(trade_path.read_text()))
        # Save after each timeframe so a long 1H run is not lost.
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(json.dumps(sanitize({"provenance": provenance, "folds": FOLDS, "final_fold": FINAL_FOLD, "results": summaries}), indent=2, allow_nan=False))
    if all_trades:
        args.trades_output.parent.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(all_trades).to_csv(args.trades_output, index=False)
    print(f"Wrote {args.output} and {args.trades_output}", flush=True)


if __name__ == "__main__":
    main()
