/**
 * Regression — getCachedCrewCheckin used
 *   new Date().toISOString().split('T')[0]
 * to look up "today's" crew check-in. check_in_date is the device's LOCAL
 * calendar day (see fieldOps.saveCrewCheckin), so comparing against a UTC
 * day dropped today's cached row late in the day for US-timezone foremen.
 * The field session then couldn't find the day's crew list and either
 * prompted a duplicate check-in or showed "no check-in yet."
 *
 * Pin America/Los_Angeles so the drift is observable; under UTC the whole
 * bug class is invisible and the test would pass vacuously.
 */

process.env.TZ = 'America/Los_Angeles'

import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

let om

beforeEach(async () => {
  globalThis.indexedDB = new IDBFactory()
  vi.resetModules()
  om = await import('../lib/offlineManager')
})

afterEach(() => {
  vi.useRealTimers()
})

describe('getCachedCrewCheckin — local calendar day', () => {
  it('finds a row whose check_in_date is today in LOCAL time even after UTC midnight', async () => {
    // Wall clock: Dec 8 2026, 20:00 PST → UTC 2026-12-09T04:00:00Z. The
    // foreman's app already stamped check_in_date = "2026-12-08"; the UTC
    // split would have looked for "2026-12-09" and found nothing.
    // Only fake the Date; faking timers would block fake-indexeddb.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T04:00:00Z'))

    await om.cacheCrewCheckin({
      id: 'ck1',
      project_id: 'p1',
      company_id: 'c1',
      check_in_date: '2026-12-08',
      workers: [{ name: 'Alice' }, { name: 'Bob' }]
    })

    const row = await om.getCachedCrewCheckin('p1')
    expect(row).not.toBeNull()
    expect(row.check_in_date).toBe('2026-12-08')
    expect(row.workers).toHaveLength(2)
  })

  it('still returns null when no row exists for today, even in the UTC-rollover window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T04:00:00Z'))

    // Only yesterday's row cached; getCachedCrewCheckin should return null.
    await om.cacheCrewCheckin({
      id: 'ck-old',
      project_id: 'p1',
      company_id: 'c1',
      check_in_date: '2026-12-07',
      workers: [{ name: 'Yesterday' }]
    })

    const row = await om.getCachedCrewCheckin('p1')
    expect(row).toBeNull()
  })
})
