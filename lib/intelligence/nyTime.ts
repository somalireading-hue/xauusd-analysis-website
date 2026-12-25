/**
 * DST-safe America/New_York calendar helpers for the intelligence engines.
 *
 * All session math (PO3 10:00 event, previous-session levels) uses the IANA
 * timezone "America/New_York" via Intl — never a fixed UTC offset — so
 * daylight-saving transitions are handled automatically by the platform.
 */

export const NY_TZ = "America/New_York"

const nyPartsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: NY_TZ,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  weekday: "short",
  hourCycle: "h23",
})

export interface NyParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
  weekday: string // "Sun" | "Mon" | ...
}

export function nyParts(ms: number): NyParts {
  const values: Record<string, string> = {}
  for (const part of nyPartsFmt.formatToParts(new Date(ms))) {
    if (part.type !== "literal") values[part.type] = part.value
  }
  return {
    year: Number(values.year),
    month: Number(values.month),
    day: Number(values.day),
    hour: Number(values.hour) % 24,
    minute: Number(values.minute),
    second: Number(values.second),
    weekday: values.weekday,
  }
}

/** YYYY-MM-DD key for the New York calendar day containing `ms`. */
export function nyDateKey(ms: number): string {
  const p = nyParts(ms)
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`
}

/** Offset (local wall clock minus UTC) of America/New_York at instant `ms`. */
function nyOffsetMs(ms: number): number {
  const p = nyParts(ms)
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return wallAsUtc - ms
}

/**
 * UTC milliseconds of 00:00 America/New_York on the given YYYY-MM-DD date.
 * DST-safe: the offset is resolved at the target instant (NY transitions
 * occur at 02:00 local, so midnight is unambiguous).
 */
export function nyDayStartMs(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number)
  const wallMidnightAsUtc = Date.UTC(y, m - 1, d, 0, 0, 0)
  let instant = wallMidnightAsUtc - nyOffsetMs(wallMidnightAsUtc)
  // One refinement pass in case the offset differs at the resolved instant.
  const refined = wallMidnightAsUtc - nyOffsetMs(instant)
  if (refined !== instant) instant = refined
  return instant
}

/** Previous New York calendar date key (YYYY-MM-DD). */
export function prevNyDateKey(dateKey: string): string {
  const startMs = nyDayStartMs(dateKey)
  // Step back 12h (safely inside the previous NY day even across DST),
  // then take that day's key.
  return nyDateKey(startMs - 12 * 3_600_000)
}

/** True when the New York calendar day is Saturday or Sunday. */
export function isNyWeekend(ms: number): boolean {
  const wd = nyParts(ms).weekday
  return wd === "Sat" || wd === "Sun"
}

/**
 * UTC milliseconds of `hour:00` America/New_York on the given date key.
 * Used for the configurable PO3 event time (default 10:00). DST-safe: the
 * offset is resolved at the target instant with one refinement pass.
 */
export function nyHourMs(dateKey: string, hour: number): number {
  const [y, m, d] = dateKey.split("-").map(Number)
  const wallTargetAsUtc = Date.UTC(y, m - 1, d, hour, 0, 0)
  let instant = wallTargetAsUtc - nyOffsetMs(wallTargetAsUtc)
  const refined = wallTargetAsUtc - nyOffsetMs(instant)
  if (refined !== instant) instant = refined
  return instant
}
