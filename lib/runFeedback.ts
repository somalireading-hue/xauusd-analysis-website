/** Compact, honest summary for manual scan feedback in the dashboard header. */

export interface ScanResultRow {
  symbol?: string | null
  source?: string | null
  interval?: string | null
  status?: string | null
  rows?: number | null
  note?: string | null
  error?: string | null
  paper?: {
    inserted?: number
    activated?: number
    closed?: number
    expired?: number
  } | null
}

export interface ScanFeedbackSummary {
  kind: "ok" | "skipped" | "error"
  message: string
  details?: string
}

/** Spot-only scans: XAU/USD 1H + 4H. GC=F is no longer scanned. */
const EXPECTED_INTERVALS = 2

function rowSymbol(row: ScanResultRow): string {
  if (row.symbol) return row.symbol
  // Legacy rows without a symbol: only an explicit futures source is GC=F;
  // the spot-only scan path always reports XAU/USD.
  return row.source === "futures" ? "GC=F" : "XAU/USD"
}

function rowLabel(row: ScanResultRow): string {
  return `${rowSymbol(row)} ${String(row.interval ?? "?").toUpperCase()}`
}

/** Preserve the full per-interval notes in a tooltip rather than a long log column. */
function detailsOf(intervals: ScanResultRow[]): string | undefined {
  if (!intervals.length) return undefined
  return intervals
    .map((row) => `${rowLabel(row)}: ${row.note ?? row.error ?? row.status ?? "—"}`)
    .join(" · ")
}

/** Group "GC=F 1H 426 · 4H 115" style counts by market identity. */
function describeSavedCounts(intervals: ScanResultRow[]): string {
  const groups: Array<{ symbol: string; parts: string[] }> = []
  for (const row of intervals) {
    const symbol = rowSymbol(row)
    const label = `${String(row.interval ?? "").toUpperCase()} ${
      typeof row.rows === "number" && Number.isFinite(row.rows) ? row.rows.toLocaleString("en-US") : "saved"
    }`
    const group = groups.find((entry) => entry.symbol === symbol)
    if (group) group.parts.push(label)
    else groups.push({ symbol, parts: [label] })
  }
  return groups.map((group) => `${group.symbol} ${group.parts.join(" · ")}`).join(" | ")
}

export function buildScanFeedback(
  respOk: boolean,
  httpStatus: number,
  data: unknown,
): ScanFeedbackSummary {
  const payload = (data && typeof data === "object" ? data : {}) as {
    intervals?: unknown
    error?: unknown
  }
  const intervals: ScanResultRow[] = Array.isArray(payload.intervals)
    ? payload.intervals.filter((row): row is ScanResultRow => Boolean(row) && typeof row === "object")
    : []
  const details = detailsOf(intervals)

  const noErrors = intervals.length === EXPECTED_INTERVALS &&
    intervals.every((row) => row?.status === "ok" || row?.status === "skipped")
  const allOk = intervals.length === EXPECTED_INTERVALS && intervals.every((row) => row?.status === "ok")
  const allSkipped = intervals.length === EXPECTED_INTERVALS &&
    intervals.every((row) => row?.status === "skipped")

  if (!respOk || !noErrors) {
    const firstError = intervals
      .filter((row) => row?.status === "error" || row?.error)
      .map((row) => row.error)
      .find((value): value is string => Boolean(value))
    const reason = String(firstError ?? payload.error ?? `scan failed (HTTP ${httpStatus})`).slice(0, 220)
    return { kind: "error", message: `Scan failed: ${reason}`, ...(details ? { details } : {}) }
  }

  if (allOk) {
    return {
      kind: "ok",
      message: `Saved closed candles: ${describeSavedCounts(intervals)}`,
      ...(details ? { details } : {}),
    }
  }

  if (allSkipped) {
    return {
      kind: "skipped",
      message: "No new scan needed — all 4 snapshots are fresh or on cooldown.",
      ...(details ? { details } : {}),
    }
  }

  const updated = intervals.filter((row) => row?.status === "ok").length
  return {
    kind: "skipped",
    message: `Partial refresh — updated ${updated}/${EXPECTED_INTERVALS}, skipped ${EXPECTED_INTERVALS - updated} (still fresh or on cooldown).`,
    ...(details ? { details } : {}),
  }
}
