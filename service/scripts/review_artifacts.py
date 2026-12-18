#!/usr/bin/env python3
"""Review null/NaN/Infinity semantics in saved audit JSON without modifying it."""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import sys
from typing import Any

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from scripts.run_walk_forward import write_json  # noqa: E402


ROOT = Path(__file__).resolve().parents[2]
METRIC_FIELDS = {
    "trades",
    "win_rate",
    "net_loss_rate",
    "profit_factor",
    "expectancy_r",
    "median_r",
    "std_r",
    "max_drawdown_r",
    "net_profit_r",
    "net_profit_usd_per_oz",
    "pre_cost_pnl_r",
    "spread_cost_r",
    "slippage_cost_r",
    "commission_cost_r",
    "swap_cost_r",
    "trades_with_any_stop_exit_rate",
    "avg_holding_bars",
    "avg_win_r",
    "avg_loss_r",
}
NONNULL_WHEN_TRADED = {
    "win_rate",
    "expectancy_r",
    "median_r",
    "std_r",
    "max_drawdown_r",
    "net_profit_r",
    "net_profit_usd_per_oz",
    "spread_cost_r",
    "slippage_cost_r",
    "commission_cost_r",
    "swap_cost_r",
}


def _infinite(value: Any) -> bool:
    return (isinstance(value, float) and math.isinf(value)) or (
        isinstance(value, str) and value in {"Infinity", "+Infinity", "-Infinity", "inf", "+inf", "-inf"}
    )


def _new_file_review() -> dict[str, Any]:
    return {
        "metric_blocks": 0,
        "zero_trade_blocks": 0,
        "undefined_metric_values": 0,
        "unexpected_nulls": [],
        "canonical_fields_absent": 0,
        "legacy_metric_labels": 0,
        "infinite_pf_cells": 0,
        "bootstrap_blocks": 0,
        "degenerate_bootstrap_intervals": [],
        "intentional_config_nulls": {"cooldown": 0, "liquidity_fallback_r": 0},
    }


def review_value(value: Any, path: str, review: dict[str, Any]) -> None:
    if isinstance(value, list):
        for index, item in enumerate(value):
            review_value(item, f"{path}[{index}]", review)
        return
    if not isinstance(value, dict):
        return

    if "trades" in value and "net_profit_r" in value and "expectancy_r" in value:
        review["metric_blocks"] += 1
        trades = int(value.get("trades") or 0)
        if trades == 0:
            review["zero_trade_blocks"] += 1
        review["undefined_metric_values"] += sum(item is None for item in value.values())
        review["canonical_fields_absent"] += len(METRIC_FIELDS - set(value))
        review["legacy_metric_labels"] += int("gross_profit_r" in value) + int("stop_out_rate" in value)
        review["infinite_pf_cells"] += int(_infinite(value.get("profit_factor")))
        if trades > 0:
            for field in sorted(NONNULL_WHEN_TRADED):
                if field in value and value[field] is None:
                    review["unexpected_nulls"].append(f"{path}.{field}")
            pre_cost = value.get("pre_cost_pnl_r", value.get("gross_profit_r"))
            if pre_cost is None:
                review["unexpected_nulls"].append(f"{path}.pre_cost_pnl_r")
        for field in ("net_profit_r", "net_profit_usd_per_oz", "spread_cost_r", "slippage_cost_r", "swap_cost_r"):
            if trades == 0 and field in value and value[field] is None:
                review["unexpected_nulls"].append(f"{path}.{field}")

    if "expectancy_ci95" in value and "iterations" in value:
        review["bootstrap_blocks"] += 1
        interval = value.get("expectancy_ci95")
        if isinstance(interval, list) and len(interval) == 2 and interval[0] == interval[1]:
            review["degenerate_bootstrap_intervals"].append(path)

    if "swing_length" in value and "lookback" in value:
        for field in ("cooldown", "liquidity_fallback_r"):
            if field in value and value[field] is None:
                review["intentional_config_nulls"][field] += 1

    for key, item in value.items():
        review_value(item, f"{path}.{key}" if path else key, review)


def _path_successors(records: list[dict[str, Any]]) -> dict[str, Any]:
    pairs: dict[tuple[str, str], dict[str, Any]] = {}
    for row in records:
        pairs.setdefault((row["config_name"], row["cost"]), {})[row["collision_rule"]] = row["metrics"]
    identical = 0
    for pair in pairs.values():
        if "stop_first" in pair and "target_first" in pair and pair["stop_first"] == pair["target_first"]:
            identical += 1
    return {"pairs": len(pairs), "identical_metric_pairs": identical}


def run(args: argparse.Namespace) -> dict[str, Any]:
    files = []
    for directory, patterns in (
        (args.development_dir, ("nested_*.json", "freeze_*.json")),
        (args.external_dir, ("external_*.json",)),
        (args.factor_dir, ("factors_*.json", "sensitivity_*.json")),
    ):
        for pattern in patterns:
            files.extend(sorted(directory.glob(pattern)))
    file_rows: dict[str, Any] = {}
    totals = _new_file_review()
    for path in files:
        if path.name in {"freeze_hash_verification.json", "external_provenance.json", "development_provenance.json"}:
            continue
        review = _new_file_review()
        review_value(json.loads(path.read_text()), "", review)
        # Keep samples bounded; full source JSON remains the precise artifact.
        review["unexpected_nulls"] = review["unexpected_nulls"][:20]
        review["degenerate_bootstrap_intervals"] = review["degenerate_bootstrap_intervals"][:20]
        file_rows[str(path.resolve().relative_to(ROOT))] = review
        for key in (
            "metric_blocks",
            "zero_trade_blocks",
            "undefined_metric_values",
            "canonical_fields_absent",
            "legacy_metric_labels",
            "infinite_pf_cells",
            "bootstrap_blocks",
        ):
            totals[key] += review[key]
        for key in ("cooldown", "liquidity_fallback_r"):
            totals["intentional_config_nulls"][key] += review["intentional_config_nulls"][key]
        totals["unexpected_nulls"].extend(review["unexpected_nulls"])
        totals["degenerate_bootstrap_intervals"].extend(review["degenerate_bootstrap_intervals"])

    path_pairs = {}
    for path in sorted(args.factor_dir.glob("sensitivity_*.json")):
        payload = json.loads(path.read_text())
        path_pairs[payload["timeframe"]] = _path_successors(payload["records"])
    result = {
        "scope": "schema/semantics review only; saved result numbers are not modified",
        "null_interpretation": {
            "cooldown": "null means inherit lookback",
            "liquidity_fallback_r": "null means reject when no liquidity target exists",
            "zero_trade_rates": "undefined, not zero",
            "infinite_pf": "no losing net-R trade in that block; unstable, not a precise estimate",
            "degenerate_bootstrap": "identical interval endpoints; no resampling uncertainty in that artifact",
        },
        "totals": totals,
        "files": file_rows,
        "sensitivity_path_pairs": path_pairs,
    }
    write_json(args.output, result)
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--development-dir", type=Path, default=Path(".cache/walk_forward"))
    parser.add_argument("--external-dir", type=Path, default=Path(".cache/walk_forward_external"))
    parser.add_argument("--factor-dir", type=Path, default=Path(".cache/factor_audit"))
    parser.add_argument("--output", type=Path, default=Path(".cache/factor_audit/artifact_null_review.json"))
    args = parser.parse_args()
    result = run(args)
    totals = result["totals"]
    print(
        f"Reviewed {len(result['files'])} files: metrics={totals['metric_blocks']} "
        f"zero-trade={totals['zero_trade_blocks']} infinite-PF={totals['infinite_pf_cells']} "
        f"degenerate-bootstrap={len(totals['degenerate_bootstrap_intervals'])} "
        f"unexpected-nulls={len(totals['unexpected_nulls'])}"
    )
    print(f"Wrote {args.output}")


if __name__ == "__main__":
    main()
