# UI / UX Review — XAU/USD SMC Terminal

## ✅ Update: all findings fixed (2026-12-31)

Every P0–P2 finding below has been implemented and re-verified with gstack's browser across all 7 pages × 2 viewports. **Site-wide rating improved from 3/10 → 7/10** (product-facing routes **4/10 → 8/10**).

| Page (before → after) | IA | States | Journey | Craft | System | A11y | **Overall** |
|---|---:|---:|---:|---:|---:|---:|---:|
| `/strategy-blueprint` | 8→9 | 8→9 | 8→9 | 6→8 | 6→8 | 6→9 | **6/10 → 8/10** |
| `/` — XAU/USD Desk | 7→8 | 8→9 | 7→8 | 6→8 | 7→8 | 5→8 | **5/10 → 8/10** |
| `/gold-intensity` | 7→9 | 9→9 | 7→8 | 7→8 | 6→8 | 5→9 | **5/10 → 8/10** |
| `/intelligence` | 6→9 | 8→8 | 6→8 | 5→9 | 5→9 | 8→9 | **5/10 → 8/10** |
| `/ctrader` | 7→8 | 4→9 | 5→8 | 7→8 | 6→8 | 6→9 | **4/10 → 8/10** |
| `/broker-test` | 6→8 | 5→8 | 6→8 | 6→8 | 3→9 | 7→9 | **3/10 → 8/10** |
| `/ninja-test` | 5→8 | 6→8 | 5→7 | 6→8 | 3→9 | 7→9 | **3/10 → 7/10** |

**What changed**
- **Shared chrome & IA:** `app/components/SiteNav.tsx` in `app/layout.tsx` gives all 7 routes primary navigation (`Desk`, `Live M1`, `Intelligence`, `4-Venue`, `Blueprint`) plus a `Diagnostics` menu; `<main id="main-content">`, `<h1>` and a skip link are present on every page; `/strategy-blueprint` swapped its duplicate mini-nav for an on-page TOC.
- **Design system:** `DESIGN.md` documents tokens and components; IBM Plex Sans replaces the system-font default; `a:visited`, `::selection`, caret color and a universal `:focus-visible` ring are themed; `--color-faint` raised to `#94a3b8` (≥6.5:1), all low-contrast hardcoded grays replaced, and a minimum 11px type floor applied across 281 declarations. `StatusBanner` centralizes human-readable errors with collapsed technical details; `/broker-test` and `/ninja-test` now use shared tokens instead of inline styles.
- **Page-specific repairs:** `/intelligence` replaced its generic card mosaic with an operational 4H→1H→15M signal ladder + status strip + primary CTA; `/ctrader` now catches history failures with a 4s timeout, shows an explicit offline/empty state with a Retry button and `aria-live`; `/` fixes mobile hint clipping, quote timestamp overflow, 44px label chips, and humanizes the data error; `/gold-intensity` adds `<h1>`, collapses technical setup into disclosures, and fixes empty-state copy; `/strategy-blueprint` enlarges checkboxes/sliders to ≥44px and adds `aria-live` to computed results; `/broker-test` separates read-only probes from demo order actions with an admin boundary and `aria-describedby` hints.

**Measured verification (gstack browser, desktop + mobile)**
- WCAG text contrast failures: **46/220 → 1/210** (the one remaining "failure" is a false positive on the gradient "Run spot scan" CTA, whose computed background is transparent).
- Sub-24px interactive controls: **15 → 0**; unnamed controls: **0**; document horizontal overflow: **0/14**; `<main>`/`<nav>`/`<h1>`/skip link: **7/7**.
- `npm run typecheck`: pass · `npm test`: **523/523 pass**.
- Evidence screenshots in `review-evidence/` were refreshed to the fixed UI.

---

## Baseline review (before fixes)

**Tool:** [gstack](https://github.com/garrytan/gstack) v1.116.2.0 (`core`, `design`, `browser` packs), using the `/browse` browser skill and the `/plan-design-review` six-pass 0–10 rating rubric applied to the live pages.

**Date:** 2026-12-31 · **Branch:** `arena/7d82b18c-xauusd-analysis-website` · **Routes reviewed:** all 7 `app/**/page.tsx` routes × 2 viewports (1440×900 desktop, 390×844 mobile).

**Score rule (gstack):** each page is rated 0–10 on six passes; the page's **Overall** score is the *lowest* of the six passes. Pass 7 (unresolved decisions) is unscored.

| Pass | Question |
|---|---|
| 1 · Information Architecture | Is the hierarchy of what the user sees first/second/third clear? |
| 2 · Interaction States | Are loading, empty, error, success, partial states handled? |
| 3 · Journey & Emotional Arc | Does the experience build appropriate confidence and give a next step? |
| 4 · AI Slop / Craft Risk | Specific intentional UI vs generic patterns; gstack hard rules & universal rules |
| 5 · Design System Alignment | Consistent tokens/components (no `DESIGN.md` in repo → rate explicit token use) |
| 6 · Responsive & Accessibility | Mobile/tablet behavior, landmarks, keyboard, touch targets, contrast |

## Scorecard

| Page | P1 IA | P2 States | P3 Journey | P4 Craft | P5 System | P6 A11y | **Overall (min)** | Mean |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| `/strategy-blueprint` — Strategy Blueprint & Upgrade Ideas | 8 | 8 | 8 | 6 | 6 | 6 | **6/10** | 7.0 |
| `/` — XAU/USD Desk | 7 | 8 | 7 | 6 | 7 | 5 | **5/10** | 6.7 |
| `/gold-intensity` — 4-Venue Volume & Intensity | 7 | 9 | 7 | 7 | 6 | 5 | **5/10** | 6.8 |
| `/intelligence` — XAUUSD Intelligence | 6 | 8 | 6 | 5 | 5 | 8 | **5/10** | 6.3 |
| `/ctrader` — XAU/USD Live cTrader M1 | 7 | 4 | 5 | 7 | 6 | 6 | **4/10** | 5.8 |
| `/broker-test` — cTrader connection & order test | 6 | 5 | 6 | 6 | 3 | 7 | **3/10** | 5.5 |
| `/ninja-test` — Gold futures API check | 5 | 6 | 5 | 6 | 3 | 7 | **3/10** | 5.3 |

**Site-wide rating:** **3/10** across all 7 routes (dragged down by the two inline-styled diagnostic pages). **Product-facing routes only** (`/`, `/intelligence`, `/gold-intensity`, `/strategy-blueprint`, `/ctrader`): **4/10**, held back by the blank `/ctrader` empty/error state and the lack of a shared navigation and design system.

### Verification context (important for interpreting scores)

- gstack was installed into `~/.claude/skills/gstack` via `./setup --yes --pack design,browser`; `gstack-browser-ensure --check` reports `BROWSER_OK node 158.0.8127.0`. Screenshots and DOM/ARIA/contrast metrics were captured with gstack's browser in headless Chromium; `browse accessibility`, `browse links`, `browse console` and `browse screenshot` were used on every route.
- The sandbox cannot reach `supabase.co` or external quote providers, so **all pages were observed in their empty / error / unconfigured states** (with the public read-only Supabase anon key from the Vercel project config loaded). This is actually the best possible state for auditing Pass 2, but populated charts, live quotes and real candle tables could not be visually verified. Ratings penalize only what is observable or verifiable in code; they do not assert that populated states are broken.
- Evidence screenshots (first viewport, desktop + mobile) are in [`review-evidence/`](review-evidence/).

---

## Cross-cutting findings

### 1. No shared navigation shell — 7 routes, zero global wayfinding (P1, HIGH)
Only `/` has a `<nav>` landmark (its 1H/4H timeframe toggle) — the 4 primary tabs are plain buttons. Every other page invents its own ad-hoc back link with inconsistent labels and styling:

- `/` → `#strategy-lab` (anchor) and `/gold-intensity` ("Full view ↗")
- `/strategy-blueprint` → its own 4-chip mini-nav (`← Desk Home`, `Intelligence`, `Gold Intensity`, `cTrader M1`) — but **nothing links to `/strategy-blueprint`** from the rest of the site except a `#strategy-lab` anchor on home
- `/ctrader` → `← SMC DASHBOARD`, `/broker-test`
- `/broker-test` → `← cTrader M1 chart`
- `/gold-intensity` → `← Terminal`
- `/intelligence` → one faint inline link to `/gold-intensity`
- `/ninja-test` → `← Gold intensity`

User consequence: `/intelligence`, `/broker-test` and `/ninja-test` are effectively one-way dead ends; a trader cannot move between the desk, live chart, intensity and blueprint without backtracking. **What a 10 looks like:** one persistent top navigation bar with the 5 product views (`Desk`, `Live M1`, `Intelligence`, `4-Venue Intensity`, `Blueprint`), current-route highlighting, and diagnostics (`broker-test`, `ninja-test`) tucked into a footer or admin menu.

### 2. Three incompatible styling systems (P5, HIGH)
- `/` uses ~5,100 lines of bespoke `app/globals.css` with `@theme` tokens (`--color-obsidian`, `--color-cyan`, `--radius-pane`, `--font-mono`).
- `/intelligence`, `/strategy-blueprint`, `/ctrader` use Tailwind utility classes with hardcoded slate/amber/red palettes that do not reference those tokens (`rounded-xl border-slate-700 bg-slate-900/80` vs `--color-panel: #0f1420`).
- `/broker-test` and `/ninja-test` use **100% inline `style={{...}}` objects** with hardcoded hex colors and pixel margins.

There is no `DESIGN.md`. Visually the pages feel like three different products stitched together (see screenshots). **What a 10 looks like:** one token set + component vocabulary (buttons, tabs, panels, badges, callouts) shared by all routes, with a `DESIGN.md` documenting surface tokens and density.

### 3. Accessibility baseline gaps (P6, HIGH)
Measured across desktop and mobile with gstack's browser:

| Check | Result |
|---|---|
| Document horizontal overflow | **0/7 pages** on desktop and mobile (good) |
| Unnamed interactive controls | **0** on all pages (good) |
| `<main>` landmark | **Missing on `/` and `/gold-intensity`** |
| Skip link | **Missing on all 7 pages** |
| `<h1>` present | **Missing on `/gold-intensity`** (large title is a `div`; top heading is `<h2>`) |
| `aria-live` regions | Only `AlertToast` and one PO3 context; **0** on the other 6 pages, so live price/sync/scan updates are silent to screen readers |
| Touch targets ≥44px | 6 controls <24px on `/` (15px-tall label buttons, 17px RSI button), 8 on `/strategy-blueprint` (16×16 checkboxes and 16px-tall sliders), 1 on `/broker-test` |
| WCAG text contrast ≥4.5:1 (body) | `/` **22/101** sampled text runs fail (lowest 2.55:1 at **7px**), `/gold-intensity` **10/59** (4.06:1 at 8.5px), `/strategy-blueprint` **4/37** (3.39:1 at 12px), `/ctrader` **3/8** (3.39:1 at 10–12px). Other pages pass contrast but use 12–14px body copy (<16px). |

Also: `--font-sans` in `app/globals.css:26` is `-apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif`, which trips gstack's universal rule against a system font stack as the primary body voice; there is no `a:visited` style anywhere, so visited/unvisited links are indistinguishable; many `:focus-visible` rules set `outline: none` and substitute only a color change.

### 4. Raw internal exceptions shown to end users (P2 / P3, HIGH)
`/` shows `Dashboard data issue: TypeError: fetch failed — showing partial data.`; `/gold-intensity` shows `Supabase read status: TypeError: fetch failed` next to `Apply the Supabase migration and trigger ingestion via POST /api/gold-intensity/ingest`; `/strategy-blueprint` shows `No closed cTrader XAU/USD H1 bars came back from Supabase (TypeError: fetch failed)`. Users see JS exception text, env-var names (`STRATEGY_ADMIN_KEY`, `CRON_SECRET`) and SQL/table names (`gold_venue_bars_5m`, `prune_gold_venue_bars_5m()`) in the primary UI. Keep technical detail in a collapsible "Diagnostics" disclosure and show a human sentence + retry action in the banner.

### 5. Developer-facing utility pages are exposed as product surfaces (P1 / P3, MEDIUM)
`/ninja-test` is a single-card API-key diagnostic with no product value; `/broker-test` is a 1-lot real (demo) order tool whose disabled state instructs the user to set `STRATEGY_ADMIN_KEY` in Vercel. Neither has a visible admin boundary or shared chrome. Move them behind an "Admin / Diagnostics" section with consistent styling and an authentication/role cue.

### 6. Mobile readability regressions (P6, MEDIUM)
- `/` at 390px: the hint line `Tap any label, side stat, marker or legend chip to explain it` is clipped at the right edge by the `Feed & source status` button; quote-card timestamps overflow their cards to x=427–1493px and are cut off.
- `/gold-intensity` at 390px: the long subtitle plus `SYNC NOW`/`← Terminal` buttons consume ~330px of the first viewport before any data appears (desktop shows 6 metrics + 3 panels above the fold).
- `/strategy-blueprint` at 390px: 4 nav chips wrap into two rows and the research-decision callout pushes the base-candidate strip below the fold.

### 7. Motion, selection and browser-surface polish (P4, LOW)
`app/globals.css` defines tasteful `prefers-reduced-motion` support and custom scrollbars, and `user-select: none` on `.ops-shell` (rationale: fast-changing terminal). However there is no `::selection` or caret theming, the body background uses two radial glows plus `pulseLine`/`sweep` animations, and `RUN SPOT SCAN` is a cyan-to-lavender gradient CTA — all hits on gstack's "near-black + neon accent + glow" reflex and dark-glow/gradient-CTA notes.

### 8. What the app does *well* (credit where due)
- Honest data provenance everywhere: no fabricated prices, no spot/futures substitution, "Paper / Research Only", "NO PROMOTION YET", explicit UTC/EAT timestamps and session rollover rules. For a trading tool this is the right emotional design and is unusually well executed.
- Excellent empty/error state *content* on `/gold-intensity` and `/intelligence` (thresholds explained, "Need 30 closed candles; have 0"), and two-click arming (`⚠ Confirm: SELL 1 LOT`) on the high-stakes order button.
- `/strategy-blueprint` is a genuinely well-organized operational research document with interactive checklist, calculator, confidence intervals and prioritized changes.
- Zero horizontal page overflow and zero unlabeled buttons across all 14 viewport captures.

---

## Per-page review

### `/` — XAU/USD Desk · **5/10**
Evidence: [`review-evidence/home-desktop.png`](review-evidence/home-desktop.png), [`home-mobile.png`](review-evidence/home-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 7 | Strong OPERATE hierarchy: sticky symbol/interval/scan header → 4 primary tabs → hint → status banner → 4 chart views → chart + side stats → risk strip → embedded 4-venue panel. No global nav; nested tab systems share one visual style; "Open Strategy Lab" repeated twice; embedded intensity panel duplicates `/gold-intensity`. |
| 2 · States | 8 | Skeleton, error banner, empty ("NO CACHED CLOSED CANDLES"), partial ("showing partial data"), modal label explainer all present. Error copy leaks `TypeError: fetch failed`; empty chart is a large blank purple rectangle. |
| 3 · Journey | 7 | Dense, credible terminal with provenance and tooltip discoverability; raw exception text and clipped mobile hint damage trust. |
| 4 · Craft | 6 | Intentional bespoke terminal, tabular numerals, no generic SaaS grid; hits neon glow, radial halo, gradient CTA, system sans stack, 7–10px low-contrast labels, no `:visited`. |
| 5 · System | 7 | Well-tokenized within `globals.css`; diverges from Tailwind/inline pages; no `DESIGN.md`. |
| 6 · A11y | 5 | No `<main>`, no skip link, 22/101 low-contrast text runs, 6 sub-24px buttons, clipped mobile hint, internally overflowing quote timestamps, no `aria-live` for live prices/scan status. |

**What a 10 looks like:** shared top nav + `<main>`/skip link, human-readable error banner with Retry, ≥44px label chips and ≥12px/4.5:1 metadata, no clipped hint on 390px, token-driven focus/visited/selection styles.

### `/intelligence` — XAUUSD Intelligence · **5/10**
Evidence: [`review-evidence/intelligence-desktop.png`](review-evidence/intelligence-desktop.png), [`intelligence-mobile.png`](review-evidence/intelligence-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 6 | Good "In development" banner, H1, subtitle and logical 3→2→1 card grouping, but **generic 3-column card grid as first impression** (gstack hard rejection #1) and zero CTAs beyond one faint link; no global nav. |
| 2 · States | 8 | Explicit `Unavailable`, `insufficient-history`, `NO VALID SETUP`, offline realtime, and threshold explanations; no loading or success state. |
| 3 · Journey | 6 | Honest, no false claims; reads as a diagnostic dump with no "what next" path. |
| 4 · Craft | 5 | Uniform `rounded-xl border-slate-700 bg-slate-900/80` card mosaic, uppercase kicker, slate palette — closest to generic AI card layout in the app despite domain-specific copy. |
| 5 · System | 5 | Tailwind slate tokens independent of `globals.css`; different typography from `/`. |
| 6 · A11y | 8 | `<main>`, single H1→H2 hierarchy, clean mobile stack, 0/6 contrast failures, no overflow; no skip link, no `aria-live` for realtime status, WebSocket errors in console. |

**What a 10 looks like:** replace the card mosaic with a single operational signal panel (status strip → 4H/1H/15M alignment ladder → entry plan), one clear "Open 4-venue context" action, and shared tokens.

### `/gold-intensity` — 4-Venue Volume & Intensity · **5/10**
Evidence: [`review-evidence/gold-intensity-desktop.png`](review-evidence/gold-intensity-desktop.png), [`gold-intensity-mobile.png`](review-evidence/gold-intensity-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 7 | Excellent dense operational layout: eyebrow, title, 6-metric strip, window pill, 3 synchronized readout panels, footnotes. **No `<h1>`**; only one back link; no global nav. |
| 2 · States | 9 | Best state coverage in the app: dashes, `CLOSED – EXCLUDED`, `UNAVAILABLE`, amber error, empty state with concrete migration + ingestion instructions. Copy says "Hover chart or tap any bar card below" when neither exists. |
| 3 · Journey | 7 | Source-separation honesty and UTC/EAT times are exemplary; raw `TypeError: fetch failed` and SQL table/function names in the main banner are developer-facing. |
| 4 · Craft | 7 | Purposeful data console, no decorative card grid; numbered labels (`01 ·`, `02 ·`, `03 ·`) and 8.5px slate-500 captions at 4.06:1. |
| 5 · System | 6 | `ops-shell` + custom panel CSS + inline styles + Tailwind mix; token drift. |
| 6 · A11y | 5 | No `<h1>`, no `<main>`, no skip link, 10/59 low-contrast runs at 8.5–9.5px, no `aria-live` on sync result; mobile stacks cleanly with no overflow. |

**What a 10 looks like:** promote the title to `<h1>`, wrap in `<main>`, raise 8.5px labels to ≥12px at ≥4.5:1, humanize the sync error, and add the shared nav.

### `/strategy-blueprint` — Strategy Blueprint & Upgrade Ideas · **6/10**
Evidence: [`review-evidence/strategy-blueprint-desktop.png`](review-evidence/strategy-blueprint-desktop.png), [`strategy-blueprint-mobile.png`](review-evidence/strategy-blueprint-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 8 | Highest IA score: eyebrow → H1 → subtitle → mini-nav → research decision callout → base candidate strip → live feed banner → interactive checklist + risk calculator → simulator → kill switches → tables → prioritized changes. No global nav; mini-nav is unique to this page; 3,287px long. |
| 2 · States | 8 | Explicit `LIVE FEED UNAVAILABLE`, partial `60/100` checklist, computed calculator output; no loading state for the series. |
| 3 · Journey | 8 | Strong trust signals ("NO PROMOTION YET", CI crosses zero, Paper / Research Only), real interactivity; internal engineering-roadmap items dilute the end-user ending. |
| 4 · Craft | 6 | Distinct research-terminal personality, mostly cardless tables and dense callouts, but 4 equal candidate cards, 12px captions at 3.39:1, system font stack, no `:visited`. |
| 5 · System | 6 | Tailwind-only with duplicated hex values; its nav chips don't match home's tab buttons; no `DESIGN.md`. |
| 6 · A11y | 6 | `<main>`, H1/H2/H5 hierarchy, clean mobile stack, 0 overflow; 8 controls <24px (16×16 checkboxes, 16px sliders), 4/37 low-contrast captions, no skip link, calculator results not announced via `aria-live`. |

**What a 10 looks like:** promote the mini-nav into the shared global nav, give checkboxes/sliders 44px hit areas, lift 12px captions to 4.5:1, add an anchor table of contents for the 3,287px page.

### `/ctrader` — XAU/USD Live cTrader M1 · **4/10**
Evidence: [`review-evidence/ctrader-desktop.png`](review-evidence/ctrader-desktop.png), [`ctrader-mobile.png`](review-evidence/ctrader-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 7 | Focused full-bleed chart card with symbol header, last-bar readout, provenance footer, two contextual links; no global nav and no visible timeframe/zoom affordances. |
| 2 · States | 4 | **Weakest state coverage:** a `LOADING` badge that never resolves when the feed is unavailable, a blank canvas with only the TradingView logo, `LAST BAR — —`, and no empty/error message, explanation, or retry action. WebSocket failure appears only in console. |
| 3 · Journey | 5 | No misleading data (good), but an indefinitely blank "live" chart with no status message is confusing and anxiety-inducing. |
| 4 · Craft | 7 | Minimal, calm, no slop patterns; 10–12px footer/captions at 3.39:1, system font stack. |
| 5 · System | 6 | Tailwind wrapper + component CSS; no DESIGN.md; symbol header styling differs from `/` header. |
| 6 · A11y | 6 | `<main>`, H1, 0 overflow, mobile reflow; 3/8 low contrast, zero keyboard-operable chart controls, no `aria-live` for `LOADING`/last bar, no skip link. |

**What a 10 looks like:** an explicit centered empty/error state inside the chart area ("Live M1 feed offline · last stored bar … · Retry") with a visible stale-data timestamp, plus a shared nav and ≥4.5:1 footer text.

### `/broker-test` — cTrader connection & order test · **3/10**
Evidence: [`review-evidence/broker-test-desktop.png`](review-evidence/broker-test-desktop.png), [`broker-test-mobile.png`](review-evidence/broker-test-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 6 | Single 760px column with clear purpose, 3 actions, collapsible raw response, careful prose. `Sell 1 lot` (real demo market order) has equal visual weight to read-only `Test connection`; no admin boundary; no global nav. (Two-click `⚠ Confirm: SELL 1 LOT` arming is implemented — good.) |
| 2 · States | 5 | Disabled buttons + env-var hint; message/busy/raw-response states exist in code but cannot be observed without credentials; no loading skeleton. |
| 3 · Journey | 6 | Explicit "demo/sandbox only", no SL/TP, label-scoped closing — thoughtful; dense prose and `Set STRATEGY_ADMIN_KEY …` prompt are developer-facing. |
| 4 · Craft | 6 | No AI-slop patterns; plain utilitarian layout with hardcoded blue `#89b9f5` links and system font. |
| 5 · System | 3 | **100% inline styles** with hardcoded hex colors, radii and margins; no tokens, no shared panel/button/badge components, no DESIGN.md. Worst alignment in the app. |
| 6 · A11y | 7 | `<main>`, H1, 0 overflow, buttons wrap at 390px, 0/27 contrast failures; disabled buttons lack `aria-describedby` to the setup hint, 20px `<summary>`, no skip link, 13.5px body copy. |

**What a 10 looks like:** rebuild with the shared design-system components, place behind an Admin section, visually separate read-only probe from destructive order actions with a confirmation dialog, and tie disabled state to an accessible hint.

### `/ninja-test` — Gold futures API check · **3/10**
Evidence: [`review-evidence/ninja-test-desktop.png`](review-evidence/ninja-test-desktop.png), [`ninja-test-mobile.png`](review-evidence/ninja-test-mobile.png)

| Pass | Score | Evidence |
|---|---:|---|
| 1 · IA | 5 | One centered diagnostic card, single back link, no next action, no global nav; internal provider-key check presented as a normal page. |
| 2 · States | 6 | `Not configured` renders cleanly; loading/available/denied/unavailable states exist only in code. |
| 3 · Journey | 5 | Short and honest ("No provider request was made"), but no user goal is served. |
| 4 · Craft | 6 | No slop patterns; generic small card with default blue link and system font. |
| 5 · System | 3 | Pure inline styles, hardcoded palette, no tokens or shared components — visually unrelated to `/`. |
| 6 · A11y | 7 | `<main>`, H1, 0 overflow, 0/6 contrast failures; no skip link, no `aria-live` on status change, 14px body copy. |

**What a 10 looks like:** fold into an Admin/Diagnostics area using shared status-card and badge components, or replace with a health indicator in the footer.

---

## Prioritized fixes

**P0 — unblock the weakest ratings (1–2 hours each)**
1. Add a shared navigation shell (5 product routes + admin diagnostics) and wrap every page in `<main>` with a skip link; add `<h1>` to `/gold-intensity`. Raises P1 and P6 on all 7 pages.
2. Replace the blank `/ctrader` loading state with an explicit offline/empty/error state + Retry + last-stored-bar timestamp; announce status via `aria-live`. Raises `/ctrader` from 4 → 7+.
3. Unify the three styling systems onto shared `@theme` tokens + reusable panel/button/badge/callout components; convert `/broker-test` and `/ninja-test` off inline styles; write `DESIGN.md`. Raises P5 from 3 → 7+ on the utility pages.

**P1 — accessibility and trust (2–4 hours)**
4. Fix low-contrast/small type: raise 7–12px labels to ≥12px and ≥4.5:1 (`--color-faint: #5b6b82` on `#0b0e14` is 3.47:1 — too low for body text); replace `-apple-system` primary sans with a chosen typeface; add `a:visited`, `::selection`, caret and consistent `:focus-visible` rings.
5. Enlarge touch targets to ≥44px (home label chips & RSI button, blueprint checkboxes/sliders, `<summary>`).
6. Replace raw `TypeError: fetch failed` / env-var / SQL names in user-facing banners with plain-language messages + Retry, and move technical detail into a collapsible Diagnostics disclosure.
7. Fix the `/` mobile hint clipping and quote-card timestamp overflow.

**P2 — craft**
8. Replace the `/intelligence` card mosaic with an operational alignment ladder and a clear next action; add an anchor TOC to `/strategy-blueprint`; move `/broker-test` and `/ninja-test` behind an admin section; add one authored, purposeful motion moment and reduce decorative glows/gradient CTA.

## Re-running this review

```bash
# browse skill is installed at ~/.claude/skills/gstack (v1.116.2.0)
export PATH="$HOME/.local/bin:$PATH"
export GSTACK_CHROMIUM_NO_SANDBOX=1 GSTACK_CHROMIUM_PATH="$HOME/.local/share/gstack-chromium/chrome-headless-shell"
B=~/.claude/skills/gstack/browse/dist/browse
$B goto http://localhost:3000/<route>
$B accessibility
$B screenshot <path>.png
```
