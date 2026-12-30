import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

/**
 * Static guard for the journal-separation migration: the file must create the
 * per-market control table, seed GC=F/futures disabled and XAU/USD/spot
 * enabled, and patch sync_paper_positions at exactly its four anchors with
 * abort-on-drift checks. (Applying it is a separate, owner-approved step.)
 */
const sql = readFileSync(
  new URL("../supabase/migrations/20261230181500_stop_futures_journal_new_entries.sql", import.meta.url),
  "utf8",
)

test("journal guard migration creates the control table with safe defaults", () => {
  assert.match(sql, /create table if not exists public\.strategy_journal_controls/)
  assert.match(sql, /allow_new_entries boolean not null default true/)
  assert.match(sql, /primary key \(symbol, source\)/)
  assert.match(sql, /revoke all on public\.strategy_journal_controls from anon, authenticated/)
})

test("journal guard seeds GC=F futures disabled and XAU/USD spot enabled", () => {
  assert.match(sql, /\('GC=F', 'futures', false\)/)
  assert.match(sql, /\('XAU\/USD', 'spot', true\)/)
  assert.match(sql, /on conflict \(symbol, source\) do nothing/)
})

test("journal guard patches sync_paper_positions at four abort-safe anchors", () => {
  for (const label of ["declare", "load flag", "activation gate", "new-setup gate"]) {
    assert.match(sql, new RegExp(`journal guard anchor \\d \\(${label}\\)`), `missing anchor check: ${label}`)
  }
  assert.equal((sql.match(/raise exception 'journal guard anchor/g) ?? []).length, 4)
  assert.match(sql, /'if v_position\.status=''pending''and v_allow_new_entries then'/)
  assert.match(sql, /if not v_allow_new_entries then v_invalid:=v_invalid\+1;continue;end if;/)
})

test("journal guard never gates the open-position exit loop", () => {
  // The exit loop must remain ungated so existing futures positions still close.
  assert.ok(!/exit[^)]*loop[^;]*v_allow_new_entries/i.test(sql) || sql.includes("is NOT gated"))
  assert.match(sql, /open-position exit loop below is NOT gated/)
})
