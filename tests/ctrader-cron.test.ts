import assert from "node:assert/strict"
import test from "node:test"

import { GET, POST } from "../app/api/cron/ctrader-sync/route"

const ENV_KEYS = [
  "CRON_SECRET",
  "SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const

type EnvKey = (typeof ENV_KEYS)[number]

function snapshotEnv(): Record<string, string | undefined> {
  const saved: Record<string, string | undefined> = {}
  for (const key of ENV_KEYS) saved[key] = process.env[key]
  return saved
}

function restoreEnv(saved: Record<string, string | undefined>): void {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
}

async function withEnv(
  overrides: Partial<Record<EnvKey, string | undefined>>,
  run: () => Promise<void>,
): Promise<void> {
  const saved = snapshotEnv()
  try {
    for (const key of ENV_KEYS) delete process.env[key]
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await run()
  } finally {
    restoreEnv(saved)
  }
}

interface FetchCall {
  url: string
  init: RequestInit
}

function mockFetch(
  responder: (call: FetchCall) => Response | Promise<Response> | never,
): { calls: FetchCall[]; restore: () => void } {
  const calls: FetchCall[] = []
  const original = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const call: FetchCall = { url: String(input), init: init ?? {} }
    calls.push(call)
    return responder(call)
  }) as typeof fetch
  return {
    calls,
    restore: () => {
      globalThis.fetch = original
    },
  }
}

const VALID = {
  CRON_SECRET: "cron-secret-value",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-key",
}

function authedRequest(): Request {
  return new Request("https://example.test/api/cron/ctrader-sync", {
    method: "POST",
    headers: { authorization: `Bearer ${VALID.CRON_SECRET}` },
  })
}

test("ctrader-sync cron route fails closed when CRON_SECRET is not set", async () => {
  await withEnv({ ...VALID, CRON_SECRET: undefined }, async () => {
    const res = await POST(authedRequest())
    assert.equal(res.status, 500)
    const body = await res.json()
    assert.equal(body.ok, false)
    assert.match(String(body.error), /CRON_SECRET is not set/)
  })
})

test("ctrader-sync cron route rejects a missing or wrong bearer token", async () => {
  await withEnv(VALID, async () => {
    const missing = await POST(new Request("https://example.test/api/cron/ctrader-sync"))
    assert.equal(missing.status, 401)

    const wrong = await POST(
      new Request("https://example.test/api/cron/ctrader-sync", {
        headers: { authorization: "Bearer not-the-secret" },
      }),
    )
    assert.equal(wrong.status, 401)
    const body = await wrong.json()
    assert.equal(body.ok, false)
    assert.equal(body.error, "unauthorized")
  })
})

test("ctrader-sync cron route reports missing Supabase configuration", async () => {
  await withEnv({ CRON_SECRET: VALID.CRON_SECRET }, async () => {
    const res = await POST(authedRequest())
    assert.equal(res.status, 500)
    const body = await res.json()
    assert.equal(body.ok, false)
    assert.match(String(body.error), /Supabase not configured/)
  })
})

test("ctrader-sync cron route invokes the edge function with the service key", async () => {
  await withEnv(VALID, async () => {
    const upstreamBody = {
      ok: true,
      action: "sync",
      fetched: 10,
      written: 2,
      symbolId: 123,
    }
    const mock = mockFetch(() => new Response(JSON.stringify(upstreamBody), { status: 200 }))
    try {
      const res = await POST(authedRequest())
      assert.equal(res.status, 200)
      assert.deepEqual(await res.json(), upstreamBody)

      assert.equal(mock.calls.length, 1)
      const call = mock.calls[0]
      assert.equal(call.url, "https://example.supabase.co/functions/v1/xauusd-sync?action=sync")
      assert.equal(call.init.method, "POST")
      const headers = new Headers(call.init.headers)
      assert.equal(headers.get("authorization"), `Bearer ${VALID.SUPABASE_SERVICE_ROLE_KEY}`)
      assert.equal(headers.get("content-type"), "application/json")
      assert.equal(call.init.body, "{}")
    } finally {
      mock.restore()
    }
  })
})

test("ctrader-sync cron route passes upstream failure status through", async () => {
  await withEnv(VALID, async () => {
    const mock = mockFetch(
      () =>
        new Response(JSON.stringify({ ok: false, error: "INVALID_TOKEN", operation: 2100 }), {
          status: 502,
        }),
    )
    try {
      const res = await POST(authedRequest())
      assert.equal(res.status, 502)
      const body = await res.json()
      assert.equal(body.ok, false)
      assert.equal(body.error, "INVALID_TOKEN")
    } finally {
      mock.restore()
    }
  })
})

test("ctrader-sync cron route converts network failures into an honest 502", async () => {
  await withEnv(VALID, async () => {
    const mock = mockFetch(() => {
      throw new Error("connection refused")
    })
    try {
      const res = await POST(authedRequest())
      assert.equal(res.status, 502)
      const body = await res.json()
      assert.equal(body.ok, false)
      assert.match(String(body.error), /unreachable or timed out/)
    } finally {
      mock.restore()
    }
  })
})

test("ctrader-sync cron route rejects a non-JSON upstream response", async () => {
  await withEnv(VALID, async () => {
    const mock = mockFetch(() => new Response("<html>gateway error</html>", { status: 502 }))
    try {
      const res = await POST(authedRequest())
      assert.equal(res.status, 502)
      const body = await res.json()
      assert.equal(body.ok, false)
      assert.match(String(body.error), /non-JSON response \(HTTP 502\)/)
    } finally {
      mock.restore()
    }
  })
})

test("ctrader-sync cron route accepts GET for manual curl checks", async () => {
  await withEnv(VALID, async () => {
    const mock = mockFetch(() => new Response(JSON.stringify({ ok: true, action: "sync" }), { status: 200 }))
    try {
      const res = await GET(
        new Request("https://example.test/api/cron/ctrader-sync", {
          headers: { authorization: `Bearer ${VALID.CRON_SECRET}` },
        }),
      )
      assert.equal(res.status, 200)
      assert.equal(mock.calls.length, 1)
    } finally {
      mock.restore()
    }
  })
})
