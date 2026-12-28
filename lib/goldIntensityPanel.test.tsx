import assert from "node:assert/strict"
import test from "node:test"
import React from "react"
import { renderToStaticMarkup } from "react-dom/server"
import GoldIntensityPanel from "../app/components/GoldIntensityPanel"
import type { GoldIntensityLatestResponse } from "./gold-intensity/types"

const sampleData: GoldIntensityLatestResponse = {
  ok: true,
  dtMinutes: 5,
  gldOzPerShare: 0.0915,
  count: 2,
  error: null,
  bars: [
    {
      bucket_ts: "2026-12-22T13:55:00.000Z", // 16:55 EAT (inside 15:30-17:30 overlap)
      spot_open: 2990,
      spot_high: 2996,
      spot_low: 2989,
      spot_close: 2994,
      futures_open: 3001,
      futures_high: 3007,
      futures_low: 3000,
      futures_close: 3005,
      gld_close: 274.2,
      basis_usd: 11.0,
      basis_delta: 0.5,
      futures_contracts: 20,
      futures_trade_count: 10,
      spot_tick_count: 120,
      gld_shares: 15000,
      gld_trade_count: null,
      size_mode: "BAR_PROXY",
      gld_active: true,
      lbma_window: null,
      futures_vol_oz: 2000,
      futures_intensity: 400,
      futures_rel_intensity: 1.4,
      spot_tick_intensity: 24,
      spot_rel_intensity: 1.2,
      gld_vol_oz: 1372.5,
      gld_intensity: 274.5,
      gld_rel_intensity: 1.15,
      avg_size_oz: 200,
      regime: "ACCUMULATION",
    },
    {
      bucket_ts: "2026-12-22T15:00:00.000Z", // 18:00 EAT, LBMA PM FIX in winter GMT
      spot_open: 2994,
      spot_high: 3001,
      spot_low: 2993,
      spot_close: 2999,
      futures_open: 3005,
      futures_high: 3012,
      futures_low: 3004,
      futures_close: 3010.5,
      gld_close: 274.9,
      basis_usd: 11.5,
      basis_delta: 0.5,
      futures_contracts: 35,
      futures_trade_count: 7,
      spot_tick_count: 180,
      gld_shares: 25000,
      gld_trade_count: null,
      size_mode: "EXACT_PRINT",
      gld_active: true,
      lbma_window: "PM",
      futures_vol_oz: 3500,
      futures_intensity: 700,
      futures_rel_intensity: 1.72,
      spot_tick_intensity: 36,
      spot_rel_intensity: 1.65,
      gld_vol_oz: 2287.5,
      gld_intensity: 457.5,
      gld_rel_intensity: 1.4,
      avg_size_oz: 500,
      regime: "DISTRIBUTION",
    },
  ],
  latest: null,
}

test("GoldIntensityPanel renders top strip, dual UTC/EAT clocks, overlap window, and 3 readouts", () => {
  const html = renderToStaticMarkup(
    <GoldIntensityPanel initialData={sampleData} adminConfigured={false} defaultExpanded />,
  )

  assert.match(html, /\$2,999\.00/) // Spot
  assert.match(html, /\$3,010\.50/) // COMEX Futures
  assert.match(html, /\+\$11\.50\/oz/) // Basis
  assert.match(html, /ACTIVE/) // GLD status
  assert.match(html, /PM FIX/) // LBMA window
  assert.match(html, /DISTRIBUTION/) // Regime pill
  assert.match(html, /EXACT_PRINT/) // Size mode
  assert.match(html, /07:30–09:30 NY \(DST-aware\)/) // Overlap label
  assert.match(html, /2026-12-22 15:00 UTC/)
  assert.match(html, /2026-12-22 18:00 EAT/)
  assert.match(html, /NORMALIZED VOLUME/)
  assert.match(html, /TRADING INTENSITY/)
  assert.match(html, /ESTIMATED TRADE SIZE/)
  assert.doesNotMatch(html, /CRON_SECRET=/)
})

test("GoldIntensityPanel degrades gracefully when table is empty and GLD is closed", () => {
  const html = renderToStaticMarkup(
    <GoldIntensityPanel
      initialData={{
        ok: true,
        dtMinutes: 5,
        gldOzPerShare: 0.0915,
        count: 0,
        latest: null,
        bars: [],
        error: null,
      }}
      adminConfigured={true}
      defaultExpanded
    />,
  )

  assert.match(html, /CLOSED - EXCLUDED/)
  assert.match(html, /NONE/)
  assert.match(html, /NEUTRAL/)
  assert.match(html, /gold_venue_bars_5m/)
})

test("GoldIntensityPanel renders mobile bar cards + coverage strip, no wide table", () => {
  const html = renderToStaticMarkup(
    <GoldIntensityPanel initialData={sampleData} adminConfigured={false} defaultExpanded />,
  )

  assert.match(html, /gi-bar-card/)
  assert.match(html, /Coverage:/)
  assert.match(html, /GC vs 20d slot/)
  assert.match(html, /gi-card-time/)
  assert.doesNotMatch(html, /gi-table/)
  assert.doesNotMatch(html, /<table/)
})

test("GoldIntensityPanel explains unavailable avg trade size instead of a bare dash", () => {
  const html = renderToStaticMarkup(
    <GoldIntensityPanel
      initialData={{
        ...sampleData,
        bars: sampleData.bars.map((b) => ({
          ...b,
          avg_size_oz: null,
          futures_rel_intensity: null,
          gld_vol_oz: null,
        })),
      }}
      adminConfigured={false}
      defaultExpanded
    />,
  )

  assert.match(html, /Unavailable/)
  assert.match(html, /publish volume, not trade count/)
  assert.match(html, /warming up/)
  assert.match(html, /no data/)
})
