"use client"

import { useCallback, useEffect, useRef, useState } from "react"

import { dropEmptyRows, toMarkdown, toTsv } from "@/lib/tableClipboard"

/**
 * Copy-the-whole-table control.
 *
 * Deliberately not a screenshot: it copies the table as text so it can be
 * pasted into Sheets, Excel, Notion, Telegram or a chat as-is.
 *
 *  - TSV  → tab-separated, one row per line. Pastes into spreadsheets as real
 *           columns (this is what "copy a table" means in practice).
 *  - MD   → GitHub-flavoured markdown, for chat/issues where a TSV block turns
 *           into an unreadable wall.
 *
 * `buildRows` is called at click time, so what gets copied is always the table
 * that is on screen right now — never a stale render captured at mount.
 */

type CopyFormat = "tsv" | "md"

interface Props {
  /** Called on click: returns header row + data rows, cells exactly as displayed. */
  buildRows: () => string[][]
  /** Short name used in the confirmation text, e.g. "paper journal". */
  tableName?: string
  /** Show the markdown button too (default true). */
  markdown?: boolean
}

async function writeClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // fall through to the legacy path (in-app browsers, non-secure contexts)
  }
  try {
    const area = document.createElement("textarea")
    area.value = text
    area.setAttribute("readonly", "")
    area.style.position = "fixed"
    area.style.top = "-1000px"
    area.style.opacity = "0"
    document.body.appendChild(area)
    area.select()
    area.setSelectionRange(0, text.length)
    const ok = document.execCommand("copy")
    document.body.removeChild(area)
    return ok
  } catch {
    return false
  }
}

export default function CopyTableButton({ buildRows, tableName = "table", markdown = true }: Props) {
  const [status, setStatus] = useState<{ tone: "ok" | "error"; message: string } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current)
  }, [])

  const copy = useCallback(
    async (format: CopyFormat) => {
      let rows: string[][] = []
      try {
        rows = dropEmptyRows(buildRows())
      } catch {
        setStatus({ tone: "error", message: "Table not ready to copy" })
        return
      }
      if (rows.length < 2) {
        setStatus({ tone: "error", message: "Nothing to copy yet" })
        return
      }
      const text = format === "tsv" ? toTsv(rows) : toMarkdown(rows)
      const ok = await writeClipboard(text)
      if (timer.current) clearTimeout(timer.current)
      if (ok) {
        const dataRows = rows.length - 1
        setStatus({
          tone: "ok",
          message: `Copied ${dataRows} row${dataRows === 1 ? "" : "s"} (${format === "tsv" ? "TSV" : "markdown"})`,
        })
      } else {
        setStatus({ tone: "error", message: "Clipboard blocked — open the site over https or in Chrome" })
      }
      timer.current = setTimeout(() => setStatus(null), 4000)
    },
    [buildRows],
  )

  return (
    <div className="table-copy-bar">
      <button
        type="button"
        className="table-copy-btn"
        onClick={() => void copy("tsv")}
        aria-label={`Copy the whole ${tableName} table for spreadsheets`}
      >
        <span aria-hidden="true">⧉</span> COPY TABLE
      </button>
      {markdown ? (
        <button
          type="button"
          className="table-copy-btn is-ghost"
          onClick={() => void copy("md")}
          aria-label={`Copy the whole ${tableName} table as markdown`}
        >
          MD
        </button>
      ) : null}
      {status ? (
        <span className={status.tone === "ok" ? "table-copy-status ok" : "table-copy-status error"} role="status">
          {status.message}
        </span>
      ) : (
        <span className="table-copy-status">Whole table · all rows</span>
      )}
    </div>
  )
}
