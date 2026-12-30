# 09 — Gold Intensity (4-venue) report

`/gold-intensity` page + home-page strip: source-separated 5-minute activity
across four venues that must **never** be summed into one "volume" number.
Pure math engine, causal baselines, zero network in `lib/gold-intensity/math.ts`.

## Venues & units (the whole point)

| Venue | Symbol/source | Activity unit | Notes |
|---|---|---|---|
| COMEX Futures | `GC=F` / `comex` | **contracts → ×100 = troy oz** (`comexFuturesOz`) | Exact-print mode when trade count present |
| Spot Gold | `XAU/USD` | **quote/tick count only** (`avgSizeOz = null`) | Never labeled traded ounces; never GC=F-substituted |
| GLD ETF | `GLD` / `gld` | shares → estimated oz (`shares × dated oz/share`, `getGldOzPerShare`; `NEXT_PUBLIC_GLD_OZ_PER_SHARE` override) | Active 09:30–16:00 `America/New_York` excl. NYSE holidays → closed rows carry `active:false`, null activity |
| LBMA Auctions | AM/PM London | **window flags only** (10:25–10:40 AM, 14:55–15:10 PM Europe/London) | "Benchmark change is NOT volume"; no invented volume |

Regimes derived causally: `ACCUMULATION | MANIPULATION | DISTRIBUTION | NEUTRAL`
(ld: baseline seeded from rolling Supabase history, paginated past PostgREST's
1000-row cap; prune RPC runs daily at UTC hour 0).

## Files & flow

| Layer | File | Role |
|---|---|---|
| Math | `lib/gold-intensity/math.ts` (902) | `computeGoldVenueBars`, bucketing (`floorTo5mBucket`), session/overlap helpers (`formatEatTime`, `isLondonNyOverlap`), GLD oz/share |
| Providers | `lib/gold-intensity/providers.ts` | HTTP-pull adapters, 4s timeouts, graceful per-venue degradation; spot uses the shared cTrader M5 + complete-M1-tail reader before other fallbacks, never futures-as-spot |
| Store | `lib/gold-intensity/store.ts` (415) | Read: `fetchLatestGoldVenueBars` (Supabase **only**, zero upstream calls). Write: `ingestGoldVenueBars` (fetch closed 5m → seed baselines → compute → upsert `gold_venue_bars_5m` → prune) |
| Types | `lib/gold-intensity/types.ts` (161) | `SizeMode: EXACT_PRINT\|BAR_PROXY`, `GoldRegime`, row/response types |
| Routes | `POST /api/gold-intensity/ingest` (cron secret, cron-job.org q5min) · `POST /api/gold-intensity/sync` (admin key, manual) · `GET /api/gold-intensity/latest?limit=` (anon read) | Thin wrappers over store |
| UI | `app/components/GoldIntensityPanel.tsx` (418) + `GoldIntensityCharts.tsx` (345) + `app/gold-intensity/page.tsx` | Timezone-aware (UTC/EAT) charts; also mounted shortened on `/` (`fetchLatestGoldVenueBars(…,120)`) |

**Synchronization rule:** spot ingestion reuses `readCtraderM5Bars`, so recent
complete M1 minutes can refresh the stored M5 tail. Read and write paths publish
only fully elapsed 5m buckets; the forming bucket stays hidden, while closed
same-day buckets are eligible immediately.

**PR #13 regression to preserve:** absent COMEX trade count ⇒ futures trade
count **and** avg trade size stay `null` (spot ticks stay separate). Any
previously stored derived fields need an approved non-destructive correction —
never silently rewrite history. Covered by `tests/gold-intensity-defect.test.ts`.

**Tests:** `tests/gold-intensity.test.ts` (573), `tests/gold-intensity-defect.test.ts`,
`lib/goldIntensityPanel.test.tsx`.

**Gotcha:** `EXACT_PRINT` vs `BAR_PROXY` must be displayed honestly; if the
provider gives no trade count, oz figures are bar-proxy estimates, labeled.
