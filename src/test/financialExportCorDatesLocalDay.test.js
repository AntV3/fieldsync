/**
 * Regression: exportCORLogCSV and exportProjectFinancials render a COR's
 * created_at / approved_at (TIMESTAMPTZ in Postgres, round-tripped as
 * '2026-12-09T02:30:00+00:00' or similar) with `.split('T')[0]`. That
 * returns the UTC calendar day — but the Excel export in CORList.jsx
 * (and the on-screen UI) use `toLocaleDateString()` and show the local
 * day, so a COR approved at 6:30 pm PST on Dec 8 is printed as 2026-12-09
 * in the CSV while every other view shows 12/8/2026.
 *
 * Pin America/Los_Angeles so the UTC-day pitfall is observable on a
 * UTC-only CI host, then confirm both export paths now use the local day.
 */

process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect, beforeEach, afterEach } from 'vitest'

import { exportCORLogCSV, exportProjectFinancials } from '../lib/financialExport'

// Capture downloads: financialExport calls a module-local downloadFile that
// wraps the CSV string in a Blob. We monkey-patch the Blob constructor so
// the parts array (the CSV string) is captured verbatim — no need to decode
// bytes in jsdom, which exposes neither Blob.text() nor FileReader cleanly.
function captureDownload() {
  const captured = { content: null, filename: null }
  const OrigBlob = globalThis.Blob
  globalThis.Blob = class CapturedBlob extends OrigBlob {
    constructor(parts, opts) {
      super(parts, opts)
      captured.content = Array.isArray(parts) ? parts.join('') : String(parts || '')
    }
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

describe('financial CSV exports use the local day for COR timestamps', () => {
  let hook
  beforeEach(() => { hook = captureDownload() })
  afterEach(() => { hook.restore() })

  it('exportCORLogCSV prints Created/Approved dates in the office local day, not the UTC day', async () => {
    // 2026-12-09T02:30:00Z === 2026-12-08 18:30 PST. The office approved on
    // Dec 8 local; the UTC day is Dec 9.
    const cors = [
      {
        cor_number: 'COR-001',
        title: 'Example',
        status: 'approved',
        cor_total: 12345,
        created_at: '2026-12-09T02:00:00Z',
        approved_at: '2026-12-09T02:30:00Z'
      }
    ]
    exportCORLogCSV(cors, { name: 'Project A' })

    expect(hook.captured.content).toBeTruthy()
    const lines = hook.captured.content.split('\n')
    const dataRow = lines[1]
    // CSV columns: corNumber,title,status,amount,createdDate,approvedDate
    const cols = dataRow.split(',')
    expect(cols[4]).toBe('2026-12-08')
    expect(cols[5]).toBe('2026-12-08')
    // And the pre-fix UTC-day output must NOT appear anywhere on the row.
    expect(dataRow).not.toMatch(/2026-12-09/)
  })

  it('exportProjectFinancials prints the approved-COR Date column in the local day', async () => {
    const project = { name: 'Project B', contract_value: 100000, start_date: '2026-01-01' }
    const financialData = {
      earnedRevenue: 0,
      approvedCORs: [
        { cor_number: 'COR-7', title: 'Example', cor_total: 50000, approved_at: '2026-12-09T03:15:00Z' }
      ]
    }
    exportProjectFinancials(project, financialData)

    expect(hook.captured.content).toBeTruthy()
    // Find the COR row by its description prefix.
    const corLine = hook.captured.content.split('\n').find(l => l.includes('COR-7'))
    expect(corLine).toBeTruthy()
    // CSV columns: category,description,amount,date,type
    // description may be quoted because it contains a ':'  (it doesn't -
    // ':' is safe in CSV), so parse carefully: the date column is the
    // one before the final 'Change Order'.
    expect(corLine.endsWith(',2026-12-08,Change Order')).toBe(true)
  })

  it('exportProjectFinancials earned-revenue Date column uses local today, not UTC today', async () => {
    // Freeze the clock at 7:00 pm PST on 2026-12-08 (UTC day == 12-09).
    const realDate = Date
    const frozen = new Date('2026-12-09T03:00:00Z')
    globalThis.Date = class extends realDate {
      constructor(...args) {
        if (args.length === 0) return new realDate(frozen)
        return new realDate(...args)
      }
      static now() { return frozen.getTime() }
    }

    try {
      const project = { name: 'Project C', contract_value: 50000, start_date: '2026-01-01' }
      const financialData = { earnedRevenue: 12500 }
      exportProjectFinancials(project, financialData)

      const earnedLine = hook.captured.content.split('\n').find(l => l.includes('Earned Revenue'))
      expect(earnedLine).toBeTruthy()
      expect(earnedLine.endsWith(',2026-12-08,Earned')).toBe(true)
    } finally {
      globalThis.Date = realDate
    }
  })
})
