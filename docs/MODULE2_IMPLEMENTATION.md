# Module 2 — What Was Built and Changed

**Status:** Implemented on branch `arena/dda09bdb-xauusd-analysis-website`, PR #25 (open, **not merged** — awaiting review approval).
**Commits:** `844b343` (live 5m + first Combination Engine) → `d6b731e` (refinement) → `fcf160c` (full 10.8M engine) → `0216e42` (counters / prior-day walk-back / header fixes).
**Date:** 2026-12-28 · **Verification:** 348/348 tests pass, typecheck clean, production build green.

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

### 3.1 Enumeration — 10,834,560 valid combinations (computed dynamically)

Common core for both branches: 5 biases × SL buffers {0, 0.25, 0.5, 1}×ATR × 9 target presets × 99 valid hour pairs.

| Block | Count | Branch dimensions |
|---|---|---|
| Stophunt | 570,240 | trigger (MSS / Turtle Soup) × open-cross (on/off) × quiet-pool subsets (8, incl. off) |
| FVG MSS | 6,842,880 | timeframe (5m/15m/30m) × sweep-pool subsets (8) × either-side sweep × skip-pre-midnight-tap × SL anchor (Judas extreme / FVG far edge) × open-cross |
| FVG Limit CE | 3,421,440 | same as MSS **minus open-cross** |
| **Total** | **10,834,560** | |

- **Biases (5):** prior-day, prior-4H, D+4H-agree, manual bullish, manual bearish.
- **Targets (9):** Ch11 $2.5/$4.5, Ch11 $25/$45, liquidity pools, 5 ADR, fixed-R {1, 1.5, 2, 2.5, 3}.
- **Hour pairs (99):** every valid (Judas-end, flat) pair — Judas end 01–10 NY, flat 05–16 NY, exit after Judas.
- **Dependency rules respected (never blindly multiplied):** Stophunt triggers/quiet pools exist only on Stophunt; FVG timeframes/entries/pools/SL-anchor only on FVG; **FVG Limit-CE never reads the open-cross rule** (its arming bar is always the first counter-bias cross), so that dimension is not duplicated there; Stophunt always anchors SL at the Judas extreme, so SL anchor is FVG-only.
- **Cost ($/oz)** is one global display assumption (default $0.45): it changes only net-R labelling, never any signal, so it is deliberately not a dimension.

### 3.2 Evaluation — lazy, factorized, cached

Naïve per-combination evaluation of 10.8M rows would take ~5 hours, so evaluation is staged:

- The shared day base (Asian range, prior-day/LO/NY pools, ADR(5), raw daily & 4H bias candidates) is computed **once per session** in `lib/module2.ts` (`computeDayBase`, `resolveBias`, `fvgPoolSweep`, memoized `selectFvgCandidate`) and reused by every row. This refactor is behavior-identical — guarded by the existing engine test battery plus a 175-sample equivalence check against direct `analyzeModule2Day` (0 mismatches).
- Rows decode from their global index by mixed-radix arithmetic (no 10.8M array exists) and evaluate on demand: visible 25-row pages synchronously (~15 ms), status filters/search via chunked, cancellable full-space scans with progress. Results cache per session; evaluation is deterministic (pure function of bars + configuration + cost + as-of), so signals cannot duplicate.
- **Signal mapping (unchanged math):** open trade → BUY green / SELL red (`active`); confirmed-unfilled, resting limit, or eligible-watching → amber `waiting`; closed/other → grey `no-signal` (with active/inactive timestamps — a closed trade is never shown live); stale feed or no bars → amber `unavailable`. Green/red on delayed data is always labelled delayed.

### 3.3 Counters — single source of truth

`session.stats()` returns one snapshot object used by **all** surfaces (tiles, filter chips, helper text, scan progress, footer). Invariant, test-pinned: `buy + sell + waiting + noSignal + unavailable === evaluated`. Tiles show total valid (abbreviated `10.83M` with full `10,834,560` beneath), evaluated-this-session, and the five status counts **over evaluated rows only** — never extrapolated to the full space. All numbers use en-US thousands separators.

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
| `lib/module2Combinations.ts` | Full dependency-aware enumeration (decoding, counts), lazy cached session with `stats()` snapshot, factorized evaluation, freshness gates |
| `app/components/Module2Panel.tsx` | Combination Engine UI (tiles/chips/search/sort/pagination/expandable complete-config cards); Base Configuration + manual controls removed; prior-day readout line |
| `app/components/DeskShell.tsx` | Header spot ticker provider fix |
| `app/globals.css` | Compact opaque sticky topbar, tile sizing/sub-lines, mobile chip fixes (folded into existing media blocks) |
| `lib/module2.test.ts`, `tests/module2-combinations.test.ts`, `lib/module2Panel.test.tsx`, `lib/engineCollapse.test.tsx`, `lib/simpleDesk.test.tsx` | Tests for full enumeration/decoding, evaluation equivalence, stale/delayed gates, stats invariant, prior-day walk-back, lazy first page, header/collapse behavior |

Earlier steps within PR #25 (superseded designs, kept for history): `844b343` added the live 5m chart/panel wiring and the first 40-combination engine; `d6b731e` consolidated a shared "Base Configuration" — that design was **rejected** and fully replaced by §3 above.

## 7. Verification performed

- **348/348 tests pass** (`npm test`), `npm run typecheck` clean, `npm run build` green.
- **Equivalence:** factorized session results vs direct engine evaluation on 175 sampled indices across all branches/dimensions — 0 mismatches (signal, status label, entry, SL, trade state).
- **Real bars:** production cTrader tail bars evaluated through the new session (honest Asian-forming reads; 5,000-row scan ≈ 1 s on the small tail; ~0.6 ms/row on full days).
- **Deployments:** PR preview built READY by Vercel for each pushed commit.

## 8. Known limitations (honest notes)

- Counts cover **evaluated rows only**. Scanning for a rare status (e.g. BUY when none exists early in the space) evaluates until enough matches are found or the space is exhausted — with progress and cancel, never silently truncated.
- The chart/session-map/backtest readouts use a labelled **reference configuration** (workbook defaults) for context overlays only; the Combination Engine is the source of truth for every variant.
- Forming candles are aggregated from stored M1 records (database polling), not tick data.
- No live trading, no historical-record changes, no database migrations were made.

## 9. Review & merge

Preview: https://xauusd-analysis-website-git-arena-dda-2b0837-somalireading-2111.vercel.app → *InsideTheCircle Module 2* → open the panel. PR #25 stays **open and unmerged** until explicitly approved.
