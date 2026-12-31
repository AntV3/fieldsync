/**
 * Regression — Sage 300 CRE CSV exports were over-including rows and
 * mis-dating the ones they did include.
 *
 *   1. `exportSageJobCostCSV` emitted every T&M ticket on the project,
 *      regardless of status or whether it was already rolled up under a COR.
 *      That put rejected / foreman-signed tickets into Sage's Job Cost feed,
 *      and double-counted every COR-linked ticket's labor and materials
 *      (once under Job Cost, once under the COR's line items).
 *
 *   2. `exportSageChangeOrdersCSV` emitted every COR on the project despite
 *      its "approved change orders" docstring, so drafts and rejected CORs
 *      landed in Sage's budget-revision feed.
 *
 *   3. The "Approved Date" column for CORs was computed as
 *      `approved_at.split('T')[0]`, which is the UTC calendar day. A COR
 *      approved at 7pm Pacific shipped to Sage dated the next day, off by
 *      one versus the FieldSync UI.
 *
 * Pinning the LA timezone so the UTC-day drift is observable; under UTC the
 * last assertion would pass vacuously.
 */

process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  exportSageJobCostCSV,
  exportSageChangeOrdersCSV
} from '../lib/sageExport'

// Capture the downloaded CSV instead of writing it to disk.
beforeEach(() => {
  global.URL.createObjectURL = vi.fn(() => 'blob:mock')
  global.URL.revokeObjectURL = vi.fn()
  // jsdom provides document.createElement and body, which is all downloadFile needs.
  // The anchor's .click() is a no-op by default, which is what we want.
})

const project = { id: 'p1', name: 'Harbor Pier', job_number: 'J-100' }

function tmTicket(overrides) {
  return {
    id: 'tm-' + Math.random().toString(36).slice(2, 8),
    work_date: '2026-12-01',
    status: 'approved',
    assigned_cor_id: null,
    t_and_m_workers: [
      { name: 'Alex', classification: 'Foreman', hours: 8, overtime_hours: 0, rate: 85 }
    ],
    t_and_m_items: [],
    ...overrides
  }
}

describe('exportSageJobCostCSV — status + COR-link filter', () => {
  it('skips tickets that are not approved or billed', () => {
    const tickets = [
      tmTicket({ id: 'approved', status: 'approved' }),
      tmTicket({ id: 'billed', status: 'billed' }),
      tmTicket({ id: 'pending', status: 'pending' }),
      tmTicket({ id: 'foreman', status: 'foreman_signed' }),
      tmTicket({ id: 'client', status: 'client_signed' }),
      tmTicket({ id: 'rejected', status: 'rejected' })
    ]
    const { rows } = exportSageJobCostCSV(project, tickets, [])
    const refs = new Set(rows.map(r => r.reference))
    // Each ticket generates one labor row (one worker, 8 regular hours).
    expect(refs).toContain('TM-approved')
    expect(refs).toContain('TM-billed')
    expect(refs).not.toContain('TM-pending')
    expect(refs).not.toContain('TM-foreman')
    expect(refs).not.toContain('TM-client')
    expect(refs).not.toContain('TM-rejected')
  })

  it('skips tickets rolled up under a COR (they export through the CO feed)', () => {
    const tickets = [
      tmTicket({ id: 'standalone-01', status: 'approved', assigned_cor_id: null }),
      tmTicket({ id: 'onCOR-00000001', status: 'approved', assigned_cor_id: 'cor-123' })
    ]
    const { rows } = exportSageJobCostCSV(project, tickets, [])
    const refs = rows.map(r => r.reference)
    // Reference is `TM-${ticket.id.substring(0, 8)}`.
    expect(refs).toContain('TM-standalo')
    expect(refs).not.toContain('TM-onCOR-00')
  })
})

describe('exportSageChangeOrdersCSV — status filter', () => {
  it('drops draft, pending, and rejected CORs', () => {
    const changeOrders = [
      { id: '1', cor_number: 'CO-APPROVED', title: 'Approved scope', status: 'approved', cor_total: 100000, approved_at: '2026-12-02T12:00:00Z' },
      { id: '2', cor_number: 'CO-BILLED', title: 'Billed scope', status: 'billed', cor_total: 200000, approved_at: '2026-12-02T12:00:00Z' },
      { id: '3', cor_number: 'CO-CLOSED', title: 'Closed scope', status: 'closed', cor_total: 50000, approved_at: '2026-12-02T12:00:00Z' },
      { id: '4', cor_number: 'CO-DRAFT', title: 'Draft scope', status: 'draft', cor_total: 100000, approved_at: null },
      { id: '5', cor_number: 'CO-PENDING', title: 'Pending scope', status: 'pending_approval', cor_total: 100000, approved_at: null },
      { id: '6', cor_number: 'CO-REJECTED', title: 'Rejected scope', status: 'rejected', cor_total: 100000, approved_at: null }
    ]
    const { rows } = exportSageChangeOrdersCSV(project, changeOrders)
    const coNums = rows.map(r => r.coNumber)
    expect(coNums).toEqual(['CO-APPROVED', 'CO-BILLED', 'CO-CLOSED'])
  })
})

describe('exportSageChangeOrdersCSV — approved_at is read as the LOCAL day', () => {
  it('ships the Approved Date on the local approval day, not the UTC day', () => {
    // 2026-12-01 19:00 Pacific  =  2026-12-02 03:00 UTC.
    // Old code did `.split('T')[0]` → "2026-12-02" → Sage column "12/02/2026".
    // Fixed code reads local day → "12/01/2026".
    const changeOrders = [
      {
        id: 'late-pst',
        cor_number: 'CO-LATE',
        title: 'Late PST approval',
        status: 'approved',
        cor_total: 100000,
        approved_at: '2026-12-02T03:00:00+00:00'
      }
    ]
    const { rows } = exportSageChangeOrdersCSV(project, changeOrders)
    expect(rows).toHaveLength(1)
    expect(rows[0].approvedDate).toBe('12/01/2026')
    expect(rows[0].approvedDate).not.toBe('12/02/2026')
  })
})
