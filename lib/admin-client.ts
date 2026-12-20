"use client"

// Module memory only: never localStorage, sessionStorage, cookies, or URLs.
let memoryKey: string | null = null

export class AdminKeyCancelledError extends Error {
  constructor() {
    super("Admin key required; no action was run")
    this.name = "AdminKeyCancelledError"
  }
}

export async function fetchWithStrategyAdmin(input: string, init: RequestInit = {}): Promise<Response> {
  if (typeof window === "undefined") throw new Error("Admin actions are browser-only")
  if (!memoryKey) {
    const entered = window.prompt(
      "Enter the STRATEGY_ADMIN_KEY for manual scans/backtests. It is kept only in this tab's memory and is never saved.",
    )
    if (!entered?.trim()) throw new AdminKeyCancelledError()
    memoryKey = entered.trim()
  }

  const headers = new Headers(init.headers)
  headers.set("x-strategy-admin-key", memoryKey)
  const response = await fetch(input, { ...init, headers })
  if (response.status === 401) memoryKey = null
  return response
}
