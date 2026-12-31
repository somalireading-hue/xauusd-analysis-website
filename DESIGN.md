# XAU/USD SMC Terminal — Design System

Operational trading terminal (mode: **OPERATE**, with a READ research report at `/strategy-blueprint`). Dark-by-use-scene: a low-glare screen watched for long sessions in dim trading rooms, where gold/cyan/magenta encode market state and must never be confused with chrome.

## Surface tokens

Defined in `app/globals.css` under `@theme` and consumed by every route.

| Token | Value | Role |
|---|---|---|
| `--color-obsidian` | `#0b0e14` | Page ground |
| `--color-panel` | `#0f1420` | Primary surface |
| `--color-panel-2` | `#121826` | Raised surface / control fill |
| `--color-slate-border` | `#1e293b` | Hairline |
| `--color-slate-border-soft` | `#263449` | Control border |
| `--color-text` | `#e2e8f0` | Primary ink |
| `--color-muted` | `#b0bed2` | Secondary ink (≥7:1 on ground) |
| `--color-faint` | `#94a3b8` | Metadata ink (≥6.5:1 on ground; minimum for any text) |
| `--color-link` | `#67e8f9` | Unvisited link |
| `--color-link-visited` | `#c4b5fd` | Visited link |
| `--color-cyan` / `--color-cyan-dim` | `#00f0ff` / `#22d3ee` | Active state, focus ring |
| `--color-gold` | `#f5c542` | Price, caution |
| `--color-amber` | `#f59e0b` | Eyebrow / warning |
| `--color-magenta` | `#ff2a6d` | Error, bearish |
| `--color-emerald` | `#2dd4bf` | Live, bullish |
| `--font-sans` | `"IBM Plex Sans"` | Body, controls, prose |
| `--font-mono` | `"JetBrains Mono", "Fira Code"` | Numbers, labels, timestamps |
| `--radius-pane` | `14px` | Panel radius |
| `--focus-ring` | `2px solid var(--color-cyan-dim)` | Universal `:focus-visible` |

**Type floor:** no text below 11px; metadata 11–12px mono with `tabular-nums`; body 13–16px sans. Contrast minimum 4.5:1 for all text, including labels.

## Shared components (`app/components/`)

- `SiteNav` — persistent top navigation with primary product routes and a `Diagnostics` disclosure for admin tools; `aria-current="page"` on the active route; horizontal scroll on narrow viewports.
- `StatusBanner` — human-readable error/warn/info banner with optional Retry action and a collapsed `Technical details` disclosure. Raw exception strings never appear as the primary message.
- CSS primitives in `globals.css`: `.ui-shell`, `.ui-panel`, `.ui-btn` (`-primary`, `-danger`, `-warn`, `-sm`), `.ui-badge` (`-ok`, `-warn`, `-danger`), `.ui-banner`, `.ui-eyebrow`, `.ui-note`, `.ui-code`, `.skip-link`.

## Layout density

- Every route renders `<main id="main-content">` below `SiteNav`, with a skip link as the first focusable element.
- Primary controls and the first data/state surface stay above the fold at 1280×800 (desktop) and 390×844 (mobile).
- Interactive controls have ≥44px hit areas on touch viewports; 36px minimum for secondary desktop buttons.
- Dynamic status (live feed, sync result, scan status, computed results) uses `role="status"` / `aria-live="polite"`; errors use `role="alert"`.

## Honesty rules (product-specific)

Never fabricate prices, candles, volume, or performance. Distinguish spot `XAU/USD` from futures `GC=F`, GLD shares, and LBMA benchmark windows. Show UTC (and EAT where relevant) timestamps and explicit "insufficient history" / "unavailable" states rather than placeholder numbers.
