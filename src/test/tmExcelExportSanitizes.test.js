import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Regression for the T&M Excel export formula-injection gap. CORList and
// CORLog wrap every user-controlled string with sanitizeExcelCell (imported
// as `xs`) before pushing it into a workbook cell, so a worker name or
// scope note that starts with = + - @ TAB or CR cannot smuggle a formula
// into the downloaded .xlsx. TMList.exportToExcel used to write
// worker.name, worker.role, item.custom_name, item.custom_category,
// item.unit, ticket.status and ticket.notes straight through, which gave
// anyone with crew-edit access a WEBSERVICE/HYPERLINK exfiltration path on
// whoever opened the export.

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(resolve(here, '..', p), 'utf8')

describe('TMList Excel export sanitization', () => {
  const src = read('components/TMList.jsx')

  it('imports sanitizeExcelCell from safeXlsx', () => {
    expect(src).toMatch(/sanitizeExcelCell\s+as\s+xs/)
  })

  it('wraps every user-controlled workers-sheet cell with xs()', () => {
    expect(src).toMatch(/'Worker Name':\s*xs\(worker\.name\)/)
    expect(src).toMatch(/'Role':\s*xs\(worker\.role\s*\|\|\s*'Laborer'\)/)
  })

  it('wraps every user-controlled items-sheet cell with xs()', () => {
    expect(src).toMatch(/'Category':\s*xs\(category\)/)
    expect(src).toMatch(/'Item':\s*xs\(itemName\)/)
    expect(src).toMatch(/'Unit':\s*xs\(unit\)/)
  })

  it('wraps the summary-sheet status and notes with xs()', () => {
    // Status appears in all three sheets; every occurrence must be wrapped.
    const statusLines = src.match(/'Status':[^\n]+/g) || []
    expect(statusLines.length).toBeGreaterThan(0)
    for (const line of statusLines) {
      expect(line).toMatch(/xs\(ticketStatus\)/)
    }
    expect(src).toMatch(/'Notes':\s*xs\(ticket\.notes\s*\|\|\s*''\)/)
  })
})
