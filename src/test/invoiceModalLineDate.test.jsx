import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'

const { mockDb } = vi.hoisted(() => ({
  mockDb: {
    getNextInvoiceNumber: vi.fn(),
    createInvoice: vi.fn(),
    markItemsBilled: vi.fn()
  }
}))
vi.mock('../lib/supabase', () => ({ db: mockDb }))

// Force an evening-PST timezone so a UTC-midnight parse of a YYYY-MM-DD work_date
// resolves to the previous local day. This is where the original bug bit field users.
let originalTZ
beforeAll(() => {
  originalTZ = process.env.TZ
  process.env.TZ = 'America/Los_Angeles'
})
afterAll(() => {
  if (originalTZ === undefined) delete process.env.TZ
  else process.env.TZ = originalTZ
})

const InvoiceModal = (await import('../components/billing/InvoiceModal')).default

describe('InvoiceModal T&M line description date', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDb.getNextInvoiceNumber.mockResolvedValue('INV-0001')
    mockDb.createInvoice.mockResolvedValue({ id: 'inv1', invoice_number: 'INV-0001' })
    mockDb.markItemsBilled.mockResolvedValue()
  })

  it('reads work_date in the office user’s local calendar, not UTC', async () => {
    // Pin the TZ override: parsing a bare YYYY-MM-DD as UTC midnight renders as
    // the previous day in Los Angeles. If this assertion fails the test TZ did
    // not take effect and the regression below cannot discriminate bug from fix.
    expect(new Date('2026-11-15').toLocaleDateString('en-US')).toBe('11/14/2026')

    render(
      <InvoiceModal
        project={{ id: 'p1', general_contractor: 'Acme GC', address: '1 Main' }}
        company={{ id: 'c1' }}
        user={{ id: 'u1' }}
        selectedItems={{
          cors: [],
          tickets: [{ id: 't1', work_date: '2026-11-15', change_order_value: 100 }]
        }}
        onClose={() => {}}
        onSuccess={() => {}}
      />
    )

    await waitFor(() => expect(mockDb.getNextInvoiceNumber).toHaveBeenCalled())

    // Line item rendered in the modal: the foreman's local day, not UTC's.
    expect(await screen.findByText('Time & Material - 11/15/2026')).toBeInTheDocument()

    // And the persisted description that lands in invoice_items + the invoice PDF.
    fireEvent.click(screen.getByRole('button', { name: /create invoice/i }))
    await waitFor(() => expect(mockDb.createInvoice).toHaveBeenCalledTimes(1))
    const [, itemsData] = mockDb.createInvoice.mock.calls[0]
    expect(itemsData).toHaveLength(1)
    expect(itemsData[0].description).toBe('Time & Material - 11/15/2026')
    expect(itemsData[0].description).not.toContain('11/14/2026')
  })
})
