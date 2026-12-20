"""Protocol tests for fold-local selection and session bar construction."""

from __future__ import annotations

import math
import os
import sys
from types import SimpleNamespace

import pandas as pd
import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

from lib.backtest import bootstrap_metrics, metrics  # noqa: E402
from lib.causal_smc import completed_bar_resample, completed_session_resample  # noqa: E402
from lib.walk_forward import AuditWorkspace, baseline_config, freeze_digest, rank_period  # noqa: E402
import lib.walk_forward as wf  # noqa: E402
from scripts.run_walk_forward import TRADE_CSV_COLUMNS, _write_trades, sanitize  # noqa: E402


def test_small_sample_cannot_pass_training_shortlist():
    small = rank_period({"metrics": {"trades": 3, "expectancy_r": 2.0, "profit_factor": 100.0}})
    large = rank_period({"metrics": {"trades": 60, "expectancy_r": 0.2, "profit_factor": 1.5}})
    assert not small["selection"]["shortlist_eligible"]
    assert large["selection"]["shortlist_eligible"]
    assert small["selection"]["sample_factor"] < large["selection"]["sample_factor"]
    assert small["selection"]["score"] != large["selection"]["score"]


def test_selector_never_evaluates_the_test_period(monkeypatch):
    calls = []

    def fake_record(workspace, config, start, end):
        calls.append((start, end))
        # Deterministic synthetic metrics keep this a protocol test, not a
        # profitability test. The baseline remains a valid fallback.
        return rank_period({"config": config.to_dict(), "metrics": {"trades": 0, "expectancy_r": None, "profit_factor": None}})

    monkeypatch.setattr(wf, "_record", fake_record)
    workspace = SimpleNamespace(timeframe="1h", mtf_modes=("off",))
    selection = wf.AuditWorkspace.select_on_training(workspace, "2022-01-01", "2022-07-01", top_k=1)
    assert calls
    assert all(start == "2022-01-01" and end == "2022-07-01" for start, end in calls)
    assert selection.chosen_reason.startswith("no training config")


def test_completed_session_resample_drops_endpoint_days_and_keeps_coverage():
    rows = []
    for day in ("2024-01-01", "2024-01-02", "2024-01-03", "2024-01-04"):
        for hour in (0, 1, 2):
            rows.append({"time": pd.Timestamp(f"{day}T{hour:02d}:00:00Z"), "open": 100.0, "high": 101.0, "low": 99.0, "close": 100.5, "volume": 10.0})
    result = completed_session_resample(pd.DataFrame(rows), 60, "1d", 1440, min_source_bars=2)
    assert len(result) == 2
    assert result["time"].dt.strftime("%Y-%m-%d").tolist() == ["2024-01-02", "2024-01-03"]
    assert result["source_bars"].tolist() == [3, 3]


def test_empty_trade_csv_has_the_same_stable_schema(tmp_path):
    path = tmp_path / "empty.csv"
    _write_trades(path, [], "4h", "selected")
    frame = pd.read_csv(path)
    assert frame.empty
    assert frame.columns.tolist() == TRADE_CSV_COLUMNS
    assert {"timeframe", "variant", "signal_index", "entry_fill", "net_r", "exits"} <= set(frame.columns)


def test_freeze_digest_canonicalizes_saved_nonfinite_values_and_detects_tampering():
    payload = {"selection": {"pf": math.inf}, "metrics": {"missing": math.nan}}
    digest = freeze_digest(payload)
    saved = sanitize(payload)
    saved["freeze_hash_version"] = 2
    saved["freeze_sha256"] = "0" * 64
    assert freeze_digest(saved) == digest
    saved["selection"]["pf"] = "tampered"
    assert freeze_digest(saved) != digest


def test_versioned_freeze_hash_mismatch_refuses_external_evaluation():
    config = baseline_config("1h").to_dict()
    freeze = {
        "timeframe": "1h",
        "freeze_hash_version": 2,
        "freeze_sha256": "0" * 64,
        "selection": {"chosen_config": config, "research_config": config},
    }
    with pytest.raises(ValueError, match="freeze hash verification failed"):
        wf.external_evaluation(
            SimpleNamespace(timeframe="1h"),
            freeze,
            start="2026-01-01",
            end="2026-02-01",
        )


def test_legacy_unverifiable_freeze_fails_closed(monkeypatch):
    config = baseline_config("1h").to_dict()
    freeze = {
        "timeframe": "1h",
        "freeze_hash_version": 1,
        "freeze_sha256": "0" * 64,
        "selection": {"chosen_config": config, "research_config": config},
    }

    def empty_period(workspace, config, start, end):
        return {
            "config": config.to_dict(),
            "metrics": metrics([]),
            "skipped": {},
            "bootstrap": bootstrap_metrics([], iterations=10),
            "trades": [],
        }

    monkeypatch.setattr(wf, "_period_payload", empty_period)
    result = wf.external_evaluation(
        SimpleNamespace(timeframe="1h", higher_coverage={}),
        freeze,
        start="2026-01-01",
        end="2026-02-01",
    )
    assert result["freeze_hash_verified"] is False
    assert result["external_gate_passed"] is False
    assert "fails closed" in result["freeze_hash_warning"]


def test_completed_bar_resample_drops_incomplete_windows():
    times = pd.date_range("2024-01-01", periods=9, freq="1h", tz="UTC").delete(2)
    frame = pd.DataFrame(
        {
            "time": times,
            "open": 100.0,
            "high": 101.0,
            "low": 99.0,
            "close": 100.5,
            "volume": 10.0,
        }
    )
    result = completed_bar_resample(frame, 60, "4h", 240)
    assert len(result) == 1
    assert result["time"].iloc[0] == pd.Timestamp("2024-01-01T04:00:00Z")


def test_completed_session_resample_rejects_internal_low_coverage_day():
    rows = []
    for day, count in enumerate((3, 2, 3, 3, 3), start=1):
        for hour in range(count):
            rows.append(
                {
                    "time": pd.Timestamp(f"2024-01-{day:02d}T{hour:02d}:00:00Z"),
                    "open": 100.0,
                    "high": 101.0,
                    "low": 99.0,
                    "close": 100.5,
                    "volume": 10.0,
                }
            )
    result = completed_session_resample(pd.DataFrame(rows), 60, "1d", 1440, min_source_bars=3)
    # Day 2 fails coverage; day 1 and day 5 are possible partial endpoints.
    assert result["time"].dt.strftime("%Y-%m-%d").tolist() == ["2024-01-03", "2024-01-04"]
    assert result["source_bars"].tolist() == [3, 3]
