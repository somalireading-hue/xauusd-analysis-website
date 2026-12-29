/**
 * Text serialisers for the copy-the-whole-table buttons.
 *
 * Kept out of the React component so the output can be unit-tested: what gets
 * pasted into a spreadsheet must be exactly what the table shows, with no
 * stray tabs/newlines silently shifting every later column.
 */

/** One cell of clipboard text: single line, no tabs. */
export function sanitizeCell(value: string | number | null | undefined): string {
  return String(value ?? "")
    .replace(/\r?\n/g, " · ")
    .replace(/\t/g, " ")
    .trim()
}

/** Tab-separated values — one row per line, pastes into Sheets/Excel as columns. */
export function toTsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  return rows.map((row) => row.map(sanitizeCell).join("\t")).join("\n")
}

/** GitHub-flavoured markdown table. */
export function toMarkdown(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  if (!rows.length) return ""
  const [header, ...body] = rows
  const line = (row: ReadonlyArray<string | number | null | undefined>) =>
    `| ${row.map((cell) => sanitizeCell(cell).replace(/\|/g, "\\|")).join(" | ")} |`
  return [line(header), `| ${header.map(() => "---").join(" | ")} |`, ...body.map(line)].join("\n")
}

/** Drop rows that are entirely empty (never a real data row, always a bug). */
export function dropEmptyRows<T extends ReadonlyArray<string | number | null | undefined>>(rows: ReadonlyArray<T>): T[] {
  return rows.filter((row) => row.some((cell) => sanitizeCell(cell) !== "")) as T[]
}
