/**
 * 5-minute live-confirmation engine + signal lifecycle.
 *
 * A directional prediction alone is NOT an entry signal. Entry requires the
 * conjunction of: valid 15m bias, defined liquidity sweep, reclaim/rejection,
 * confirmed displacement, a candle close confirming the trigger, acceptable
 * spread, fresh price, and no invalidating higher-timeframe event.
 *
 * The lifecycle is explicit and auditable:
 *   no-setup → watching → accumulation-identified → sweep-detected →
 *   awaiting-confirmation → entry-trigger-confirmed →
 *   invalidated | expired | target-reached | stopped-out
 *
 * Each signal carries a stable ID (deterministic from setup inputs) and the
 * exact conditions that caused each transition. A signal's original
 * timestamp is never backdated: confirmationTime is the close time of the
 * confirming M5 candle.
 */

import { wilderAtrSeries, type OhlcBar } from "../indicators"
import type {
  Bias15mResult,
  Confirmation5mResult,
  DataQualityState,
  Po3Result,
  SetupState,
} from "./types"

export interface Confirm5mOptions {
  /** Max acceptable spread (price units). Default 0.5. */
  maxSpread?: number
  /** Displacement body threshold (×ATR). Default 1.0. */
  displacementAtr?: number
  /** ATR period. Default 14. */
  atrPeriod?: number
  /** Signal expiry after confirmation, in seconds. Default 1800 (30m). */
  expirySeconds?: number
  /** Data-quality state from the freshness classifier. */
  dataQuality?: DataQualityState
}

/** FNV-1a hash → stable hex signal ID. */
export function signalIdFor(direction: string, sweepTime: number, sweepPrice: number, confirmTime: number): string {
  const input = `${direction}|${sweepTime}|${sweepPrice.toFixed(2)}|${confirmTime}`
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `sig-${(hash >>> 0).toString(16).padStart(8, "0")}`
}

function base(
  state: SetupState,
  dataQuality: DataQualityState,
  extra: Partial<Confirmation5mResult> = {},
): Confirmation5mResult {
  return {
    state,
    signalId: null,
    confirmationTime: null,
    direction: null,
    conditions: [],
    transitionReasons: [],
    dataQuality,
    ...extra,
  }
}

/**
 * Evaluate the 5-minute confirmation state from completed M5 candles.
 * `m5` must contain completed candles only.
 */
export function computeConfirmation5m(
  m5: OhlcBar[],
  bias: Bias15mResult,
  po3: Po3Result,
  spread: number | null,
  options: Confirm5mOptions = {},
): Confirmation5mResult {
  const maxSpread = options.maxSpread ?? 0.5
  const displacementAtr = options.displacementAtr ?? 1.0
  const atrPeriod = options.atrPeriod ?? 14
  const dataQuality: DataQualityState = options.dataQuality ?? "healthy"

  const conditions: Confirmation5mResult["conditions"] = []
  const transitionReasons: string[] = []
  const cond = (
    id: string,
    label: string,
    status: "pass" | "fail" | "unavailable",
    detail: string,
  ) => conditions.push({ id, label, status, detail })

  // --- Gate: data quality -------------------------------------------------
  if (dataQuality !== "healthy" && dataQuality !== "delayed") {
    cond("fresh-price", "Fresh current price", "fail", `Data quality is "${dataQuality}".`)
    return base("no-setup", dataQuality, {
      conditions,
      transitionReasons: [`Confirmation suppressed: data quality "${dataQuality}".`],
    })
  }
  if (m5.length < 5) {
    cond("candles", "Completed M5 candles", "fail", `Only ${m5.length} completed M5 candles.`)
    return base("no-setup", dataQuality, {
      conditions,
      transitionReasons: ["Confirmation suppressed: insufficient M5 candles."],
    })
  }

  const last = m5[m5.length - 1]
  const atrSeries = wilderAtrSeries(m5, atrPeriod)
  const atr = atrSeries[atrSeries.length - 1]
  const atrValid = Number.isFinite(atr) && atr > 0

  // --- Condition 1: valid 15m bias ----------------------------------------
  const biasValid = bias.direction === "bullish" || bias.direction === "bearish"
  cond(
    "bias-15m",
    "Valid 15-minute bias",
    biasValid ? "pass" : "fail",
    biasValid ? `15m bias is ${bias.direction} (score ${bias.score}).` : `15m bias is "${bias.direction}".`,
  )

  // --- Condition 2: defined liquidity sweep -------------------------------
  const sweep = po3.sweep
  cond(
    "sweep",
    "Defined liquidity sweep",
    sweep ? "pass" : "fail",
    sweep
      ? `Sweep ${sweep.direction} the accumulation edge at ${sweep.price.toFixed(2)}.`
      : "No liquidity sweep identified in the PO3 session.",
  )

  // Direction implied by the sweep (bullish setup sweeps below, then reclaims).
  const sweepDirection: "bullish" | "bearish" | null = sweep
    ? sweep.direction === "below"
      ? "bullish"
      : "bearish"
    : null

  // --- Condition 3: no invalidating HTF event ------------------------------
  const htfConflict =
    biasValid && sweepDirection != null && bias.direction !== sweepDirection
  cond(
    "htf-agreement",
    "No invalidating higher-timeframe event",
    htfConflict ? "fail" : biasValid && sweepDirection ? "pass" : "unavailable",
    htfConflict
      ? `15m bias (${bias.direction}) conflicts with sweep direction (${sweepDirection}).`
      : "No HTF conflict detected.",
  )

  // --- Condition 4: reclaim / rejection ------------------------------------
  cond(
    "reclaim",
    "Reclaim of swept level",
    sweep ? (sweep.reclaimed ? "pass" : "fail") : "unavailable",
    sweep
      ? sweep.reclaimed
        ? `Price reclaimed ${sweep.sweptLevel.toFixed(2)} at ${sweep.reclaimTime}.`
        : "Price has not reclaimed the swept level on a close."
      : "No sweep to reclaim.",
  )

  // --- Condition 5: confirmed displacement ---------------------------------
  let displacement = false
  if (atrValid) {
    const body = Math.abs(last.close - last.open)
    displacement = body >= displacementAtr * atr
    cond(
      "displacement",
      "Confirmed displacement",
      displacement ? "pass" : "fail",
      `Last M5 body ${body.toFixed(2)} vs ${displacementAtr}×ATR (${(displacementAtr * atr).toFixed(2)}).`,
    )
  } else {
    cond("displacement", "Confirmed displacement", "unavailable", "ATR unavailable.")
  }

  // --- Condition 6: candle close confirming the trigger --------------------
  let closeConfirms = false
  if (sweep && sweepDirection) {
    closeConfirms =
      sweepDirection === "bullish"
        ? last.close > sweep.sweptLevel
        : last.close < sweep.sweptLevel
    cond(
      "close-trigger",
      "Candle close confirming trigger",
      closeConfirms ? "pass" : "fail",
      `Last M5 close ${last.close.toFixed(2)} vs swept level ${sweep.sweptLevel.toFixed(2)}.`,
    )
  } else {
    cond("close-trigger", "Candle close confirming trigger", "unavailable", "No sweep direction.")
  }

  // --- Condition 7: acceptable spread ---------------------------------------
  if (spread == null) {
    cond("spread", "Acceptable spread", "unavailable", "Bid/ask unavailable; spread cannot be verified.")
  } else {
    cond(
      "spread",
      "Acceptable spread",
      spread <= maxSpread ? "pass" : "fail",
      `Spread ${spread.toFixed(2)} vs max ${maxSpread.toFixed(2)}.`,
    )
  }

  // --- Condition 8: fresh price (already gated) ------------------------------
  cond("fresh-price", "Fresh current price", "pass", `Data quality "${dataQuality}".`)

  // --- Lifecycle derivation ---------------------------------------------------
  const allPass = conditions.every((c) => c.status === "pass")
  const direction = sweepDirection

  if (!po3.accumulationRange && !sweep) {
    transitionReasons.push("No accumulation range or sweep in the current PO3 session.")
    return base("no-setup", dataQuality, { conditions, transitionReasons, direction })
  }
  if (po3.accumulationRange && !sweep) {
    transitionReasons.push("Accumulation range identified; waiting for a liquidity sweep.")
    return base("accumulation-identified", dataQuality, { conditions, transitionReasons, direction })
  }
  if (sweep && !sweep.reclaimed) {
    transitionReasons.push("Sweep detected; waiting for reclaim of the swept level.")
    return base("sweep-detected", dataQuality, { conditions, transitionReasons, direction })
  }
  if (htfConflict) {
    transitionReasons.push("Setup invalidated: sweep direction conflicts with the 15m bias.")
    return base("invalidated", dataQuality, { conditions, transitionReasons, direction })
  }
  if (!allPass) {
    const failed = conditions.filter((c) => c.status !== "pass").map((c) => c.label)
    transitionReasons.push(`Awaiting confirmation; outstanding: ${failed.join(", ")}.`)
    return base("awaiting-confirmation", dataQuality, { conditions, transitionReasons, direction })
  }

  // All conditions pass → entry trigger confirmed at the last M5 close.
  const confirmationTime = last.time + 300 // close time, never bar-open timestamp
  const signalId = sweep
    ? signalIdFor(direction ?? "unknown", sweep.time, sweep.price, confirmationTime)
    : null
  transitionReasons.push(
    `Entry trigger confirmed: ${direction} setup with valid 15m bias, sweep, reclaim, displacement, confirming close, acceptable spread, and fresh price.`,
  )
  return base("entry-trigger-confirmed", dataQuality, {
    signalId,
    confirmationTime,
    direction,
    conditions,
    transitionReasons,
  })
}

/** Signal expiry time (Unix seconds) for a confirmed signal. */
export function signalExpiry(confirmationTime: number, expirySeconds = 1800): number {
  return confirmationTime + expirySeconds
}
