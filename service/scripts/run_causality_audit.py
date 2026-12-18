#!/usr/bin/env python3
"""Re-run real-data prefix invariance and saved-freeze hash verification.

This script reads development data only. It never reads the touched GetData
external sample. At each cut it compares the full-history research path with a
newly built prefix workspace, including period-boundary liquidation, signal
payloads, and every trade/exit/P&L field.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import sys
from typing import Any

import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.backtest import StrategyConfig, Trade  # noqa: E402
from lib.walk_forward import AuditWorkspace, baseline_config, freeze_digest  # noqa: E402
from scripts.run_walk_forward import load_basemax, sanitize, write_json  # noqa: E402


DEFAULT_CUTS = ("2022-07-01", "2023-01-01", "2023-07-01")


def _canonical(value: Any) -> str:
    return json.dumps(
        sanitize(value),
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    )


def _digest(value: Any) -> str:
    return hashlib.sha256(_canonical(value).encode()).hexdigest()


def _trade_dicts(trades: list[Trade]) -> list[dict[str, Any]]:
    return [trade.to_dict() for trade in trades]


def run_prefix_audit(args: argparse.Namespace) -> list[dict[str, Any]]:
    raw, provenance = load_basemax(args.data, args.offset_hours, args.development_end)
    write_json(args.output_dir / "development_provenance.json", provenance)
    records: list[dict[str, Any]] = []
    for timeframe in args.timeframes:
        print(f"[{timeframe}] building full development workspace", flush=True)
        full = AuditWorkspace.from_raw(raw, timeframe, source_minutes=15)
        freeze = json.loads((args.freeze_dir / f"freeze_{timeframe}.json").read_text())
        candidates = (
            ("baseline", baseline_config(timeframe)),
            ("selected", StrategyConfig(**freeze["selection"]["chosen_config"])),
            ("research", StrategyConfig(**freeze["selection"]["research_config"])),
        )
        configs: list[tuple[str, StrategyConfig]] = []
        seen: set[str] = set()
        for name, config in candidates:
            key = _canonical(config.to_dict())
            if key not in seen:
                configs.append((name, config))
                seen.add(key)

        for cut in args.cuts:
            cut_time = pd.Timestamp(cut)
            if cut_time.tzinfo is None:
                cut_time = cut_time.tz_localize("UTC")
            else:
                cut_time = cut_time.tz_convert("UTC")
            cut_index = int(full.candles["time"].searchsorted(cut_time))
            prefix_raw = raw[raw["time"] < cut_time].reset_index(drop=True)
            print(f"[{timeframe}] cut={cut} base_index={cut_index}; building prefix", flush=True)
            prefix = AuditWorkspace.from_raw(prefix_raw, timeframe, source_minutes=15)
            if len(prefix.candles) != cut_index:
                raise AssertionError(
                    f"{timeframe} {cut}: prefix base bars {len(prefix.candles)} != full cut index {cut_index}"
                )

            for name, config in configs:
                # A signal on the last prefix bar has no next-open entry inside
                # the prefix and is excluded from this executable-prefix check.
                full_signals = [s for s in full.signals_for(config) if int(s["index"]) < cut_index - 1]
                prefix_signals = [s for s in prefix.signals_for(config) if int(s["index"]) < len(prefix.candles) - 1]
                # period(..., end=cut) deliberately liquidates at the last bar
                # before the cut. This tests the actual fold-boundary contract;
                # filtering only already-closed trades would miss that case.
                _, full_trades, _ = full.period(config, "2022-01-01", cut_time)
                _, prefix_trades, _ = prefix.period(config, "2022-01-01", cut_time)
                full_trade_rows = _trade_dicts(full_trades)
                prefix_trade_rows = _trade_dicts(prefix_trades)
                record = {
                    "timeframe": timeframe,
                    "variant": name,
                    "cut": cut,
                    "cut_index": cut_index,
                    "prefix_base_bars": len(prefix.candles),
                    "config": config.to_dict(),
                    "signals_full": len(full_signals),
                    "signals_prefix": len(prefix_signals),
                    "signals_equal": _canonical(full_signals) == _canonical(prefix_signals),
                    "signals_sha256": _digest(full_signals),
                    "prefix_signals_sha256": _digest(prefix_signals),
                    "trades_full": len(full_trade_rows),
                    "trades_prefix": len(prefix_trade_rows),
                    "trades_equal": _canonical(full_trade_rows) == _canonical(prefix_trade_rows),
                    "trades_sha256": _digest(full_trade_rows),
                    "prefix_trades_sha256": _digest(prefix_trade_rows),
                }
                records.append(record)
                print(
                    f"[{timeframe}] {cut} {name}: signals={record['signals_full']}/{record['signals_prefix']} "
                    f"equal={record['signals_equal']}; trades={record['trades_full']}/{record['trades_prefix']} "
                    f"equal={record['trades_equal']}",
                    flush=True,
                )
    write_json(args.output_dir / "causality_prefix.json", records)
    return records


def verify_freeze_hashes(args: argparse.Namespace) -> dict[str, Any]:
    rows: dict[str, Any] = {}
    for timeframe in args.timeframes:
        freeze_path = args.freeze_dir / f"freeze_{timeframe}.json"
        freeze = json.loads(freeze_path.read_text())
        recorded = freeze.get("freeze_sha256")
        canonical = freeze_digest(freeze)
        external_path = args.external_dir / f"external_{timeframe}.json"
        external_recorded = None
        if external_path.exists():
            external_recorded = json.loads(external_path.read_text()).get("freeze_sha256")
        rows[timeframe] = {
            "freeze_path": str(freeze_path),
            "recorded_freeze_sha256": recorded,
            "canonical_freeze_sha256": canonical,
            "recorded_matches_canonical": recorded == canonical,
            "recorded_hash_version": int(freeze.get("freeze_hash_version", 1)),
            "external_recorded_freeze_sha256": external_recorded,
            "external_matches_development_freeze": external_recorded == recorded if external_recorded else None,
            "note": (
                "canonical SHA-256 over saved JSON with non-finite numbers normalized; hash metadata excluded"
            ),
        }
    payload = {
        "algorithm": "SHA-256",
        "canonicalization": "sorted JSON; NaN=null; +/-Infinity strings; hash metadata excluded",
        "current_hash_version": 2,
        "freezes": rows,
    }
    write_json(args.output_dir / "freeze_hash_verification.json", payload)
    return payload


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--offset-hours", type=float, default=2.0)
    parser.add_argument("--development-end", default="2024-01-01")
    parser.add_argument("--timeframes", nargs="+", choices=["1h", "4h"], default=["1h", "4h"])
    parser.add_argument("--cuts", nargs="+", default=list(DEFAULT_CUTS))
    parser.add_argument("--freeze-dir", type=Path, default=Path(".cache/walk_forward"))
    parser.add_argument("--external-dir", type=Path, default=Path(".cache/walk_forward_external"))
    parser.add_argument("--output-dir", type=Path, default=Path(".cache/walk_forward"))
    parser.add_argument("--skip-prefix", action="store_true")
    args = parser.parse_args()
    records = [] if args.skip_prefix else run_prefix_audit(args)
    hashes = verify_freeze_hashes(args)
    failures = [row for row in records if not row["signals_equal"] or not row["trades_equal"]]
    print(f"Prefix checks: {len(records) - len(failures)}/{len(records)} passed")
    for timeframe, row in hashes["freezes"].items():
        print(
            f"[{timeframe}] freeze hash recorded={row['recorded_freeze_sha256']} "
            f"canonical={row['canonical_freeze_sha256']} match={row['recorded_matches_canonical']}"
        )
    if failures:
        raise SystemExit(f"{len(failures)} prefix comparisons failed; see {args.output_dir / 'causality_prefix.json'}")


if __name__ == "__main__":
    main()
