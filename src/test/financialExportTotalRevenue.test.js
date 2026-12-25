/**
 * Regression: exportProjectFinancials double-counted the project's
 * contract value against its earned revenue in the CSV Summary.
 *
 * Before the fix, "Original Contract Value" and "Earned Revenue (Progress)"
 * were both tagged category='Revenue' and both flowed into Total Revenue.
 * Earned revenue is a *subset* of contract value, so a $100k contract at
 * 60% progress printed Total Revenue = $100k + $60k = $160k. Gross Profit
 * and Margin % followed the inflated Total Revenue, producing an
 * executive-facing CSV that overstated project profitability on every
 * in-flight job.
 *
 * Fix: tag the Original Contract Value row category='Contract' so it
 * stays in the CSV but the Summary's Total Revenue reduce sees only the
 * Earned Revenue + approved COR rows.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest'

import { exportProjectFinancials } from '../lib/financialExport'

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

function parseCsvLines(content) {
  return content.split('\n').map(line => line.split(','))
}

function findSummaryAmount(lines, label) {
  const row = lines.find(cols => cols[0] === 'Summary' && cols[1] === label)
  return row ? row[2] : null
}

describe('exportProjectFinancials Summary math', () => {
  let hook
  beforeEach(() => { hook = captureDownload() })
  afterEach(() => { hook.restore() })

  it('Total Revenue excludes contract value: earned + approved CORs only', () => {
    const project = { name: 'Project', contract_value: 100000, start_date: '2026-01-01' }
    const financialData = {
      earnedRevenue: 60000,
      approvedCORs: null,
      laborByDate: [{ date: '2026-12-01', cost: 40000 }],
      customCosts: null
    }
    exportProjectFinancials(project, financialData)

    const lines = parseCsvLines(hook.captured.content)
    // Contract Value row is still emitted (CSV transparency), just tagged 'Contract'.
    const contractRow = lines.find(cols => cols[1] === 'Original Contract Value')
    expect(contractRow).toBeTruthy()
    expect(contractRow[0]).toBe('Contract')

    // Total Revenue = earnedRevenue only (60000), NOT 160000.
    expect(findSummaryAmount(lines, 'Total Revenue')).toBe('60000')
    // Total Costs = 40000.
    expect(findSummaryAmount(lines, 'Total Costs')).toBe('40000')
    // Gross Profit = 60000 - 40000 = 20000 (not 160000 - 40000 = 120000).
    expect(findSummaryAmount(lines, 'Gross Profit')).toBe('20000')
    // Margin % = 20000 / 60000 = 33.3% (not 120000/160000 = 75%).
    expect(findSummaryAmount(lines, 'Margin %')).toBe('33.3%')
  })

  it('Total Revenue adds approved CORs to earned revenue, still excludes contract value', () => {
    const project = { name: 'Project', contract_value: 100000, start_date: '2026-01-01' }
    const financialData = {
      earnedRevenue: 60000,
      // cor_total is stored in cents, the export divides by 100.
      approvedCORs: [
        { cor_number: 'COR-1', title: 'Added scope', cor_total: 1500000, approved_at: '2026-12-10T12:00:00Z' }
      ],
      laborByDate: null,
      customCosts: null
    }
    exportProjectFinancials(project, financialData)

    const lines = parseCsvLines(hook.captured.content)
    // 60000 earned + 15000 COR = 75000 (contract value's 100000 excluded).
    expect(findSummaryAmount(lines, 'Total Revenue')).toBe('75000')
  })

  it('Original Contract Value remains in the CSV for GC transparency', () => {
    const project = { name: 'Project', contract_value: 250000, start_date: '2026-01-01' }
    exportProjectFinancials(project, { earnedRevenue: 0 })

    const lines = parseCsvLines(hook.captured.content)
    const contractRow = lines.find(cols => cols[1] === 'Original Contract Value')
    expect(contractRow).toBeTruthy()
    // The amount column is still the contract value so the reader can see it.
    expect(contractRow[2]).toBe('250000')
  })
})
