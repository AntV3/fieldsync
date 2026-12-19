import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getLocalDateString } from '../lib/utils'

// corOps.addProjectCost defaults cost_date with the UTC day when a caller
// omits one. UI (AddCostModal) always fills the picker, so the fallback is
// rarely reached today, but offline-sync reducers and future programmatic
// callers hit it. The rest of the financial pipeline reads cost_date through
// parseLocalDate; writing the UTC day shifts late-PST rows into tomorrow's
// Financial Trend bucket.

vi.mock('../lib/supabaseClient', () => ({
  supabase: null,
  isSupabaseConfigured: false
}))

describe('corOps.addProjectCost cost_date fallback', () => {
  let corOps

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.resetModules()
    localStorage.clear?.()
    const mod = await import('../lib/corOps')
    corOps = mod.corOps
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear?.()
  })

  it('defaults cost_date to the local calendar day when none is supplied', async () => {
    // 01:30 UTC on 2026-11-21 — still 2026-11-20 in any west-of-UTC timezone.
    vi.setSystemTime(new Date('2026-11-21T01:30:00.000Z'))

    const saved = await corOps.addProjectCost('p1', 'c1', {
      category: 'materials',
      description: 'Lumber',
      amount: 125.5
      // no cost_date — exercise the fallback
    })

    expect(saved.cost_date).toBe(getLocalDateString(new Date()))
  })

  it('does not stamp the UTC day when the local day is behind UTC', async () => {
    // Simulate PST (UTC-8): 01:30 UTC on 2026-11-21 is 17:30 PST on 2026-11-20.
    vi.setSystemTime(new Date('2026-11-21T01:30:00.000Z'))
    vi.spyOn(Date.prototype, 'getFullYear').mockReturnValue(2026)
    vi.spyOn(Date.prototype, 'getMonth').mockReturnValue(10) // November
    vi.spyOn(Date.prototype, 'getDate').mockReturnValue(20)

    const saved = await corOps.addProjectCost('p1', 'c1', {
      category: 'materials',
      description: 'Lumber',
      amount: 125.5
    })

    expect(saved.cost_date).toBe('2026-11-20')
    expect(saved.cost_date).not.toBe('2026-11-21')
  })

  it('passes a caller-supplied cost_date through verbatim', async () => {
    vi.setSystemTime(new Date('2026-11-21T01:30:00.000Z'))

    const saved = await corOps.addProjectCost('p1', 'c1', {
      category: 'materials',
      description: 'Lumber',
      amount: 125.5,
      cost_date: '2026-10-15'
    })

    expect(saved.cost_date).toBe('2026-10-15')
  })
})
