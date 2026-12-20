#!/usr/bin/env python3
"""Reproducible nested walk-forward and separately frozen external evaluation.

Development example (the CSV is deliberately not committed):
  PYTHONPATH=service python service/scripts/run_walk_forward.py develop \
    --data /secure/research/XAU_15m_data.csv --data-format basemax \
    --timeframes 1h 4h --output-dir .cache/walk_forward

Only after the freeze files exist, evaluate a separate explicit-UTC sample.
Running this command touches that sample: never retune on it or claim a later
run is a fresh/untouched holdout. Use a new previously unexamined sample for
any subsequent validation:
  PYTHONPATH=service python service/scripts/run_walk_forward.py external \
    --data /secure/research/XAUUSD_1h.csv --data-format getdata \
    --timeframes 1h 4h --freeze-dir .cache/walk_forward \
    --output-dir .cache/walk_forward_external

The two commands are intentionally separate. ``develop`` truncates the input
at 2024-01-01 and never reads the external file. ``external`` reads only the
freeze and the external file; it does not retune any parameter. Its output is
one evaluation of an already touched sample, not reusable fresh-OOS evidence.
"""

from __future__ import annotations

import argparse
from dataclasses import fields
import hashlib
import json
import math
import os
from pathlib import Path
import sys
from typing import Any

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.backtest import Trade  # noqa: E402
from lib.causal_smc import localize_fixed_offset  # noqa: E402
from lib.walk_forward import (  # noqa: E402
    AuditWorkspace,
    external_evaluation,
    freeze_development,
    run_nested,
)


def _digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _quality(raw: pd.DataFrame, source_minutes: int) -> dict[str, Any]:
    frame = raw.copy()
    frame["time"] = pd.to_datetime(frame["time"], utc=True)
    frame = frame.sort_values("time").reset_index(drop=True)
    gaps = frame["time"].diff().dt.total_seconds() / 3600.0
    expected = source_minutes / 60.0
    bad_envelope = (
        (frame["high"] < frame[["open", "close"]].max(axis=1))
        | (frame["low"] > frame[["open", "close"]].min(axis=1))
        | (frame["high"] < frame["low"])
    )
    return {
        "rows": len(frame),
        "start_utc": frame["time"].min().isoformat() if len(frame) else None,
        "end_utc": frame["time"].max().isoformat() if len(frame) else None,
        "duplicate_timestamps": int(frame["time"].duplicated().sum()),
        "null_cells": int(frame[["time", "open", "high", "low", "close", "volume"]].isna().sum().sum()),
        "invalid_ohlc_envelopes": int(bad_envelope.sum()),
        "zero_volume_rows": int((frame["volume"] == 0).sum()),
        "weekend_rows": int((frame["time"].dt.day_of_week >= 5).sum()),
        "gaps_over_1_5_intervals": int((gaps > expected * 1.5).sum()),
        "max_gap_hours": float(gaps.max()) if len(frame) else None,
        "gap_hours_p95": float(gaps.quantile(0.95)) if len(frame) else None,
    }


def load_basemax(path: Path, offset_hours: float, end: str | None = "2024-01-01") -> tuple[pd.DataFrame, dict[str, Any]]:
    raw = pd.read_csv(path, sep=";")
    raw = raw.rename(columns={"Date": "time", "Open": "open", "High": "high", "Low": "low", "Close": "close", "Volume": "volume"})
    raw["time"] = pd.to_datetime(raw["time"], format="%Y.%m.%d %H:%M")
    raw = localize_fixed_offset(raw, offset_hours)
    raw = raw[(raw["time"] >= "2022-01-01") & (raw["time"] < end)].reset_index(drop=True)
    provenance = {
        "format": "basemax-15m",
        "path_name": path.name,
        "sha256": _digest(path),
        "source_url": "https://github.com/BaseMax/XAUUSD-LSTM/blob/main/XAU_15m_data.csv",
        "upstream": "Kaggle novandraanugrah XAU/USD MetaTrader export; upstream license and broker timezone unverified",
        "repository_license": "MIT; this does not establish underlying data rights",
        "fixed_offset_hours_subtracted": offset_hours,
        "timezone_status": "inferred from weekly reopens; not broker-confirmed",
        "development_end_exclusive": end,
        "quality": _quality(raw, 15),
    }
    return raw, provenance


def load_getdata(path: Path) -> tuple[pd.DataFrame, dict[str, Any]]:
    raw = pd.read_csv(path)
    raw = raw.rename(columns={"datetime": "time", "Open": "open", "High": "high", "Low": "low", "Close": "close", "Volume": "volume"})
    raw["time"] = pd.to_datetime(raw["time"], utc=True)
    raw = raw[["time", "open", "high", "low", "close", "volume"]].sort_values("time").reset_index(drop=True)
    provenance = {
        "format": "getdata-1h",
        "path_name": path.name,
        "sha256": _digest(path),
        "source_url": "https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data/blob/main/XAUUSD_1h.csv",
        "license": "MIT (repository LICENSE); underlying tick-volume provenance still requires broker cross-validation",
        "timezone_status": "explicit ISO UTC timestamps in source",
        "quality": _quality(raw, 60),
    }
    return raw, provenance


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


def write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(sanitize(payload), indent=2, allow_nan=False) + "\n")


TRADE_CSV_COLUMNS = ["timeframe", "variant", *[field.name for field in fields(Trade)]]


def _write_trades(path: Path, records: list[dict[str, Any]], timeframe: str, variant: str) -> None:
    """Write one stable, readable schema even when a series has no trades."""

    rows = []
    for record in records:
        row = dict(record)
        row["timeframe"] = timeframe
        row["variant"] = variant
        rows.append(row)
    extra = sorted({key for row in rows for key in row} - set(TRADE_CSV_COLUMNS))
    if extra:
        raise ValueError(f"update TRADE_CSV_COLUMNS for new trade fields: {extra}")
    path.parent.mkdir(parents=True, exist_ok=True)
    # Missing values remain explicit empty cells; unknown fields fail loudly.
    pd.DataFrame(rows).reindex(columns=TRADE_CSV_COLUMNS).to_csv(path, index=False)


def develop(args: argparse.Namespace) -> None:
    raw, provenance = load_basemax(args.data, args.offset_hours, args.development_end)
    output = args.output_dir
    write_json(output / "development_provenance.json", provenance)
    for timeframe in args.timeframes:
        print(f"[{timeframe}] building development workspace", flush=True)
        workspace = AuditWorkspace.from_raw(raw, timeframe, source_minutes=15)
        print(f"[{timeframe}] base_bars={len(workspace.candles)} mtf={workspace.higher_coverage}", flush=True)
        nested = run_nested(workspace, top_k=args.top_k, include_trades=True)
        write_json(output / f"nested_{timeframe}.json", nested)
        _write_trades(output / f"nested_{timeframe}_selected_trades.csv", nested.get("selected_trade_records", []), timeframe, "selected")
        _write_trades(output / f"nested_{timeframe}_research_trades.csv", nested.get("research_trade_records", []), timeframe, "research")
        _write_trades(output / f"nested_{timeframe}_baseline_trades.csv", nested.get("baseline_trade_records", []), timeframe, "baseline")
        # Write the freeze only after all development folds for this timeframe
        # have completed. No external path is accepted by this subcommand.
        freeze = freeze_development(workspace, top_k=args.top_k)
        write_json(output / f"freeze_{timeframe}.json", freeze)
        print(
            f"[{timeframe}] OOS trades={nested['selected_out_of_sample_aggregate']['trades']} "
            f"PF={nested['selected_out_of_sample_aggregate']['profit_factor']} "
            f"promotable_development={nested['promotable_on_development_only']} "
            f"research_OOS_trades={nested['research_out_of_sample_aggregate']['trades']} "
            f"freeze={freeze['freeze_sha256']}",
            flush=True,
        )


def external(args: argparse.Namespace) -> None:
    raw, provenance = load_getdata(args.data)
    write_json(args.output_dir / "external_provenance.json", provenance)
    for timeframe in args.timeframes:
        freeze_path = args.freeze_dir / f"freeze_{timeframe}.json"
        if not freeze_path.exists():
            raise FileNotFoundError(f"missing development freeze: {freeze_path}; run develop first")
        freeze = json.loads(freeze_path.read_text())
        workspace = AuditWorkspace.from_raw(raw, timeframe, source_minutes=60)
        times = pd.DatetimeIndex(workspace.candles["time"])
        if len(times) <= args.warmup_bars + 2:
            raise ValueError(f"{timeframe} external sample is too short after warm-up")
        # Exclude the first N base bars from evaluation. The event engine still
        # uses only this external file's past for its own warm-up state.
        start = times[args.warmup_bars]
        interval = pd.Timedelta(hours=1 if timeframe == "1h" else 4)
        end = times[-1] + interval
        result = external_evaluation(workspace, freeze, start=start, end=end, include_trades=True)
        result["warmup_bars_excluded"] = args.warmup_bars
        result["external_base_bars"] = len(times)
        result["freeze_sha256"] = freeze.get("freeze_sha256")
        write_json(args.output_dir / f"external_{timeframe}.json", result)
        _write_trades(args.output_dir / f"external_{timeframe}_selected_trades.csv", result.get("selected_trade_records", []), timeframe, "selected")
        _write_trades(args.output_dir / f"external_{timeframe}_research_trades.csv", result.get("research_trade_records", []), timeframe, "research")
        _write_trades(args.output_dir / f"external_{timeframe}_baseline_trades.csv", result.get("baseline_trade_records", []), timeframe, "baseline")
        metric_values = result["selected"]["metrics"]
        print(
            f"[{timeframe}] external trades={metric_values['trades']} PF={metric_values['profit_factor']} "
            f"expectancy={metric_values['expectancy_r']} gate={result['external_gate_passed']}",
            flush=True,
        )


def main() -> None:
    parser = argparse.ArgumentParser()
    subparsers = parser.add_subparsers(dest="command", required=True)
    develop_parser = subparsers.add_parser("develop")
    develop_parser.add_argument("--data", type=Path, required=True)
    develop_parser.add_argument("--data-format", choices=["basemax"], default="basemax")
    develop_parser.add_argument("--offset-hours", type=float, default=2.0)
    develop_parser.add_argument("--development-end", default="2024-01-01")
    develop_parser.add_argument("--timeframes", nargs="+", choices=["1h", "4h"], default=["1h", "4h"])
    develop_parser.add_argument("--top-k", type=int, default=4)
    develop_parser.add_argument("--output-dir", type=Path, default=Path(".cache/walk_forward"))
    develop_parser.set_defaults(handler=develop)

    external_parser = subparsers.add_parser("external")
    external_parser.add_argument("--data", type=Path, required=True)
    external_parser.add_argument("--data-format", choices=["getdata"], default="getdata")
    external_parser.add_argument("--timeframes", nargs="+", choices=["1h", "4h"], default=["1h", "4h"])
    external_parser.add_argument("--freeze-dir", type=Path, default=Path(".cache/walk_forward"))
    external_parser.add_argument("--output-dir", type=Path, default=Path(".cache/walk_forward_external"))
    external_parser.add_argument("--warmup-bars", type=int, default=100)
    external_parser.set_defaults(handler=external)
    args = parser.parse_args()
    args.handler(args)


if __name__ == "__main__":
    main()
