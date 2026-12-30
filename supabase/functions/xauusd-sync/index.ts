/**
 * xauusd-sync — stateless cTrader → Postgres minute-candle pipeline.
 *
 * cron-job.org (every minute) → POST /api/cron/ctrader-sync → this function:
 *
 *   wss://demo.ctraderapi.com:5036 (JSON)
 *     → ApplicationAuthReq → AccountAuthReq
 *     → GetTrendbarsReq { symbolId: XAUUSD_ID, period: M1, count: 10 }
 *     → upsert changed rows into public.xauusd_candles
 *     → GetTrendbarsReq { period: M5/M15/H1/H4, count: 10 } (each minute)
 *     → upsert into public.xauusd_analysis_candles (source=ctrader, ignore dupes)
 *     → close socket  (total runtime ≈ 3–9s, well under the Edge limit)
 *
 * Actions (query param `action`):
 *   sync      (default) fetch the latest M1 bars and upsert what changed, plus
 *             keep higher timeframes (M5/M15/H1/H4) fresh in xauusd_analysis_candles
 *   discover  force symbol-id/digits discovery into ctrader_meta
 *   accounts  setup probe: list token accounts + permission scope
 *   backfill  paginated history import: from=…&to=…&period=M1&count=1000
 *
 * Secrets (supabase secrets set): CTRADER_CLIENT_ID, CTRADER_CLIENT_SECRET,
 * CTRADER_ACCESS_TOKEN, optional CTRADER_ACCOUNT_ID / CTRADER_HOST /
 * CTRADER_SYMBOL_NAME. SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are provided
 * by the platform. The transport only ever emits read-only payload types.
 */

import { createClient } from "npm:@supabase/supabase-js@2"
import {
  CTraderError,
  CTraderSession,
  PERIOD,
  PERIOD_MS,
  MAX_TRENDBARS_PER_REQUEST,
  isViewOnlyScope,
  normalizeSymbolKey,
  pickAccount,
  type DecodedBar,
  type PeriodKey,
  type SymbolInfo,
  type TokenAccount,
} from "./ctrader.ts"

const DEFAULT_HOST = "wss://demo.ctraderapi.com:5036"
const DEFAULT_SYMBOL_NAME = "XAUUSD"
/** Stop a backfill before the 150s Edge ceiling; return a resume cursor. */
const BACKFILL_BUDGET_MS = 100_000
const UPSERT_CHUNK = 500

interface ServiceEnv {
  supabaseUrl: string
  serviceRoleKey: string
  clientId: string
  clientSecret: string
  accessToken: string
  accountId: string | null
  host: string
  symbolName: string
}

function env(name: string): string {
  const value = Deno.env.get(name)?.trim()
  if (!value) throw new CTraderError(`CTRADER_MISSING_SECRET_${name}`, 0)
  return value
}

function readEnv(): ServiceEnv {
  return {
    supabaseUrl: env("SUPABASE_URL"),
    serviceRoleKey: env("SUPABASE_SERVICE_ROLE_KEY"),
    clientId: env("CTRADER_CLIENT_ID"),
    clientSecret: env("CTRADER_CLIENT_SECRET"),
    accessToken: env("CTRADER_ACCESS_TOKEN"),
    accountId: Deno.env.get("CTRADER_ACCOUNT_ID")?.trim() || null,
    host: Deno.env.get("CTRADER_HOST")?.trim() || DEFAULT_HOST,
    symbolName: Deno.env.get("CTRADER_SYMBOL_NAME")?.trim() || DEFAULT_SYMBOL_NAME,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body, null, 2), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  })
}

function errorResponse(error: unknown): Response {
  if (error instanceof CTraderError) {
    const status =
      error.code.startsWith("CTRADER_MISSING_SECRET_") ? 500
      : error.code === "CTRADER_OPERATION_NOT_ALLOWED" ? 400
      : 502
    return json({ ok: false, error: error.code, operation: error.operation || null }, status)
  }
  const message = error instanceof Error ? error.message : String(error)
  return json({ ok: false, error: "INTERNAL_ERROR", detail: message.slice(0, 300) }, 500)
}

function parseTimestamp(value: string | null, fallback: number | null): number {
  if (value == null || value === "") {
    if (fallback == null) throw new CTraderError("CTRADER_INVALID_TIME_RANGE", 0)
    return fallback
  }
  const asNumber = Number(value)
  const parsed = Number.isSafeInteger(asNumber) && asNumber > 0 ? asNumber : Date.parse(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new CTraderError("CTRADER_INVALID_TIME_RANGE", 0)
  }
  return parsed
}

type Supabase = ReturnType<typeof createClient>

async function loadSymbolMeta(supabase: Supabase): Promise<SymbolInfo | null> {
  const { data, error } = await supabase
    .from("ctrader_meta")
    .select("value")
    .eq("key", "symbol")
    .maybeSingle()
  if (error || !data?.value) return null
  const value = data.value as Record<string, unknown>
  const symbolId = Number(value.symbolId)
  const digits = Number(value.digits)
  const pipPosition = Number(value.pipPosition)
  if (!Number.isSafeInteger(symbolId) || !Number.isInteger(digits) || !Number.isInteger(pipPosition)) return null
  return {
    symbolId,
    symbolName: String(value.symbolName ?? ""),
    digits,
    pipPosition,
  }
}

async function saveMeta(supabase: Supabase, key: string, value: Record<string, unknown>): Promise<void> {
  const { error } = await supabase
    .from("ctrader_meta")
    .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: "key" })
  if (error) throw new Error(`ctrader_meta upsert failed: ${error.message}`)
}

interface PreparedSession {
  session: CTraderSession
  account: TokenAccount
  permissionScope: unknown
  viewOnly: boolean
  symbol: SymbolInfo
  discovered: boolean
}

/**
 * App auth + account selection/auth + symbol resolution (discovery only when
 * ctrader_meta has no symbol yet).
 */
async function prepare(env: ServiceEnv, supabase: Supabase): Promise<PreparedSession> {
  const session = new CTraderSession(
    {
      host: env.host,
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      accessToken: env.accessToken,
      symbolName: env.symbolName,
    },
    (url) => new WebSocket(url),
  )

  try {
    await session.open()

    const { permissionScope, accounts } = await session.resolveAccounts()
    if (accounts.length === 0) throw new CTraderError("CTRADER_ACCOUNT_NOT_FOUND", 2149)
    const account = pickAccount(accounts, { explicitId: env.accountId, host: env.host })
    await session.accountAuth(account.id)

    let discovered = false
    let symbol = await loadSymbolMeta(supabase)
    if (!symbol) {
      symbol = await session.discoverSymbol(account.id)
      await saveMeta(supabase, "symbol", {
        ...symbol,
        accountId: account.id,
        host: env.host,
        discoveredAt: new Date().toISOString(),
      })
      discovered = true
    } else {
      session.setSymbol(symbol)
    }

    return {
      session,
      account,
      permissionScope,
      viewOnly: isViewOnlyScope(permissionScope),
      symbol,
      discovered,
    }
  } catch (error) {
    await session.close()
    throw error
  }
}

async function upsertCandles(supabase: Supabase, rows: DecodedBar[]): Promise<number> {
  let written = 0
  const now = new Date().toISOString()
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    const chunk = rows.slice(i, i + UPSERT_CHUNK).map((bar) => ({
      ts: new Date(bar.tsMs).toISOString(),
      o: bar.o,
      h: bar.h,
      l: bar.l,
      c: bar.c,
      volume: bar.volume,
      fetched_at: now,
    }))
    const { error } = await supabase.from("xauusd_candles").upsert(chunk, { onConflict: "ts" })
    if (error) throw new Error(`xauusd_candles upsert failed: ${error.message}`)
    written += chunk.length
  }
  return written
}

/** Separate, source-keyed history; never write higher periods into M1. */
async function upsertAnalysisCandles(supabase: Supabase, rows: DecodedBar[], period: "M5" | "M15" | "H1" | "H4", host: string): Promise<number> {
  const environment = host.includes("demo.ctraderapi.com") ? "demo" : host.includes("live.ctraderapi.com") ? "live" : null
  if (!environment) throw new CTraderError("CTRADER_UNKNOWN_ENVIRONMENT", 0)
  let written = 0
  for (let i = 0; i < rows.length; i += UPSERT_CHUNK) {
    const chunk = rows.slice(i, i + UPSERT_CHUNK).map((bar) => ({
      source: "ctrader", environment, symbol: "XAUUSD", period,
      ts: new Date(bar.tsMs).toISOString(), o: bar.o, h: bar.h, l: bar.l, c: bar.c,
      activity: bar.volume, activity_unit: "broker_ticks",
    }))
    const { error } = await supabase.from("xauusd_analysis_candles")
      .upsert(chunk, { onConflict: "source,environment,symbol,period,ts", ignoreDuplicates: true })
    if (error) throw new Error(`analysis history upsert failed: ${error.message}`)
    written += chunk.length
  }
  return written
}

/**
 * Keep the higher timeframes (M5/M15/H1/H4) fresh every minute, not just M1.
 * Each period fetches its latest bars and upserts them into
 * public.xauusd_analysis_candles (source=ctrader). `ignoreDuplicates` makes the
 * per-minute write idempotent — only genuinely new/closed bars land. A failure
 * on one timeframe must never abort the others or the M1 result.
 *
 * The period set is configurable via CTRADER_SYNC_PERIODS (comma list; default
 * M5,M15,H1,H4). M1 is handled separately by runSync into xauusd_candles.
 */
const HIGHER_SYNC_PERIODS: ReadonlyArray<{ key: "M5" | "M15" | "H1" | "H4"; period: number }> = [
  { key: "M5", period: PERIOD.M5 },
  { key: "M15", period: PERIOD.M15 },
  { key: "H1", period: PERIOD.H1 },
  { key: "H4", period: PERIOD.H4 },
]

/** Stay comfortably under the route's 25s budget after the M1 work. */
const HIGHER_SYNC_BUDGET_MS = 20_000

async function syncHigherPeriods(
  env: ServiceEnv,
  supabase: Supabase,
  session: CTraderSession,
  account: TokenAccount,
  symbol: SymbolInfo,
  startedAt: number,
): Promise<Record<string, number>> {
  const wanted = new Set(
    (Deno.env.get("CTRADER_SYNC_PERIODS") ?? "M5,M15,H1,H4")
      .split(",")
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean),
  )
  const counts: Record<string, number> = {}
  for (const { key, period } of HIGHER_SYNC_PERIODS) {
    if (Date.now() - startedAt > HIGHER_SYNC_BUDGET_MS) break
    if (!wanted.has(key)) continue
    try {
      const bars = await session.trendbars(account.id, symbol.symbolId, { period, count: 10 })
      counts[key] = await upsertAnalysisCandles(supabase, bars, key, env.host)
    } catch (error) {
      console.error(
        `xauusd-sync higher-period ${key} failed`,
        error instanceof CTraderError ? error.code : error,
      )
    }
  }
  return counts
}

/** Minute sync: last M1 bars, writing only rows that are new or changed. */
async function runSync(env: ServiceEnv, supabase: Supabase, startedAt: number): Promise<Response> {
  const prepared = await prepare(env, supabase)
  const { session, account, symbol } = prepared
  try {
    const bars = await session.trendbars(account.id, symbol.symbolId, {
      period: PERIOD.M1,
      count: 10,
    })

    let toWrite = bars
    if (bars.length > 0) {
      const { data: existing, error } = await supabase
        .from("xauusd_candles")
        .select("ts,o,h,l,c,volume")
        .in(
          "ts",
          bars.map((bar) => new Date(bar.tsMs).toISOString()),
        )
      if (error) throw new Error(`xauusd_candles select failed: ${error.message}`)
      const stored = new Map<number, { o: number; h: number; l: number; c: number; volume: number | null }>()
      for (const row of existing ?? []) {
        stored.set(Date.parse(String(row.ts)), {
          o: Number(row.o),
          h: Number(row.h),
          l: Number(row.l),
          c: Number(row.c),
          volume: row.volume == null ? null : Number(row.volume),
        })
      }
      // Only touch rows that actually changed: identical re-upserts would
      // fire redundant Realtime UPDATE events every minute.
      toWrite = bars.filter((bar) => {
        const prev = stored.get(bar.tsMs)
        if (!prev) return true
        return (
          prev.o !== bar.o ||
          prev.h !== bar.h ||
          prev.l !== bar.l ||
          prev.c !== bar.c ||
          (prev.volume ?? null) !== (bar.volume ?? null)
        )
      })
    }

    const written = await upsertCandles(supabase, toWrite)
    const higherPeriods = await syncHigherPeriods(env, supabase, session, account, symbol, startedAt)
    const newest = bars.length ? bars[bars.length - 1].tsMs : null
    await saveMeta(supabase, "last_sync", {
      at: new Date().toISOString(),
      fetched: bars.length,
      written,
      higherPeriods,
      newestTs: newest ? new Date(newest).toISOString() : null,
      accountId: account.id,
      symbolId: symbol.symbolId,
      durationMs: Date.now() - startedAt,
    })

    return json({
      ok: true,
      action: "sync",
      accountId: account.id,
      symbolId: symbol.symbolId,
      symbolName: symbol.symbolName,
      digits: symbol.digits,
      discovered: prepared.discovered,
      fetched: bars.length,
      written,
      higherPeriods,
      newestTs: newest ? new Date(newest).toISOString() : null,
      durationMs: Date.now() - startedAt,
    })
  } finally {
    await session.close()
  }
}

async function runDiscover(env: ServiceEnv, supabase: Supabase): Promise<Response> {
  const prepared = await prepare(env, supabase)
  try {
    // prepare() already discovered-and-saved when meta was missing; when meta
    // existed, force a fresh discovery now.
    const symbol = prepared.discovered
      ? prepared.symbol
      : await prepared.session.discoverSymbol(prepared.account.id)
    if (!prepared.discovered) {
      await saveMeta(supabase, "symbol", {
        ...symbol,
        accountId: prepared.account.id,
        host: env.host,
        discoveredAt: new Date().toISOString(),
      })
    }
    return json({ ok: true, action: "discover", symbol })
  } finally {
    await prepared.session.close()
  }
}

async function runAccounts(env: ServiceEnv): Promise<Response> {
  const session = new CTraderSession(
    {
      host: env.host,
      clientId: env.clientId,
      clientSecret: env.clientSecret,
      accessToken: env.accessToken,
      symbolName: env.symbolName,
    },
    (url) => new WebSocket(url),
  )
  try {
    await session.open()
    const { permissionScope, accounts } = await session.resolveAccounts()
    let selected: string | null = null
    let selectionError: string | null = null
    try {
      selected = pickAccount(accounts, { explicitId: env.accountId, host: env.host }).id
    } catch (error) {
      selectionError = error instanceof CTraderError ? error.code : "CTRADER_ACCOUNT_SELECTION_FAILED"
    }
    return json({
      ok: true,
      action: "accounts",
      host: env.host,
      permissionScope: permissionScope ?? null,
      viewOnly: isViewOnlyScope(permissionScope),
      accounts,
      selected,
      selectionError,
      symbolName: env.symbolName,
      configuredAccountId: env.accountId,
    })
  } finally {
    await session.close()
  }
}

/**
 * Paginated history import. Each request window spans `count` periods and is
 * anchored at its upper bound (the broker returns bars counting back from
 * toTimestamp), then the cursor walks backward until `from` is covered or the
 * time budget runs out — in which case `nextTo` resumes the import.
 */
async function runBackfill(env: ServiceEnv, supabase: Supabase, params: URLSearchParams): Promise<Response> {
  const startedAt = Date.now()
  const now = startedAt
  const to = parseTimestamp(params.get("to"), now)
  const from = parseTimestamp(params.get("from"), null)
  if (from >= to) throw new CTraderError("CTRADER_INVALID_TIME_RANGE", 0)

  const periodKey = (params.get("period") ?? "M1").toUpperCase() as PeriodKey
  const period = PERIOD[periodKey]
  const periodMs = period != null ? PERIOD_MS[period] : undefined
  // Explicit allowlist: never silently write higher periods to the M1 table.
  if (!(["M1", "M5", "M15", "H1", "H4"] as string[]).includes(periodKey) || periodMs == null) {
    throw new CTraderError("CTRADER_UNSUPPORTED_PERIOD_STORAGE", 0)
  }
  if (to - from > 190 * 86_400_000 || to > now + 60_000) {
    throw new CTraderError("CTRADER_BACKFILL_RANGE_TOO_LARGE", 0)
  }

  const requestedCount = Number(params.get("count") ?? MAX_TRENDBARS_PER_REQUEST)
  let count = Number.isSafeInteger(requestedCount)
    ? Math.min(Math.max(requestedCount, 1), MAX_TRENDBARS_PER_REQUEST)
    : MAX_TRENDBARS_PER_REQUEST

  const prepared = await prepare(env, supabase)
  const { session, account, symbol } = prepared
  try {
    const collected = new Map<number, DecodedBar>()
    let cursorTo = to
    let truncated = false
    let requests = 0

    while (cursorTo > from) {
      if (Date.now() - startedAt > BACKFILL_BUDGET_MS) {
        truncated = true
        break
      }
      const windowFrom = Math.max(from, cursorTo - count * periodMs)
      let page: DecodedBar[]
      try {
        page = await session.trendbars(account.id, symbol.symbolId, {
          period,
          count,
          from: windowFrom,
          to: cursorTo,
        })
        requests += 1
      } catch (error) {
        // Narrow the window when the broker rejects the timestamp span.
        if (error instanceof CTraderError && error.code === "INCORRECT_BOUNDARIES" && count > 50) {
          count = Math.max(50, Math.floor(count / 2))
          continue
        }
        throw error
      }

      for (const bar of page) {
        if (bar.tsMs >= from && bar.tsMs <= to) collected.set(bar.tsMs, bar)
      }

      const previousCursor = cursorTo
      if (page.length === 0) {
        cursorTo = windowFrom - 1
      } else {
        const oldest = page.reduce((min, bar) => Math.min(min, bar.tsMs), Number.MAX_SAFE_INTEGER)
        cursorTo = Math.min(oldest, cursorTo) - 1
      }
      if (cursorTo >= previousCursor) {
        throw new CTraderError("CTRADER_BACKFILL_STALLED", 2137)
      }
    }

    const bars = [...collected.values()].sort((a, b) => a.tsMs - b.tsMs)
    const closed = bars.filter((bar) => bar.tsMs + periodMs <= now)
    const written = periodKey === "M1"
      ? await upsertCandles(supabase, closed)
      : await upsertAnalysisCandles(supabase, closed, periodKey as "M5" | "M15" | "H1" | "H4", env.host)
    await saveMeta(supabase, `last_backfill_${periodKey}`, {
      at: new Date().toISOString(),
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      period: periodKey,
      rows: closed.length,
      firstTs: closed.length ? new Date(closed[0].tsMs).toISOString() : null,
      lastTs: closed.length ? new Date(closed[closed.length - 1].tsMs).toISOString() : null,
      written,
      requests,
      truncated,
      nextTo: truncated ? new Date(cursorTo).toISOString() : null,
      durationMs: Date.now() - startedAt,
    })

    return json({
      ok: true,
      action: "backfill",
      period: periodKey,
      from: new Date(from).toISOString(),
      to: new Date(to).toISOString(),
      rows: closed.length,
      firstTs: closed.length ? new Date(closed[0].tsMs).toISOString() : null,
      lastTs: closed.length ? new Date(closed[closed.length - 1].tsMs).toISOString() : null,
      written,
      requests,
      truncated,
      nextTo: truncated ? new Date(cursorTo).toISOString() : null,
      durationMs: Date.now() - startedAt,
    })
  } finally {
    await session.close()
  }
}

/** Reject public anon keys even when the Supabase gateway's verify_jwt=true
 * accepts them. Only a server-side SERVICE-ROLE credential may invoke any
 * action. No credential value is logged or returned.
 *
 * Two credential formats are accepted, because legitimate server callers
 * hold either: (1) the platform-injected legacy service_role JWT —
 * constant-time string equality against this function's env; (2) a current
 * service key in the newer opaque format (sb_secret_...), which can never
 * string-match (1) yet is equally valid at the API layer. For (2) the
 * received token must prove service-level access via the Auth Admin API
 * (anon/publishable keys are rejected there). Strict equality alone caused
 * a hard outage on 2026-12-25: the Vercel cron route forwards an sb_secret
 * key, so every sync 401'd UNAUTHORIZED while DB writes elsewhere worked. */
async function authorizedServiceRole(req: Request): Promise<boolean> {
  const received = req.headers.get("authorization") ?? ""
  const token = received.startsWith("Bearer ") ? received.slice(7) : ""
  if (!token) return false
  const expected = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  if (expected && expected.length === token.length) {
    // Fixed work per character after equal-length check; never echo tokens.
    let diff = 0
    for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i)
    if (diff === 0) return true
  }
  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim() ?? ""
  if (!supabaseUrl) return false
  try {
    const probe = createClient(supabaseUrl, token, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
    const { error } = await probe.auth.admin.listUsers({ page: 1, perPage: 1 })
    return !error
  } catch {
    return false
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST" || !(await authorizedServiceRole(req))) {
    return json({ ok: false, error: "UNAUTHORIZED" }, 401)
  }
  let params: URLSearchParams
  try {
    params = new URL(req.url).searchParams
  } catch {
    return json({ ok: false, error: "CTRADER_BAD_URL" }, 400)
  }
  const action = (params.get("action") ?? "sync").toLowerCase()

  try {
    const env = readEnv()
    const supabase = createClient(env.supabaseUrl, env.serviceRoleKey, {
      auth: { persistSession: false },
    })

    switch (action) {
      case "sync":
        return await runSync(env, supabase, Date.now())
      case "discover":
        return await runDiscover(env, supabase)
      case "accounts":
        return await runAccounts(env)
      case "backfill":
        return await runBackfill(env, supabase, params)
      default:
        return json({ ok: false, error: "CTRADER_UNKNOWN_ACTION", action }, 400)
    }
  } catch (error) {
    console.error(`xauusd-sync action=${action} failed`, error instanceof CTraderError ? error.code : error)
    return errorResponse(error)
  }
})
