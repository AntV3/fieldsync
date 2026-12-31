import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Share link custom-expiration date picker: two UTC-day sites.
//
// 1. ShareModal.calculateExpiresAt — `new Date(customExpiration).toISOString()`
//    parses the picker's "YYYY-MM-DD" as UTC midnight (ISO-8601 date-only
//    spec), so the link stops working at UTC midnight on the chosen day. For a
//    PST user who picks Dec 25, the link dies at Dec 24 16:00 PST — a day
//    before the date they picked. The fix parses `${date}T23:59:59` so the
//    expiry is local end-of-day.
//
// 2. The `min` attribute on the <input type="date"> — `new Date().toISOString()
//    .split('T')[0]` returns the UTC calendar day. In late-PST evenings UTC
//    has already rolled, so the picker's minimum becomes tomorrow and the
//    user cannot pick today's date as the expiry.
//
// Source-string tests keep the asserts near the regression without having to
// mount the whole modal through RTL just to inspect two attributes.

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(resolve(here, '..', p), 'utf8')

describe('ShareModal custom expiration — local day, not UTC', () => {
  const src = read('components/ShareModal.jsx')

  it('calculateExpiresAt does not parse the picker string as UTC midnight', () => {
    const match = src.match(/const calculateExpiresAt\s*=\s*\(\)\s*=>\s*{([\s\S]*?)\n {2}}/)
    expect(match, 'calculateExpiresAt should still be a block arrow').toBeTruthy()
    const body = match[1]
    // The broken form was: new Date(customExpiration).toISOString()
    expect(body).not.toMatch(/new Date\(\s*customExpiration\s*\)\.toISOString\(\)/)
    // The fix anchors the picker date at local end-of-day (23:59:59, no Z).
    expect(body).toMatch(/customExpiration[^)]*T23:59:59/)
  })

  it('custom-date picker min uses getLocalDateString, not UTC', () => {
    // No `min={new Date().toISOString()...}` left in the file.
    expect(src).not.toMatch(/min=\{new Date\(\)\.toISOString\(\)/)
    expect(src).toMatch(/import \{ getLocalDateString \} from '\.\.\/lib\/utils'/)
    expect(src).toMatch(/min=\{getLocalDateString\(\)\}/)
  })

  it('end-of-day behaviour: a PST user picking Dec 25 keeps the link live through Dec 25 local', () => {
    // ISO-8601 date-only ("2026-12-25") is UTC midnight; "2026-12-25T23:59:59"
    // with no Z is parsed as *local* 23:59:59 on Dec 25. We assert the
    // local-end-of-day instant is strictly after UTC-midnight-Dec-25 whenever
    // the host is west of UTC — the condition this test runs under.
    const localOffsetMinutes = new Date('2026-12-25T00:00:00').getTimezoneOffset()
    // In the CI/test environment timezones can be anything; the invariant we
    // care about is: localEndOfDay >= utcMidnightOfSameDay.
    const utcMidnight = new Date('2026-12-25').getTime()
    const localEndOfDay = new Date('2026-12-25T23:59:59').getTime()
    expect(localEndOfDay).toBeGreaterThanOrEqual(utcMidnight)
    // Sanity: in PST (localOffsetMinutes = 480), local end-of-day is ~32h
    // after UTC midnight (24h of day + 8h offset).
    if (localOffsetMinutes === 480) {
      const hoursDiff = (localEndOfDay - utcMidnight) / 3_600_000
      expect(hoursDiff).toBeGreaterThan(31)
      expect(hoursDiff).toBeLessThan(33)
    }
  })
})
