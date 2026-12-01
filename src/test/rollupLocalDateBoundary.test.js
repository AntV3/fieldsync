/**
 * Regression tests for the dashboard-rollup UTC-day drift.
 *
 * Covers three sites that compared a stored DATE column against
 * `new Date().toISOString().split('T')[0]`. That returns the UTC day,
 * which in late-afternoon PST is already tomorrow. The symptoms
 * shipped on main:
 *   - `rfiOps.getRFISummary`      overdue tile flipped 7-8 hours early
 *   - `submittalOps.getSubmittalSummary`  same
 *   - `ForemanMetrics` 7/30-day window + crew-history iteration +
 *     report-streak all shift by one calendar day
 *
 * All three now route through `getLocalDateString()` from `src/lib/utils`.
 */
import { readFileSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const __dirname = dirname(fileURLToPath(import.meta.url))
const read = (rel) => readFileSync(resolve(__dirname, rel), 'utf8')

const UTC_ANTI_PATTERN = /new Date\(\)\.toISOString\(\)\.split\(['"]T['"]\)\[0\]/
const ISO_SPLIT_ANY = /\.toISOString\(\)\.split\(['"]T['"]\)\[0\]/

describe('rollup local-date boundary — source regression', () => {
  it('rfiOps.getRFISummary uses getLocalDateString, not toISOString()', () => {
    const src = read('../lib/db/rfiOps.js')
    expect(src).toMatch(/import \{ getLocalDateString \} from '\.\.\/utils'/)
    // the summary function should not re-introduce the UTC-day read
    const summary = src.slice(src.indexOf('getRFISummary'))
    expect(summary).not.toMatch(UTC_ANTI_PATTERN)
    expect(summary).toMatch(/const today = getLocalDateString\(\)/)
  })

  it('submittalOps.getSubmittalSummary uses getLocalDateString, not toISOString()', () => {
    const src = read('../lib/db/submittalOps.js')
    expect(src).toMatch(/import \{ getLocalDateString \} from '\.\.\/utils'/)
    const summary = src.slice(src.indexOf('getSubmittalSummary'))
    expect(summary).not.toMatch(UTC_ANTI_PATTERN)
    expect(summary).toMatch(/const today = getLocalDateString\(\)/)
  })

  it('ForemanMetrics drops every toISOString().split date-key path', () => {
    const src = read('../components/ForemanMetrics.jsx')
    expect(src).toMatch(/import \{ getLocalDateString \} from '\.\.\/lib\/utils'/)
    // every call site must now go through the helper
    expect(src).not.toMatch(ISO_SPLIT_ANY)
    expect(src).toMatch(/const startStr = getLocalDateString\(startDate\)/)
    expect(src).toMatch(/dateStr: getLocalDateString\(currentDate\)/)
    expect(src).toMatch(/const dateStr = getLocalDateString\(checkDate\)/)
  })
})

/**
 * Behavioural tests: mock `getLocalDateString` so the summary sees a known
 * local "today" and confirm the overdue count filters against *that* value,
 * not the UTC day.
 */
vi.mock('../lib/utils', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...actual, getLocalDateString: vi.fn(() => '2026-11-30') }
})

vi.mock('../lib/db/client', () => {
  const chain = {
    select: vi.fn(() => chain),
    eq: vi.fn(() => chain),
    order: vi.fn(() => chain),
    limit: vi.fn(() => chain)
  }
  const client = { from: vi.fn(() => chain) }
  return {
    __esModule: true,
    isSupabaseConfigured: true,
    observe: (_label, fn) => fn(),
    getClient: () => client,
    supabase: client,
    sanitize: { object: (o) => o, text: (s) => s },
    __setRows(rows) {
      // the tests await the chain itself — override its then to resolve with rows
      chain.then = (resolveFn) => {
        const value = { data: rows, error: null }
        return Promise.resolve(resolveFn(value))
      }
    }
  }
})

describe('rollup local-date boundary — behavioural', () => {
  let rfiOps, submittalOps, utils, client

  beforeEach(async () => {
    vi.resetModules()
    utils = await import('../lib/utils')
    client = await import('../lib/db/client')
    rfiOps = (await import('../lib/db/rfiOps')).rfiOps
    submittalOps = (await import('../lib/db/submittalOps')).submittalOps
    utils.getLocalDateString.mockReset()
    utils.getLocalDateString.mockReturnValue('2026-11-30')
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('getRFISummary counts an open RFI due today as not-yet-overdue', async () => {
    client.__setRows([
      { id: 'r1', status: 'open', due_date: '2026-11-30' }, // due today, not overdue
      { id: 'r2', status: 'open', due_date: '2026-11-29' }, // overdue
      { id: 'r3', status: 'draft', due_date: '2026-11-28' }, // overdue
      { id: 'r4', status: 'answered', due_date: '2026-11-01' } // closed, ignored
    ])

    const summary = await rfiOps.getRFISummary('p1')
    expect(utils.getLocalDateString).toHaveBeenCalled()
    expect(summary.total).toBe(4)
    expect(summary.overdue).toBe(2) // r2 and r3, NOT r1 (due today is still on time)
  })

  it('getSubmittalSummary counts an open submittal required today as not-yet-overdue', async () => {
    client.__setRows([
      { id: 's1', status: 'under_review', required_date: '2026-11-30' },
      { id: 's2', status: 'submitted', required_date: '2026-11-29' },
      { id: 's3', status: 'draft', required_date: '2026-11-28' },
      { id: 's4', status: 'approved', required_date: '2026-11-01' }
    ])

    const summary = await submittalOps.getSubmittalSummary('p1')
    expect(utils.getLocalDateString).toHaveBeenCalled()
    expect(summary.total).toBe(4)
    expect(summary.overdue).toBe(2)
  })
})
