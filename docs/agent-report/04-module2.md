# 04 — Module 2 (InsideTheCircle) report

Separate **NY-midnight 5m spot** engine mounted below PO3 on `/`
(`?tab=m2`, `m2*` URL params). Source: "@silkyXBT" community PDF (3rd ed.) —
**not official ICT**; the panel credits this and discloses every PDF gap as an
explicit proxy. Completely separate from `lib/powerOf3.ts` (report 03).

## Files & data path

| Layer | File | Notes |
|---|---|---|
| Engine | `lib/module2.ts` (1807 lines) | Pure simulation; `parseModule2Params`, `listModule2Days`, `defaultModule2DayKey`, `prepareModule2Bars` |
| Server fetch | `lib/module2Server.ts` (156) | 45s cache + shared in-flight promise; `MODULE2_PYTHON_SERVICE_URL` override → fallback `getPythonServiceUrl()`; bypass header server-side only |
| Next route | `app/api/module2/route.ts` | `GET ?refresh=1` forces refetch; browser never sees `TWELVE_DATA_API_KEY` |
| Python feed | `service/api/module2.py` + `service/lib/m2_feed.py` + `feeds.M2_SPOT_INTERVALS` | `GET /api/module2?symbol=XAU/USD&source=spot&interval=5m&outputsize=5000` (600–5000, default 5000); closed-only (`time+300<=now`), `%300==0`, deduped; failures = HTTP 200 `ok:false` sanitized; bad params `400`, POST `405`. Delegated by path from `analyze.py` (report 11) |
| UI | `app/components/Module2Panel.tsx` (1201) | Manual **Refresh 5m spot** only — no auto-fetch on mount/visibility; 1s clock is local React state |

Never fetches futures, never runs the SMC scanner, never writes Supabase.

## Rules (all America/New_York, IANA/DST-safe — never fixed UTC−4)

Asian `19:00→00:00` NY · Daily open `midO` = open of `00:00` NY 5m candle ·
Judas `00:00–05:00` NY counter to bias · lunch flat by `12:00` NY (configurable
exit hour). Three live clocks shown: NY, UTC, Borama (`Africa/Mogadishu`,
UTC+3; NY+8h winter / NY+7h summer).

- **Bias proxies** (selectable, PDF-unwritten — labeled as proxies):
  `D` prior Mon–Fri 00–24 NY close-vs-open (Monday uses Friday) · last closed
  NY-aligned 4H vs prior 4H · `D & 4H agree` · `Manual`.
- **Branch 1 Stophunt:** quiet Asian range vs toggled liquidity pools → Judas
  sweep of opposite Asian extreme + 5m MSS **or** Turtle Soup close-back-inside.
- **Branch 2 FVG:** 5m/15m/30m exact 3-bar inequalities; selected-bias FVG from
  19:00–00:00 NY near `midO`; MSS after touch, or Limit-at-CE armed after a
  counter-bias `midO` cross, cancelled at Judas cutoff. Pre-midnight wick taps
  flagged (optional skip toggle — PDF has no pre-midnight touch rule).
- **Execution honesty:** signals on closed 5m bars, fills at next contiguous
  5m open, SL-first per management bar, original SL kept, **max 1 entered
  trade per NY day**. Targets: Ch11 partial ladder (25% then 75%) with explicit
  XAU pip-scale presets (`1 pip=$0.10` → +$2.5/+$4.5/oz; `1 pip=$1.00` →
  +$25/+$45/oz — PDF never defines XAU pip size), liquidity pools (Asia H/L,
  PDH/PDL, prior Mon–Sun NY weekly H/L proxy), and an explicitly labeled
  `5 ADR` approximation (`midO ± ADR(5)`) — never claimed as TradingView's band.

Disclosed evidence note on-panel: earlier MT5 backtest `N=346`, `0/90` PO3
combos with `N≥10` had 95% CI > 0 at `$0.30/oz` cost. Truncated FVG SL clause
("placing our sl below/above") is labeled unwritten.

**Tests:** `lib/module2.test.ts`, `lib/module2Panel.test.tsx`,
`service/tests/test_module2.py`. `POST /api/analyze` with `interval:5m` still
returns `400` — Module 2 must never widen the operational SMC contract.
