import { describe, it, expect, beforeEach, afterEach, beforeAll, vi } from 'vitest'
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'

// Force Pacific time so the UTC-day pitfall shows up: in LA,
// `new Date('2026-12-01').toLocaleDateString()` returns '11/30/2026'.
process.env.TZ = 'America/Los_Angeles'

const { mockDb, capture } = vi.hoisted(() => ({
  mockDb: {
    getCORs: vi.fn(),
    getCORStats: vi.fn(),
    subscribeToCORs: vi.fn(),
    unsubscribe: vi.fn(),
    submitCORForApproval: vi.fn()
  },
  capture: { sheets: [] }
}))

vi.mock('../lib/supabase', () => ({
  db: mockDb,
  supabase: {},
  isSupabaseConfigured: true
}))

vi.mock('../lib/BrandingContext', () => ({
  useBranding: () => ({ branding: {} })
}))

vi.mock('../components/cor/CORLog', () => ({ default: () => null }))

vi.mock('../components/SignatureLinkGenerator', () => ({
  default: () => null
}))

vi.mock('../lib/safeXlsx', () => ({
  sanitizeExcelCell: (v) => v,
  loadXLSXSafe: async () => ({
    utils: {
      book_new: () => ({ Sheets: {}, SheetNames: [] }),
      aoa_to_sheet: (rows) => {
        const sheet = { __aoa: rows }
        return sheet
      },
      book_append_sheet: (wb, sheet, name) => {
        capture.sheets.push({ name, rows: sheet.__aoa })
        wb.Sheets[name] = sheet
        wb.SheetNames.push(name)
      },
      encode_cell: ({ r, c }) => `${String.fromCharCode(65 + c)}${r + 1}`
    },
    writeFile: () => {}
  })
}))

import CORList from '../components/cor/CORList'

describe('CORList Excel export: period dates in LA timezone', () => {
  beforeAll(() => {
    // Pin the timezone override so a UTC-only CI does not silently pass
    // a reverted fix by rendering '2026-12-01' as itself.
    expect(new Date('2026-12-01').toLocaleDateString('en-US')).toBe('11/30/2026')
  })

  beforeEach(() => {
    capture.sheets = []
    mockDb.getCORs.mockResolvedValue([
      {
        id: 'cor-1',
        cor_number: 'COR-001',
        title: 'Added demo',
        scope_of_work: 'Extra floor demo',
        status: 'approved',
        cor_total: 125000,
        created_at: '2026-11-30T20:00:00Z',
        submitted_at: '2026-12-01T18:00:00Z',
        approved_at: '2026-12-02T18:00:00Z',
        approved_by_name: 'Alex',
        period_start: '2026-12-01',
        period_end: '2026-12-05',
        area: { name: 'Level 3' }
      }
    ])
    mockDb.getCORStats.mockResolvedValue(null)
    mockDb.subscribeToCORs.mockReturnValue(null)
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('writes Work Period dates as the foreman\'s local calendar day, not the UTC day', async () => {
    render(
      <CORList
        project={{ id: 'p1', name: 'Tower A', contract_value: 500000 }}
        company={{ id: 'c1', name: 'Acme' }}
        areas={[]}
        onShowToast={vi.fn()}
        onViewCOR={vi.fn()}
        onEditCOR={vi.fn()}
        onCreateCOR={vi.fn()}
      />
    )

    await screen.findByText('Added demo')

    // Open the export menu, then choose Excel
    fireEvent.click(screen.getByRole('button', { name: /Export/i }))
    fireEvent.click(screen.getByRole('button', { name: /Export as Excel/i }))

    await waitFor(() => {
      expect(capture.sheets.some(s => s.name === 'COR Details')).toBe(true)
    })

    const detail = capture.sheets.find(s => s.name === 'COR Details')
    // Headers in row 0; the COR row is row 1
    // Columns: COR#, Title, Description, Amount, Status, Created, Submitted,
    //          Approved, ApprovedBy, Work Period Start, Work Period End, Area
    const row = detail.rows[1]
    const periodStart = row[9]
    const periodEnd = row[10]

    expect(periodStart).toBe('12/1/2026')
    expect(periodEnd).toBe('12/5/2026')
    expect(periodStart).not.toBe('11/30/2026')
    expect(periodEnd).not.toBe('12/4/2026')
  })
})
