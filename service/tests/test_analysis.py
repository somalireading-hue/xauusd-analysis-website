"""Unit tests for the SMC analysis engine — synthetic data, no network."""

import os
import sys

import numpy as np
import pandas as pd

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))

os.environ.setdefault("SMC_CREDIT", "0")

from lib.analysis import analyze, candles_to_json  # noqa: E402
from lib.waves import momentum_state, wave_direction  # noqa: E402
from lib.signals import build_signals  # noqa: E402


def _zigzag(n=120, noise=0.3, seed=42):
    prices = []
    p, direction = 100.0, 1
    for _ in range(n):
        prices.append(p)
        p += direction * 4
        if abs(p - 100) > 40:
            direction *= -1
    rng = np.random.default_rng(seed)
    close = pd.Series(prices + rng.normal(0, noise, n))
    high = close + 1.6
    low = close - 1.6
    volume = pd.Series(rng.integers(1500, 4500, n))
    idx = pd.date_range("2026-11-01", periods=n, freq="1h")
    return pd.DataFrame(
        {
            "open": close.values,
            "high": high.values,
            "low": low.values,
            "close": close.values,
            "volume": volume.values,
        },
        index=idx,
    )


def test_analyze_returns_full_payload():
    df = _zigzag()
    out = analyze(df, swing_length=3, limit=20)
    for key in [
        "swings", "bos_choch", "order_blocks", "fvgs", "liquidity_zones",
        "previous_high_low", "waves", "signals", "momentum", "exhaustion",
        "wave_direction", "meta",
    ]:
        assert key in out, f"missing key {key}"
    assert out["meta"]["data_rows"] == len(df)
    assert isinstance(out["signals"], list)
    assert isinstance(out["momentum"], dict)
    assert "state" in out["momentum"]


def test_analyze_fails_soft_with_too_little_data():
    out = analyze(_zigzag(n=20))
    assert out["meta"].get("error")
    assert out["swings"] == []


def test_candles_to_json_serializes():
    df = _zigzag()
    candles = candles_to_json(df, 10)
    assert len(candles) == 10
    for c in candles:
        assert {"time", "open", "high", "low", "close", "volume"} <= set(c)


def test_momentum_state_keys():
    df = _zigzag()
    m = momentum_state(df)
    for key in ["state", "rsi", "ema20_slope", "ema_spread"]:
        assert key in m
    assert 0 <= m["rsi"] <= 100


def test_build_signals_emits_events():
    df = _zigzag()
    out = analyze(df, swing_length=3, limit=20)
    # Even when events are sparse, the contract holds: a list, with
    # serializable message/direction/confluence keys.
    for sig in out["signals"]:
        assert sig["type"] in ("SCAN", "SWEEP", "SIGNAL")
        assert sig["direction"] in ("bullish", "bearish")
        assert set(sig["confluence"]) == {"scan", "sweep", "signal"}


def test_wave_direction_empty_swings():
    assert wave_direction(None) == "NEUTRAL"
