"use client"

import { useEffect, useState } from "react"

export default function AlertToast({
  alertKey,
  message,
  confluence,
}: {
  alertKey: string
  message: string
  confluence: boolean
}) {
  const [show, setShow] = useState(false)

  useEffect(() => {
    if (!confluence || !alertKey) return
    const store = "xau-alert-toast-seen"
    try {
      const seen = JSON.parse(sessionStorage.getItem(store) ?? "[]") as string[]
      if (seen.includes(alertKey)) return
      seen.push(alertKey)
      sessionStorage.setItem(store, JSON.stringify(seen.slice(-50)))
    } catch {
      // sessionStorage unavailable — show the toast anyway
    }
    setShow(true)
    const t = setTimeout(() => setShow(false), 7000)
    return () => clearTimeout(t)
  }, [alertKey, confluence])

  if (!show) return null

  return (
    <div className="toast" role="alert" aria-live="assertive">
      <div className="toast-tag">⚡ 3-WAY CONFLUENCE</div>
      <div className="toast-msg">{message}</div>
      <button type="button" className="toast-close" aria-label="Dismiss" onClick={() => setShow(false)}>×</button>
    </div>
  )
}
