# 3-Way Confluence Engine — investigation (2026-12-29)

**Reported symptom.** The signal engine lit `[STRUCT]` + `[LIQ]` (WAVES dark) on 29 Dec, yet the
9-account paper journal booked **14 consecutive losses** from 22 Dec 09:00 → 28 Dec 02:00, and
nothing about those rows looked like fresh confluence on the chart.

**Verdict: the report was correct.** The engine was not reading new events on those candles. It was
re-serving *one* structure break and *one* liquidity sweep for ~12 hours, relabelled as new
confluence each time the exhaustion leg blinked.

---

## Method

1. `service/lib/signals.py` — how the three lights and their event identities are built
   (`lookback=20`, `SCAN:{occurrence}:{direction}`, `SWEEP:{occurrence}:{direction}`,
   `SIGNAL:exhaustion:{trend}`).
2. `service/lib/strategy_rules.py` — `signal_context()` / `evaluate_strategies()` gating.
3. `supabase/migrations/…paper_journal…` — the RPC that persists `paper_positions`.
4. Production data: every `GC=F 1h` paper row with its stored `confluence` and `signal_fingerprint`.

## Evidence (production rows, `symbol=GC=F`, `interval=1h`)

| Signal | Accounts | Fingerprint | Lights (scan/sweep/signal) | Outcome |
|---|---|---|---|---|
| 21 Dec 14:00 | A01 | `b978ba2e…` | T/F/F | **+1.97R** |
| 21 Dec 23:00 | A02 A05 A08 | `8118981d…` | T/F/T | **+1.96R** |
| 22 Dec 05:00 | A03 A04 A06 A07 | `b57737b9…` | T/T/T | **+1.96R** |
| 22 Dec 09:00 | A02 A05 | `4b929ffd…` | T/T/F | −1.03R |
| 22 Dec 12:00 | A01 | `4b929ffd…` | T/T/F | −1.03R |
| 22 Dec 13:00 | A08 | `b57737b9…` | T/T/T | −1.03R |
| 22 Dec 15:00 | A01 A02 | `b57737b9…` | T/T/T | −1.03R |
| 22 Dec 16:00 | A05 A08 | `4b929ffd…` | T/T/F | −1.03R |
| 22 Dec 17:00 | A09 | `b57737b9…` | T/T/T | −1.03R |
| 23 Dec 23:00 | A01 | `9bd0baaf…` | T/F/F | −1.04R |
| 24 Dec 16:30 | A02 A05 A08 | `01cebc44…` | T/F/T | −1.04R |
| 28 Dec 02:00 | A01 | `5b68afbc…` | T/F/F | −1.03R |
| 29 Dec 15:00 | A01 A02 | `ebdb75b9…` | T/T/F | pending |

- 12 unique setups for 22 closed trades, but only **6 distinct fingerprints**.
- **`b57737b9…` is four trades**: one +1.96R winner at 05:00 and three −1.03R losers at 13:00, 15:00
  and 17:00 — *identical confluence state, opposite outcomes, eight hours apart*.
- **`4b929ffd…` is three trades**, all losers, spanning 09:00–16:00.
- 10 of the 14 losses come from those two fingerprints.
- `strategy_backtests` holds **zero rows**: these accounts have never been backtested or ranked.

## Root causes

1. **The lights are lookback state, not events.** `build_signals(..., lookback=20)` lights a flag
   when the break/sweep happened *within the last 20 closed bars*. On H1 that is up to **20 hours**
   of "3/3 confluence" from a single event (80 hours on H4). The engine reports "BOS/CHOCH … in the
   last 20 bars" honestly, but the trade gate read it as "now".
2. **The WAVES identity has no bar index.** `wave_event_id = f"SIGNAL:exhaustion:{trend}"` — no
   occurrence, unlike SCAN/SWEEP. So the exhaustion *boolean* flickering `true → false → true`
   changes the fingerprint (`b57737b9… ↔ 4b929ffd…`) while nothing new happened, and a genuinely new
   exhaustion inside the same trend is indistinguishable from the old one.
3. **The journal re-arms on any invalid scan.** `paper_accounts.last_fingerprint` is nulled whenever
   a scan is merely invalid, so the next flicker of the exhausted leg re-arms the same, already
   consumed break. `setup_key` embeds `signal_time`, so uniqueness never blocked it either.
4. **"Score" is a state count, not a consumed marker.** `confluence_score` counts lit lights; nothing
   records that occurrence X has already produced a trade.

## Fix shipped (engine-side, minimal, reversible)

- `signals.py` now stamps **`age_bars`** on every SCAN/SWEEP row (`len(df) - 1 - occurrence`) and `0`
  on SIGNAL rows (evaluated on the newest closed candle).
- `strategy_rules.py` gains **`SIGNAL_FRESH_BARS`** (default **2**, override via env, clamped 0–20).
  A setup is invalid when *any lit light* is older than that, with an explicit reason:
  `Confluence light(s) older than 2 bars: SCAN 7b`.
- Every setup now carries `confluence_ages`, `stale_flags`, `fresh_bars` so the desk can show *why*
  an account is blocked, and `assumptions.signal_freshness_bars` records the threshold in results.
- Display is unchanged: the chart still shows the 20-bar light state. Only *trade eligibility* is
  tightened.
- Tests: `service/tests/test_strategies.py` adds the stale-light gate and the exact 12/22 flicker
  regression (a fresh 3/3 still trades; the same break cannot be resold once aged). 155 service
  tests pass.

**Not changed / still open**

- The SQL `last_fingerprint` wipe on invalid scans (migrations `…00006/…00009`). Harmless once stale
  lights cannot validate, but it is the remaining lever if we ever want strict episode accounting.
- `direction-baseline` (min_confluence 0) is a real, money-losing account in the journal (−2.16R over
  5 closed) and is the first card in the UI.
- No `strategy_backtests` rows exist — paper results have never been validated by the same engine
  that wrote them.
