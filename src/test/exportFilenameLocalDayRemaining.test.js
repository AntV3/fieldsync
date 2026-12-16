/**
 * Regression: export filenames stamped with a date use the local calendar day,
 * not the UTC day.
 *
 * PR #410 fixed three lib helpers (disposalLoadPdfGenerator,
 * fieldObservationsPdfGenerator, progressPhotoExport). Twenty more export
 * paths across financialExport.js, sageExport.js, fieldDocumentExport.js
 * and the office components (TMList, CORList, CORLog, DailyReportsList,
 * InjuryReportsList) still embedded `new Date().toISOString().split('T')[0]`
 * in the saved filename. A PDF or CSV exported at 17:30 PST was handed off
 * to the office with tomorrow's calendar date glued onto the name, so the
 * office archive sorted it after work done on the next day.
 *
 * All sites now route through `getLocalDateString()` from `src/lib/utils.js`.
 * This test pins America/Los_Angeles, freezes the clock on the evening
 * UTC-day boundary, and asserts the download filename carries the local
 * day for each of the fixed library exports.
 */

process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect, beforeEach, afterEach } from 'vitest'

import {
  exportProjectFinancials,
  exportTMTicketsCSV,
  exportCORLogCSV,
  exportInvoicesCSV,
  exportToQuickBooksIIF,
} from '../lib/financialExport'
import {
  exportSageJobCostCSV,
  exportSageChangeOrdersCSV,
  exportSageWIPScheduleCSV,
} from '../lib/sageExport'

function captureDownload() {
  const captured = { filename: null }
  const OrigBlob = globalThis.Blob
  globalThis.Blob = class CapturedBlob extends OrigBlob {
    constructor(parts, opts) { super(parts, opts) }
  }
  const origCreate = URL.createObjectURL
  const origRevoke = URL.revokeObjectURL
  URL.createObjectURL = () => 'blob:captured'
  URL.revokeObjectURL = () => {}
  const origAnchorClick = HTMLAnchorElement.prototype.click
  HTMLAnchorElement.prototype.click = function () { captured.filename = this.download }
  return {
    captured,
    restore() {
      globalThis.Blob = OrigBlob
      URL.createObjectURL = origCreate
      URL.revokeObjectURL = origRevoke
      HTMLAnchorElement.prototype.click = origAnchorClick
    }
  }
}

// Freeze the clock at 7:00 pm PST on 2026-12-05 (UTC day is already 12-06).
function freezeLatePst(run) {
  const realDate = Date
  const frozen = new realDate('2026-12-06T03:00:00Z')
  globalThis.Date = class extends realDate {
    constructor(...args) {
      if (args.length === 0) return new realDate(frozen)
      return new realDate(...args)
    }
    static now() { return frozen.getTime() }
  }
  try { run() } finally { globalThis.Date = realDate }
}

describe('export filenames stamp the local day for remaining CSV/IIF helpers', () => {
  let hook
  beforeEach(() => { hook = captureDownload() })
  afterEach(() => { hook.restore() })

  it('exportProjectFinancials saves as the local day, not tomorrow (UTC)', () => {
    freezeLatePst(() => {
      exportProjectFinancials(
        { name: 'Acme Tower', contract_value: 100_000, start_date: '2026-01-01' },
        { earnedRevenue: 0, approvedCORs: [] }
      )
    })
    expect(hook.captured.filename).toMatch(/_Financials_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportTMTicketsCSV saves as the local day', () => {
    freezeLatePst(() => {
      exportTMTicketsCSV([], { name: 'Acme Tower' })
    })
    expect(hook.captured.filename).toMatch(/_TM_Tickets_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportCORLogCSV saves as the local day', () => {
    freezeLatePst(() => {
      exportCORLogCSV([], { name: 'Acme Tower' })
    })
    expect(hook.captured.filename).toMatch(/_CORs_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportInvoicesCSV saves as the local day', () => {
    freezeLatePst(() => {
      exportInvoicesCSV([], { name: 'Acme Tower' })
    })
    expect(hook.captured.filename).toMatch(/_Invoices_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportToQuickBooksIIF saves as the local day', () => {
    freezeLatePst(() => {
      exportToQuickBooksIIF(
        { name: 'Acme Tower' },
        { approvedCORs: [], tmTickets: [], invoices: [] }
      )
    })
    expect(hook.captured.filename).toMatch(/_QB_2026-12-05\.iif$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportSageJobCostCSV saves as the local day', () => {
    freezeLatePst(() => {
      exportSageJobCostCSV(
        { name: 'Acme Tower', job_number: 'J-100' },
        [],
        [],
        {}
      )
    })
    expect(hook.captured.filename).toMatch(/Sage_JobCost_.*_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportSageChangeOrdersCSV saves as the local day', () => {
    freezeLatePst(() => {
      exportSageChangeOrdersCSV(
        { name: 'Acme Tower', job_number: 'J-100' },
        []
      )
    })
    expect(hook.captured.filename).toMatch(/Sage_ChangeOrders_.*_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })

  it('exportSageWIPScheduleCSV saves as the local day', () => {
    freezeLatePst(() => {
      exportSageWIPScheduleCSV([{ name: 'Acme Tower', job_number: 'J-100' }], {})
    })
    expect(hook.captured.filename).toMatch(/Sage_WIP_Schedule_2026-12-05\.csv$/)
    expect(hook.captured.filename).not.toMatch(/2026-12-06/)
  })
})
