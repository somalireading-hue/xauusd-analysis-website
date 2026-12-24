import { timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

/**
 * POST (or GET) /api/cron/ctrader-sync
 *
 * External-scheduler entry point for the data-only cTrader minute feed — the
 * same pattern as POST /api/gold-intensity/ingest: cron-job.org fires every
 * minute with `Authorization: Bearer ${process.env.CRON_SECRET}` and this
 * route invokes the Supabase Edge Function `xauusd-sync` server-side.
 *
 * Why the proxy hop: the Supabase service-role key never leaves Vercel, so
 * the third-party scheduler only ever holds CRON_SECRET. The Edge Function
 * (supabase/functions/xauusd-sync) owns the cTrader socket work: app auth →
 * account auth → ProtoOAGetTrendbarsReq (M1) → upsert into
 * public.xauusd_candles → close, typically 3–5s.
 *
 * Fail-closed like the other cron routes: a missing secret or missing
 * Supabase configuration is reported, never silently swallowed. The internal
 * timeout (25s) stays under cron-job.org's 30s per-request limit.
 */

const FUNCTION_TIMEOUT_MS = 25_000

function secretsEqual(expected: string, received: string): boolean {
  const a = Buffer.from(expected)
  const b = Buffer.from(received)
  return a.length === b.length && timingSafeEqual(a, b)
}

function json(body: unknown, status: number): Response {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } })
}

async function runSync(req: Request): Promise<Response> {
  const cronSecret = process.env.CRON_SECRET ?? ""
  if (!cronSecret) {
    return json(
      { ok: false, error: "CRON_SECRET is not set — refusing to sync unauthenticated" },
      500,
    )
  }

  const authHeader = req.headers.get("authorization") ?? ""
  const prefix = "Bearer "
  const token = authHeader.startsWith(prefix) ? authHeader.slice(prefix.length) : ""
  if (!token || !secretsEqual(cronSecret, token)) {
    return json({ ok: false, error: "unauthorized" }, 401)
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!supabaseUrl || !serviceRoleKey) {
    return json(
      { ok: false, error: "Supabase not configured (set SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY)" },
      500,
    )
  }

  let upstream: Response
  try {
    upstream = await fetch(`${supabaseUrl}/functions/v1/xauusd-sync?action=sync`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${serviceRoleKey}`,
        "Content-Type": "application/json",
      },
      body: "{}",
      cache: "no-store",
      signal: AbortSignal.timeout(FUNCTION_TIMEOUT_MS),
    })
  } catch {
    // Network failure or the 25s budget: report honestly instead of hanging
    // into cron-job.org's 30s cutoff where the scheduler sees a dead worker.
    return json(
      { ok: false, error: "cTrader sync function unreachable or timed out" },
      502,
    )
  }

  const text = await upstream.text()
  let payload: unknown
  try {
    payload = JSON.parse(text)
  } catch {
    return json(
      { ok: false, error: `cTrader sync function returned a non-JSON response (HTTP ${upstream.status})` },
      502,
    )
  }

  return json(payload, upstream.status)
}

export async function POST(req: Request) {
  return runSync(req)
}

/** GET supported for quick curl checks; cron-job.org jobs should use POST. */
export async function GET(req: Request) {
  return runSync(req)
}
