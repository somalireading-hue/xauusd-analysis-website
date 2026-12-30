"use client"

import { useEffect, useMemo, useRef } from "react"
import type { SignalRow } from "@/lib/types"
import { toSeconds, utcDateTime } from "@/lib/indicators"
import AlertToast from "./AlertToast"

function hasAllFlags(row: SignalRow): boolean {
  const c = row.confluence
  return Boolean(c?.scan && c?.sweep && c?.signal)
}

/** Full confluence requires explicit directional agreement, not just three flags. */
function isConfluence(row: SignalRow): boolean {
  return row.type === "SIGNAL" && hasAllFlags(row) && row.agreement === true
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

interface ValidSetupAlert {
  key: string | null
  time: string | null
  direction: string
}

export default function SignalLog({
  signals,
  validSetup = null,
  scannedAt,
  interval = "1h",
}: {
  signals: SignalRow[]
  validSetup?: ValidSetupAlert | null
  scannedAt?: string | null
  interval?: string
}) {
  const logRef = useRef<HTMLUListElement>(null)
  // time-ordered, newest first (matches the Supabase query)
  const rows = useMemo(() => [...signals], [signals])

  const alertKey = useMemo(() => {
    if (!validSetup?.key || !validSetup.time) return ""
    const setupTime = toSeconds(validSetup.time)
    const matchingRow = rows.find((row) => isConfluence(row) && toSeconds(row.time) === setupTime)
    return matchingRow ? validSetup.key : ""
  }, [rows, validSetup])

  // keep the newest row in view (list is newest-first; scroll to top on mount)
  useEffect(() => {
    const el = logRef.current
    if (el) el.scrollTop = 0
  }, [rows.length])

  if (!rows.length) {
    const hasScanned = Boolean(scannedAt && Number.isFinite(new Date(scannedAt).getTime()))
    const intervalLabel = String(interval).toUpperCase()
    return (
      <div className="log-empty">
        {hasScanned ? (
          <p>
            [SCANNED] Last scan <strong>{utcDateTime(scannedAt)}</strong> completed — none of the three confluence rules
            fired in the last 20 closed {intervalLabel} bars yet, so there are 0 signal rows to show.
            Fresh SCAN / SWEEP / SIGNAL rows are saved here automatically when a rule triggers (no need to press Run spot scan again for the same bar).
          </p>
        ) : (
          <p>[AWAITING] Waiting for the first scan — press <strong>Run spot scan</strong> in the header to generate SCAN / SWEEP / SIGNAL rows.</p>
        )}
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
          const allFlags = hasAllFlags(s)
          const currentValid = Boolean(
            confluence && validSetup?.key && validSetup.time && toSeconds(s.time) === toSeconds(validSetup.time),
          )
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
              {allFlags ? (
                <span className="log-badge">
                  {currentValid ? "VALID PAPER SETUP" : s.agreement === true ? "3/3 AGREEMENT · RESEARCH ONLY" : s.agreement === false ? "3/3 PRESENT · NO FULL AGREEMENT" : "LEGACY · AGREEMENT UNVERIFIED"}
                </span>
              ) : null}
            </li>
          )
        })}
      </ul>
      {alertKey && validSetup ? (
        <AlertToast
          alertKey={alertKey}
          message={`Account 04 passed every rule: ${validSetup.direction} paper setup. See the validated risk plan.`}
          confluence
        />
      ) : null}
    </>
  )
}
