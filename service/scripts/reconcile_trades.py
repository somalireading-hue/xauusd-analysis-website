#!/usr/bin/env python3
"""Independently reconcile saved trade accounting and aggregate metrics.

This reads result artifacts, not raw candles. It verifies fill/cost identities,
exit weights, swap, non-overlap, CSV readability, and aggregate arithmetic; it
is not an independent reconstruction of market data or executable fill paths.
"""

from __future__ import annotations

import argparse
import json
import math
import os
from pathlib import Path
import sys
from typing import Any

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from scripts.run_walk_forward import write_json  # noqa: E402


TOLERANCE = 1e-7


def _close(actual: Any, expected: Any) -> bool:
    if actual is None or expected is None:
        return actual is None and expected is None
    if isinstance(expected, str) and "Infinity" in expected:
        expected = math.inf if not expected.startswith("-") else -math.inf
    try:
        left, right = float(actual), float(expected)
    except (TypeError, ValueError):
        return actual == expected
    if math.isinf(left) or math.isinf(right):
        return left == right
    return math.isclose(left, right, rel_tol=1e-8, abs_tol=TOLERANCE)


def _swap(trade: dict[str, Any]) -> float:
    costs = trade["costs"]
    direction = int(trade["direction_code"])
    annual = float(costs["swap_annual_long" if direction == 1 else "swap_annual_short"])
    if annual == 0 or not trade["exits"]:
        return 0.0
    entry = pd.Timestamp(trade["entry_time"])
    final = max(pd.Timestamp(item["time"]) for item in trade["exits"])
    total = 0.0
    day = entry.normalize()
    while day <= final.normalize():
        rollover = day + pd.Timedelta(hours=int(costs["rollover_hour_utc"]))
        if entry < rollover <= final and day.weekday() < 5:
            remaining = 1.0 - sum(
                float(item["weight"]) for item in trade["exits"] if pd.Timestamp(item["time"]) <= rollover
            )
            multiplier = 3.0 if costs["triple_wednesday"] and day.weekday() == 2 else 1.0
            total += float(trade["entry_raw"]) * annual / 365.0 * max(0.0, remaining) * multiplier
        day += pd.Timedelta(days=1)
    return total


def _drawdown(records: list[dict[str, Any]]) -> float | None:
    if not records:
        return None
    equity = peak = maximum = 0.0
    for trade in sorted(records, key=lambda row: (row["exit_time"], row["entry_time"])):
        equity += float(trade["net_r"])
        peak = max(peak, equity)
        maximum = max(maximum, peak - equity)
    return maximum


def reconcile_series(records: list[dict[str, Any]], aggregate: dict[str, Any]) -> dict[str, Any]:
    errors: list[str] = []

    def check(label: str, actual: Any, expected: Any) -> None:
        if not _close(actual, expected):
            errors.append(f"{label}: actual={actual!r} expected={expected!r}")

    for number, trade in enumerate(records):
        prefix = f"trade[{number}]"
        direction = int(trade["direction_code"])
        costs = trade["costs"]
        exits = trade["exits"]
        half_spread = float(costs["spread"]) / 2.0
        commission_side = float(costs["commission_per_side"])
        check(f"{prefix} direction", direction in (-1, 1), True)
        check(f"{prefix} exit count", len(exits) > 0, True)
        check(f"{prefix} weights", sum(float(item["weight"]) for item in exits), 1.0)
        if any(float(item["weight"]) <= 0 for item in exits):
            errors.append(f"{prefix}: non-positive exit weight")

        for exit_number, item in enumerate(exits):
            weight = float(item["weight"])
            slippage = float(item["slippage_cost"]) / weight
            expected_fill = float(item["raw"]) - direction * (half_spread + slippage + commission_side)
            check(f"{prefix} exit[{exit_number}] fill", item["fill"], expected_fill)
            check(f"{prefix} exit[{exit_number}] spread", item["spread_cost"], half_spread * weight)
            check(f"{prefix} exit[{exit_number}] commission", item["commission_cost"], commission_side * weight)

        entry_friction = direction * (float(trade["entry_fill"]) - float(trade["entry_raw"]))
        entry_slippage = entry_friction - half_spread - commission_side
        gross = sum(
            direction * (float(item["raw"]) - float(trade["entry_raw"])) * float(item["weight"])
            for item in exits
        )
        spread = half_spread + sum(float(item["spread_cost"]) for item in exits)
        slippage = entry_slippage + sum(float(item["slippage_cost"]) for item in exits)
        commission = commission_side + sum(float(item["commission_cost"]) for item in exits)
        swap = _swap(trade)
        net = gross - spread - slippage - commission - swap
        fill_net = sum(
            direction * (float(item["fill"]) - float(trade["entry_fill"])) * float(item["weight"])
            for item in exits
        ) - swap
        risk = float(trade["initial_risk"])
        check(f"{prefix} gross_pnl", trade["gross_pnl"], gross)
        check(f"{prefix} spread_cost", trade["spread_cost"], spread)
        check(f"{prefix} slippage_cost", trade["slippage_cost"], slippage)
        check(f"{prefix} commission_cost", trade["commission_cost"], commission)
        check(f"{prefix} swap_cost", trade["swap_cost"], swap)
        check(f"{prefix} net_pnl decomposition", trade["net_pnl"], net)
        check(f"{prefix} net_pnl fills", trade["net_pnl"], fill_net)
        check(f"{prefix} gross_r", trade["gross_r"], gross / risk)
        check(f"{prefix} spread_r", trade["spread_r"], spread / risk)
        check(f"{prefix} slippage_r", trade["slippage_r"], slippage / risk)
        check(f"{prefix} commission_r", trade["commission_r"], commission / risk)
        check(f"{prefix} swap_r", trade["swap_r"], swap / risk)
        check(f"{prefix} net_r", trade["net_r"], net / risk)
        check(f"{prefix} stop flag", trade["stop_out"], any(bool(item["stop"]) for item in exits))
        check(f"{prefix} exit index", trade["exit_index"], max(int(item["index"]) for item in exits))
        check(f"{prefix} holding bars", trade["holding_bars"], int(trade["exit_index"]) - int(trade["entry_index"]) + 1)
        check(f"{prefix} exit time", trade["exit_time"], max(pd.Timestamp(item["time"]) for item in exits).isoformat())

    ordered = sorted(records, key=lambda row: (int(row["entry_index"]), int(row["exit_index"])))
    for previous, current in zip(ordered, ordered[1:]):
        if int(current["entry_index"]) <= int(previous["exit_index"]):
            errors.append(
                f"overlap: entry_index={current['entry_index']} <= previous exit_index={previous['exit_index']}"
            )

    count = len(records)
    net_values = [float(trade["net_r"]) for trade in records]
    gains = sum(value for value in net_values if value > 0)
    losses = -sum(value for value in net_values if value < 0)
    pf = gains / losses if losses > 0 else (math.inf if gains > 0 else None)
    check("aggregate trades", aggregate.get("trades"), count)
    check("aggregate net_r", aggregate.get("net_profit_r"), sum(net_values))
    check("aggregate net_usd", aggregate.get("net_profit_usd_per_oz"), sum(float(t["net_pnl"]) for t in records))
    check("aggregate expectancy", aggregate.get("expectancy_r"), sum(net_values) / count if count else None)
    check("aggregate win_rate", aggregate.get("win_rate"), sum(v > 0 for v in net_values) / count if count else None)
    check("aggregate profit_factor", aggregate.get("profit_factor"), pf)
    check("aggregate max_drawdown", aggregate.get("max_drawdown_r"), _drawdown(records))
    check(
        "aggregate pre_cost_pnl_r",
        aggregate.get("pre_cost_pnl_r", aggregate.get("gross_profit_r")),
        sum(float(trade["gross_r"]) for trade in records),
    )
    for field, trade_field in (
        ("spread_cost_r", "spread_r"),
        ("slippage_cost_r", "slippage_r"),
        ("commission_cost_r", "commission_r"),
        ("swap_cost_r", "swap_r"),
    ):
        expected = sum(float(trade[trade_field]) for trade in records)
        check(f"aggregate {field}", aggregate.get(field, 0.0 if count == 0 else None), expected)
    any_stop = sum(bool(trade["stop_out"]) for trade in records) / count if count else None
    check(
        "aggregate any_stop_rate",
        aggregate.get("trades_with_any_stop_exit_rate", aggregate.get("stop_out_rate")),
        any_stop,
    )
    if "net_loss_rate" in aggregate:
        check("aggregate net_loss_rate", aggregate["net_loss_rate"], sum(v < 0 for v in net_values) / count if count else None)

    return {
        "trades": count,
        "errors": errors,
        "net_r_reconciled": sum(net_values),
        "net_usd_reconciled": sum(float(trade["net_pnl"]) for trade in records),
        "scope": "saved-artifact accounting consistency; not raw-candle or fill-path reconstruction",
    }


def run(args: argparse.Namespace) -> dict[str, Any]:
    output: dict[str, Any] = {}
    for domain, directory, stem in (
        ("development", args.development_dir, "nested"),
        ("external", args.external_dir, "external"),
    ):
        for timeframe in args.timeframes:
            result_path = directory / f"{stem}_{timeframe}.json"
            result = json.loads(result_path.read_text())
            for variant in ("selected", "research", "baseline"):
                records = result[f"{variant}_trade_records"]
                aggregate = (
                    result[f"{variant}_out_of_sample_aggregate"]
                    if domain == "development"
                    else result[variant]["metrics"]
                )
                key = f"{domain}/{timeframe}/{variant}"
                reconciled = reconcile_series(records, aggregate)
                csv_path = directory / f"{stem}_{timeframe}_{variant}_trades.csv"
                frame = pd.read_csv(csv_path)  # empty files must still have headers
                if len(frame) != len(records):
                    reconciled["errors"].append(f"CSV rows={len(frame)} JSON trades={len(records)}")
                if len(frame) and not _close(frame["net_r"].sum(), sum(float(t["net_r"]) for t in records)):
                    reconciled["errors"].append("CSV net_r sum differs from JSON")
                reconciled["csv_rows"] = len(frame)
                reconciled["csv_columns"] = len(frame.columns)
                output[key] = reconciled
                print(f"{key}: trades={len(records)} errors={len(reconciled['errors'])}")
    write_json(args.output, output)
    return output


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--development-dir", type=Path, default=Path(".cache/walk_forward"))
    parser.add_argument("--external-dir", type=Path, default=Path(".cache/walk_forward_external"))
    parser.add_argument("--timeframes", nargs="+", choices=["1h", "4h"], default=["1h", "4h"])
    parser.add_argument("--output", type=Path, default=Path(".cache/walk_forward/reconciliation.json"))
    args = parser.parse_args()
    result = run(args)
    failures = sum(len(row["errors"]) for row in result.values())
    print(f"Reconciliation errors: {failures} across {len(result)} series")
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
