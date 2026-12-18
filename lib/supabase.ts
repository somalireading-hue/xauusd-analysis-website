import { createClient, SupabaseClient } from "@supabase/supabase-js"

/**
 * Server-side Supabase clients.
 *
 * - Anon client: used by the dashboard (RLS: anon read-only, public market data).
 * - Service-role client: used ONLY by the cron writer in app/api/cron/. Never
 *   exposed to the browser.
 */

const NEXT_PUBLIC_SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const NEXT_PUBLIC_SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
const SUPABASE_URL = process.env.SUPABASE_URL || NEXT_PUBLIC_SUPABASE_URL
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY

export function getAnonClient(): SupabaseClient | null {
  if (!NEXT_PUBLIC_SUPABASE_URL || !NEXT_PUBLIC_SUPABASE_ANON_KEY) return null
  return createClient(NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
  })
}

export function getServiceClient(): SupabaseClient | null {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) return null
  return createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false },
  })
}

export function supabaseUrl(): string | null {
  return NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || null
}

export function isConfigured(): boolean {
  return Boolean(supabaseUrl()) && Boolean(NEXT_PUBLIC_SUPABASE_ANON_KEY)
}
