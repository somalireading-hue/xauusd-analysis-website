"""Nested, fold-local model selection for the XAU/USD SMC research audit.

The selector in this module never receives a fold's test period.  A config is
chosen from the preceding training window, then frozen before the next window
is evaluated.  This is intentionally separate from the exploratory grid driver:
a leaderboard calculated on validation folds is not walk-forward evidence.

The thresholds below are research gates, not a claim that 30 or 60 trades alone
proves statistical significance.  Final promotion also requires out-of-sample
bootstrap support and a separate external sample frozen before its first
evaluation. Once evaluated, that sample is touched and cannot be reused as a
fresh holdout or for retuning.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, replace
import hashlib
import json
import math
from typing import Any, Iterable

import numpy as np
import pandas as pd

from lib.backtest import (
    BASE_COSTS,
    CostModel,
    StrategyConfig,
    Trade,
    bootstrap_metrics,
    metrics,
    run_backtest,
)
from lib.causal_smc import (
    SMCResult,
    build_mtf_arrays,
    completed_bar_resample,
    completed_session_resample,
    compute_smc,
    generate_signals,
)


SWING_VALUES = (2, 3, 5, 8)
LOOKBACK_VALUES = (20, 40, 60)
WAVE_MODES = ("exhaustion", "ema")
MTF_MODES = ("off", "structure", "ema", "structure_ema")
SESSION_VARIANTS = ("24h", "london_ny", "overlap", "london", "ny")
STOP_VARIANTS = (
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
)
TP_VARIANTS = (
    {"tp_mode": "fixed", "target_r": 1.0},
    {"tp_mode": "fixed", "target_r": 2.0},
    {"tp_mode": "fixed", "target_r": 3.0},
    {"tp_mode": "partial", "partial_r": 1.5, "partial_fraction": 0.5, "final_target_r": 2.5, "move_to_breakeven": True},
    {"tp_mode": "partial", "partial_r": 1.5, "partial_fraction": 0.5, "final_target_r": 3.0, "move_to_breakeven": True},
    {"tp_mode": "partial", "partial_r": 1.5, "partial_fraction": 0.5, "final_target_r": 3.0, "move_to_breakeven": False},
    {"tp_mode": "liquidity", "liquidity_min_r": 1.5, "liquidity_fallback_r": 3.0},
    {"tp_mode": "liquidity", "liquidity_min_r": 1.5, "liquidity_fallback_r": None},
    {"tp_mode": "liquidity_partial", "partial_r": 1.5, "partial_fraction": 0.5, "liquidity_min_r": 2.5, "liquidity_fallback_r": 3.0},
)
QUALITY_VARIANTS = (
    {},
    {"min_ob_volume_ratio": 1.0},
    {"min_ob_percentage": 50.0},
    {"require_fvg_after_sweep": True, "min_fvg_displacement_atr": 0.8},
    {"require_fvg_after_sweep": True, "min_fvg_displacement_atr": 1.2},
    {"min_ob_volume_ratio": 1.0, "require_fvg_after_sweep": True, "min_fvg_displacement_atr": 0.8},
)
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


@dataclass(frozen=True)
class Fold:
    name: str
    train_start: str
    train_end: str
    test_start: str
    test_end: str


DEVELOPMENT_FOLDS = (
    Fold("WF1", "2022-01-01", "2022-07-01", "2022-07-01", "2023-01-01"),
    Fold("WF2", "2022-01-01", "2023-01-01", "2023-01-01", "2023-07-01"),
    Fold("WF3", "2022-01-01", "2023-07-01", "2023-07-01", "2024-01-01"),
)
DEVELOPMENT_TRAIN = Fold("DEVELOPMENT", "2022-01-01", "2024-01-01", "2024-01-01", "2025-01-01")

# A shortlist gate is deliberately distinct from the final promotion gate.
MIN_TRAIN_TRADES = 30
MIN_OOS_TRADES = 60
MIN_EXTERNAL_TRADES = 30
FREEZE_HASH_VERSION = 2
_FREEZE_HASH_FIELDS = {
    "freeze_sha256",
    "canonical_freeze_sha256",
    "legacy_freeze_sha256",
    "freeze_hash_version",
}


def _freeze_json_safe(value: Any) -> Any:
    """Canonicalize non-finite numbers before hashing saved freeze artifacts."""

    if isinstance(value, dict):
        return {str(key): _freeze_json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_freeze_json_safe(item) for item in value]
    if isinstance(value, np.integer):
        return int(value)
    if isinstance(value, np.floating):
        value = float(value)
    if isinstance(value, float):
        if math.isnan(value):
            return None
        if math.isinf(value):
            return "Infinity" if value > 0 else "-Infinity"
    return value


def freeze_digest(payload: dict[str, Any]) -> str:
    """Hash the canonical JSON body, excluding hash-version metadata fields."""

    body = {key: value for key, value in payload.items() if key not in _FREEZE_HASH_FIELDS}
    encoded = json.dumps(
        _freeze_json_safe(body),
        sort_keys=True,
        default=str,
        allow_nan=False,
    ).encode()
    return hashlib.sha256(encoded).hexdigest()


def baseline_config(timeframe: str) -> StrategyConfig:
    if timeframe not in {"1h", "4h"}:
        raise ValueError(f"unsupported timeframe: {timeframe}")
    return StrategyConfig(max_holding_bars=120 if timeframe == "1h" else 60)


def config_key(config: StrategyConfig | dict[str, Any]) -> str:
    value = config.to_dict() if isinstance(config, StrategyConfig) else config
    return json.dumps(value, sort_keys=True, separators=(",", ":"))


def _finite(value: Any) -> float | None:
    if value is None:
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def rank_period(record: dict[str, Any]) -> dict[str, Any]:
    """Rank one training period with an explicit small-sample penalty."""

    aggregate = record["metrics"]
    count = int(aggregate.get("trades") or 0)
    expectancy = _finite(aggregate.get("expectancy_r"))
    pf_raw = aggregate.get("profit_factor")
    pf = _finite(pf_raw)
    pf_capped = min(pf, 5.0) if pf is not None else (5.0 if pf_raw == math.inf else 0.0)
    expectancy_value = expectancy if expectancy is not None else -999.0
    sample_factor = min(1.0, count / 60.0)
    if expectancy_value > 0:
        score = expectancy_value * pf_capped * sample_factor
    else:
        # A losing config must not rank above a zero-trade config merely because
        # its PF is zero or undefined.
        score = expectancy_value * (1.0 + sample_factor)
    eligible = bool(
        count >= MIN_TRAIN_TRADES
        and expectancy_value > 0
        and pf_raw is not None
        and (pf is not None and pf > 1.0 or pf_raw == math.inf)
    )
    record["selection"] = {
        "score": float(score),
        "trades": count,
        "shortlist_eligible": eligible,
        "sample_factor": sample_factor,
    }
    return record


def _record(workspace: "AuditWorkspace", config: StrategyConfig, start: str, end: str) -> dict[str, Any]:
    metric_values, _, _ = workspace.period(config, start, end)
    return rank_period({"config": config.to_dict(), "metrics": metric_values})


def _choose_parents(records: list[dict[str, Any]], baseline: dict[str, Any], count: int) -> list[dict[str, Any]]:
    viable = [record for record in records if record["selection"]["shortlist_eligible"]]
    # If the timeframe is underpowered, still inspect every rule family, but
    # mark the resulting selection as underpowered and never promote it.
    pool = viable if viable else records
    ordered = sorted(pool, key=lambda record: record["selection"]["score"], reverse=True)
    selected = ordered[:count]
    keys = {config_key(record["config"]) for record in selected}
    if config_key(baseline["config"]) not in keys:
        selected.append(baseline)
    unique: dict[str, dict[str, Any]] = {}
    for record in selected:
        unique[config_key(record["config"])] = record
    return list(unique.values())


@dataclass
class Selection:
    chosen_config: StrategyConfig
    research_config: StrategyConfig
    chosen_reason: str
    records: list[dict[str, Any]]
    counts: dict[str, int]

    def summary(self) -> dict[str, Any]:
        ordered = sorted(self.records, key=lambda record: record["selection"]["score"], reverse=True)
        return {
            "chosen_config": self.chosen_config.to_dict(),
            "research_config": self.research_config.to_dict(),
            "chosen_reason": self.chosen_reason,
            "counts": self.counts,
            "shortlist_eligible_count": sum(bool(r["selection"]["shortlist_eligible"]) for r in self.records),
            "top_training_configs": ordered[:15],
        }


class AuditWorkspace:
    """Cached causal event streams and period evaluations for one timeframe."""

    def __init__(
        self,
        candles: pd.DataFrame,
        timeframe: str,
        *,
        higher_candles: pd.DataFrame | None = None,
        higher_timeframe: str | None = None,
        higher_coverage: dict[str, Any] | None = None,
    ) -> None:
        if timeframe not in {"1h", "4h"}:
            raise ValueError(f"unsupported timeframe: {timeframe}")
        if len(candles) < 3:
            raise ValueError("not enough completed base candles")
        self.timeframe = timeframe
        self.candles = candles.reset_index(drop=True)
        self.results = {swing: compute_smc(self.candles, timeframe, swing_length=swing) for swing in SWING_VALUES}
        self.higher_coverage = higher_coverage or {}
        self.mtf: tuple[np.ndarray, np.ndarray] | None = None
        if higher_candles is not None and higher_timeframe is not None and len(higher_candles) >= 3:
            higher = compute_smc(higher_candles, higher_timeframe, swing_length=5)
            self.mtf = build_mtf_arrays(self.results[5], higher)
            self.higher_result = higher
        else:
            self.higher_result = None
        self.mtf_modes = MTF_MODES if self.mtf is not None else ("off",)
        self._signal_cache: dict[str, list[dict[str, Any]]] = {}
        self._period_cache: dict[str, tuple[dict[str, Any], list[Trade], dict[str, int]]] = {}

    @classmethod
    def from_raw(
        cls,
        raw: pd.DataFrame,
        timeframe: str,
        *,
        source_minutes: int = 15,
        daily_min_source_bars: int = 12,
    ) -> "AuditWorkspace":
        """Build completed base and higher bars from a raw OHLCV frame.

        For 1H the MTF source is 4H. For 4H it is a completed UTC daily session
        with coverage recorded; scheduled market closures make a strict 96-slot
        daily rule inappropriate.
        """

        base_minutes = 60 if timeframe == "1h" else 240
        candles = completed_bar_resample(raw, source_minutes, timeframe, base_minutes)
        if timeframe == "1h":
            higher = completed_bar_resample(raw, source_minutes, "4h", 240)
            higher_tf = "4h"
            coverage = {"timeframe": "4h", "bars": len(higher), "rule": "complete fixed-width bars"}
        else:
            higher = completed_session_resample(
                raw,
                source_minutes,
                "1d",
                1440,
                min_source_bars=daily_min_source_bars,
            )
            higher_tf = "1D"
            coverage = {
                "timeframe": "1d",
                "bars": len(higher),
                "rule": "completed UTC sessions; endpoint days dropped",
                "min_source_bars": daily_min_source_bars,
                "source_bars_min": int(higher["source_bars"].min()) if len(higher) else None,
                "source_bars_max": int(higher["source_bars"].max()) if len(higher) else None,
                "source_bars_median": float(higher["source_bars"].median()) if len(higher) else None,
            }
        return cls(candles, timeframe, higher_candles=higher, higher_timeframe=higher_tf, higher_coverage=coverage)

    def signals_for(self, config: StrategyConfig) -> list[dict[str, Any]]:
        subset = {field: getattr(config, field) for field in SIGNAL_FIELDS}
        key = json.dumps(subset, sort_keys=True)
        if key not in self._signal_cache:
            self._signal_cache[key] = generate_signals(
                self.results[config.swing_length],
                lookback=config.lookback,
                wave_mode=config.wave_mode,
                exhaustion_min_atr=config.exhaustion_min_atr,
                mtf_mode=config.mtf_mode,
                mtf_structure=self.mtf[0] if self.mtf is not None else None,
                mtf_ema=self.mtf[1] if self.mtf is not None else None,
                min_ob_volume_ratio=config.min_ob_volume_ratio,
                min_ob_percentage=config.min_ob_percentage,
                min_fvg_displacement_atr=config.min_fvg_displacement_atr,
                require_fvg_after_sweep=config.require_fvg_after_sweep,
                cooldown=0,
            )
        return self._signal_cache[key]

    def period(
        self,
        config: StrategyConfig,
        start: str | pd.Timestamp,
        end: str | pd.Timestamp,
        costs: CostModel = BASE_COSTS,
    ) -> tuple[dict[str, Any], list[Trade], dict[str, int]]:
        start_value = pd.Timestamp(start).isoformat()
        end_value = pd.Timestamp(end).isoformat()
        cost_key = json.dumps(asdict(costs), sort_keys=True)
        key = "\n".join((config_key(config), start_value, end_value, cost_key))
        if key not in self._period_cache:
            trades, skipped = run_backtest(
                self.results[config.swing_length],
                config,
                costs,
                start=start_value,
                end=end_value,
                signals=self.signals_for(config),
            )
            self._period_cache[key] = (metrics(trades), trades, skipped)
        return self._period_cache[key]

    def select_on_training(self, start: str, end: str, *, top_k: int = 4) -> Selection:
        """Select using only [start, end); no test-period metric is read."""

        baseline = baseline_config(self.timeframe)
        baseline_record = _record(self, baseline, start, end)
        stage1 = [baseline_record]
        seen = {config_key(baseline)}
        for swing in SWING_VALUES:
            for lookback in LOOKBACK_VALUES:
                for wave_mode in WAVE_MODES:
                    for mtf_mode in self.mtf_modes:
                        config = replace(baseline, swing_length=swing, lookback=lookback, wave_mode=wave_mode, mtf_mode=mtf_mode)
                        key = config_key(config)
                        if key in seen:
                            continue
                        seen.add(key)
                        stage1.append(_record(self, config, start, end))
        parents1 = _choose_parents(stage1, baseline_record, top_k)

        stage2 = [baseline_record]
        seen = {config_key(baseline)}
        for parent in parents1:
            parent_config = StrategyConfig(**parent["config"])
            for stop in STOP_VARIANTS:
                for tp in TP_VARIANTS:
                    config = replace(parent_config, **stop, **tp)
                    key = config_key(config)
                    if key in seen:
                        continue
                    seen.add(key)
                    stage2.append(_record(self, config, start, end))
        parents2 = _choose_parents(stage2, baseline_record, top_k)

        stage3 = [baseline_record]
        seen = {config_key(baseline)}
        for parent in parents2:
            parent_config = StrategyConfig(**parent["config"])
            for session in SESSION_VARIANTS:
                for quality in QUALITY_VARIANTS:
                    config = replace(parent_config, session_mode=session, **quality)
                    key = config_key(config)
                    if key in seen:
                        continue
                    seen.add(key)
                    stage3.append(_record(self, config, start, end))

        all_records: dict[str, dict[str, Any]] = {}
        for record in stage1 + stage2 + stage3:
            all_records[config_key(record["config"])] = record
        records = list(all_records.values())
        research = max(records, key=lambda record: record["selection"]["score"])
        eligible = [record for record in records if record["selection"]["shortlist_eligible"]]
        if eligible:
            chosen_record = max(eligible, key=lambda record: record["selection"]["score"])
            reason = "training shortlist gate passed; outer OOS and external gates still required"
        else:
            chosen_record = baseline_record
            reason = "no training config reached 30 trades with positive expectancy/PF; baseline retained"
        return Selection(
            chosen_config=StrategyConfig(**chosen_record["config"]),
            research_config=StrategyConfig(**research["config"]),
            chosen_reason=reason,
            records=records,
            counts={"stage1": len(stage1), "stage2": len(stage2), "stage3": len(stage3), "unique": len(records)},
        )


def _period_payload(workspace: AuditWorkspace, config: StrategyConfig, start: str, end: str) -> dict[str, Any]:
    metric_values, trades, skipped = workspace.period(config, start, end)
    return {
        "config": config.to_dict(),
        "metrics": metric_values,
        "skipped": skipped,
        "bootstrap": bootstrap_metrics(trades),
        "trades": trades,
    }


def run_nested(
    workspace: AuditWorkspace,
    folds: Iterable[Fold] = DEVELOPMENT_FOLDS,
    *,
    top_k: int = 4,
    include_trades: bool = False,
) -> dict[str, Any]:
    """Run outer walk-forward with a newly frozen selector in every fold."""

    rows = []
    selected_trades: list[Trade] = []
    research_trades: list[Trade] = []
    baseline_trades: list[Trade] = []
    baseline = baseline_config(workspace.timeframe)
    for fold in folds:
        # This call is intentionally before any test-period evaluation.
        selection = workspace.select_on_training(fold.train_start, fold.train_end, top_k=top_k)
        chosen = selection.chosen_config
        train = _period_payload(workspace, chosen, fold.train_start, fold.train_end)
        test = _period_payload(workspace, chosen, fold.test_start, fold.test_end)
        research = _period_payload(workspace, selection.research_config, fold.train_start, fold.train_end)
        research_test = _period_payload(workspace, selection.research_config, fold.test_start, fold.test_end)
        base_train = _period_payload(workspace, baseline, fold.train_start, fold.train_end)
        base_test = _period_payload(workspace, baseline, fold.test_start, fold.test_end)
        selected_trades.extend(test["trades"])
        research_trades.extend(research_test["trades"])
        baseline_trades.extend(base_test["trades"])
        rows.append(
            {
                "fold": asdict(fold),
                "selection": selection.summary(),
                "selected_in_sample": {k: v for k, v in train.items() if k != "trades"},
                "selected_out_of_sample": {k: v for k, v in test.items() if k != "trades"},
                "research_in_sample": {k: v for k, v in research.items() if k != "trades"},
                "research_out_of_sample": {k: v for k, v in research_test.items() if k != "trades"},
                "baseline_in_sample": {k: v for k, v in base_train.items() if k != "trades"},
                "baseline_out_of_sample": {k: v for k, v in base_test.items() if k != "trades"},
            }
        )
    aggregate = metrics(selected_trades)
    research_aggregate = metrics(research_trades)
    baseline_aggregate = metrics(baseline_trades)
    bootstrap = bootstrap_metrics(selected_trades)
    research_bootstrap = bootstrap_metrics(research_trades)
    fold_counts = [row["selected_out_of_sample"]["metrics"]["trades"] for row in rows]
    positive_folds = sum(
        (row["selected_out_of_sample"]["metrics"].get("expectancy_r") or -math.inf) > 0 for row in rows
    )
    ci_low = (bootstrap.get("expectancy_ci95") or [None, None])[0]
    promotable = bool(
        aggregate["trades"] >= MIN_OOS_TRADES
        and min(fold_counts or [0]) >= 5
        and positive_folds >= 2
        and (aggregate.get("expectancy_r") or -math.inf) > 0
        and (aggregate.get("profit_factor") or 0) > 1
        and ci_low is not None
        and ci_low > 0
    )
    result = {
        "protocol": "nested fold-local selection; test period is not read by selector",
        "timeframe": workspace.timeframe,
        "mtf_coverage": workspace.higher_coverage,
        "folds": rows,
        "selected_out_of_sample_aggregate": aggregate,
        "research_out_of_sample_aggregate": research_aggregate,
        "baseline_out_of_sample_aggregate": baseline_aggregate,
        "selected_bootstrap_out_of_sample": bootstrap,
        "research_bootstrap_out_of_sample": research_bootstrap,
        "research_series_status": "fold-local training selection without the 30-trade shortlist gate; exploratory only, never promotable under this protocol",
        "promotable_on_development_only": promotable,
        "promotion_gate": {
            "min_oos_trades": MIN_OOS_TRADES,
            "min_each_fold_trades": 5,
            "min_positive_folds": 2,
            "require_positive_expectancy_and_pf": True,
            "require_bootstrap_expectancy_ci95_low_above_zero": True,
            "external_gate": {"min_trades": MIN_EXTERNAL_TRADES, "required": True},
        },
    }
    if include_trades:
        result["selected_trade_records"] = [trade.to_dict() for trade in selected_trades]
        result["research_trade_records"] = [trade.to_dict() for trade in research_trades]
        result["baseline_trade_records"] = [trade.to_dict() for trade in baseline_trades]
    return result


def freeze_development(workspace: AuditWorkspace, *, top_k: int = 4) -> dict[str, Any]:
    """Freeze the final development choice before opening an external sample."""

    selection = workspace.select_on_training(
        DEVELOPMENT_TRAIN.train_start,
        DEVELOPMENT_TRAIN.train_end,
        top_k=top_k,
    )
    train = _period_payload(workspace, selection.chosen_config, DEVELOPMENT_TRAIN.train_start, DEVELOPMENT_TRAIN.train_end)
    research_train = _period_payload(workspace, selection.research_config, DEVELOPMENT_TRAIN.train_start, DEVELOPMENT_TRAIN.train_end)
    baseline = _period_payload(workspace, baseline_config(workspace.timeframe), DEVELOPMENT_TRAIN.train_start, DEVELOPMENT_TRAIN.train_end)
    payload = {
        "protocol": "development freeze; external data must not be read before this file is written",
        "timeframe": workspace.timeframe,
        "train_start": DEVELOPMENT_TRAIN.train_start,
        "train_end": DEVELOPMENT_TRAIN.train_end,
        "selection": selection.summary(),
        "selected_in_sample": {k: v for k, v in train.items() if k != "trades"},
        "research_in_sample": {k: v for k, v in research_train.items() if k != "trades"},
        "baseline_in_sample": {k: v for k, v in baseline.items() if k != "trades"},
        "mtf_coverage": workspace.higher_coverage,
    }
    payload["freeze_hash_version"] = FREEZE_HASH_VERSION
    payload["freeze_sha256"] = freeze_digest(payload)
    return payload


def external_evaluation(
    workspace: AuditWorkspace,
    freeze: dict[str, Any],
    *,
    start: str | pd.Timestamp,
    end: str | pd.Timestamp,
    include_trades: bool = False,
) -> dict[str, Any]:
    """Evaluate a frozen config on an explicitly post-warm-up external period."""

    if freeze.get("timeframe") != workspace.timeframe:
        raise ValueError("freeze timeframe does not match external workspace")
    recorded_freeze_hash = freeze.get("freeze_sha256")
    canonical_freeze_hash = freeze_digest(freeze)
    freeze_hash_verified = bool(recorded_freeze_hash and recorded_freeze_hash == canonical_freeze_hash)
    freeze_hash_version = int(freeze.get("freeze_hash_version", 1))
    if freeze_hash_version >= 2 and not freeze_hash_verified:
        raise ValueError("freeze hash verification failed; refusing external evaluation")
    config = StrategyConfig(**freeze["selection"]["chosen_config"])
    research_config = StrategyConfig(**freeze["selection"]["research_config"])
    baseline = baseline_config(workspace.timeframe)
    selected = _period_payload(workspace, config, str(start), str(end))
    research = _period_payload(workspace, research_config, str(start), str(end))
    base = _period_payload(workspace, baseline, str(start), str(end))
    selected_metrics = selected["metrics"]
    ci_low = (selected["bootstrap"].get("expectancy_ci95") or [None, None])[0]
    external_pass = bool(
        selected_metrics["trades"] >= MIN_EXTERNAL_TRADES
        and (selected_metrics.get("expectancy_r") or -math.inf) > 0
        and (selected_metrics.get("profit_factor") or 0) > 1
        and ci_low is not None
        and ci_low > 0
        and freeze_hash_verified
    )
    result = {
        "protocol": "one-time external evaluation of frozen development choice; sample is touched afterwards",
        "evaluation_status": "touched; do not retune or reuse as a fresh-OOS holdout",
        "freeze_hash_version": freeze_hash_version,
        "freeze_sha256": recorded_freeze_hash,
        "canonical_freeze_sha256": canonical_freeze_hash,
        "freeze_hash_verified": freeze_hash_verified,
        "freeze_hash_warning": None if freeze_hash_verified else "legacy freeze hash is not reproducible from saved JSON; gate fails closed",
        "start": str(start),
        "end": str(end),
        "selected": {k: v for k, v in selected.items() if k != "trades"},
        "research": {k: v for k, v in research.items() if k != "trades"},
        "research_status": "pre-frozen exploratory candidate; external result cannot retroactively pass the failed training gate",
        "baseline": {k: v for k, v in base.items() if k != "trades"},
        "external_gate_passed": external_pass,
        "external_gate": {"min_trades": MIN_EXTERNAL_TRADES, "require_positive_expectancy_pf_and_bootstrap": True},
        "mtf_coverage": workspace.higher_coverage,
    }
    if include_trades:
        result["selected_trade_records"] = [trade.to_dict() for trade in selected["trades"]]
        result["research_trade_records"] = [trade.to_dict() for trade in research["trades"]]
        result["baseline_trade_records"] = [trade.to_dict() for trade in base["trades"]]
    return result
