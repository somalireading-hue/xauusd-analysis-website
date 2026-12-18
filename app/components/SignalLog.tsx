"use client"

import { useEffect, useMemo, useRef } from "react"
import type { SignalRow } from "@/lib/types"
import { utcDateTime } from "@/lib/indicators"
import AlertToast from "./AlertToast"

/** True if this SIGNAL row carries a full 3-way confluence. */
function isConfluence(row: SignalRow): boolean {
  if (row.type !== "SIGNAL") return false
  const c = row.confluence
  return Boolean(c?.scan && c?.sweep && c?.signal)
}

/** Terminal-log line for one signal row. */
function rowMeta(row: SignalRow): { tag: string; tagClass: string } {
  switch (row.type) {
    case "SCAN":
      return { tag: "SCAN", tagClass: "tag-scan" }
    case "SWEEP":
      return { tag: "SWEEP", tagClass: "tag-sweep" }
    case "SIGNAL":
      return { tag: "SIGNAL", tagClass: "tag-signal" }
    default:
      return { tag: row.type, tagClass: "tag-generic" }
  }
}

export default function SignalLog({
  signals,
  scannedAt,
}: {
  signals: SignalRow[]
  scannedAt?: string | null
}) {
  const logRef = useRef<HTMLUListElement>(null)
  // time-ordered, newest first (matches the Supabase query)
  const rows = useMemo(() => [...signals], [signals])

  const alertKey = useMemo(() => {
    const latest = rows.find((r) => isConfluence(r))
    if (!latest) return ""
    return `${latest.id ?? 0}-${latest.time}`
  }, [rows])

  const alertMessage = useMemo(() => {
    const latest = rows.find((r) => isConfluence(r))
    return latest?.message ?? ""
  }, [rows])

  // keep the newest row in view (list is newest-first; scroll to top on mount)
  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = 0
  }, [rows.length])

  if (!rows.length) {
    return (
      <div className="log-empty">
        <p>[AWAITING] Waiting for the scanner — press <strong>Run scan</strong> in the header to generate SCAN / SWEEP / SIGNAL rows.</p>
      </div>
    )
  }

  return (
    <>
      <div className="signal-log-context" aria-label="Signal timestamps in UTC">
        <span>BAR OPEN · UTC</span>
        <span>SCAN · {utcDateTime(scannedAt)}</span>
      </div>
      <ul ref={logRef} className="signal-log" aria-label="Signal engine terminal log">
        {rows.map((s, i) => {
          const confluence = isConfluence(s)
          const { tag, tagClass } = rowMeta(s)
          return (
            <li
              key={s.id ?? `${s.time}-${i}`}
              className={[
                "log-row",
                s.type.toLowerCase(),
                confluence ? "alert" : "",
              ].join(" ")}
            >
              <span className="log-ts" title={s.time}>[{utcDateTime(s.time)}]</span>
              <span className={`log-tag ${tagClass}`}>{tag}</span>
              {s.direction ? <span className={`log-dir ${s.direction}`}>{s.direction.toUpperCase()}</span> : null}
              <span className="log-msg">{s.message}</span>
              {confluence ? <span className="log-badge">3/3 CONFLUENCE</span> : null}
            </li>
          )
        })}
      </ul>
      {alertKey ? (
        <AlertToast alertKey={alertKey} message={alertMessage} confluence={Boolean(alertKey)} />
      ) : null}
    </>
  )
}
