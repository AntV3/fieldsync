import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// ---------------------------------------------------------------------------
// TMList: both call sites that render ticket.work_date as a local date.
//
//   1. The signature-link modal's documentTitle (lands in the email subject
//      and body sent to the client).
//   2. The "Link to Change Order" confirmation modal's subtitle (office-side
//      preview before the office picks a COR).
//
// Both previously went through `new Date(ticket.work_date).toLocaleDateString()`.
// `t_and_m_tickets.work_date` is a DATE column (bare 'YYYY-MM-DD'), which
// `new Date()` parses as UTC midnight. In every negative-UTC zone this drops
// one calendar day — PST-5pm-on-the-5th prints as the 4th.
// ---------------------------------------------------------------------------

process.env.TZ = 'America/Los_Angeles'

const mocks = vi.hoisted(() => ({
  db: {
    getTMTicketsPaginated: vi.fn(),
    isTicketEditable: vi.fn(),
    getTicketImportStatus: vi.fn(),
    getAllLaborClassRates: vi.fn(),
    subscribeToTMTickets: vi.fn(),
    unsubscribe: vi.fn(),
    resolvePhotoUrls: vi.fn(),
    getAssignableCORs: vi.fn()
  }
}))

vi.mock('../lib/supabase', () => ({
  db: mocks.db,
  supabase: {},
  isSupabaseConfigured: false
}))
vi.mock('../lib/BrandingContext', () => ({ useBranding: () => ({ branding: {} }) }))
vi.mock('../lib/pdfBranding', () => ({
  resolvePrimaryColor: vi.fn(),
  loadBrandLogo: vi.fn(),
  drawDocumentHeader: vi.fn(),
  drawContinuationAccent: vi.fn(),
  applyDocumentFooters: vi.fn()
}))
vi.mock('../lib/financialExport', () => ({ exportTMTicketsCSV: vi.fn() }))
vi.mock('../lib/safeXlsx', () => ({ loadXLSXSafe: vi.fn(), sanitizeExcelCell: (v) => v }))
// Expose documentTitle so the test can assert on the exact string the client
// will see in their signature-request email.
vi.mock('../components/SignatureLinkGenerator', () => ({
  default: ({ documentTitle }) => (
    <div data-testid="signature-link-generator">{documentTitle}</div>
  )
}))
vi.mock('../components/tm/TMDashboard', () => ({
  default: () => <div data-testid="tm-dashboard" />
}))

import TMList from '../components/TMList'

const VIEW_KEY = 'fieldsync-tm-default-view'

const makeTicket = (overrides = {}) => ({
  id: 't-1',
  project_id: 'p-1',
  work_date: '2026-12-05',
  ce_pco_number: null,
  notes: '',
  status: 'foreman_signed',
  foreman_signature_data: 'sig',
  change_order_value: null,
  assigned_cor_id: null,
  photos: [],
  t_and_m_workers: [],
  t_and_m_items: [],
  ...overrides
})

const project = { id: 'p-1', name: 'Tower A' }
const company = { id: 'c-1' }

beforeAll(() => {
  // Guard the override — if vitest ever runs this file outside PST the test
  // would silently pass under the original bug. A UTC runner would see
  // `new Date('2026-12-05').toLocaleDateString('en-US')` resolve to
  // '12/5/2026' and never catch the regression.
  expect(new Date('2026-12-05').toLocaleDateString('en-US')).toBe('12/4/2026')
})

// Pin "today" to the day after the fixture so the list's default
// last-7-days view still shows the ticket whenever the suite runs.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
  vi.setSystemTime(new Date('2026-12-06T12:00:00'))
})
afterAll(() => {
  vi.useRealTimers()
})

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  localStorage.setItem(VIEW_KEY, 'list')
  mocks.db.isTicketEditable.mockResolvedValue({ editable: true })
  mocks.db.getTicketImportStatus.mockResolvedValue({ import_status: 'completed' })
  mocks.db.getAllLaborClassRates.mockResolvedValue([])
  mocks.db.subscribeToTMTickets.mockReturnValue({ id: 'sub' })
  mocks.db.resolvePhotoUrls.mockResolvedValue([])
  mocks.db.getAssignableCORs.mockResolvedValue([])
})

const serveTickets = (all) => {
  mocks.db.getTMTicketsPaginated.mockImplementation(async (_projectId, { status } = {}) => {
    const wanted = status ? [].concat(status) : null
    const tickets = wanted ? all.filter(t => wanted.includes(t.status)) : all
    return { tickets, hasMore: false, totalCount: tickets.length }
  })
}

describe('TMList renders work_date as a local date, not UTC', () => {
  it('the signature-link email title shows the foreman\'s calendar day, not UTC-1', async () => {
    const ticket = makeTicket({ work_date: '2026-12-05', ce_pco_number: 'CE-42' })
    serveTickets([ticket])
    render(<TMList project={project} company={company} onShowToast={vi.fn()} />)

    fireEvent.click(await screen.findByRole('tab', { name: /To review/ }))
    const card = await screen.findByRole('article')
    fireEvent.click(within(card).getByRole('button', { name: 'Expand ticket details' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Get signature link for this ticket' }))

    const generator = await screen.findByTestId('signature-link-generator')
    // The client's email subject is built from this title. It must read as
    // the office's local calendar day ('12/5/2026' in PST), not '12/4/2026'.
    expect(generator).toHaveTextContent('Time & Material Ticket - 12/5/2026 (CE-42)')
    expect(generator).not.toHaveTextContent('12/4/2026')
  })

  it('the "Link to Change Order" confirmation modal shows the local date', async () => {
    const ticket = makeTicket({ work_date: '2026-12-05', status: 'approved', client_signature_data: 'sig', assigned_cor_id: null })
    serveTickets([ticket])
    render(<TMList project={project} company={company} onShowToast={vi.fn()} />)

    const card = await screen.findByRole('article')
    fireEvent.click(within(card).getByRole('button', { name: 'Expand ticket details' }))
    fireEvent.click(within(card).getByRole('button', { name: 'Link to Change Order' }))

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Link Ticket to Change Order' })).toBeInTheDocument())
    const modal = screen.getByRole('heading', { name: 'Link Ticket to Change Order' }).closest('.modal')
    expect(within(modal).getByText('12/5/2026')).toBeInTheDocument()
    expect(within(modal).queryByText('12/4/2026')).toBeNull()
  })
})
