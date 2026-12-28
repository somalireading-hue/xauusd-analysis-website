import { nyParts } from "./nyTime"

/** Session labels are contextual (sessions overlap); never gate the main model. */
export function marketSessions(ms: number): string[] {
  const utc = new Date(ms).getUTCHours()
  const ny = nyParts(ms)
  const londonHour = Number(new Intl.DateTimeFormat("en-GB", {timeZone:"Europe/London",hour:"2-digit",hourCycle:"h23"}).format(new Date(ms)))
  const labels:string[]=[]
  if (utc >= 0 && utc < 9) labels.push("Asia")
  if (londonHour >= 8 && londonHour < 17) labels.push("London")
  if (ny.hour >= 8 && ny.hour < 17) labels.push("New York")
  if (!labels.length) labels.push("Other open hours")
  return labels
}
const EAT_FORMATTER = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Mogadishu",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
})

export function timesUtcEat(seconds:number): string {
  const d = new Date(seconds*1000)
  return `${d.toISOString()} UTC · ${EAT_FORMATTER.format(d).replace(" ", "T")} EAT (UTC+3)`
}
