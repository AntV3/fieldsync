/**
 * Regression — the TIMESTAMPTZ -> local YYYY-MM-DD helper now lives in
 * src/lib/utils.js so every chart and aggregation reaches for the same one.
 * PR #409 added it inline to src/lib/chartDataTransforms.js for the Financial
 * Trend chart; useDashboardData.js's materials/equipment-by-date bucket was
 * still splitting ticket.created_at at 'T', so an evening-PST ticket with no
 * work_date or ticket_date mis-bucketed the materials bar by one day.
 *
 * Pin America/Los_Angeles so the UTC vs. local day drift is observable; under
 * UTC the whole bug class is invisible and the test would pass vacuously.
 */

process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect } from 'vitest'
import { tzTimestampToLocalYmd } from '../lib/utils'

describe('tzTimestampToLocalYmd', () => {
  it('returns the local day for an evening-PST TIMESTAMPTZ (not the UTC day)', () => {
    // Dec 8 2026 18:00 PST == Dec 9 2026 02:00 UTC.
    expect(tzTimestampToLocalYmd('2026-12-09T02:00:00+00:00')).toBe('2026-12-08')
  })

  it('passes a bare DATE column (YYYY-MM-DD) through unchanged', () => {
    expect(tzTimestampToLocalYmd('2026-12-09')).toBe('2026-12-09')
  })

  it('returns null for empty or unparseable input', () => {
    expect(tzTimestampToLocalYmd(null)).toBeNull()
    expect(tzTimestampToLocalYmd('')).toBeNull()
    expect(tzTimestampToLocalYmd('not a date')).toBeNull()
  })

  it('handles ISO Z-form TIMESTAMPTZ the same as +00:00', () => {
    expect(tzTimestampToLocalYmd('2026-12-09T02:00:00Z')).toBe('2026-12-08')
  })

  it('leaves a morning-UTC timestamp on the UTC day when that is still the local day', () => {
    // 2026-07-01 18:00 UTC == 2026-07-01 11:00 PDT (summer): same day either way.
    expect(tzTimestampToLocalYmd('2026-07-01T18:00:00+00:00')).toBe('2026-07-01')
  })
})
