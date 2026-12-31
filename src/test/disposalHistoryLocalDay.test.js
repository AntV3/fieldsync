/**
 * Regression: fieldOps disposal/truck-count history filters and the weekly
 * disposal rollup bucketed on UTC day instead of the local calendar day.
 *
 * disposal_loads.work_date and disposal_truck_counts.work_date are DATE
 * columns stamped with the device's local calendar day (same path as
 * crew_checkins / daily_reports, fixed in PR #390). Before this fix:
 *
 *   1. getDisposalLoadsHistory / getTruckCountHistory computed the
 *      .gte / .lte cutoffs with new Date().toISOString().split('T')[0] —
 *      the UTC day. Late PST evening (Dec 29 18:00 PST = Dec 30 02:00 UTC)
 *      the upper bound was "2026-12-30" — one day ahead of the local day
 *      the user is actually viewing, so a day east of UTC would be excluded
 *      at the opposite edge.
 *
 *   2. getWeeklyDisposalSummary bucketed each row's work_date with
 *      `const date = new Date(row.work_date)` (UTC midnight) and then
 *      called getDay() on it. In US timezones that reads the *previous*
 *      local day, so a Sunday work_date like "2026-11-15" (local Sunday)
 *      was bucketed under week-of-"2026-11-08" (one week early) because
 *      getDay() returned 6 for the Sat-at-16:00-PST reading of UTC midnight.
 *
 * Pin both: cutoffs and the week-key must be local YYYY-MM-DD, and the
 * per-row bucketing must read work_date as a local calendar day.
 *
 * The file forces TZ=America/Los_Angeles at module load so the UTC-day
 * drift is actually observable; if the host TZ were UTC the bug would be
 * invisible to any check that compares getLocalDateString() with
 * toISOString().split('T')[0].
 */

process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { supabaseClient } = vi.hoisted(() => ({
  supabaseClient: { from: vi.fn() }
}))

vi.mock('../lib/db/client', () => ({
  supabase: supabaseClient,
  isSupabaseConfigured: true,
  getClient: () => supabaseClient,
  getConnectionStatus: () => true,
  observe: { query: vi.fn(), error: vi.fn(), storage: vi.fn(), event: vi.fn(), activity: vi.fn() },
  cacheCrewCheckin: vi.fn(),
  cacheDailyReport: vi.fn(),
  getCachedDailyReport: vi.fn(),
  cacheMessage: vi.fn(),
  addPendingAction: vi.fn(),
  ACTION_TYPES: {},
  generateTempId: () => 'tmp-id',
  getLocalData: vi.fn(),
  setLocalData: vi.fn(),
  sanitizeFormData: (x) => x,
  sanitize: { object: (x) => x, text: (x) => x }
}))

import { fieldOps } from '../lib/db/fieldOps'

function makeSupabaseBuilder(rows) {
  // Record every chained call so tests can assert on cutoffs.
  const calls = { gte: [], lte: [] }
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    gte: vi.fn((col, val) => { calls.gte.push({ col, val }); return builder }),
    lte: vi.fn((col, val) => { calls.lte.push({ col, val }); return builder }),
    order: vi.fn(() => Promise.resolve({ data: rows, error: null })),
    then: (resolve) => resolve({ data: rows, error: null }),
  }
  return { builder, calls }
}

describe('disposal history & weekly rollup — local calendar day', () => {
  beforeEach(() => {
    supabaseClient.from.mockReset()
    // Nov 15 2026 17:00 PST = Nov 16 01:00 UTC. toISOString() says
    // "2026-11-16"; the device's local day is "2026-11-15". Fake timers are
    // scoped to Date only so other promise microtasks still run.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 10, 15, 17, 0, 0)) // Sun Nov 15 17:00 local
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('sanity: host TZ is PST so toISOString drifts one day past the local day', () => {
    expect(new Date().toISOString().split('T')[0]).toBe('2026-11-16')
    // Nov 15 2026 is a Sunday; getDay() = 0 locally
    expect(new Date().getDay()).toBe(0)
  })

  it('getDisposalLoadsHistory passes local YYYY-MM-DD cutoffs, not UTC', async () => {
    const { builder, calls } = makeSupabaseBuilder([])
    supabaseClient.from.mockReturnValue(builder)

    await fieldOps.getDisposalLoadsHistory('proj-1', 14)

    const workCutoffs = {
      gte: calls.gte.find(c => c.col === 'work_date')?.val,
      lte: calls.lte.find(c => c.col === 'work_date')?.val,
    }
    // The upper bound is TODAY in the user's local calendar day
    expect(workCutoffs.lte).toBe('2026-11-15')
    // And NOT the UTC-rolled-over day that would drift a disposal entry
    // stamped tomorrow into the user's current view
    expect(workCutoffs.lte).not.toBe('2026-11-16')
    // The 14-day lookback window anchors on local day too
    expect(workCutoffs.gte).toBe('2026-11-01')
  })

  it('getTruckCountHistory passes local YYYY-MM-DD cutoffs, not UTC', async () => {
    const { builder, calls } = makeSupabaseBuilder([])
    supabaseClient.from.mockReturnValue(builder)

    await fieldOps.getTruckCountHistory('proj-1', 7)

    const lte = calls.lte.find(c => c.col === 'work_date')?.val
    const gte = calls.gte.find(c => c.col === 'work_date')?.val
    expect(lte).toBe('2026-11-15')
    expect(lte).not.toBe('2026-11-16')
    expect(gte).toBe('2026-11-08')
  })

  it('getWeeklyDisposalSummary buckets a Sunday work_date into its own week, not the prior one', async () => {
    // Four rows: Sun Nov 15 (two load types) and the following Monday Nov 16.
    // In the pre-fix bucketing the Nov 15 rows parsed as UTC-midnight Nov 15,
    // which is Sat Nov 14 16:00 PST — getDay() = 6 — so the row joined the
    // "week starting Nov 8" bucket, one week too early, and Nov 16 (Mon, local
    // getDay()=1) started a brand-new week of its own. The post-fix code
    // parses the DATE string as local midnight, so Nov 15 is correctly a
    // Sunday (getDay()=0) and Nov 16 lands in the same week.
    const rows = [
      { work_date: '2026-11-15', load_type: 'concrete', load_count: 3 },
      { work_date: '2026-11-15', load_type: 'trash', load_count: 1 },
      { work_date: '2026-11-16', load_type: 'concrete', load_count: 2 },
    ]
    const { builder } = makeSupabaseBuilder(rows)
    supabaseClient.from.mockReturnValue(builder)

    const weekly = await fieldOps.getWeeklyDisposalSummary('proj-1', 4)

    // Both days land in a single week whose Sunday is Nov 15
    expect(weekly).toHaveLength(1)
    expect(weekly[0].week).toBe('2026-11-15')
    // And no stray "2026-11-08" week carrying only the Sunday rows
    expect(weekly.some(w => w.week === '2026-11-08')).toBe(false)

    expect(weekly[0].concrete).toBe(5)
    expect(weekly[0].trash).toBe(1)
  })
})
