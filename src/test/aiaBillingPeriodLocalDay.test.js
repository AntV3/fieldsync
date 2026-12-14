/**
 * AIA G702/G703 "Period To" defaults to the user's LOCAL day, not UTC.
 *
 * Regression guard for the health-check finding: SageExportPanel seeded
 * aiaOptions.periodTo (and aiaBillingExport.buildG702Summary / exportAIABillingPDF
 * default) from `new Date().toISOString().split('T')[0]`, which on late-PST
 * evenings rolls forward to the next UTC day. The G702 cover sheet,
 * G703 continuation sheet, and saved filename all then claimed a period
 * end one day in the future — construction accounting systems reject
 * pay apps with future period-end dates.
 *
 * All three sites now use getLocalDateString() from src/lib/utils.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildG702Summary } from '../lib/aiaBillingExport'
import { getLocalDateString } from '../lib/utils'

describe('AIA period_to defaulting', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('defaults to the local day when a late-PST evening crosses UTC midnight', () => {
    // 2026-12-04 at 17:15 PST == 2026-12-05 at 01:15 UTC.
    // UTC-based default would return "2026-12-05"; the local day is 2026-12-04.
    const latePst = new Date('2026-12-05T01:15:00.000Z')
    vi.useFakeTimers()
    vi.setSystemTime(latePst)

    const summary = buildG702Summary(
      { name: 'Test', job_number: '123' },
      [],
      1 /* applicationNumber */,
      null /* periodTo — triggers the default */
    )

    expect(summary.period_to).toBe(getLocalDateString(latePst))
  })

  it('honours an explicit periodTo and does not overwrite it', () => {
    const summary = buildG702Summary(
      { name: 'Test' },
      [],
      1,
      '2026-11-30'
    )
    expect(summary.period_to).toBe('2026-11-30')
  })
})
