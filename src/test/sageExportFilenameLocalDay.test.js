import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// SageExport modal stamped the UTC calendar day on the Sage 300 CSV filename
// (Sage300_JobCost_<job>_<today>.csv). A download triggered after local
// midnight-west-of-UTC landed in tomorrow's folder on the office drive and
// misaligned the Sage import period.
//
// Sister PR #412 fixed all the other list-level exports (TM, COR, daily,
// injury, financial, field-document, library sage). SageExport.jsx was
// missed because it is a one-off modal under components/billing/ rather than
// a list toolbar.

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(resolve(here, '..', p), 'utf8')

describe('SageExport filename uses local day', () => {
  const src = read('components/billing/SageExport.jsx')

  it('does not derive the filename date from toISOString', () => {
    expect(src).not.toMatch(/new Date\(\)\.toISOString\(\)\.split\(['"]T['"]\)\[0\]/)
    expect(src).not.toMatch(/new Date\(\)\.toISOString\(\)\.slice\(0,\s*10\)/)
  })

  it('imports and uses getLocalDateString for the filename stamp', () => {
    expect(src).toMatch(/import \{ getLocalDateString \} from '\.\.\/\.\.\/lib\/utils'/)
    // The `today` variable that composes the Sage300_<...>_<today>.csv name.
    expect(src).toMatch(/const today\s*=\s*getLocalDateString\(\)/)
  })
})
