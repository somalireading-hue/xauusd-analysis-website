import GoldIntensityPanel from "@/app/components/GoldIntensityPanel"
import { getAnonClient } from "@/lib/supabase"
import { fetchLatestGoldVenueBars } from "@/lib/gold-intensity/store"

export const dynamic = "force-dynamic"

export const metadata = {
  title: "4-Venue Gold Volume & Trading Intensity | XAU/USD SMC Terminal",
  description:
    "Source-separated 5-minute activity: COMEX futures ounces from contracts, spot quote ticks (not traded ounces), estimated GLD ounces from shares, and LBMA AM/PM benchmark windows without invented volume.",
}

export default async function GoldIntensityPage() {
  const data = await fetchLatestGoldVenueBars(getAnonClient(), 120)
  const adminConfigured = Boolean(process.env.STRATEGY_ADMIN_KEY)

  return (
    <main id="main-content" className="ops-shell">
      <GoldIntensityPanel
        initialData={data}
        adminConfigured={adminConfigured}
        standalone
        defaultExpanded
      />
    </main>
  )
}
