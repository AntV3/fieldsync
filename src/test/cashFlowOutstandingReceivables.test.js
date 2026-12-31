/**
 * Cash-flow "Outstanding" receivables read the live invoices table.
 *
 * Regression guard for the health-check finding: projectReceivables()
 * filtered on invoice statuses that the invoices CHECK constraint never
 * produces ("pending" | "overdue" — allowed values are
 * draft|sent|partial|paid|void), and summed `inv.amount` (no such column —
 * the schema stores `total` and `amount_paid` as INTEGER cents).
 *
 * The result was a silent $0 for `receivables.totalOutstanding` and
 * `receivables.overdueAmount`, which the Cash Flow dashboard card renders
 * directly (CashFlowChart.jsx — "Outstanding" / "Overdue").
 *
 * All sent/partial invoices must now contribute (total - amount_paid) / 100
 * dollars to the outstanding total, and those past their due_date must roll
 * into overdueAmount.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { projectReceivables, CASH_FLOW_CONFIG } from '../lib/cashFlowCalculations'

describe('projectReceivables outstanding receivables', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-06-15T12:00:00.000Z'))
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('sums sent invoices in dollars from the cents-valued total/amount_paid columns', () => {
    const invoices = [
      // $5,000 sent, unpaid
      { id: 'a', status: 'sent', total: 500000, amount_paid: 0, invoice_date: '2026-06-01', due_date: '2026-07-01' },
      // $3,000 partial (paid $1,000, $2,000 remains)
      { id: 'b', status: 'partial', total: 300000, amount_paid: 100000, invoice_date: '2026-06-05', due_date: '2026-07-05' },
      // draft — not yet billed, must be excluded
      { id: 'c', status: 'draft', total: 999900, amount_paid: 0, invoice_date: '2026-06-10', due_date: '2026-07-10' },
      // paid — must be excluded even if amount_paid < total due to rounding
      { id: 'd', status: 'paid', total: 100000, amount_paid: 100000, invoice_date: '2026-05-01', due_date: '2026-06-01' },
      // void — must be excluded
      { id: 'e', status: 'void', total: 777700, amount_paid: 0, invoice_date: '2026-06-01', due_date: '2026-07-01' },
    ]
    const result = projectReceivables([], invoices, CASH_FLOW_CONFIG)
    expect(result.totalOutstanding).toBe(7000) // $5,000 + $2,000
    const ids = result.entries.filter(e => e.type === 'outstanding').map(e => e.projectId)
    expect(ids.length).toBe(2)
  })

  it('classifies invoices past due_date as overdue and rolls them into overdueAmount', () => {
    const invoices = [
      // due 10 days ago → overdue
      { id: 'a', status: 'sent', total: 400000, amount_paid: 0, invoice_date: '2026-05-01', due_date: '2026-06-05' },
      // due in 30 days → still pending
      { id: 'b', status: 'sent', total: 250000, amount_paid: 0, invoice_date: '2026-06-01', due_date: '2026-07-15' },
    ]
    const result = projectReceivables([], invoices, CASH_FLOW_CONFIG)
    expect(result.totalOutstanding).toBe(6500) // $4,000 + $2,500
    expect(result.overdueAmount).toBe(4000)    // only the past-due one
  })

  it('never emits an outstanding entry whose amount is $0', () => {
    // A sent invoice that has been fully paid but somehow still carries
    // status=sent (bad data) must not clutter the ledger with a $0 line.
    const invoices = [
      { id: 'a', status: 'sent', total: 100000, amount_paid: 100000, invoice_date: '2026-06-01', due_date: '2026-07-01' },
    ]
    const result = projectReceivables([], invoices, CASH_FLOW_CONFIG)
    expect(result.totalOutstanding).toBe(0)
    expect(result.entries.filter(e => e.type === 'outstanding')).toHaveLength(0)
  })
})
