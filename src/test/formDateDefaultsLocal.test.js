/**
 * Regression test: office-facing form modules must default persisted date
 * fields to the local calendar day, not the UTC day. The UTC pattern
 * `new Date().toISOString().split('T')[0]` rolls over at 4pm PST / 5pm PDT
 * and stamps "tomorrow" on records a user enters late in the afternoon.
 *
 * The correct helper is `getLocalDateString()` from `src/lib/utils.js`.
 * Prior fixes in `fieldOps.js` (PR #390) and the Overview tile (PR #397)
 * closed the field-write and dashboard-read halves; these form defaults
 * are the remaining write path.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const UTC_DAY_RE = /new\s+Date\(\)\.toISOString\(\)\.split\(['"]T['"]\)\[0\]/

const FIXED_FILES = [
  'src/components/InjuryReportForm.jsx',
  'src/components/AddCostModal.jsx',
  'src/components/billing/InvoiceModal.jsx',
  'src/components/billing/DrawRequestModal.jsx',
  'src/components/cor/CORForm.jsx',
  'src/components/equipment/EquipmentModal.jsx',
]

describe('office form date defaults use the local calendar day', () => {
  FIXED_FILES.forEach(rel => {
    it(`${rel} does not default a persisted date to the UTC day`, () => {
      const src = readFileSync(resolve(process.cwd(), rel), 'utf8')
      expect(src, `${rel} still uses new Date().toISOString().split('T')[0]`).not.toMatch(UTC_DAY_RE)
      expect(src, `${rel} must import getLocalDateString from lib/utils`).toMatch(/getLocalDateString/)
    })
  })
})
