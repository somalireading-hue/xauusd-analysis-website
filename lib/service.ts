/** Server-only Python service routing shared by scans and current quotes. */

export function getPythonServiceUrl(): string | null {
  const base = process.env.VERCEL_ENV === "preview"
    ? process.env.PYTHON_SERVICE_URL_PREVIEW ?? process.env.PYTHON_SERVICE_URL
    : process.env.PYTHON_SERVICE_URL
  return base?.replace(/\/+$/, "") || null
}

export function getPythonServiceHeaders(): HeadersInit {
  const bypass = process.env.SERVICE_BYPASS_SECRET
  return {
    // Vercel Deployment Protection bypass for server-to-server automation.
    // This header is never sent to the browser.
    ...(bypass ? { "x-vercel-protection-bypass": bypass } : {}),
  }
}
