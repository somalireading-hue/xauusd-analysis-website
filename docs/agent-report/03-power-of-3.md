# 03 — Power of 3 (PO3) report

Two distinct PO3 implementations exist. **Do not merge them.**

| | Dashboard PO3 (`/`, tab `po3`) | Intelligence PO3 (`/intelligence`, optional card) |
|---|---|---|
| Engine | `lib/powerOf3.ts` (990 lines) `analyzePowerOf3` | `lib/intelligence/po3.ts` wrapper delegating to the same engine |
| Timeframe | **1H spot, always** (page loads a separate 1H dataset when 4H is selected) | M15-derived via `lib/intelligence/resample.ts` |
| Timezone | Selectable: `UTC`, `America/New_York`, `Africa/Nairobi`, `Europe/London` (`PO3_TIMEZONES`); defaults per `parsePo3Settings` (`po3tz/po3open/po3entry/po3bias/po3acc` URL params) | Pinned `America/New_York`, event hour default **10:00 NY** |
| UI | `app/components/PowerOf3Panel.tsx` (717) + live variant `LivePowerOf3Panel.tsx` | Card inside `IntelligencePanel.tsx`; optional context, **not** a main-signal gate (report 10) |

## Engine rules (`lib/powerOf3.ts`)

Causal Accumulation → Manipulation → Distribution phases. A closed wick break
of the accumulation range records Manipulation; **reclaim is tracked
separately** and gates only the next-open entry. Forming candles may display
as *pending* but never confirm bias, A/M/D, or entry/stop. Key exports:
`PowerOf3Options` (timeZone, sessionOpenHour, entryHour, biasBars,
accumulationBars, ATR period 14), `PowerOf3Result`, `Po3Bias`
(`bullish|bearish|neutral|waiting`), `Po3Status`
(`waiting|watching|ready|entered|distributing|invalidated|no-trade|bias-conflict`),
`formatPo3Time`. Session open = same-calendar-day open in the selected TZ
(never a hardcoded UTC offset; NY/EAT handled via Intl — see
`lib/intelligence/nyTime.ts` for the shared NY helpers).

## Live & forming variants

- `lib/livePo3.ts:analyzeLivePowerOf3` — runs the same engine over validated
  live history (`selectLiveHistory`); `LivePowerOf3Panel.tsx` falls back to
  the cached closed-candle result labeled explicitly as historical.
- `lib/formingSignals.ts` — forming-candle PO3 *preview* only
  (`formingPo3Preview`, pending reclaim), shown in `FormingCandlePanel.tsx`
  (report 07). A preview can become official only via a later closed scan.

**Tests:** `lib/powerOf3.test.ts`, `lib/powerOf3Panel.test.tsx`,
`lib/livePo3.test.ts`, fixtures in `lib/powerOf3.fixtures.ts` (synthetic bars
only — never commit market history as fixtures).

**Gotcha:** Module 2 (report 04) is a *separate* NY-midnight 5m PO3-style
engine (`lib/module2.ts`) with its own clocks/rules/tests. PO3 defaults here
(UTC session day) must not be "fixed" to NY midnight, or vice versa.
