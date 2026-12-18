import type { Metadata } from "next"
import "./globals.css"

export const metadata: Metadata = {
  title: "XAU/USD SMC Scanner — 1H/4H",
  description: "Cloud-native XAU/USD Smart Money Concepts scanner and chart viewer",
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
