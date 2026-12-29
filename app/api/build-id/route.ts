import { NextResponse } from "next/server"

/**
 * GET /api/build-id — which deployment is serving right now.
 *
 * A tab left open keeps running the JS it loaded, so a fix can be live while
 * the phone still shows yesterday's build. The client guard polls this and
 * reloads once when the answer changes.
 */
export const runtime = "nodejs"
export const dynamic = "force-dynamic"

export async function GET() {
  const id =
    process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "local"
  return NextResponse.json(
    { id },
    { headers: { "Cache-Control": "no-store, max-age=0" } },
  )
}
