#!/usr/bin/env python3
"""Build the human-readable audit from saved, sanitized result artifacts."""

from __future__ import annotations

import csv
import json
from pathlib import Path
from typing import Any


ROOT = Path(__file__).resolve().parents[2]
DEV = ROOT / ".cache/walk_forward"
EXT = ROOT / ".cache/walk_forward_external"
FACTOR = ROOT / ".cache/factor_audit"
OUT = ROOT / "docs/QUANT_AUDIT.md"
EXPORT = ROOT / "docs/audit"


def load(path: Path) -> Any:
    return json.loads(path.read_text())


METRIC_EXPORT_FIELDS = (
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
)


def metric_export(metrics: dict[str, Any], prefix: str = "") -> dict[str, Any]:
    aliases = {
        "pre_cost_pnl_r": ("pre_cost_pnl_r", "gross_profit_r"),
        "trades_with_any_stop_exit_rate": ("trades_with_any_stop_exit_rate", "stop_out_rate"),
    }
    row = {}
    for field in METRIC_EXPORT_FIELDS:
        value = None
        for candidate in aliases.get(field, (field,)):
            if candidate in metrics:
                value = metrics[candidate]
                break
        if field == "commission_cost_r" and value is None and metrics.get("trades") == 0:
            value = 0.0
        row[f"{prefix}{field}"] = value
    return row


def bootstrap_export(bootstrap: dict[str, Any] | None, prefix: str = "") -> dict[str, Any]:
    bootstrap = bootstrap or {}
    interval = bootstrap.get("expectancy_ci95") or [None, None]
    return {
        f"{prefix}bootstrap_expectancy_low": interval[0],
        f"{prefix}bootstrap_expectancy_high": interval[1],
        f"{prefix}bootstrap_month_blocks": bootstrap.get("month_blocks"),
        f"{prefix}bootstrap_single_block_degenerate": bootstrap.get("single_block_degenerate"),
    }


def write_csv_export(name: str, rows: list[dict[str, Any]]) -> None:
    EXPORT.mkdir(parents=True, exist_ok=True)
    fields: list[str] = []
    for row in rows:
        for key in row:
            if key not in fields:
                fields.append(key)
    with (EXPORT / name).open("w", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=fields, lineterminator="\n")
        writer.writeheader()
        for row in rows:
            writer.writerow(
                {
                    key: (
                        json.dumps(value, sort_keys=True, allow_nan=False)
                        if isinstance(value, (dict, list))
                        else value
                    )
                    for key, value in row.items()
                }
            )


def write_json_export(name: str, payload: Any) -> None:
    EXPORT.mkdir(parents=True, exist_ok=True)
    (EXPORT / name).write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n")


def fmt(value: Any, digits: int = 3) -> str:
    if value is None:
        return "—"
    if isinstance(value, str):
        if value in ("Infinity", "inf", "+Infinity"):
            return "∞"
        if value in ("-Infinity", "-inf"):
            return "−∞"
        return value
    if isinstance(value, bool):
        return "yes" if value else "no"
    try:
        number = float(value)
    except (TypeError, ValueError):
        return str(value)
    if number == float("inf"):
        return "∞"
    if number == float("-inf"):
        return "−∞"
    return f"{number:.{digits}f}"


def pct(value: Any) -> str:
    return "—" if value is None else f"{100 * float(value):.1f}%"


def ci(value: Any) -> str:
    if not value:
        return "—"
    return f"[{fmt(value[0])}, {fmt(value[1])}]"


def metric_table(rows: list[tuple[str, dict[str, Any], Any]]) -> str:
    lines = [
        "| Series | Trades | Net win rate | Any stop exit | PF (net R) | Expectancy R | Max DD R | Net R after costs | Net USD/oz after costs | Bootstrap expectancy 95% |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---|",
    ]
    for label, m, interval in rows:
        any_stop = m.get("trades_with_any_stop_exit_rate", m.get("stop_out_rate"))
        lines.append(
            f"| {label} | {m.get('trades', 0)} | {pct(m.get('win_rate'))} | {pct(any_stop)} | {fmt(m.get('profit_factor'))} | "
            f"{fmt(m.get('expectancy_r'))} | {fmt(m.get('max_drawdown_r'))} | {fmt(m.get('net_profit_r'))} | "
            f"{fmt(m.get('net_profit_usd_per_oz'), 2)} | {ci(interval)} |"
        )
    return "\n".join(lines)


def cost_table(rows: list[tuple[str, dict[str, Any]]]) -> str:
    lines = [
        "| Series | Pre-cost P&L R (can be negative) | Spread R | Slippage R | Commission R | Swap R | Net R | Net USD/oz |",
        "|---|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for label, m in rows:
        pre_cost = m.get("pre_cost_pnl_r", m.get("gross_profit_r"))
        # Early saved zero-trade schemas omitted commission; no trades means
        # exactly zero cost, not an unknown value.
        commission = m.get("commission_cost_r", 0.0 if m.get("trades") == 0 else None)
        lines.append(
            f"| {label} | {fmt(pre_cost)} | {fmt(m.get('spread_cost_r'))} | "
            f"{fmt(m.get('slippage_cost_r'))} | {fmt(commission)} | {fmt(m.get('swap_cost_r'))} | "
            f"{fmt(m.get('net_profit_r'))} | {fmt(m.get('net_profit_usd_per_oz'), 2)} |"
        )
    return "\n".join(lines)


def config_summary(c: dict[str, Any]) -> str:
    stop = c.get("stop_mode")
    if stop == "atr":
        stop = f"ATR {c.get('atr_stop_multiple')}×"
    else:
        stop = f"{stop} buffer {c.get('stop_buffer_atr')} ATR"
    tp = c.get("tp_mode")
    if tp == "fixed":
        tp = f"fixed {c.get('target_r')}R"
    elif tp == "partial":
        tp = f"{c.get('partial_fraction')} at {c.get('partial_r')}R → {c.get('final_target_r')}R; BE={c.get('move_to_breakeven')}"
    return f"swing={c.get('swing_length')}, lookback={c.get('lookback')}, wave={c.get('wave_mode')}, MTF={c.get('mtf_mode')}, {stop}, {tp}, session={c.get('session_mode')}"


def factor_table(result: dict[str, Any]) -> str:
    lines = [
        "| Factor | IS trades | IS PF | IS Exp R | OOS trades | OOS net WR | OOS PF | OOS Exp R | OOS Max DD R | OOS Net R | OOS Net USD/oz | OOS bootstrap Exp 95% | Sample/CI screen |",
        "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|",
    ]
    for record in result["records"]:
        im = record["in_sample"]["metrics"]
        om = record["out_of_sample"]
        interval = record.get("bootstrap_out_of_sample", {}).get("expectancy_ci95")
        lines.append(
            f"| {record['name']} | {im.get('trades', 0)} | {fmt(im.get('profit_factor'))} | {fmt(im.get('expectancy_r'))} | "
            f"{om.get('trades', 0)} | {pct(om.get('win_rate'))} | {fmt(om.get('profit_factor'))} | {fmt(om.get('expectancy_r'))} | "
            f"{fmt(om.get('max_drawdown_r'))} | {fmt(om.get('net_profit_r'))} | {fmt(om.get('net_profit_usd_per_oz'), 2)} | {ci(interval)} | "
            f"{fmt(record['sample_gate_passed'])} |"
        )
    return "\n".join(lines)


def fold_table(result: dict[str, Any]) -> str:
    lines = [
        "| Fold | Series | IS trades | IS PF | IS Exp R | OOS trades | OOS net WR | OOS PF | OOS Exp R | OOS Max DD R | OOS Net R |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for fold in result["folds"]:
        for series, label in (("selected", "gated"), ("research", "research"), ("baseline", "baseline")):
            im = fold[f"{series}_in_sample"]["metrics"]
            om = fold[f"{series}_out_of_sample"]["metrics"]
            lines.append(
                f"| {fold['fold']['name']} | {label} | {im.get('trades', 0)} | {fmt(im.get('profit_factor'))} | {fmt(im.get('expectancy_r'))} | "
                f"{om.get('trades', 0)} | {pct(om.get('win_rate'))} | {fmt(om.get('profit_factor'))} | {fmt(om.get('expectancy_r'))} | "
                f"{fmt(om.get('max_drawdown_r'))} | {fmt(om.get('net_profit_r'))} |"
            )
    return "\n".join(lines)


def sensitivity_table(result: dict[str, Any]) -> str:
    lines = [
        "| Config | Cost | Path | Trades | PF | Exp R | Max DD R | Net R | Net USD/oz |",
        "|---|---|---|---:|---:|---:|---:|---:|---:|",
    ]
    for row in result["records"]:
        if row["collision_rule"] != "stop_first":
            continue
        m = row["metrics"]
        lines.append(
            f"| {row['config_name']} | {row['cost']} | {row['collision_rule']} | {m['trades']} | {fmt(m.get('profit_factor'))} | "
            f"{fmt(m.get('expectancy_r'))} | {fmt(m.get('max_drawdown_r'))} | {fmt(m.get('net_profit_r'))} | {fmt(m.get('net_profit_usd_per_oz'), 2)} |"
        )
    return "\n".join(lines)


def export_artifacts(
    nested: dict[str, Any],
    freezes: dict[str, Any],
    external: dict[str, Any],
    factors: dict[str, Any],
    sensitivities: dict[str, Any],
    freeze_hashes: dict[str, Any],
    causality: list[dict[str, Any]],
    reconciliation: dict[str, Any],
    null_review: dict[str, Any],
    dev_prov: dict[str, Any],
    ext_prov: dict[str, Any],
) -> None:
    """Write compact, derived, versionable tables; never export raw candles."""

    metric_rows: list[dict[str, Any]] = []

    def add_metric_row(
        dataset: str,
        timeframe: str,
        series: str,
        period: str,
        metrics: dict[str, Any],
        bootstrap: dict[str, Any] | None,
        config: dict[str, Any] | None,
        selection_model: str,
        recorded_hash: str | None = None,
    ) -> None:
        check = freeze_hashes["freezes"][timeframe]
        row = {
            "dataset": dataset,
            "timeframe": timeframe,
            "series": series,
            "period": period,
            "selection_model": selection_model,
            "config": config,
            "recorded_freeze_sha256": recorded_hash,
            "canonical_freeze_sha256": check["canonical_freeze_sha256"] if recorded_hash else None,
        }
        row.update(metric_export(metrics))
        row.update(bootstrap_export(bootstrap))
        metric_rows.append(row)

    fold_rows: list[dict[str, Any]] = []
    factor_rows: list[dict[str, Any]] = []
    sensitivity_rows: list[dict[str, Any]] = []
    for timeframe in ("1h", "4h"):
        n = nested[timeframe]
        for series in ("baseline", "selected", "research"):
            add_metric_row(
                "development_nested_oos",
                timeframe,
                series,
                "2022-07-01/2024-01-01 outer tests",
                n[f"{series}_out_of_sample_aggregate"],
                n.get(f"{series}_bootstrap_out_of_sample"),
                None,
                "fold_local" if series != "baseline" else "fixed_baseline",
            )
        f = freezes[timeframe]
        for series in ("baseline", "selected", "research"):
            payload = f[f"{series}_in_sample"]
            add_metric_row(
                "development_full_is",
                timeframe,
                series,
                f"{f['train_start']}/{f['train_end']}",
                payload["metrics"],
                payload["bootstrap"],
                payload["config"],
                "full_development_freeze",
                f.get("freeze_sha256"),
            )
        e = external[timeframe]
        for series in ("baseline", "selected", "research"):
            payload = e[series]
            add_metric_row(
                "external_post_freeze_TOUCHED",
                timeframe,
                series,
                f"{e['start']}/{e['end']}",
                payload["metrics"],
                payload["bootstrap"],
                payload["config"],
                "frozen_external_touched_not_fresh_oos",
                e.get("freeze_sha256"),
            )
        for fold in n["folds"]:
            for series in ("baseline", "selected", "research"):
                train = fold[f"{series}_in_sample"]
                test = fold[f"{series}_out_of_sample"]
                row = {
                    "timeframe": timeframe,
                    "fold": fold["fold"]["name"],
                    "series": series,
                    "train_start": fold["fold"]["train_start"],
                    "train_end": fold["fold"]["train_end"],
                    "test_start": fold["fold"]["test_start"],
                    "test_end": fold["fold"]["test_end"],
                    "config": train["config"],
                }
                row.update(metric_export(train["metrics"], "is_"))
                row.update(metric_export(test["metrics"], "oos_"))
                row.update(bootstrap_export(train["bootstrap"], "is_"))
                row.update(bootstrap_export(test["bootstrap"], "oos_"))
                fold_rows.append(row)
        for record in factors[timeframe]["records"]:
            row = {
                "timeframe": timeframe,
                "factor": record["name"],
                "config": record["config"],
                "sample_gate_passed": record["sample_gate_passed"],
            }
            row.update(metric_export(record["in_sample"]["metrics"], "is_"))
            row.update(metric_export(record["out_of_sample"], "oos_"))
            row.update(bootstrap_export(record["in_sample"]["bootstrap"], "is_"))
            row.update(bootstrap_export(record["bootstrap_out_of_sample"], "oos_"))
            factor_rows.append(row)
        for record in sensitivities[timeframe]["records"]:
            row = {
                "timeframe": timeframe,
                "config_name": record["config_name"],
                "cost": record["cost"],
                "collision_rule": record["collision_rule"],
                "config": record["config"],
            }
            row.update(metric_export(record["metrics"]))
            row.update(bootstrap_export(record["bootstrap"]))
            sensitivity_rows.append(row)

    write_csv_export("metrics.csv", metric_rows)
    write_csv_export("fold_metrics.csv", fold_rows)
    write_csv_export("factor_sensitivity.csv", factor_rows)
    write_csv_export("cost_path_sensitivity.csv", sensitivity_rows)
    write_csv_export("freeze_hashes.csv", [{"timeframe": tf, **row} for tf, row in freeze_hashes["freezes"].items()])
    write_csv_export("causality_prefix.csv", causality)
    reconciliation_rows = []
    for key, row in reconciliation.items():
        domain, timeframe, series = key.split("/")
        reconciliation_rows.append({"domain": domain, "timeframe": timeframe, "series": series, **row})
    write_csv_export("reconciliation.csv", reconciliation_rows)
    write_json_export("freeze_hash_verification.json", freeze_hashes)
    write_json_export("causality_prefix.json", causality)
    write_json_export("reconciliation.json", reconciliation)
    write_json_export("artifact_null_review.json", null_review)
    write_json_export(
        "summary.json",
        {
            "decision": "NO_STRATEGY_PROMOTION",
            "audit_date": "2026-12-18",
            "branch": "arena/d62cbb3f-xauusd-analysis-website",
            "base_commit": "cfd80bf73b42c4321d48820ff2550c916258be7a",
            "validation": {
                "python_tests_passed": 47,
                "python_version": "3.11.2",
                "project_python_requirement": ">=3.12,<3.13",
                "npm_typecheck_passed": True,
                "next_build_passed": True,
                "npm_vulnerabilities": {"moderate": 1, "high": 1},
            },
            "development_provenance": dev_prov,
            "external_provenance": ext_prov,
            "external_sample_status": "TOUCHED; do not retune or claim fresh OOS",
            "gates": {
                tf: {
                    "development_passed": nested[tf]["promotable_on_development_only"],
                    "development_gate": nested[tf]["promotion_gate"],
                    "external_passed": external[tf]["external_gate_passed"],
                    "external_gate": external[tf]["external_gate"],
                    "recorded_freeze_hash_matches_canonical": freeze_hashes["freezes"][tf]["recorded_matches_canonical"],
                }
                for tf in ("1h", "4h")
            },
            "reconciliation_errors": sum(len(row["errors"]) for row in reconciliation.values()),
            "null_review_totals": null_review["totals"],
        },
    )


def main() -> None:
    nested = {tf: load(DEV / f"nested_{tf}.json") for tf in ("1h", "4h")}
    freezes = {tf: load(DEV / f"freeze_{tf}.json") for tf in ("1h", "4h")}
    external = {tf: load(EXT / f"external_{tf}.json") for tf in ("1h", "4h")}
    factors = {tf: load(FACTOR / f"factors_{tf}.json") for tf in ("1h", "4h")}
    sensitivities = {tf: load(FACTOR / f"sensitivity_{tf}.json") for tf in ("1h", "4h")}
    dev_prov = load(DEV / "development_provenance.json")
    ext_prov = load(EXT / "external_provenance.json")
    reconciliation = load(DEV / "reconciliation.json")
    causality = load(DEV / "causality_prefix.json")
    freeze_hashes = load(DEV / "freeze_hash_verification.json")
    null_review = load(FACTOR / "artifact_null_review.json")
    export_artifacts(
        nested,
        freezes,
        external,
        factors,
        sensitivities,
        freeze_hashes,
        causality,
        reconciliation,
        null_review,
        dev_prov,
        ext_prov,
    )

    parts: list[str] = []
    add = parts.append
    add("# XAU/USD SMC causal audit and walk-forward optimization")
    add("")
    add("**Decision: NO STRATEGY PROMOTION / NO PRODUCTION CONFIGURATION CHANGE.**")
    add("The research engine and backtester are new, but no candidate met the protocol's sample, outer-OOS, bootstrap, and external gates. No strategy configuration, risk engine, or Supabase schema was promoted. Changes are limited to research/audit tooling, API request validation, explicit-UTC feed parsing, and source-aware display labels; the legacy signal engine remains unchanged and its dashboard signals are not causally validated executions.")
    add("")
    add("- Audit date: 2026-12-18 (UTC). Branch: `arena/d62cbb3f-xauusd-analysis-website`; base: `cfd80bf73b42c4321d48820ff2550c916258be7a`.")
    add("- Validation: `47 passed` in the Python suite; `npm run typecheck` and `npm run build` passed after `npm ci`. Python compilation and `git diff --check` passed. npm reported 2 dependency vulnerabilities (1 moderate, 1 high); no dependency upgrade was made.")
    add("- Python verification used the available Python 3.11.2 environment. The project declares Python 3.12 (`service/pyproject.toml`), so a 3.12 runtime check remains required before deployment.")
    add("- Derived machine-readable exports are in [`audit/summary.json`](audit/summary.json) and the accompanying CSV/JSON files under `docs/audit/` (metrics, folds, factors, cost/path sensitivity, freeze hashes, causality, reconciliation, and null review). Raw candles and full trade-history artifacts remain ignored under `.cache/`.")
    add("")
    add("## 1. Executive interpretation")
    add("")
    add("1. The pinned `smartmoneyconcepts==0.0.27` implementation is not event-time causal. The new research path timestamps confirmation separately from the pivot/origin and executes only at the next bar open.")
    add("2. The first exploratory leaderboard was rejected: it ranked on validation folds and selected tiny samples. The final internal protocol re-selects independently inside each training window; it does not read that fold's test period during selection.")
    add("3. Calendar 2024 had already been inspected in earlier exploratory runs. It is **not** claimed as a fresh holdout. Development was truncated at 2024-01-01 for the final nested run. A separate explicit-UTC GetData sample was evaluated only after development freeze files were written; it has **now been touched** and must not be reused for tuning or described as a fresh/untouched OOS holdout.")
    add("4. The external 1H result is positive for the frozen config but has only 9 trades and a bootstrap interval crossing zero. The external baseline has only 3 trades. Neither supports a statistically significant improvement. External 4H has zero trades.")
    add("5. Accordingly there is no honest exact `swing_length`/MTF/stop/TP/session setting that satisfies the requested ‘maximize OOS without an insignificant sample’ criterion. The exact frozen research hypotheses are recorded below, explicitly **not recommended for deployment**.")
    add("")
    add("## 2. Data, provenance, and protocol")
    add("")
    add("### Development data")
    add("")
    add(f"- File: `.cache/audit/XAU_15m_data.csv`; SHA-256 `{dev_prov['sha256']}`.")
    add(f"- Used rows: {dev_prov['quality']['rows']:,}, {dev_prov['quality']['start_utc']} through {dev_prov['quality']['end_utc']}; development end exclusive `{dev_prov['development_end_exclusive']}`.")
    add(f"- Quality: {dev_prov['quality']['duplicate_timestamps']} duplicate timestamps, {dev_prov['quality']['null_cells']} null cells, {dev_prov['quality']['invalid_ohlc_envelopes']} invalid OHLC envelopes, {dev_prov['quality']['zero_volume_rows']} zero-volume rows; maximum gap {dev_prov['quality']['max_gap_hours']}h.")
    add("- BaseMax repository MIT licensing does not establish rights in the linked Kaggle/MetaTrader upstream data. The fixed UTC+2 conversion is inferred from reopen behavior, **not broker-confirmed**. Results are therefore exploratory research, not a certified spot/futures benchmark.")
    add("- Completed fixed-width bars only: 1H = 11,792 bars; 4H = 2,558 bars. MTF: 1H→4H uses 2,558 completed 4H bars; 4H→daily uses 513 completed UTC sessions (endpoint days dropped; observed source-bar counts 75–92 per day).")
    add("")
    add("### External evaluation data — already touched; no fresh holdout remains")
    add("")
    add(f"- File: `.cache/audit/XAUUSD_1h.csv`; SHA-256 `{ext_prov['sha256']}`; source declares ISO UTC bar-open timestamps and tick volume (price updates), with repository MIT license. Underlying broker/tick-volume provenance still needs cross-validation. [3](https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data)")
    add(f"- Quality: {ext_prov['quality']['rows']:,} rows, {ext_prov['quality']['start_utc']} through {ext_prov['quality']['end_utc']}; {ext_prov['quality']['duplicate_timestamps']} duplicates, {ext_prov['quality']['invalid_ohlc_envelopes']} invalid envelopes, {ext_prov['quality']['zero_volume_rows']} zero-volume rows; maximum gap {ext_prov['quality']['max_gap_hours']}h (weekly reopens dominate).")
    add("- External base bars: 1H = 3,006; 4H = 652 completed aggregates; daily MTF = 129 sessions. The first 100 base bars are excluded from evaluation. External periods are 2026-04-01 11:00 UTC–2026-09-25 21:00 UTC for 1H and 2026-04-24 04:00 UTC–2026-09-25 20:00 UTC for 4H.")
    add("- This is a separate source/instrument proxy, not a matched same-broker futures-versus-spot holdout. Price level, session calendar, tick-volume meaning, and basis can differ from development data. **The sample has already been evaluated; do not retune on it or reuse it for a fresh-OOS claim.** A future validation requires a new, previously unexamined period/source frozen before inspection.")
    add("")
    add("### Fold and selection rules")
    add("")
    add("- Outer development folds: WF1 train 2022-01-01–2022-07-01 / test 2022-07-01–2023-01-01; WF2 train 2022-01-01–2023-01-01 / test 2023-01-01–2023-07-01; WF3 train 2022-01-01–2023-07-01 / test 2023-07-01–2024-01-01. All intervals are start-inclusive/end-exclusive by entry timestamp; open trades are liquidated at the fold boundary.")
    add("- Each fold evaluates 686 unique staged configs (96 signal/MTF, 450 stop/TP, 150 session/quality including overlaps/deduplication). The selector sees training metrics only (`AuditWorkspace.select_on_training()`, `service/lib/walk_forward.py:365-429`). Top-k=4 parents are used at each stage; this is a staged grid, not an exhaustive factorial over every interaction.")
    add("- Training shortlist: at least 30 trades, positive expectancy and PF>1. Development promotion screen: at least 60 aggregate OOS trades, at least 5 in every fold, at least 2 positive folds, positive expectancy/PF, and month-block bootstrap expectancy CI lower bound >0. External screen: at least 30 trades plus positive expectancy/PF and bootstrap lower bound >0. These are gates, not proof of statistical significance.")
    add("- `selected` means the gated fold-local series; its config can change by fold. `research` is a separately labelled training-only, ungated exploratory series and is never promotable under this protocol. `baseline` is swing=5, lookback=20, exhaustion, MTF off, ATR 1.5×, fixed 2R, 24h, with 120/60 maximum holding bars for 1H/4H.")
    add("")
    add("### Freeze hashes")
    add("")
    add("| Timeframe | Recorded legacy freeze SHA-256 | Canonical saved-JSON SHA-256 | Recorded = canonical | External used recorded hash |")
    add("|---|---|---|---|---|")
    for tf in ("1h", "4h"):
        check = freeze_hashes["freezes"][tf]
        add(
            f"| {tf} | `{check['recorded_freeze_sha256']}` | `{check['canonical_freeze_sha256']}` | "
            f"{fmt(check['recorded_matches_canonical'])} | {fmt(check['external_matches_development_freeze'])} |"
        )
    add("")
    add("The original 4H hash was computed before non-finite PF values were normalized for JSON, so it is **not reproducible from the saved artifact**. The canonical value above is reported separately; the old value is preserved for provenance, not silently replaced. Current `freeze_hash_version=2` code hashes canonical JSON and fails closed on a mismatch. The 1H legacy hash verifies; the 4H external series had zero trades and is not promotable in any case. Machine-readable verification: `.cache/walk_forward/freeze_hash_verification.json`.")
    add("")
    add("## 3. Phase 1 — causality, execution, feeds, and costs")
    add("")
    add("### 3.1 Bug and fix register")
    add("")
    add("| Location | Finding | Fix / status |")
    add("|---|---|---|")
    add("| `.venv/lib/python3.11/site-packages/smartmoneyconcepts/smc.py:151-205` (`swing_highs_lows`) | Centered `shift(-...)` windows and global cleanup use later candles and rewrite earlier pivots. | New `service/lib/causal_smc.py:271-307`: pivot at `i` is emitted only at `known_index=i+swing_length`; no global future cleanup. |")
    add("| Same package `smc.py:222-373` (`bos_choch`) | BOS/CHoCH is written to earlier swing positions (`:258-331`) and later breaks are searched at `:335-360`; event time is not confirmation time. | New structure events are stamped on the actual close-confirmed break bar (`causal_smc.py:460-484`). |")
    add("| Same package `smc.py:72-124` (`fvg`) | `shift(-1)` uses the next candle; mitigation scans later rows. | New three-candle FVG is known at the right confirming candle (`causal_smc.py:434-458`); bullish bounds are left-high/right-low and bearish bounds are right-high/left-low. Regression tests cover both directions. |")
    add("| Same package `smc.py:376-570` (`ob`) | Full-frame swing state and subsequent mitigation are calculated before an event-time consumer can know them. | New OB events carry `known_index`, origin, structure index, volume/percentage and as-of mitigation (`causal_smc.py:332-360`). |")
    add("| Same package `smc.py:573-698` (`liquidity`) | Full-sample high/low range at `:595`, future grouping and future sweep searches at `:622-690`. | New active zones use ATR tolerance known at confirmation, explicit `known_index`, and close-back-rejection sweeps (`causal_smc.py:376-432`, `:486-505`). |")
    add("| `service/lib/analysis.py:243-249`; `service/lib/signals.py:54-56,92-125` | Production calls the legacy full-frame functions and builds latest-row/tail alerts, with no historical `known_at` or next-open execution contract. | New research signal builder: `causal_smc.py:514-650`; executor: `backtest.py:287-317`. **Not yet wired into the live endpoint.** |")
    add("| `lib/risk.ts:60-88` | Reference entry is `last.close` (`:69`), fixed 1.5×ATR stop and 1R/2R/3R targets, with no transaction costs. | Kept as a UI reference only; it is not used as backtest evidence. New simulator uses next open and fill-based costs. |")
    add("| `service/api/analyze.py` request boundary | Non-object JSON and invalid integer/enum fields could fail before the analysis `try` block; limits were unbounded. | Added a 64-KiB body cap and bounded type/range/enum validation with HTTP 400 before feed calls. Mocked valid/fallback/fail-soft contract tests pass; the legacy engine is unchanged. |")
    add("| `service/lib/feeds.py` / dashboard feed labels | TwelveData omitted explicit UTC and naive timestamps were not normalized; cTrader/spot/futures labels could be wrong. | Request now pins UTC/ascending order and parsing normalizes to aware UTC. `lib/feed.ts` provides source-aware last-scan labels; footer warns history is not feed-aligned. Basis/storage identity remain unresolved. |")
    add("| `service/lib/waves.py:13-20` | One-sided RSI gains/losses can collapse to the `fillna(50)` fallback. | New `wilder_rsi` handles zero gain/loss explicitly (`causal_smc.py:190-213`). |")
    add("")
    add("Earlier pinned-package diagnostics on a 2022 1H `head(1000)` sample found 106 swings and 38 BOS/CHoCH, with all 38 stamped before `BrokenIndex`; PDH/PDL non-null counts were 0 with RangeIndex versus 998 with DatetimeIndex. These are leak diagnostics, not a profitable before/after benchmark.")
    add("")
    add(f"### 3.2 Causality verification")
    add("")
    add(f"- Real-data prefix audit: **{sum(bool(row['signals_equal']) and bool(row['trades_equal']) for row in causality)}/{len(causality)} checks passed**. At three cuts per timeframe, full-history and truncated-history signal dictionaries and trade-level entry/exit/P&L records matched for the tested baseline, frozen, research, and MTF configs. The saved driver is `service/scripts/run_causality_audit.py`; canonical payload hashes and boundary liquidation are recorded in `.cache/walk_forward/causality_prefix.json`.")
    add("- Synthetic/mocked tests cover bullish/bearish FVG bounds, prefix invariance, next-open entry, stop/target collision branches, partial/breakeven and opening gaps, adverse gaps, weighted triple-Wednesday swap, fold liquidation, non-overlap, MTF close mapping, liquidity confirmation/rejection/reuse boundaries, incomplete bar/session coverage, feed timezone/basis, fold-local selector isolation, freeze tampering, empty CSV schemas, metric labels, and API request/fallback boundaries.")
    add("- This is evidence for the tested research path, not a proof that every possible legacy payload or future production integration is causal. The live endpoint remains a separate integration blocker.")
    add("")
    add("### 3.3 Execution and cost model")
    add("")
    add("- Entry is `signal_index + 1` at that bar's **open**, never the signal close (`backtest.py:296-317`). Stops/targets are fixed from information available at the signal close. Trades are non-overlapping; another entry on the exit bar is disallowed.")
    add("- Base scenario: $0.40/oz full spread ($0.20 each side), $0.05/oz slippage per side, $0.10 session-open extra, $0.25 gap extra, $0.10 stop extra, zero commission. Low/stress spreads are $0.30/$0.50 with corresponding slippage and swap stresses (`backtest.py:25-76`). These are scenarios, not broker quotes.")
    add("- Swap is charged on the remaining weighted position at 22:00 UTC weekdays, with triple Wednesday; base annualized assumptions are 4% long / 2% short (`backtest.py:259-285`). This models multi-day 4H holding costs but is not a specific broker's swap table.")
    add("- Opening-gap exits use bar-open timestamps; ambiguous intrabar exits use bar-close timestamps and are labelled `bar_close_unknown_intrabar` (`backtest.py:412-445`). OHLC bars cannot establish path order. Default is conservative stop-first; `target_first` is only a sensitivity (`backtest.py:506-536`). Partial fills consume the remainder of an ambiguous bar.")
    add("- Session filters are fixed-UTC **opening-window proxies**, not full DST-aware sessions: `london_ny` 07:00–09:00 and 13:00–16:00; `overlap` 13:00–16:00; `london` 07:00–09:00; `ny` 13:00–15:00 (`backtest.py:167-179`). Session-open cost proxies are 07:00, 08:00, 13:30 and 14:30 UTC (`:182-190`).")
    add("- No verified economic-news calendar was available. Therefore news-specific slippage is **not estimated**; session/gap stresses must not be relabelled as news-adjusted results. Max drawdown is closed-trade equity drawdown in R, not intrabar MAE. Net USD/oz assumes an initial one-ounce position, no compounding, and includes spread, slippage, commission and swap.")
    add("")
    add("### 3.4 GC=F versus TwelveData/cTrader spot")
    add("")
    add("A real paired-feed measurement could not be completed in this sandbox: the GC=F/yfinance request failed at the Yahoo SSL/network boundary and returned zero rows; `TWELVE_DATA_API_KEY` is not configured; no cTrader integration/module is present. No numerical basis or volume-correlation claim is made.")
    add("")
    add("The contractual differences are material:")
    add("")
    add("- CME GC is 100 troy ounces per contract, quoted in USD/oz, with exchange-traded volume and CME Globex hours/a daily break. [1](https://www.cmegroup.com/markets/metals/precious/gold.contractSpecs.html) GC=F is also a continuous futures series, so contract roll/basis must be identified before comparing levels.")
    add("- TwelveData documents `timezone=Exchange` as the default and supports explicit `UTC` for intraday data; its volume is provider/instrument-defined. [2](https://twelvedata.com/docs/market-data/time-series) `fetch_spot_candles()` now sends `timezone=UTC` and `order=asc`, then normalizes naive/aware values to aware UTC under that explicit request contract. Mocked regressions cover the request and parsing; no authenticated live response or empirical alignment was obtained.")
    add("- GetData explicitly calls its volume tick volume/number of price updates. [3](https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data) CME contracts, broker tick counts and cTrader spot volume cannot be thresholded as if they were one unit.")
    add("- `fetch_dual_feed()` still returns dual frames without intersection, common-calendar validation, basis adjustment or volume metadata. `lib/fetch.ts` hard-codes GC=F queries, and `lib/scan.ts` persists a spot fallback under the GC=F symbol/key. Display labels are now source-aware through `lib/feed.ts` (`cTrader` is no longer mislabeled TwelveData), and the footer says the last-scan history is not feed-aligned and legacy signals are not validated executions. These display fixes do not repair storage identity or prove alignment.")
    add("- New read-only diagnostic: `service/lib/feed_alignment.py:19-154`. It rejects undocumented naive timestamps, reports lag/coverage/basis/volume Spearman diagnostics, and computes trailing basis only from pairs at or before `asof`. Under a constant basis `b=F−S`, spot-equivalent levels are `F−b`; actual entry must still be the next spot open. A changing basis changes Entry/SL/TP distances and R, so no automatic basis correction was applied to the audit results.")
    add("")
    add("## 4. Phase 2 — results")
    add("")
    add("All tables below are generated from the saved JSON artifacts. `—` means undefined/no trades or not stored in the legacy aggregate, not zero performance. Net win rate is `net_r > 0`; net loss rate is separately `net_r < 0`. “Any stop exit” includes a partial-profit trade that later stops out, so it is **not** the loss rate. PF is positive net R divided by absolute negative net R; ∞ means no losing trade and is not stable. Pre-cost P&L R can be negative. Aggregate R sums each trade's `net_pnl / initial_risk`, while USD/oz sums `net_pnl`; different per-trade risk sizes can therefore make their signs or rankings diverge. Bootstrap intervals from few trades/months can be degenerate and are not significance proof.")
    add("")
    for tf in ("1h", "4h"):
        add(f"### {tf} — nested outer-OOS (fold-local selection)")
        add("")
        n = nested[tf]
        rows = [
            ("Baseline", n["baseline_out_of_sample_aggregate"], None),
            ("Gated fold-selected", n["selected_out_of_sample_aggregate"], n["selected_bootstrap_out_of_sample"].get("expectancy_ci95")),
            ("Ungated research (exploratory)", n["research_out_of_sample_aggregate"], n["research_bootstrap_out_of_sample"].get("expectancy_ci95")),
        ]
        add(metric_table(rows))
        add("")
        add(cost_table([(label, m) for label, m, _ in rows]))
        add("")
        add(f"Development promotion screen passed: **{fmt(n['promotable_on_development_only'])}**. This aggregate is a walk-forward series, not one fixed config. Full fold detail is in Appendix A and `.cache/walk_forward/nested_{tf}.json`.")
        add("")
        add(f"### {tf} — final development in-sample fit (2022-01-01–2024-01-01)")
        add("")
        f = freezes[tf]
        rows = []
        for key, label in (("baseline", "Baseline"), ("selected", "Frozen gated choice"), ("research", "Frozen research hypothesis")):
            payload = f[f"{key}_in_sample"]
            rows.append((label, payload["metrics"], payload["bootstrap"].get("expectancy_ci95")))
        add(metric_table(rows))
        add("")
        add("These are in-sample/resubstitution figures and are not evidence of OOS generalization. The frozen gated choice and research hypothesis are:")
        add("")
        add(f"- **Gated:** `{config_summary(f['selection']['chosen_config'])}`; reason: {f['selection']['chosen_reason']}.")
        add(f"- **Research only:** `{config_summary(f['selection']['research_config'])}`.")
        add("")
        add(f"### {tf} — post-freeze external evaluation (already evaluated; not a fresh holdout)")
        add("")
        e = external[tf]
        rows = []
        for key, label in (("baseline", "Baseline"), ("selected", "Frozen gated choice"), ("research", "Frozen research hypothesis")):
            payload = e[key]
            rows.append((label, payload["metrics"], payload["bootstrap"].get("expectancy_ci95")))
        add(metric_table(rows))
        add("")
        add(cost_table([(label, payload["metrics"]) for (label, payload) in (("Baseline", e["baseline"]), ("Frozen gated", e["selected"]), ("Frozen research", e["research"]))]))
        add("")
        add(f"External gate passed: **{fmt(e['external_gate_passed'])}**. Period: `{e['start']}` to `{e['end']}`; warm-up excluded: {e['warmup_bars_excluded']} base bars. No parameters were changed after this evaluation. This sample is now touched and is not available for retuning or a subsequent fresh-OOS claim.")
        add("")
    add("### Requested factor sensitivity (fixed configs, same outer folds)")
    add("")
    add("These rows are one-factor/fixed-config sensitivities, not the nested selector's fold-changing aggregate. They are descriptive and subject to multiple-comparison risk. Every factor row has now been inspected, so these development folds are touched and cannot be reused as untouched validation for a chosen factor. `Sample/CI screen` is only a screen; it is not a promotion decision. Full configs and trade records are in `.cache/factor_audit/factors_{1h,4h}.json` and compact CSVs.")
    add("")
    for tf in ("1h", "4h"):
        add(f"#### {tf} factor table")
        add("")
        add(factor_table(factors[tf]))
        add("")
    add("### Cost and intraday-path sensitivity")
    add("")
    add("The following uses **development fold slices after the full-development freeze**. For the frozen selected/research configs, those slices were included in the final training selection, so this is resubstitution sensitivity—not independent outer-OOS evidence, even though the driver iterates the fold test intervals. It is not a new selection. Low/base/stress costs are shown with stop-first path handling. Target-first was also run; all nine stop-first/target-first pairs per timeframe (18 across both) had identical metrics in these samples. An earlier inline screen found zero initial-level same-bar collisions in the inspected real trades, but it was not a lower-timeframe path reconstruction or an independent executable fill validation. The synthetic collision test verifies that the branches differ when a collision exists; identical real-data results are a null result, not validated path robustness.")
    add("")
    for tf in ("1h", "4h"):
        add(f"#### {tf}")
        add("")
        add(sensitivity_table(sensitivities[tf]))
        add("")
    add("### Null, infinity, and legacy-schema review")
    add("")
    add("This review does not alter saved results. Null `cooldown` means “inherit lookback”; null `liquidity_fallback_r` means “reject when no target exists.” Zero-trade rates/expectancy are undefined rather than zero. One-sided blocks can legitimately have no average win or loss. Infinite PF means no losing net-R trade in that block and is unstable. Legacy aggregates use the old `gross_profit_r`/`stop_out_rate` labels; the report maps them to the explicit meanings above, while new code writes `pre_cost_pnl_r`, `net_loss_rate`, and `trades_with_any_stop_exit_rate`.")
    add("")
    add("| Artifact | Metric blocks | Zero-trade blocks | Null metric values | Infinite PF cells | Degenerate bootstrap intervals | Unexpected required nulls |")
    add("|---|---:|---:|---:|---:|---:|---:|")
    for path, row in null_review["files"].items():
        add(
            f"| `{path}` | {row['metric_blocks']} | {row['zero_trade_blocks']} | {row['undefined_metric_values']} | "
            f"{row['infinite_pf_cells']} | {len(row['degenerate_bootstrap_intervals'])} | {len(row['unexpected_nulls'])} |"
        )
    totals = null_review["totals"]
    add(
        f"| **Total** | **{totals['metric_blocks']}** | **{totals['zero_trade_blocks']}** | **{totals['undefined_metric_values']}** | "
        f"**{totals['infinite_pf_cells']}** | **{len(totals['degenerate_bootstrap_intervals'])}** | **{len(totals['unexpected_nulls'])}** |"
    )
    add("")
    add("The two degenerate intervals are the 4H WF1 research OOS block and the external 1H research block; neither can support a significance claim. No unexpected null occurred in a required numeric field of a non-empty metric block. Most nulls are expected zero-trade/one-sided-block values. The large legacy-field counts are schema relabeling, not newly missing performance data. Full machine-readable detail: `.cache/factor_audit/artifact_null_review.json`.")
    add("")
    add("## 5. Phase 3 — exact recommendation and integration status")
    add("")
    add("### Recommendation")
    add("")
    add("**No setting is recommended for live deployment.** In particular, do not promote the positive external 1H result: 9 trades, PF 1.479, expectancy +0.268R, bootstrap expectancy 95% [-1.009, +0.906], versus a 3-trade baseline. Do not promote any 4H setting: the frozen external config made zero trades and the internal research series had only 6 losing trades.")
    add("")
    add("If another research iteration is authorized, the **hypothesis only** to carry forward is the frozen 1H gated config:")
    add("")
    add("```text")
    c = freezes["1h"]["selection"]["chosen_config"]
    add(f"swing_length={c['swing_length']}; lookback/cooldown={c['lookback']}/{c['lookback']}; wave=exhaustion; MTF=4H structure;")
    add(f"stop=ATR {c['atr_stop_multiple']}× signal-close ATR (min/max risk {c['min_stop_atr']}/{c['max_stop_atr']} ATR);")
    add(f"TP=50% at {c['partial_r']}R, move stop to breakeven, remaining 50% at {c['final_target_r']}R;")
    add(f"session=24h; OB volume/percentage=FVG displacement filters=off; max holding={c['max_holding_bars']} bars; path=stop-first.")
    add("```")
    add("")
    add("This is not a winning recommendation: its external sample is underpowered and its internal nested aggregate is only 24 trades with bootstrap CI crossing zero. For 4H, retain the baseline as a **no-trade/unevaluated reference**, not as a validated strategy: swing=5, lookback=20, exhaustion, MTF off, ATR=1.5×, fixed 2R, 24h, max holding=60.")
    add("")
    add("### Python/engine changes present")
    add("")
    add("- `service/lib/causal_smc.py`: new causal event engine, completed-bar/session resampling, ATR/RSI/EMA/PDH/PDL features, MTF mapping and 3/3 signal generation.")
    add("- `service/lib/backtest.py`: next-open event-time simulator, structural/ATR stops, fixed/liquidity/partial targets, sessions, gaps, swaps, cost decomposition, fold liquidation, metrics and month-block bootstrap.")
    add("- `service/lib/walk_forward.py`: fold-local nested selector, freeze and external gates.")
    add("- `service/lib/feed_alignment.py`: read-only timestamp/basis/volume diagnostic.")
    add("- `service/scripts/run_walk_forward.py`, `run_factor_audit.py`, `run_causality_audit.py`, `reconcile_trades.py`, `review_artifacts.py`, `build_audit_report.py`: reproducible drivers, verification, and reporting. `run_quant_audit.py` remains an earlier exploratory driver and must not be used as promotion evidence.")
    add("- `service/tests/`: 47 baseline, causal/backtest, walk-forward, feed, and mocked API boundary tests (`test_analysis.py`, `test_causal_backtest.py`, `test_walk_forward.py`, `test_feeds.py`, `test_api_boundaries.py`).")
    add("")
    add("### Supabase and Vercel UI")
    add("")
    add("No migration was applied and no remote Supabase mutation was performed because there is no winning configuration to promote. The current schema (`supabase/migrations/20261218000001_init.sql:8-149`) stores candles/events/signals but has no causal `known_at`/`known_index`, engine version, executable signal ID, next-open entry, fold/OOS label, config hash, fill-level spread/slippage/swap, or net-R fields. `candles` uniqueness at `:20` also lacks source/feed identity, so matched futures/spot histories need an explicit feed key before storage.")
    add("")
    add("A future migration should add immutable `strategy_configs`, `backtest_runs`, `backtest_trades`, and `feed_alignments` tables (or equivalent columns), with `known_at`, `entry_time`, `exit_time`, `fold_id`, `is_oos`, `config_hash`, `engine_version`, `source`, `basis`, cost components and raw/fill prices. It should be written only after a config passes the gates and should be deployed with a backward-compatible API adapter. No such migration is represented as applied here.")
    add("")
    add("No strategy/risk UI was promoted. Source-aware feed labels and an explicit legacy-signal footer were added; `npm run typecheck` and `npm run build` pass. `lib/risk.ts` still shows reference levels from `last.close`, and spot-fallback persistence still needs a source-aware symbol/key migration before live causal signals are exposed as executable advice.")
    add("")
    add("## 6. Reconciliation and reproducibility")
    add("")
    add(f"Independent saved-trade reconciliation checked fill-based P&L, cost decomposition, exit weights, swap, aggregate counts/R/USD, CSV readability and non-overlap. **{sum(len(v['errors']) for v in reconciliation.values())} errors** across {len(reconciliation)} series. Driver: `service/scripts/reconcile_trades.py`; artifact: `.cache/walk_forward/reconciliation.json`. All 12 CSVs parse, including zero-trade files with stable 33-column headers. This is accounting consistency, not independent reconstruction from raw candles or proof of executable fills/profitability.")
    add("")
    add("```bash")
    add("PYTHONPATH=service .venv/bin/python -m pytest service/tests -q")
    add("PYTHONPATH=service .venv/bin/python service/scripts/run_walk_forward.py develop \\")
    add("  --data .cache/audit/XAU_15m_data.csv --data-format basemax \\")
    add("  --timeframes 1h 4h --top-k 4 --output-dir .cache/walk_forward")
    add("# Historical reproduction only: GetData is ALREADY TOUCHED. Do not retune on it")
    add("# or claim another run is fresh OOS; new validation needs a new frozen sample.")
    add("PYTHONPATH=service .venv/bin/python service/scripts/run_walk_forward.py external \\")
    add("  --data .cache/audit/XAUUSD_1h.csv --data-format getdata \\")
    add("  --timeframes 1h 4h --freeze-dir .cache/walk_forward \\")
    add("  --output-dir .cache/walk_forward_external --warmup-bars 100")
    add("PYTHONPATH=service .venv/bin/python service/scripts/run_factor_audit.py \\")
    add("  --data .cache/audit/XAU_15m_data.csv --timeframes 1h 4h \\")
    add("  --freeze-dir .cache/walk_forward --output-dir .cache/factor_audit")
    add("PYTHONPATH=service .venv/bin/python service/scripts/run_causality_audit.py \\")
    add("  --data .cache/audit/XAU_15m_data.csv --timeframes 1h 4h \\")
    add("  --freeze-dir .cache/walk_forward --external-dir .cache/walk_forward_external \\")
    add("  --output-dir .cache/walk_forward")
    add("PYTHONPATH=service .venv/bin/python service/scripts/reconcile_trades.py")
    add("PYTHONPATH=service .venv/bin/python service/scripts/review_artifacts.py")
    add("PYTHONPATH=service .venv/bin/python service/scripts/build_audit_report.py")
    add("npm run typecheck && npm run build")
    add("```")
    add("")
    add("Raw data CSVs and full trade-level artifacts remain under ignored `.cache/`. Compact derived CSV/JSON exports are under `docs/audit/`; neither the report nor those exports contains raw market history.")
    add("")
    add("## Appendix A — fold-level nested detail")
    add("")
    for tf in ("1h", "4h"):
        add(f"### {tf}")
        add("")
        add(fold_table(nested[tf]))
        add("")
    add("## Appendix B — source references")
    add("")
    add("1. [CME Group — Gold Futures Contract Specifications](https://www.cmegroup.com/markets/metals/precious/gold.contractSpecs.html): 100 troy ounces, USD/oz, Globex hours and contract volume context.")
    add("2. [Twelve Data — Time Series API](https://twelvedata.com/docs/market-data/time-series): intraday timezone parameter/default and provider volume semantics.")
    add("3. [GetData — XAUUSD 1H OHLCV](https://github.com/getdata-finance/xauusd-1h-ohlcv-metals-historical-data): explicit UTC bar-open schema, tick-volume definition, sample coverage and MIT repository license.")
    add("4. [BaseMax — XAUUSD-LSTM](https://github.com/BaseMax/XAUUSD-LSTM): development CSV source; upstream Kaggle/MetaTrader provenance and timezone remain unverified.")
    add("")
    add("---")
    add("")
    add("**Bottom line:** the causal research implementation is testable and the accounting reconciles, but the evidence is underpowered and externally inconsistent across sources. No live strategy, risk-level, causal-signal UI, or Supabase schema promotion is justified by this audit.")

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(parts) + "\n")
    print(f"Wrote {OUT} ({len(parts)} blocks)")


if __name__ == "__main__":
    main()
