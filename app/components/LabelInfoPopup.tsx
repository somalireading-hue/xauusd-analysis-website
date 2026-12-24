"use client"

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  type CSSProperties,
  type ReactNode,
  type Ref,
} from "react"
import { createPortal } from "react-dom"
import {
  LABEL_GUIDE_ENTRIES,
  getLabelGuide,
  labelDialogReducer,
  legendLabelOf,
  type LabelDialogSelection,
  type LabelGuideKey,
  type LabelGuideEntry,
  type LabelSwatchVisual,
} from "@/lib/chartLabelGlossary"

export interface OpenLabelOptions {
  context?: string
  color?: string
  cachedSource?: boolean
  related?: LabelGuideKey[]
}

export interface LabelGlossaryApi {
  openLabel: (key: LabelGuideKey, opts?: OpenLabelOptions) => void
}

const LabelGlossaryContext = createContext<LabelGlossaryApi | null>(null)

/** Shared label popup when mounted inside LabelGlossaryProvider; null otherwise. */
export function useLabelGlossary(): LabelGlossaryApi | null {
  return useContext(LabelGlossaryContext)
}

function SwatchGraphic({ visual, color }: { visual: LabelSwatchVisual; color: string }) {
  if (visual === "arrowUp") {
    return (
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className="label-swatch-icon">
        <path d="M8 1.5 L14.5 9 H10.5 V14.5 H5.5 V9 H1.5 Z" fill={color} />
      </svg>
    )
  }
  if (visual === "arrowDown") {
    return (
      <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" className="label-swatch-icon">
        <path d="M8 14.5 L1.5 7 H5.5 V1.5 H10.5 V7 H14.5 Z" fill={color} />
      </svg>
    )
  }
  if (visual === "dashed") {
    return <span className="label-swatch-shape is-dashed" style={{ borderTopColor: color }} aria-hidden="true" />
  }
  if (visual === "zone" || visual === "band") {
    return <span className={`label-swatch-shape is-${visual}`} aria-hidden="true" />
  }
  return <span className={`label-swatch-shape is-${visual}`} style={{ backgroundColor: color }} aria-hidden="true" />
}

function accentVars(color: string): CSSProperties {
  return { "--label-accent": color } as CSSProperties
}

export interface LabelGuideBarProps {
  keys: readonly LabelGuideKey[]
  colors?: Partial<Record<LabelGuideKey, string>>
  onSelect: (key: LabelGuideKey) => void
}

/** Tappable legend chips directly under a chart so small labels can always be touched. */
export function LabelGuideBar({ keys, colors, onSelect }: LabelGuideBarProps) {
  if (!keys.length) return null
  return (
    <div className="chart-label-guide" role="group" aria-label="Chart labels — tap a label to learn what it means">
      <span className="chart-label-guide-hint">Tap labels:</span>
      {keys.map((key) => {
        const entry = getLabelGuide(key)
        if (!entry) return null
        const color = colors?.[key] ?? entry.color
        return (
          <button
            key={key}
            type="button"
            className="chart-label-chip"
            data-label-key={key}
            data-visual={entry.visual}
            style={accentVars(color)}
            aria-haspopup="dialog"
            aria-label={`What does ${legendLabelOf(key)} (${entry.title}) mean?`}
            title={`Tap to learn what ${legendLabelOf(key)} means`}
            onClick={() => onSelect(key)}
          >
            <span className="chart-label-chip-swatch" aria-hidden="true">
              <SwatchGraphic visual={entry.visual} color={color} />
            </span>
            <span className="chart-label-chip-text">{legendLabelOf(key)}</span>
          </button>
        )
      })}
    </div>
  )
}

export interface LabelInfoCardProps {
  selection: LabelDialogSelection
  onClose: () => void
  onSelectRelated: (key: LabelGuideKey) => void
  closeRef?: Ref<HTMLButtonElement>
}

/** Pure presentational dialog card (exported for unit tests & server-safe rendering). */
export function LabelInfoCard({ selection, onClose, onSelectRelated, closeRef }: LabelInfoCardProps) {
  const entry: LabelGuideEntry = LABEL_GUIDE_ENTRIES[selection.key]
  if (!entry) return null
  const accent = selection.color ?? entry.color
  const relatedKeys = (selection.related?.length ? selection.related : (entry.related ?? []))
    .filter((k) => k !== selection.key)
    .filter((k, i, arr) => arr.indexOf(k) === i)
    .slice(0, 6)

  return (
    <section
      className="label-info-card"
      role="dialog"
      aria-modal="true"
      aria-labelledby="label-info-heading"
      data-label-key={selection.key}
      style={{ ...accentVars(accent) }}
    >
      <div className="label-info-top">
        <span className="label-info-kicker">CHART LABEL GUIDE</span>
        <button
          ref={closeRef}
          type="button"
          className="label-info-close"
          aria-label="Close label explanation"
          title="Close"
          onClick={onClose}
        >
          ✕
        </button>
      </div>

      <div className="label-info-hero">
        <div className={`label-info-badge is-${entry.visual}`} style={accentVars(accent)}>
          <SwatchGraphic visual={entry.visual} color={accent} />
          <span className="label-info-badge-text">{entry.badge}</span>
        </div>
        <h3 id="label-info-heading" className="label-info-heading">{entry.title}</h3>
      </div>

      {selection.context ? <div className="label-info-context">{selection.context}</div> : null}
      {selection.cachedSource ? (
        <div className="label-info-source">From last cached scan · closed-candle scan data, not live ticks</div>
      ) : null}

      <h4 className="label-info-subhead">What it means</h4>
      {entry.meaning.map((paragraph, i) => (
        <p key={i} className="label-info-text">{paragraph}</p>
      ))}

      <h4 className="label-info-subhead">On this chart</h4>
      <ul className="label-info-list">
        {entry.onThisChart.map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>

      {entry.note ? <p className="label-info-note">{entry.note}</p> : null}

      {relatedKeys.length ? (
        <div className="label-info-related">
          <span className="label-info-related-label">Tap another label:</span>
          <div className="label-info-related-chips">
            {relatedKeys.map((rk) => {
              const re = LABEL_GUIDE_ENTRIES[rk]
              return (
                <button
                  key={rk}
                  type="button"
                  className="label-info-related-chip"
                  data-label-key={rk}
                  style={accentVars(re.color)}
                  onClick={() => onSelectRelated(rk)}
                >
                  <span className="label-info-related-dot" aria-hidden="true" />
                  {legendLabelOf(rk)}
                </button>
              )
            })}
          </div>
        </div>
      ) : null}

      <button type="button" className="label-info-got-it" onClick={onClose}>Got it</button>
    </section>
  )
}

export interface LabelInfoDialogProps {
  selection: LabelDialogSelection | null
  onClose: () => void
  onSelectRelated: (key: LabelGuideKey) => void
}

/** Portaled modal dialog: never clipped by `.pane { overflow: hidden }`. */
export function LabelInfoDialog({ selection, onClose, onSelectRelated }: LabelInfoDialogProps) {
  const closeRef = useRef<HTMLButtonElement>(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const isOpen = selection !== null

  useEffect(() => {
    if (!isOpen || typeof document === "undefined") return
    const prevOverflow = document.body.style.overflow
    const prevFocus = document.activeElement as HTMLElement | null
    document.body.style.overflow = "hidden"
    try {
      closeRef.current?.focus?.()
    } catch {
      // focus is best-effort in non-browser environments
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault()
        onCloseRef.current()
      }
    }
    window.addEventListener("keydown", onKeyDown)
    return () => {
      document.body.style.overflow = prevOverflow
      window.removeEventListener("keydown", onKeyDown)
      try {
        prevFocus?.focus?.()
      } catch {
        // ignore if trigger was unmounted
      }
    }
  }, [isOpen])

  if (!isOpen || !selection || typeof document === "undefined") return null

  return createPortal(
    <div className="label-info-overlay">
      <div className="label-info-backdrop" aria-hidden="true" onClick={onClose} />
      <LabelInfoCard
        selection={selection}
        onClose={onClose}
        onSelectRelated={onSelectRelated}
        closeRef={closeRef}
      />
    </div>,
    document.body,
  )
}

/** Local reducer + dialog pair shared by the provider and standalone fallback. */
function useLocalLabelDialog() {
  const [selection, dispatch] = useReducer(labelDialogReducer, null)
  const openLabel = useCallback((key: LabelGuideKey, opts?: OpenLabelOptions) => {
    if (!getLabelGuide(key)) return
    dispatch({
      type: "open",
      selection: {
        key,
        ...(opts?.context ? { context: opts.context } : {}),
        ...(opts?.color ? { color: opts.color } : {}),
        ...(opts?.cachedSource !== undefined ? { cachedSource: opts.cachedSource } : {}),
        ...(opts?.related ? { related: opts.related } : {}),
      },
    })
  }, [])
  const close = useCallback(() => dispatch({ type: "close" }), [])
  const openRelated = useCallback((key: LabelGuideKey) => dispatch({ type: "open-related", key }), [])
  const dialog = <LabelInfoDialog selection={selection} onClose={close} onSelectRelated={openRelated} />
  return { selection, openLabel, dialog }
}

export function LabelGlossaryProvider({ children }: { children: ReactNode }) {
  const local = useLocalLabelDialog()
  const api = useMemo<LabelGlossaryApi>(() => ({ openLabel: local.openLabel }), [local.openLabel])
  return (
    <LabelGlossaryContext.Provider value={api}>
      {children}
      {local.dialog}
    </LabelGlossaryContext.Provider>
  )
}

export interface LabelInfoTriggerButtonProps {
  labelKey: LabelGuideKey
  related?: LabelGuideKey[]
  /** Visible button text (defaults to the glossary entry's short badge). */
  label?: string
  /** Extra context line inside the popup (e.g. the current value on screen). */
  context?: string
  cachedSource?: boolean
  className?: string
  dataKind?: string
  /** Render the small status dot `<i>` used by confluence lights. */
  withDot?: boolean
}

/**
 * Serializable client button (plain string/boolean props only) so Server
 * Components such as `panels.tsx` can make labels tappable too.
 */
export function LabelInfoTriggerButton({
  labelKey,
  related,
  label,
  context,
  cachedSource,
  className,
  dataKind,
  withDot = false,
}: LabelInfoTriggerButtonProps) {
  const shared = useLabelGlossary()
  const local = useLocalLabelDialog()
  const entry = LABEL_GUIDE_ENTRIES[labelKey]
  const handleClick = (event: { preventDefault: () => void }) => {
    // Prevent an enclosing <label>/<summary> from toggling its input/details.
    event.preventDefault()
    const opts = {
      ...(related ? { related } : {}),
      ...(context ? { context } : {}),
      ...(cachedSource !== undefined ? { cachedSource } : {}),
    }
    if (shared) shared.openLabel(labelKey, opts)
    else local.openLabel(labelKey, opts)
  }
  return (
    <>
      <button
        type="button"
        className={className}
        data-kind={dataKind}
        data-label-key={labelKey}
        aria-haspopup="dialog"
        aria-label={`What does ${label ?? entry?.badge ?? labelKey} mean?`}
        onClick={handleClick}
      >
        {withDot ? <i /> : null}
        {label ?? entry?.badge ?? labelKey}
      </button>
      {shared ? null : local.dialog}
    </>
  )
}
