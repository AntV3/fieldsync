/**
 * Regression — four places parsed a bare YYYY-MM-DD date column with the
 * `new Date(...)` constructor, which reads it as UTC midnight. That pushed
 * dates one day earlier (and sometimes into the previous month) for users
 * in negative-UTC-offset timezones:
 *
 *   - DailyReportsList: month grouping + date-range filter + 7-day "Recent"
 *   - TMDashboard: monthly trend chart bucketing
 *   - CORLog PDF: "Date Sent" column
 *   - CostContributorsCard: expanded cost-item date
 *
 * All four sites now go through `parseLocalDate`.
 *
 * Pinning America/Los_Angeles so the UTC-day drift is observable — under UTC
 * every assertion in this file would pass vacuously.
 */

process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect } from 'vitest'
import { parseLocalDate } from '../lib/utils'

describe('parseLocalDate — the helper every fixed site now uses', () => {
  it('returns the local calendar day for a bare YYYY-MM-DD', () => {
    const d = parseLocalDate('2026-12-01')
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(11) // December
    expect(d.getDate()).toBe(1)
  })

  it('returns null for null / undefined (so `|| new Date(created_at)` works)', () => {
    expect(parseLocalDate(null)).toBeNull()
    expect(parseLocalDate(undefined)).toBeNull()
    expect(parseLocalDate('')).toBeNull()
  })

  it('leaves full ISO timestamps alone (TIMESTAMPTZ fields)', () => {
    const d = parseLocalDate('2026-12-01T19:00:00-08:00')
    // 2026-12-01 19:00 Pacific — still the 1st in Pacific.
    expect(d.getFullYear()).toBe(2026)
    expect(d.getMonth()).toBe(11)
    expect(d.getDate()).toBe(1)
  })
})

describe('DailyReportsList month grouping key', () => {
  // Replicates the inline computation in DailyReportsList.jsx line 130.
  function monthKeyFor(report) {
    const date = parseLocalDate(report.report_date) || new Date(report.created_at)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
  }

  it('buckets a Dec-1 report under the December month, not November', () => {
    const report = { report_date: '2026-12-01', created_at: '2026-12-01T20:00:00-08:00' }
    expect(monthKeyFor(report)).toBe('2026-12')
    expect(monthKeyFor(report)).not.toBe('2026-11')
  })

  it('falls back to the local day of created_at when report_date is missing', () => {
    // 2026-12-01 20:00 Pacific = 2026-12-02 04:00 UTC.
    const report = { report_date: null, created_at: '2026-12-02T04:00:00+00:00' }
    expect(monthKeyFor(report)).toBe('2026-12')
  })
})

describe('TMDashboard monthly trend key', () => {
  // Replicates the inline computation in TMDashboard.jsx line 219.
  function monthKeyForTicket(ticket) {
    const date = parseLocalDate(ticket.work_date) || new Date(ticket.work_date)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
  }

  it('buckets a Dec-1 work_date in December in Pacific time', () => {
    const ticket = { work_date: '2026-12-01' }
    expect(monthKeyForTicket(ticket)).toBe('2026-12')
    expect(monthKeyForTicket(ticket)).not.toBe('2026-11')
  })
})

describe('CORLog PDF "Date Sent" cell', () => {
  // Replicates the inline formatting in CORLog.jsx line 187.
  function formatDateSent(entry) {
    return entry.dateSentToClient
      ? (parseLocalDate(entry.dateSentToClient)?.toLocaleDateString() ?? entry.dateSentToClient)
      : '-'
  }

  it('shows the office-entered day, not the previous one in PST', () => {
    const entry = { dateSentToClient: '2026-12-01' }
    const text = formatDateSent(entry)
    // en-US locale on this test runner produces "12/1/2026".
    expect(text).toBe('12/1/2026')
    expect(text).not.toContain('11/30')
  })

  it('shows "-" when no date is set', () => {
    expect(formatDateSent({ dateSentToClient: null })).toBe('-')
  })
})

describe('CostContributorsCard expanded cost-item date', () => {
  // Replicates the inline formatting in CostContributorsCard.jsx line 214.
  function formatCostDate(item) {
    return parseLocalDate(item.cost_date)?.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric'
    }) ?? ''
  }

  it('shows "Dec 1" for a 2026-12-01 cost_date in Pacific', () => {
    expect(formatCostDate({ cost_date: '2026-12-01' })).toBe('Dec 1')
  })

  it('shows "" when cost_date is null (does not crash)', () => {
    expect(formatCostDate({ cost_date: null })).toBe('')
  })
})
