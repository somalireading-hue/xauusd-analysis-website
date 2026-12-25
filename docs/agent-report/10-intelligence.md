# 10 — Intelligence (`/intelligence`) report

**Experimental, in-development decision-support page** (`docs/INTELLIGENCE_PR15.md`
+ `INTELLIGENCE_PR15_CONTINUATION.md` + `INTELLIGENCE_HISTORY_AUDIT.md` +
`INTELLIGENCE_OPERATIONS.md` — read all four; PR15 docs contain a superseded
first iteration). Does not execute trades, claims no validated predictive
power, and changes nothing on `/`, `/ctrader`, or `/gold-intensity`.

## Current main model (supersedes M15/M5)

Pure `lib/intelligence/hierarchy.ts:evaluateHierarchy` over **stored**
NY-17:00-aligned H4 → H1 trend → M15 trigger:

- H4 built `h4BucketStart`/`buildNyH4`: buckets open 17/21/01/05/09/13 NY
  (DST via `nyTime.ts` Intl helpers; stored H4 used consistently — H1
  aggregation is audit-only).
- Completed H4/H1 swing structure (`trend`, min 30 bars) sets direction;
  M15 trigger = `sweep-reclaim` **or** `break-retest` with displacement.
- **Quote gate is absolute:** no verified fresh bid/ask ⇒ `NO VALID SETUP`.
  Historical spreads do not exist in the cTrader cache — never substitute
  candle close or a synthetic spread as a quote. Confirmed plans carry
  structure stops (beyond sweep extreme + ATR buffer) and only *supported*
  H1/H4 liquidity targets (`targets.ts`); unsupported ⇒ `null`.
- PO3 (`lib/intelligence/po3.ts`, report 03) is a separate optional card
  (NY 10:00 event), **not** a gate on the hierarchy signal anymore.

## Legacy modules (kept for compatibility/tests — NOT the main signal)

`analysis.ts:analyzeXauusd` (calc version `xauusd-intelligence/1.0.0`),
`bias15m.ts` (M15 confluence score 0–100 — a model score, **not** a
probability), `confirm5m.ts` (M5 lifecycle `no-setup→…→stopped-out` +
deterministic `signalIdFor`), `walkforward.ts`. ⚠️ **`walkForward` measures
the superseded model.** Never cite its numbers as the hierarchy model's
performance. The hierarchy replay runner is `hierarchyBacktest.ts` +
`scripts/intelligence-backtest.ts` (offline JSON export `{h4,h1,m15}`,
70/30 chronological split, 8h purge, spreads 0.20/0.35/0.50 assumed,
stop-first) — **no production backtest statistics exist** (no export in-repo,
zero historical bid/ask).

## Supporting modules

`resample.ts` (M1→M5/M15, complete-buckets-only, forming bucket dropped,
`missingMinutes` flagged) · `dataQuality.ts` (`healthy|delayed|stale|
market-closed|auth-failed|provider-error|insufficient-history` — freshness
from latest *candle timestamp*, never HTTP success; `allowsAnalysis` gate;
approximate `isSpotMarketClosed`) · `sessions.ts` (Asia/London/NY labels,
context only, never gates) · `alerts.ts` (per-source median≥5 obs / ≥2×ATR14
range triggers, simultaneous flag, stale/closed suppressed; LBMA change ≠
volume) · `types.ts` (unified traceable result types).

UI: `app/components/IntelligencePanel.tsx` (reads M1 cache + stored analysis
candles, subscribes via `lib/ctraderFeed.ts`, environment label from
`ctrader_meta`/demo host else `CTRADER_ENV` else `unknown`; separates last
candle ts from last fetched ts, UTC labels).

## Storage & deployment status (verify before acting)

Migration `20261225012215` (applied out-of-band, verified):
`xauusd_analysis_candles` (PK `source+environment+symbol+period+ts`),
`intelligence_signals`, `intelligence_signal_events`, `intelligence_alerts`;
`20261225041634` allows H4. Audit counts (2026-12-25, demo): H4 784, H1 2,992,
M15 11,961, M5 8,955; 646/784 H4 fully H1-covered with **0 OHLC diffs**; gaps
mostly broker maintenance/weekends — do not fabricate missing bars.
**Blockers:** corrected multi-period Edge writer **not deployed** (single-body
connector can't bundle `ctrader.ts`; manual GitHub workflow exists — report 13);
no quote ingestion; no durable signal lifecycle/scheduled alerts/Telegram
sender (setup guide in `INTELLIGENCE_OPERATIONS.md` — tokens server-side only);
market-closed detection is approximate, not a broker holiday calendar.

**Tests:** `tests/intelligence.test.ts`, `tests/intelligence-hierarchy.test.ts`,
`tests/intelligence-hierarchy-backtest.test.ts` (17 lines — thin),
`tests/intelligence-backfill-guard.test.ts`, `tests/intelligence-edge-auth.test.ts`.
