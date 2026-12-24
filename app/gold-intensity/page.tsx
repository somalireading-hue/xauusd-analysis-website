import GoldIntensityPanel from "@/app/components/GoldIntensityPanel"
import { getAnonClient } from "@/lib/supabase"
import { fetchLatestGoldVenueBars } from "@/lib/gold-intensity/store"

export const dynamic = "force-dynamic"

export const metadata = {
  title: "4-Venue Gold Volume & Trading Intensity | XAU/USD SMC Terminal",
  description:
    "Normalized 5-minute troy-oz volume, time-of-day relative intensity, trade size mode, LBMA auction window flags, and AMD regime classification across COMEX GC, Spot XAU/USD, GLD ETF, and LBMA fixes.",
}

export default async function GoldIntensityPage() {
  const data = await fetchLatestGoldVenueBars(getAnonClient(), 120)
  const adminConfigured = Boolean(process.env.STRATEGY_ADMIN_KEY)

  return (
    <div className="ops-shell">
      <GoldIntensityPanel
        initialData={data}
        adminConfigured={adminConfigured}
        standalone
        defaultExpanded
      />
    </div>
  )
}
