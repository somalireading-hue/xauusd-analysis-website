import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"
import { runSpotBacktest, type SpotBacktestInterval } from "@/lib/spotBacktest"
import { getAnonClient, getServiceClient } from "@/lib/supabase"

export const runtime = "nodejs"
export const maxDuration = 300
export const dynamic = "force-dynamic"

/**
 * POST /api/backtest-spot { interval?: "1h" | "4h", from?: ISO string, to?: ISO string,
 *                             exit_mode?: "fixed" | "scale_out" }
 *
 * cTrader spot backtest for the Strategy Lab. Reads cTrader database history
 * (optionally restricted to [from, to)) and evaluates the nine rule accounts.
 *
 * Persistence: a completed run is saved immutably to `strategy_backtests`
 * (source='spot') after the same strict validation futures runs undergo —
 * identical re-runs return the existing saved run instead of duplicating it.
 * Saving is admin-gated: when STRATEGY_ADMIN_KEY is configured the request
 * must carry it (`x-strategy-admin-key` or Bearer), otherwise the run is
 * compute-only and the response says so (`saveSkipped: "admin-required"`).
 * Reads use the anon client; writes use the service-role client and happen
 * only server-side. The paper journal is never touched. A short in-memory
 * cooldown discourages stampedes (best-effort per instance); the site sits
 * behind Vercel deployment protection.
 *
 * PREVIEW_FIXTURES=1 (never set in production) short-circuits to deterministic
 * fixture data so the Lab layout can be reviewed without a database.
 */

const COOLDOWN_MS = 30_000
let lastRunAt = 0

function json(body: unknown, status: number): Response {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

function secretMatches(provided: string | null, expected: string): boolean {
  if (!provided) return false
  try {
    const a = Buffer.from(provided)
    const b = Buffer.from(expected)
    return a.length === b.length && timingSafeEqual(a, b)
  } catch {
    return false
  }
}

function parseRangeMs(value: unknown): number | null | undefined {
  if (value == null) return null
  if (typeof value !== "string" || !value.trim()) return undefined
  const ms = Date.parse(value.trim())
  return Number.isFinite(ms) ? ms : undefined
}

export async function POST(req: Request) {
  const body = await req.json().catch(() => null)
  const rawInterval = (body as { interval?: unknown } | null)?.interval
  if (rawInterval != null && rawInterval !== "1h" && rawInterval !== "4h") {
    return json({ ok: false, error: "interval must be 1h or 4h" }, 400)
  }
  const interval: SpotBacktestInterval = rawInterval === "4h" ? "4h" : "1h"

  const rawExitMode = (body as { exit_mode?: unknown } | null)?.exit_mode
  if (rawExitMode != null && rawExitMode !== "fixed" && rawExitMode !== "scale_out" && rawExitMode !== "auto") {
    return json({ ok: false, error: "exit_mode must be fixed, scale_out, or auto" }, 400)
  }
  const exitMode = rawExitMode === "scale_out" ? "scale_out" : rawExitMode === "auto" ? "auto" : "fixed"

  const fromMs = parseRangeMs((body as { from?: unknown } | null)?.from)
  const toMs = parseRangeMs((body as { to?: unknown } | null)?.to)
  if (fromMs === undefined || toMs === undefined) {
    return json({ ok: false, error: "from/to must be ISO date strings when provided" }, 400)
  }
  if (fromMs != null && toMs != null && fromMs >= toMs) {
    return json({ ok: false, error: "from must be before to" }, 400)
  }

  if (process.env.PREVIEW_FIXTURES === "1") {
    const { fixtureSpotBacktest } = await import("@/lib/previewFixtures")
    return json(fixtureSpotBacktest(interval, fromMs, toMs, exitMode), 200)
  }

  // Saving requires the admin key when one is configured; compute stays open
  // either way so results are never hidden behind a prompt.
  const adminKey = process.env.STRATEGY_ADMIN_KEY
  const bearer = req.headers.get("authorization")?.startsWith("Bearer ")
    ? req.headers.get("authorization")!.slice("Bearer ".length).trim()
    : null
  const provided = req.headers.get("x-strategy-admin-key") ?? bearer
  // Fail-closed, matching authorizeStrategyAdmin: no configured key = no
  // saving (compute-only); key configured = header must match (timing-safe).
  const adminOk = adminKey ? secretMatches(provided, adminKey) : false

  // Anti-stampede cooldown applies to anonymous compute-only runs. A valid
  // admin-key request bypasses it: the Lab's save flow computes first and
  // then retries WITH the key, and that retry must not be rate-limited by
  // the run it belongs to. Every started run still refreshes the window.
  const now = Date.now()
  if (!adminOk && now - lastRunAt < COOLDOWN_MS) {
    const retryAfter = Math.ceil((COOLDOWN_MS - (now - lastRunAt)) / 1000)
    return json(
      {
        ok: false,
        retryAfter,
        error: `A spot backtest just ran; please wait ${retryAfter}s before running another`,
      },
      429,
    )
  }
  lastRunAt = now

  const client = getAnonClient()
  if (!client) {
    return json({ ok: false, error: "Supabase client is not configured; cannot read cTrader spot history" }, 503)
  }

  const saveClient = adminOk ? getServiceClient() : null

  const { status, body: result } = await runSpotBacktest(client, interval, {
    exitMode,
    fromMs,
    toMs,
    saveClient,
    saveSkipped: adminOk ? null : adminKey ? "admin-required" : "admin-not-configured",
  })
  return json(result, status)
}
