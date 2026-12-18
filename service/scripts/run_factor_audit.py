#!/usr/bin/env python3
"""Fixed-config factor sensitivity over the development walk-forward folds.

This is deliberately not a second optimizer. Every row uses one explicitly
listed config on the same training period and outer test folds. Use
``run_walk_forward.py develop`` for fold-local selection and this script for
interpretable factor-level before/after tables.
"""

from __future__ import annotations

import argparse
from dataclasses import replace
import json
import os
from pathlib import Path
import sys
from typing import Any

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.dirname(__file__))

from lib.backtest import BASE_COSTS, LOW_COSTS, STRESS_COSTS, StrategyConfig, metrics, bootstrap_metrics  # noqa: E402
from lib.walk_forward import (  # noqa: E402
    DEVELOPMENT_FOLDS,
    DEVELOPMENT_TRAIN,
    MTF_MODES,
    QUALITY_VARIANTS,
    SESSION_VARIANTS,
    STOP_VARIANTS,
    TP_VARIANTS,
    AuditWorkspace,
    baseline_config,
)
from run_walk_forward import load_basemax, sanitize, write_json  # noqa: E402


def factor_configs(timeframe: str, workspace: AuditWorkspace) -> list[tuple[str, StrategyConfig]]:
    base = baseline_config(timeframe)
    rows: list[tuple[str, StrategyConfig]] = [("baseline", base)]
    for value in (2, 3, 5, 8):
        rows.append((f"swing_{value}", replace(base, swing_length=value)))
    for value in (20, 40, 60):
        rows.append((f"lookback_{value}", replace(base, lookback=value)))
    for value in ("exhaustion", "ema"):
        rows.append((f"wave_{value}", replace(base, wave_mode=value)))
    for value in workspace.mtf_modes:
        rows.append((f"mtf_{value}", replace(base, mtf_mode=value)))
    for i, values in enumerate(STOP_VARIANTS):
        rows.append((f"stop_{i}_{values['stop_mode']}_{values.get('atr_stop_multiple', values.get('stop_buffer_atr'))}", replace(base, **values)))
    for i, values in enumerate(TP_VARIANTS):
        rows.append((f"tp_{i}_{values['tp_mode']}", replace(base, **values)))
    for value in SESSION_VARIANTS:
        rows.append((f"session_{value}", replace(base, session_mode=value)))
    for i, values in enumerate(QUALITY_VARIANTS):
        rows.append((f"quality_{i}", replace(base, **values)))
    # Explicitly requested scaling comparison, including the no-BE control.
    rows.extend(
        [
            ("partial_150_be_final_250", replace(base, tp_mode="partial", partial_r=1.5, partial_fraction=0.5, final_target_r=2.5, move_to_breakeven=True)),
            ("partial_150_be_final_300", replace(base, tp_mode="partial", partial_r=1.5, partial_fraction=0.5, final_target_r=3.0, move_to_breakeven=True)),
            ("partial_150_no_be_final_300", replace(base, tp_mode="partial", partial_r=1.5, partial_fraction=0.5, final_target_r=3.0, move_to_breakeven=False)),
            ("hold_to_250", replace(base, tp_mode="fixed", target_r=2.5)),
            ("hold_to_300", replace(base, tp_mode="fixed", target_r=3.0)),
        ]
    )
    # Deduplicate configs while retaining the first readable label.
    unique: dict[str, tuple[str, StrategyConfig]] = {}
    for name, config in rows:
        unique.setdefault(json.dumps(config.to_dict(), sort_keys=True), (name, config))
    return list(unique.values())


def _payload(workspace: AuditWorkspace, config: StrategyConfig, start: str, end: str, costs=BASE_COSTS) -> dict[str, Any]:
    metric_values, trades, skipped = workspace.period(config, start, end, costs)
    return {"metrics": metric_values, "trades": trades, "skipped": skipped, "bootstrap": bootstrap_metrics(trades)}


def run_factor_audit(workspace: AuditWorkspace, timeframe: str) -> dict[str, Any]:
    records = []
    for name, config in factor_configs(timeframe, workspace):
        in_sample = _payload(workspace, config, DEVELOPMENT_TRAIN.train_start, DEVELOPMENT_TRAIN.train_end)
        fold_rows = []
        oos_trades = []
        for fold in DEVELOPMENT_FOLDS:
            result = _payload(workspace, config, fold.test_start, fold.test_end)
            oos_trades.extend(result["trades"])
            fold_rows.append({"fold": fold.name, "start": fold.test_start, "end": fold.test_end, "metrics": result["metrics"], "skipped": result["skipped"]})
        aggregate = metrics(oos_trades)
        boot = bootstrap_metrics(oos_trades)
        fold_counts = [row["metrics"]["trades"] for row in fold_rows]
        ci_low = (boot.get("expectancy_ci95") or [None, None])[0]
        records.append(
            {
                "name": name,
                "config": config.to_dict(),
                "in_sample": {k: v for k, v in in_sample.items() if k != "trades"},
                "out_of_sample_folds": fold_rows,
                "out_of_sample": aggregate,
                "bootstrap_out_of_sample": boot,
                "sample_gate_passed": bool(aggregate["trades"] >= 60 and min(fold_counts or [0]) >= 5 and ci_low is not None and ci_low > 0),
                "trade_records": [trade.to_dict() for trade in oos_trades],
            }
        )
        print(
            f"[{timeframe}] {name}: IS={in_sample['metrics']['trades']} OOS={aggregate['trades']} "
            f"PF={aggregate['profit_factor']} exp={aggregate['expectancy_r']}",
            flush=True,
        )
    return {
        "protocol": "fixed-config sensitivity on identical folds; not a nested selection result",
        "timeframe": timeframe,
        "train_start": DEVELOPMENT_TRAIN.train_start,
        "train_end": DEVELOPMENT_TRAIN.train_end,
        "folds": [fold.__dict__ for fold in DEVELOPMENT_FOLDS],
        "records": records,
    }


def run_cost_and_path_sensitivity(workspace: AuditWorkspace, timeframe: str, freeze: dict[str, Any]) -> dict[str, Any]:
    configs = {
        "baseline": baseline_config(timeframe),
        "frozen_selected": StrategyConfig(**freeze["selection"]["chosen_config"]),
        "frozen_research": StrategyConfig(**freeze["selection"]["research_config"]),
    }
    rows = []
    for name, config in configs.items():
        for cost_name, costs in (("low", LOW_COSTS), ("base", BASE_COSTS), ("stress", STRESS_COSTS)):
            for path_name, collision in (("stop_first", "stop_first"), ("target_first", "target_first")):
                varied = replace(config, collision_rule=collision)
                trades = []
                fold_metrics = []
                for fold in DEVELOPMENT_FOLDS:
                    result = _payload(workspace, varied, fold.test_start, fold.test_end, costs)
                    trades.extend(result["trades"])
                    fold_metrics.append({"fold": fold.name, "metrics": result["metrics"]})
                aggregate = metrics(trades)
                rows.append({"config_name": name, "cost": cost_name, "collision_rule": collision, "config": varied.to_dict(), "folds": fold_metrics, "metrics": aggregate, "bootstrap": bootstrap_metrics(trades)})
                print(f"[{timeframe}] sensitivity {name} {cost_name} {collision}: n={aggregate['trades']} PF={aggregate['profit_factor']} exp={aggregate['expectancy_r']}", flush=True)
    return {"protocol": "post-freeze development sensitivity only; no reselection", "timeframe": timeframe, "records": rows}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--offset-hours", type=float, default=2.0)
    parser.add_argument("--timeframes", nargs="+", choices=["1h", "4h"], default=["1h", "4h"])
    parser.add_argument("--freeze-dir", type=Path, default=Path(".cache/walk_forward"))
    parser.add_argument("--output-dir", type=Path, default=Path(".cache/factor_audit"))
    parser.add_argument("--skip-sensitivity", action="store_true")
    args = parser.parse_args()
    raw, provenance = load_basemax(args.data, args.offset_hours, "2024-01-01")
    write_json(args.output_dir / "provenance.json", provenance)
    for timeframe in args.timeframes:
        workspace = AuditWorkspace.from_raw(raw, timeframe, source_minutes=15)
        result = run_factor_audit(workspace, timeframe)
        write_json(args.output_dir / f"factors_{timeframe}.json", result)
        # A compact CSV is convenient for reviewing the requested levers.
        rows = []
        for record in result["records"]:
            row = {"name": record["name"], **{f"is_{k}": v for k, v in record["in_sample"]["metrics"].items()}, **{f"oos_{k}": v for k, v in record["out_of_sample"].items()}, "sample_gate_passed": record["sample_gate_passed"]}
            row.update({f"config_{k}": v for k, v in record["config"].items()})
            rows.append(row)
        pd.DataFrame(rows).to_csv(args.output_dir / f"factors_{timeframe}.csv", index=False)
        if not args.skip_sensitivity:
            freeze = json.loads((args.freeze_dir / f"freeze_{timeframe}.json").read_text())
            sensitivity = run_cost_and_path_sensitivity(workspace, timeframe, freeze)
            write_json(args.output_dir / f"sensitivity_{timeframe}.json", sensitivity)


if __name__ == "__main__":
    main()
