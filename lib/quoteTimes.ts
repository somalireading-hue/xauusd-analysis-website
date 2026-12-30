const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const

const LONDON_PARTS = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

function pad(value: number): string {
  return String(value).padStart(2, "0")
}

/** A deterministic UTC stamp for the card's two distinct times. */
export function utcDateTime(value: string | null | undefined): string {
  if (!value) return "TIME UNKNOWN"
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return "TIME UNKNOWN"
  return `${pad(date.getUTCDate())} ${MONTHS[date.getUTCMonth()]} ${date.getUTCFullYear()} · ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} UTC`
}

interface LondonParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

function londonParts(ms: number): LondonParts {
  const values: Record<string, number> = {}
  for (const part of LONDON_PARTS.formatToParts(new Date(ms))) {
    if (part.type !== "literal") values[part.type] = Number(part.value)
  }
  return {
    year: values.year,
    month: values.month,
    day: values.day,
    hour: values.hour % 24,
    minute: values.minute,
    second: values.second,
  }
}

/**
 * Convert an LBMA scheduled auction to an ISO UTC timestamp. The fix date is
 * a London calendar date, not a UTC date; AM is 10:30 and PM is 15:00 London.
 * The verification step prevents a DST-boundary or invalid-date guess from
 * being presented as an exact price time.
 */
export function londonFixAt(
  fixDate: string | null | undefined,
  session: "AM" | "PM" | null | undefined,
): string | null {
  if (!fixDate || !session || !/^\d{4}-\d{2}-\d{2}$/.test(fixDate)) return null
  const localHour = session === "AM" ? 10 : 15
  const localMinute = session === "AM" ? 30 : 0
  const localAsUtc = Date.parse(`${fixDate}T${pad(localHour)}:${pad(localMinute)}:00.000Z`)
  if (!Number.isFinite(localAsUtc) || new Date(localAsUtc).toISOString().slice(0, 10) !== fixDate) return null

  // First estimate London's offset at the requested local wall time. Auction
  // times are away from the DST transition, so this is unambiguous.
  const initial = londonParts(localAsUtc)
  const initialAsUtc = Date.UTC(initial.year, initial.month - 1, initial.day, initial.hour, initial.minute, initial.second)
  const utcMs = localAsUtc - (initialAsUtc - localAsUtc)
  const actual = londonParts(utcMs)
  const [year, month, day] = fixDate.split("-").map(Number)
  if (
    actual.year !== year || actual.month !== month || actual.day !== day ||
    actual.hour !== localHour || actual.minute !== localMinute || actual.second !== 0
  ) return null
  return new Date(utcMs).toISOString()
}
