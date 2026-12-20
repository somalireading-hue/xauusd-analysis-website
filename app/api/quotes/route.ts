import { NextResponse } from "next/server"
import { getCurrentQuotes } from "@/lib/quotes"

export const runtime = "nodejs"
export const dynamic = "force-dynamic"
export const maxDuration = 60

/** Browser refresh endpoint. Provider secrets remain on the server. */
export async function GET() {
  const quotes = await getCurrentQuotes()
  return NextResponse.json(quotes, {
    status: 200,
    headers: { "Cache-Control": "no-store, max-age=0" },
  })
}
