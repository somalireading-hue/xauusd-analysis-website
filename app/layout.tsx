import type { Metadata } from "next"
import "@fontsource/ibm-plex-sans/400.css"
import "@fontsource/ibm-plex-sans/500.css"
import "@fontsource/ibm-plex-sans/600.css"
import "@fontsource/ibm-plex-sans/700.css"
import "@fontsource/jetbrains-mono/400.css"
import "@fontsource/jetbrains-mono/500.css"
import "@fontsource/jetbrains-mono/700.css"
import "@fontsource/fira-code/400.css"
import "@fontsource/fira-code/500.css"
import "./globals.css"
import SiteNav from "@/app/components/SiteNav"

export const metadata: Metadata = {
  title: "XAU/USD SMC Terminal — 1H/4H",
  description:
    "Institutional-grade dark-mode XAU/USD Smart Money Concepts dashboard — holographic microstructure, liquidity contours, market waves and 3-way signal engine. Powered by smartmoneyconcepts.",
}

export default function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  return (
    <html lang="en">
      <body>
        <a className="skip-link" href="#main-content">Skip to main content</a>
        <SiteNav />
        {children}
      </body>
    </html>
  )
}
