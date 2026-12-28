# Module 2 — What Was Built and Changed

**Status:** Implemented on branch `arena/dda09bdb-xauusd-analysis-website`, PR #25 (open, **not merged** — awaiting review approval).
**Commits:** `844b343` (live 5m + first Combination Engine) → `d6b731e` (refinement) → `fcf160c` (full 10.8M engine) → `0216e42` (counters / prior-day walk-back / header fixes) → curated 1,872-combination reduction + per-row historical trade counts (this update).
**Date:** 2026-12-28 · **Verification:** 349/349 tests pass, typecheck clean, production build green.

---

## 1. What Module 2 is

The InsideTheCircle Module 2 panel (`app/components/Module2Panel.tsx`, engine in `lib/module2.ts`) analyses one NY trading day of XAU/USD spot 5-minute candles around the NY-midnight Power of 3:

- **Asian accumulation** 19:00–00:00 NY → ARH/ARL range.
- **Branch 1 — Stophunt / Turtle Soup:** Asian stayed quiet (did not take out checked pools); after midnight a Judas sweep of the Asian range toward the bias side, then 5m MSS or close-back-inside (Turtle Soup proxy) triggers entry.
- **Branch 2 — FVG Displacement:** Asian swept a liquidity pool and displaced, forming a 5m/15m/30m FVG; entry on MSS through the FVG or a resting Limit CE at the FVG consequent encroachment, with a Judas window and Daily Open cross rules.
- **Exits:** Ch11 partial model (liquidity targets / fixed R / ADR(5) / dollar partials), SL-first per bar, lunch flat by the configured exit hour. Max 1 entered trade per NY day.

All times are `America/New_York` (DST-aware). Only **closed** 5m bars ever confirm signals.

## 2. Live 5m data path

- `/api/live-candle?interval=5m` serves closed 5m candles from the cTrader database plus a forming candle aggregated server-side from stored M1 bars (1-minute DB sync polling — honestly labelled as such everywhere; never described as a tick socket).
- The panel auto-refreshes closed bars every 60s (silent), shows the forming candle via the shared live-candle poller, and reports the real provider (`cTrader (database)` primary, Twelve Data emergency fallback) with the newest source-M1 timestamp.
- One freshness ladder: **LIVE ≤10 min** since last completed 5m · **DELAYED ≤30 min** (signals shown but labelled delayed) · **OFFLINE >30 min** (all signals suppressed to UNAVAILABLE).

## 3. Combination Signal Engine (final design)

The panel opens directly onto the Combination Engine. There is **no shared "Base Configuration"** and no manual branch/risk controls: every evaluative setting is a dimension, and every card displays its complete configuration.

### 3.1 Enumeration — 1,872 curated combinations (computed dynamically)

The engine originally enumerated the full setting space (10,834,560 combinations). It was then deliberately reduced to **1,872 behavior-distinct combinations** (well under the 2,304 cap): kept values were chosen by **trading logic and behavioral distinctness — never by backtest ranking** — and settings that produce identical or near-identical trades were removed.

Shared core for both branches (72): 3 biases × SL buffers {0, 0.5}×ATR × 3 target presets × 4 hour windows.

| Block | Count | Branch dimensions |
|---|---|---|
| Stophunt | 576 | trigger (MSS / Turtle Soup) × open-cross (on/off) × quiet pools {PDH/PDL, off} |
| FVG MSS | 864 | timeframe (5m/15m/30m) × SL anchor (Judas extreme / FVG far edge) × open-cross |
| FVG Limit CE | 432 | timeframe × SL anchor (**no open-cross dimension**) |
| **Total** | **1,872** | 72 × (8 + 12 + 6) |

- **Biases (3):** prior-day, prior-4H, D+4H-agree. (Manual-overrides and buffers 0.25/1.0 were removed: manual copies the data-driven biases on a given day, and the removed buffers sit between/near the kept 0 and 0.5.)
- **Targets (3):** Ch11 $25/$45, liquidity pools, fixed 2R. (ADR(5) ~near-duplicate risk of liquidity mode; adjacent fixed-R levels 1/1.5/2.5/3R and the $2.5/$4.5 Ch11 scaling change only the exit label/threshold marginally — the three retained presets span the distinct behaviors.)
- **Hour windows (4):** Judas-end {05, 10} × flat {12:00 lunch, 16:00 close} (of the 99 valid pairs; hour-shifted neighbours produce near-identical entry sets).
- **FVG sweeps fixed:** PDH/PDL pools only, counter-bias side only, skip-pre-midnight-tap off (the workbook default and the PDF's main-line rule).
- **Dependency rules respected (never blindly multiplied):** Stophunt triggers/quiet pools exist only on Stophunt; FVG timeframes/entries/SL-anchor only on FVG; **FVG Limit-CE never reads the open-cross rule** (its arming bar is always the first counter-bias cross), so that dimension is not duplicated there; Stophunt always anchors SL at the Judas extreme, so SL anchor is FVG-only.
- **Cost ($/oz)** is one global display assumption (default $0.45): it changes only net-R labelling, never any signal, so it is deliberately not a dimension.
- **Retained rows are unchanged:** every kept configuration evaluates bit-identically to the full-space engine (same mathematics; only the index assignment changed). Equivalence is pinned by the strided sample comparing session results to direct `analyzeModule2Day` evaluation.

### 3.2 Evaluation — lazy, factorized, cached

Evaluation is staged (the full-space 10.8M design would have needed it; the curated 1,872 keeps the same machinery):

- The shared day base (Asian range, prior-day/LO/NY pools, ADR(5), raw daily & 4H bias candidates) is computed **once per session** in `lib/module2.ts` (`computeDayBase`, `resolveBias`, `fvgPoolSweep`, memoized `selectFvgCandidate`) and reused by every row. This refactor is behavior-identical — guarded by the existing engine test battery plus a 175-sample equivalence check against direct `analyzeModule2Day` (0 mismatches).
- Rows decode from their global index by mixed-radix arithmetic and evaluate on demand: visible 25-row pages synchronously (~15 ms), status filters/search via chunked, cancellable scans with progress. Results cache per session; evaluation is deterministic (pure function of bars + configuration + cost + as-of), so signals cannot duplicate.
- **Historical trade counts (new):** each row can show the number of trades that exact configuration would have taken over the loaded 5m history (`backtestModule2` `tradesTaken`). Counts are computed lazily on the session (cached per configuration) only when the user opts in via "Show historical trade counts", chunked at 20ms slices over the visible page, and are **withheld until computed** ("Trades — computing…") — never fabricated. Rows under 30 trades are flagged amber ("<30 thin sample") since rankings on so few trades are not meaningful. The toggle resets whenever bars/day/cost change (new session).
- **Signal mapping (unchanged math):** open trade → BUY green / SELL red (`active`); confirmed-unfilled, resting limit, or eligible-watching → amber `waiting`; closed/other → grey `no-signal` (with active/inactive timestamps — a closed trade is never shown live); stale feed or no bars → amber `unavailable`. Green/red on delayed data is always labelled delayed.

### 3.3 Counters — single source of truth

`session.stats()` returns one snapshot object used by **all** surfaces (tiles, filter chips, helper text, scan progress, footer). Invariant, test-pinned: `buy + sell + waiting + noSignal + unavailable === evaluated`. Tiles show total valid (`1,872`, with the Stophunt/FVG-MSS/Limit-CE breakdown beneath), evaluated-this-session, and the five status counts **over evaluated rows only** — never extrapolated. All numbers use en-US thousands separators.

## 4. Prior-day resolution (bias & pools)

Daily bias, PDH/PDL, and prev-London/NY pools now resolve to the **last NY trading day with ≥60 closed 5m bars**, walking back past holiday/closure weekdays (max 10 hops; if none qualifies, pools stay honestly unavailable). The resolved date is displayed in the readout ("Prior trading day used"), pool meta strings, and bias detail. Tests cover: Mon 2026-12-28 after Fri Christmas (uses Thu 12-24, bullish) and Fri 2026-01-02 after Thu New Year (uses Wed 2025-12-31, bearish).

## 5. Header & mobile fixes

- **Live header price bug fixed:** `HeaderSpotTicker` filtered quotes by provider `"Twelve Data"` only, so after the cTrader-primary switch the sticky header permanently showed unavailable. It now takes the server-preferred spot quote (cTrader database first, Twelve Data fallback) and shows `$price` with `CHECKED HH:MM:SS UTC · provider`.
- **Sticky topbar:** more compact (tighter padding, smaller tabs/brand) and fully opaque (solid background; removed translucent gradient + backdrop blur that bled scrolling content through).
- **Mobile tiles:** valid-combinations figure abbreviates (no mid-number wrapping); tile figures use fluid sizing; filter chips wrap as whole chips, never mid-word.

## 6. Files changed

| File | Change |
|---|---|
| `lib/module2.ts` | Factorization for shared-base evaluation (`computeDayBase`, `resolveBias`, `fvgPoolSweep`, memoized FVG candidate selection, branch-scoped bundles); prior-day ≥60-bar walk-back in `computeDayBase` |
| `lib/module2Combinations.ts` | Curated dependency-aware enumeration (decoding, counts), lazy cached session with `stats()` snapshot + per-config historical trade counts, factorized evaluation, freshness gates |
| `app/components/Module2Panel.tsx` | Combination Engine UI (tiles/chips/search/sort/pagination/expandable complete-config cards); Base Configuration + manual controls removed; prior-day readout line; opt-in historical trade counts with <30 flag |
| `app/components/DeskShell.tsx` | Header spot ticker provider fix |
| `app/globals.css` | Compact opaque sticky topbar, tile sizing/sub-lines, mobile chip fixes (folded into existing media blocks) |
| `lib/module2.test.ts`, `tests/module2-combinations.test.ts`, `lib/module2Panel.test.tsx`, `lib/engineCollapse.test.tsx`, `lib/simpleDesk.test.tsx` | Tests for full enumeration/decoding, evaluation equivalence, stale/delayed gates, stats invariant, prior-day walk-back, lazy first page, header/collapse behavior |

Earlier steps within PR #25 (superseded designs, kept for history): `844b343` added the live 5m chart/panel wiring and the first 40-combination engine; `d6b731e` consolidated a shared "Base Configuration" — that design was **rejected** and fully replaced by §3 above.

## 7. Verification performed

- **349/349 tests pass** (`npm test`), `npm run typecheck` clean, `npm run build` green.
- **Equivalence:** factorized session results vs direct engine evaluation on a strided sample across all branches/dimensions — 0 mismatches (signal, status label, entry, SL, trade state).
- **Real bars:** production cTrader tail bars evaluated through the new session (honest Asian-forming reads; 5,000-row scan ≈ 1 s on the small tail; ~0.6 ms/row on full days).
- **Deployments:** PR preview built READY by Vercel for each pushed commit.

## 8. Known limitations (honest notes)

- **"Why no signal?" diagnostic.** Each Combination Engine card has a *Why no signal? (day-by-day)* button. It runs `diagnoseModule2History` (`lib/module2.ts`) for that configuration: for every testable NY day and each family it records the entered trade or the **first** blocking gate, taken from the actual evaluation decision points via an opt-in trace (evaluation logic unchanged when no sink is supplied). Gates are categorized `data` (loaded bars missing/insufficient — including the shared day gates with `backtestModule2`), `setup` (market never formed it), `entry` (setup formed but entry failed/unfilled) and `config`. Non-testable days appear once with their data gate. On the verified loaded history (18 testable days) the dominant blockers are `fvg-no-pool-sweep` for both FVG families and `sh-no-sweep` for Stophunt; see PR #25's verification comment for counts, zero-trade-config breakdown, and the full gate taxonomy.
- **No out-of-sample test exists for Module 2.** No holdout, walk-forward, or other out-of-sample evaluation has been run for any of the 1,872 combinations or for the reference configuration. The per-row historical trade counts and the 5m backtest are **in-sample** over the loaded history only and must not be read as evidence of future performance. At pre-merge verification (loaded history 2026-11-30 → 2026-12-28, 18 tested NY days), every retained configuration had fewer than 30 trades (Stophunt max 9, FVG-MSS max 3, FVG-LimitCE max 2) — all counts are thin-sample.
- Counts cover **evaluated rows only**. Scanning for a rare status (e.g. BUY when none exists early in the space) evaluates until enough matches are found or the space is exhausted — with progress and cancel, never silently truncated.
- The chart/session-map/backtest readouts use a labelled **reference configuration** (workbook defaults) for context overlays only; the Combination Engine is the source of truth for every variant.
- Forming candles are aggregated from stored M1 records (database polling), not tick data.
- No live trading, no historical-record changes, no database migrations were made.

## 9. Review & merge

Preview: https://xauusd-analysis-website-git-arena-dda-2b0837-somalireading-2111.vercel.app → *InsideTheCircle Module 2* → open the panel. PR #25 stays **open and unmerged** until explicitly approved.
