import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest'
import { render, screen, cleanup, waitFor, within } from '@testing-library/react'

// Force Pacific time so the UTC-day pitfall shows up. In LA at any wall-clock
// time, `new Date().toISOString().split('T')[0]` can read the next calendar
// day (every evening from roughly 4pm PST through local midnight).
process.env.TZ = 'America/Los_Angeles'

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    getRFIs: vi.fn(),
    getRFISummary: vi.fn(),
    getSubmittals: vi.fn(),
    getSubmittalSummary: vi.fn()
  }
}))

vi.mock('../lib/supabase', () => ({
  db: mockDb,
  supabase: {},
  isSupabaseConfigured: true
}))

import RFIList from '../components/RFIList'
import SubmittalList from '../components/SubmittalList'

// Freeze "now" at 9pm Pacific on Dec 9. In UTC this is Dec 10 05:00Z, so a
// naive `new Date().toISOString().split('T')[0]` reads '2026-12-10' and
// mis-flags items whose due/required date is 2026-12-09 (today in local
// time) as overdue.
const LOCAL_NOW_EVENING_PST = new Date('2026-12-10T05:00:00Z')
const LOCAL_TODAY = '2026-12-09'

describe('RFI / Submittal per-row Overdue uses the local calendar day', () => {
  beforeAll(() => {
    // Pin the timezone override so a UTC-only CI does not silently pass
    // a reverted fix.
    expect(new Date(LOCAL_NOW_EVENING_PST).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' })).toBe('12/9/2026')
  })

  beforeEach(() => {
    // Only fake `Date` so React-Testing-Library's polling (setTimeout) still works.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(LOCAL_NOW_EVENING_PST)
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  it('does not mark an open RFI whose due_date is today (local) as overdue in evening PST', async () => {
    mockDb.getRFIs.mockResolvedValue([
      {
        id: 'rfi-today',
        rfi_number: 1,
        subject: 'Elevator pit clarification',
        question: 'Confirm pit depth.',
        status: 'open',
        priority: 'normal',
        due_date: LOCAL_TODAY
      }
    ])
    mockDb.getRFISummary.mockResolvedValue({ total: 1, open: 1, answered: 0, closed: 0, overdue: 0 })

    render(<RFIList project={{ id: 'p1' }} company={{ id: 'c1' }} onShowToast={vi.fn()} />)

    const row = await screen.findByText('Elevator pit clarification')
    // Status badge sits next to the title; walk up to the row container.
    const rowContainer = row.closest('div[style*="grid-template-columns"]') || row.parentElement.parentElement
    expect(within(rowContainer).queryByText(/Overdue/i)).toBeNull()
    expect(within(rowContainer).getByText(/^Open$/)).toBeTruthy()
  })

  it('still marks an RFI whose due_date is strictly before today (local) as overdue', async () => {
    mockDb.getRFIs.mockResolvedValue([
      {
        id: 'rfi-yesterday',
        rfi_number: 2,
        subject: 'Shaft dimension',
        question: 'Confirm dimension.',
        status: 'open',
        priority: 'normal',
        due_date: '2026-12-08'
      }
    ])
    mockDb.getRFISummary.mockResolvedValue({ total: 1, open: 1, answered: 0, closed: 0, overdue: 1 })

    render(<RFIList project={{ id: 'p1' }} company={{ id: 'c1' }} onShowToast={vi.fn()} />)

    await screen.findByText('Shaft dimension')
    await waitFor(() => {
      expect(screen.getByText(/Open \(Overdue\)/)).toBeTruthy()
    })
  })

  it('does not mark a submittal whose required_date is today (local) as overdue in evening PST', async () => {
    mockDb.getSubmittals.mockResolvedValue([
      {
        id: 'sub-today',
        submittal_number: 1,
        revision: 0,
        title: 'Window shop drawings',
        submittal_type: 'shop_drawing',
        status: 'submitted',
        required_date: LOCAL_TODAY
      }
    ])
    mockDb.getSubmittalSummary.mockResolvedValue({ total: 1, pending: 1, approved: 0, rejected: 0, overdue: 0 })

    render(<SubmittalList project={{ id: 'p1' }} company={{ id: 'c1' }} onShowToast={vi.fn()} />)

    await screen.findByText('Window shop drawings')
    // No "Overdue" tag anywhere in the list.
    expect(screen.queryByText(/\(Overdue\)/)).toBeNull()
  })

  it('still marks a submittal whose required_date is strictly before today (local) as overdue', async () => {
    mockDb.getSubmittals.mockResolvedValue([
      {
        id: 'sub-yesterday',
        submittal_number: 2,
        revision: 0,
        title: 'Curtain wall samples',
        submittal_type: 'sample',
        status: 'submitted',
        required_date: '2026-12-08'
      }
    ])
    mockDb.getSubmittalSummary.mockResolvedValue({ total: 1, pending: 1, approved: 0, rejected: 0, overdue: 1 })

    render(<SubmittalList project={{ id: 'p1' }} company={{ id: 'c1' }} onShowToast={vi.fn()} />)

    await screen.findByText('Curtain wall samples')
    await waitFor(() => {
      expect(screen.getByText(/Submitted \(Overdue\)/)).toBeTruthy()
    })
  })
})
