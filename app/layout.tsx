import type { Metadata } from "next"
import "@fontsource/jetbrains-mono/400.css"
import "@fontsource/jetbrains-mono/500.css"
import "@fontsource/jetbrains-mono/700.css"
import "@fontsource/fira-code/400.css"
import "@fontsource/fira-code/500.css"
import "./globals.css"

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
      <body>{children}</body>
    </html>
  )
}
