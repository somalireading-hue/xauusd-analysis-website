import { timingSafeEqual } from "node:crypto"
import { NextResponse } from "next/server"

const HEADER = "x-strategy-admin-key"

function jsonError(error: string, status: number) {
  return NextResponse.json({ ok: false, error }, { status, headers: { "Cache-Control": "no-store" } })
}

function secretsEqual(configured: string, provided: string) {
  const expected = Buffer.from(configured)
  const received = Buffer.from(provided)
  return expected.length === received.length && timingSafeEqual(expected, received)
}

/** Authorize browser-initiated writes without exposing the service-role key. */
export function authorizeStrategyAdmin(req: Request): { key: string } | { response: NextResponse } {
  const origin = req.headers.get("origin")
  const site = req.headers.get("sec-fetch-site")
  const url = new URL(req.url)
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host
  const protocol = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")
  if (site === "cross-site" || (origin && origin !== `${protocol}://${host}`)) {
    return { response: jsonError("cross-origin admin actions are not allowed", 403) }
  }

  const configured = process.env.STRATEGY_ADMIN_KEY ?? ""
  if (!configured) {
    return { response: jsonError("STRATEGY_ADMIN_KEY is not configured; manual writes are disabled", 503) }
  }
  const provided = req.headers.get(HEADER) ?? ""
  if (!provided || provided.length > 256 || !secretsEqual(configured, provided)) {
    return { response: jsonError("unauthorized", 401) }
  }
  return { key: provided }
}
