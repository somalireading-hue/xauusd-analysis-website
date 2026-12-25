# PR #15 — XAUUSD Intelligence (in development)

This is an **experimental decision-support page** at `/intelligence`, separate from and not changing `/`, `/ctrader`, or `/gold-intensity`. It does not execute trades or claim validated predictive power.

## Sources and boundaries

- Primary: existing cTrader XAUUSD M1 cache (`public.xauusd_candles`), with broker tick volume only. The existing authenticated short-lived sync, symbol discovery/cache, UTC price transformation and idempotent upserts remain in PR #14. This PR does not duplicate its connection, authentication, or persistence logic.
- The page displays `CTRADER_ENV` (demo/live/unknown) only; no credentials are passed to the browser. Demo does not prove live readiness.
- COMEX GC=F, GLD and LBMA remain independent on `/gold-intensity`; Twelve Data and Yahoo remain in their existing roles. No fallback candle is merged into cTrader history. Broker XAUUSD and a rolling futures contract are not interchangeable physical spot prices.
- Bid/ask and historical spreads are **not in the M1 cache**. The UI displays unavailable, and the strict confirmation engine **cannot issue an entry trigger** until verified fresh quote data is supplied. Do not substitute candle close or a synthetic spread. Current historical replay consequently has no quote-qualified entries. Quote ingestion would require a separately approved, authenticated and rate-limited extension to the existing short-lived cTrader sync.
- Stored `volume` is labelled broker **tick volume**, not executed trade count, contracts, or ounces.

## Calculation methodology (version `xauusd-intelligence/1.0.0`)

1. M1 rows are deduplicated by UTC minute and aggregated into UTC M5/M15 buckets; a forming bucket is never used as confirmed. Missing M1 minutes are flagged, and recent gaps suppress analysis. History is not filled from other providers.
2. Feed quality compares the **actual latest candle timestamp** (not HTTP/sync success) with evaluation time. Weekends and approximate close periods are marked market closed; holiday/broker-specific calendars require future verification. Stale and insufficient data suppress bias and setup.
3. The 15-minute bias uses fractal swing HH/HL or LH/LL (30 model points), a closing break of swing structure (25), and ATR-scaled displacement (20), plus explicit liquidity/previous-session context. Minimum 30 closed M15 bars; score is a **model confluence score, not a probability**. Previous session = preceding America/New_York calendar date; previous day = preceding UTC date. This distinction is deliberate and disclosed.
4. PO3 reuses the existing `analyzePowerOf3` engine with `America/New_York`, NY calendar midnight as the session opening reference (first eligible completed M15 open), and configurable event hour (default 10:00 NY). The IANA timezone handles DST. A sweep is an actual completed wick break of an accumulation edge; reclaim is a separate confirmed close.
5. M5 confirmation requires aligned bias and sweep, reclaim, ATR displacement, closed trigger, acceptable bid/ask spread (default max 0.50 USD), and fresh market data. No quote = spread unavailable = **NO VALID SETUP**. The signal ID is deterministic from sweep and confirmation; confirmation timestamp is the M5 **close**, not the bar open. Current output is a stateless snapshot; durable transition/target history storage is **not yet implemented**. Do not treat snapshots as an audited persistent lifecycle.
6. Only a confirmed setup can produce an entry/stop/target plan. Stop is beyond sweep extreme plus ATR buffer. Targets use opposing M15 swing/session/PO3 liquidity and measured move or ATR extension. Where no level is supported, the corresponding target stays null. Exhaustion is evidence, not a reversal guarantee.
7. `walkForward` processes chronological M1 prefixes and never sees later candles at decision time. A fixed spread-cost parameter is accounted for in realized R, and same-bar stop/target ambiguity is resolved conservatively as stop-first. But without historical bid/ask, this replay does **not** produce quote-qualified entries; its current no-trade result is a limitation, **not evidence of accuracy**. It is not a substitute for a validated evaluation period, out-of-sample sample size, regime breakdown or live monitored outcomes.

## Verification and blockers

- Tests: `npm test` (291/291 pass at implementation time); `npm run typecheck`; `npm run build` (dynamic `/intelligence` route). No migration was necessary; existing public read-only candle cache is reused. No historical rows or secrets changed.
- PR #13 regression: absent COMEX futures trade count now keeps futures trade count and average futures trade size null. Spot ticks remain separate. Existing historical rows are untouched; any previously stored derived fields need an **approved** non-destructive correction strategy rather than silently rewriting history.
- The cTrader deployment inspected for PR #14 was **demo** (XAUUSD symbol ID 41, digits 2, 10 fetched/written M1 bars, latest observed 2026-12-24 18:44 UTC, last fetched 2026-12-25 00:21 UTC). These are point-in-time observations, not claims of current freshness. Verify production health separately before making live claims.
- External manual action remains: create (not just test-run) the cron-job.org recurring 1-minute POST schedule to `/api/cron/ctrader-sync` with `Authorization: Bearer <CRON_SECRET>`; do not disclose the secret in documentation or logs. Live cTrader account verification is incomplete.
- Not yet delivered: authenticated quote/tick history retrieval, historical spread audit, durable signal transitions/targets, robust broker holiday calendar, source-separated cTrader integration into the existing four-venue baseline, benchmark-backed performance statistics, and annotated persisted-signal chart. These should be follow-up work rather than fabricated successes.
- Rollback: no database migration. Revert this PR to remove `/intelligence` and the pure analysis code; the PR #13 metric fix can be kept independently. No destructive database operation is needed.

> **Superseded model notice (PR #15 continuation):** The M15/M5/PO3-gated
> description above documents the first iteration, not the current main signal.
> See [INTELLIGENCE_PR15_CONTINUATION.md](./INTELLIGENCE_PR15_CONTINUATION.md)
> for the 4H → 1H → 15M model, optional PO3 and approval blockers. Do not use
> the old walk-forward report as evidence for the replacement model.
