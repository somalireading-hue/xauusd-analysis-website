"use client"

import type { ReactNode } from "react"

type StatusBannerProps = {
  title: string
  message: ReactNode
  tone?: "error" | "warn" | "info"
  detail?: string | null
  onRetry?: () => void
  retryHref?: string
  retryLabel?: string
  role?: "alert" | "status"
}

/**
 * Shared, human-readable status banner. Technical error strings are hidden
 * inside an explicit disclosure so end users never see raw exceptions first.
 */
export default function StatusBanner({
  title,
  message,
  tone = "error",
  detail,
  onRetry,
  retryHref,
  retryLabel = "Retry",
  role = tone === "info" ? "status" : "alert",
}: StatusBannerProps) {
  return (
    <div className={`ui-banner ui-banner-${tone} ui-status-live`} role={role}>
      <div className="ui-banner-row">
        <div className="ui-banner-copy">
          <strong className="ui-banner-title">{title}</strong>
          <span className="ui-banner-message">{message}</span>
        </div>
        {onRetry ? (
          <button type="button" className="ui-btn ui-btn-sm" onClick={onRetry}>
            {retryLabel}
          </button>
        ) : retryHref ? (
          <a className="ui-btn ui-btn-sm" href={retryHref}>
            {retryLabel}
          </a>
        ) : null}
      </div>
      {detail ? (
        <details className="ui-banner-details">
          <summary>Technical details</summary>
          <code>{detail}</code>
        </details>
      ) : null}
    </div>
  )
}
