"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

const PRIMARY_LINKS = [
  { href: "/", label: "Desk", exact: true },
  { href: "/ctrader", label: "Live M1", exact: false },
  { href: "/intelligence", label: "Intelligence", exact: false },
  { href: "/gold-intensity", label: "4-Venue", exact: false },
  { href: "/strategy-blueprint", label: "Blueprint", exact: false },
] as const

const DIAGNOSTIC_LINKS = [
  { href: "/broker-test", label: "Broker connection test" },
  { href: "/ninja-test", label: "Futures API check" },
] as const

export default function SiteNav() {
  const pathname = usePathname() ?? "/"
  const diagnosticActive = DIAGNOSTIC_LINKS.some((link) => pathname === link.href)

  return (
    <header className="site-header">
      <div className="site-header-inner">
        <Link href="/" className="site-brand" aria-label="XAU/USD SMC Terminal — Desk home">
          <span className="site-brand-dot" aria-hidden="true" />
          <span className="site-brand-name">XAU/USD <strong>SMC TERMINAL</strong></span>
        </Link>

        <nav className="site-nav" aria-label="Primary navigation">
          {PRIMARY_LINKS.map((link) => {
            const active = link.exact ? pathname === link.href : pathname === link.href || pathname.startsWith(`${link.href}/`)
            return (
              <Link
                key={link.href}
                href={link.href}
                className={`site-nav-link${active ? " is-active" : ""}`}
                aria-current={active ? "page" : undefined}
              >
                {link.label}
              </Link>
            )
          })}
        </nav>

        <details className={`site-diag${diagnosticActive ? " is-active" : ""}`}>
          <summary className="site-nav-link site-diag-summary">Diagnostics</summary>
          <nav className="site-diag-menu" aria-label="Diagnostics navigation">
            {DIAGNOSTIC_LINKS.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={`site-diag-link${pathname === link.href ? " is-active" : ""}`}
                aria-current={pathname === link.href ? "page" : undefined}
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </details>
      </div>
    </header>
  )
}
