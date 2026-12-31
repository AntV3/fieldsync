import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Regression gate for CORList.jsx's Excel export. The Summary and Detail
// sheets already wrap every user-entered string through sanitizeExcelCell
// (xs), but the per-status "Approved CORs" / "Pending CORs" breakdown
// sheets are built from a separate aoa_to_sheet call and must wrap the
// free-form cor_number and title columns too. A leading = + - @ TAB or CR
// in either field would otherwise be evaluated as a formula when the
// office opens the workbook (=HYPERLINK / =WEBSERVICE exfiltrate sibling
// row cells).
const here = dirname(fileURLToPath(import.meta.url))
const corListSrc = readFileSync(
  resolve(here, '..', 'components', 'cor', 'CORList.jsx'),
  'utf8'
)

describe('CORList.jsx Excel status-breakdown sheets', () => {
  it('imports sanitizeExcelCell as xs from safeXlsx', () => {
    expect(corListSrc).toMatch(
      /sanitizeExcelCell:\s*xs\s*\}\s*=\s*await import\(['"][^'"]*safeXlsx['"]\)/
    )
  })

  it('wraps cor_number in the status-breakdown rows', () => {
    const statusBlock = corListSrc.match(
      /statusSheets\.forEach[\s\S]*?XLSX\.utils\.book_append_sheet\(wb, ws, name\)/
    )
    expect(statusBlock, 'status-breakdown forEach block').toBeTruthy()
    expect(statusBlock[0]).toMatch(/xs\(\s*cor\.cor_number\b/)
    // And must NOT contain a raw cor.cor_number row entry (no xs wrap).
    expect(statusBlock[0]).not.toMatch(/^\s*cor\.cor_number\s*\|\|/m)
  })

  it('wraps title in the status-breakdown rows', () => {
    const statusBlock = corListSrc.match(
      /statusSheets\.forEach[\s\S]*?XLSX\.utils\.book_append_sheet\(wb, ws, name\)/
    )
    expect(statusBlock, 'status-breakdown forEach block').toBeTruthy()
    expect(statusBlock[0]).toMatch(/xs\(\s*cor\.title\b/)
    expect(statusBlock[0]).not.toMatch(/^\s*cor\.title\s*\|\|/m)
  })
})
