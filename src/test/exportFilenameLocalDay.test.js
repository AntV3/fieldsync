/**
 * Export filenames stamped with a date use the user's LOCAL calendar day, not
 * the UTC day.
 *
 * Regression guard for a daily health-check finding: three export helpers in
 * src/lib embedded `new Date().toISOString().split('T')[0]` (or
 * `.slice(0,10)`) in the saved filename. On a late-PST evening the UTC day
 * has already rolled forward, so a progress-photo PDF, field-observations
 * PDF, or disposal-log CSV exported at 17:30 PST was handed to the office
 * with tomorrow's date glued onto the filename. The office archive then
 * sorted the file after work that was actually done the next calendar day.
 *
 * All three sites now use getLocalDateString() from src/lib/utils.js.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { exportDisposalLoadsCSV } from '../lib/disposalLoadPdfGenerator'
import { getLocalDateString } from '../lib/utils'

describe('export filename date stamp uses the local day', () => {
  let capturedDownload

  beforeEach(() => {
    capturedDownload = null
    // Capture whichever filename the exporter wrote onto the hidden anchor.
    const realCreate = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag) => {
      const el = realCreate(tag)
      if (tag === 'a') {
        // Swallow the real click so jsdom does not follow the href.
        el.click = () => {
          capturedDownload = el.download
        }
      }
      return el
    })
    // URL.createObjectURL is not defined in jsdom.
    if (!URL.createObjectURL) URL.createObjectURL = () => 'blob:stub'
    if (!URL.revokeObjectURL) URL.revokeObjectURL = () => {}
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('exportDisposalLoadsCSV stamps the local day on the filename at a late-PST evening', () => {
    // 2026-12-04 17:30 PST == 2026-12-05 01:30 UTC.
    const latePst = new Date('2026-12-05T01:30:00.000Z')
    vi.useFakeTimers()
    vi.setSystemTime(latePst)
    // Force the local-day getters to PST's calendar day deterministically;
    // the test host's TZ cannot be changed mid-process.
    vi.spyOn(Date.prototype, 'getFullYear').mockReturnValue(2026)
    vi.spyOn(Date.prototype, 'getMonth').mockReturnValue(11) // December (0-indexed)
    vi.spyOn(Date.prototype, 'getDate').mockReturnValue(4)

    const result = exportDisposalLoadsCSV({
      loads: [
        { load_date: '2026-12-04', load_type: 'dirt', load_count: 3 },
      ],
      truckCounts: [],
      project: { name: 'Acme' },
    })

    expect(result.success).toBe(true)
    // With the fix, the local day is 2026-12-04; the pre-fix code would
    // have written '2026-12-05' into the filename.
    expect(capturedDownload).toBe('Disposal_Log_Acme_2026-12-04.csv')
    expect(capturedDownload).not.toContain('2026-12-05')
    expect(result.fileName).toBe('Disposal_Log_Acme_2026-12-04.csv')
  })

  it('getLocalDateString and the exporter agree on the date stamp at ordinary UTC', () => {
    // Noon UTC on 2026-07-15 — every TZ rolls over the same calendar day,
    // so the filename must carry that day whether the fix is present or not.
    const noonUtc = new Date('2026-07-15T12:00:00.000Z')
    vi.useFakeTimers()
    vi.setSystemTime(noonUtc)

    const result = exportDisposalLoadsCSV({
      loads: [{ load_date: '2026-07-15', load_type: 'dirt', load_count: 1 }],
      truckCounts: [],
      project: { name: 'Acme' },
    })

    expect(result.success).toBe(true)
    expect(capturedDownload).toBe(
      `Disposal_Log_Acme_${getLocalDateString(noonUtc)}.csv`,
    )
  })
})
