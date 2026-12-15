/**
 * Regression — the Financial Trend chart's time series (`buildFinancialTimeSeries`)
 * used to split TIMESTAMPTZ values at 'T' to derive a chart bucket key, which gave
 * the UTC calendar day. For a US office user completing an area or saving a
 * `created_at`-only T&M ticket in the evening, that landed on *tomorrow's* bucket.
 *
 * This file pins America/Los_Angeles so the drift is observable; under UTC the
 * whole bug class is invisible and the test would pass vacuously.
 */

// Must run before any Date is observed in this file's scope.
process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect } from 'vitest'
import { buildFinancialTimeSeries } from '../lib/chartDataTransforms'

describe('buildFinancialTimeSeries — local day for TIMESTAMPTZ fields', () => {
  it('buckets area revenue on the local completion day, not the UTC day', () => {
    // Local LA wall clock: Dec 8 2026, 18:00 PST.  UTC: 2026-12-09T02:00:00Z.
    const localDay = '2026-12-08'
    const utcDay = '2026-12-09'
    const area = {
      id: 'a1',
      status: 'done',
      weight: 100,
      scheduled_value: 50000,
      updated_at: '2026-12-09T02:00:00+00:00'
    }
    const project = { contract_value: 50000 }

    const series = buildFinancialTimeSeries({}, project, [], null, [area], 0)
    const bucketed = series.find(d => d.dailyRevenue > 0)

    expect(bucketed, 'expected one revenue bucket').toBeDefined()
    expect(bucketed.date).toBe(localDay)
    expect(bucketed.date).not.toBe(utcDay)
    expect(bucketed.dailyRevenue).toBe(50000)
  })

  it('falls back to the local day of created_at when a T&M ticket has no work_date', () => {
    // Same wall clock: Dec 8 2026, 20:00 PST → UTC 2026-12-09T04:00:00Z.
    const ticket = {
      id: 't1',
      created_at: '2026-12-09T04:00:00+00:00',
      t_and_m_workers: [{ hours: 2, rate: 100 }]
    }
    const project = { contract_value: 0 }

    const series = buildFinancialTimeSeries({}, project, [ticket], null, [], 0)

    expect(series).toHaveLength(1)
    expect(series[0].date).toBe('2026-12-08')
    expect(series[0].dailyTM).toBe(200)
  })

  it('leaves work_date (a bare YYYY-MM-DD date column) unchanged', () => {
    // work_date is a Postgres DATE, not TIMESTAMPTZ — the fix must not touch it.
    const ticket = {
      id: 't2',
      work_date: '2026-12-08',
      created_at: '2026-12-09T04:00:00+00:00', // ignored because work_date wins
      t_and_m_workers: [{ hours: 1, rate: 100 }]
    }
    const series = buildFinancialTimeSeries({}, { contract_value: 0 }, [ticket], null, [], 0)

    expect(series).toHaveLength(1)
    expect(series[0].date).toBe('2026-12-08')
  })

  it('does not add a phantom tomorrow-UTC date to the chart', () => {
    // Office marks an area done at 18:00 PST on Dec 8; a labor cost was also
    // booked on the same local day. Before the fix, the chart grew a Dec-9
    // bucket (UTC day of updated_at) alongside the real Dec-8 labor bucket.
    const projectData = {
      laborByDate: [{ date: '2026-12-08', cost: 400 }]
    }
    const area = {
      id: 'a2',
      status: 'done',
      weight: 100,
      scheduled_value: 1000,
      updated_at: '2026-12-09T02:00:00+00:00'
    }

    const series = buildFinancialTimeSeries(projectData, { contract_value: 1000 }, [], null, [area], 0)
    const dates = series.map(d => d.date)

    expect(dates).toEqual(['2026-12-08'])
    expect(dates).not.toContain('2026-12-09')
  })
})

describe('buildFinancialTimeSeries — tmValue excludes non-billable T&M tickets', () => {
  it('drops rejected tickets from the T&M billing line (client disputed, never billed)', () => {
    const tickets = [
      {
        id: 'ok',
        work_date: '2026-12-08',
        status: 'approved',
        t_and_m_workers: [{ hours: 2, rate: 100 }]
      },
      {
        id: 'rej',
        work_date: '2026-12-08',
        status: 'rejected',
        t_and_m_workers: [{ hours: 10, rate: 100 }]
      }
    ]
    const series = buildFinancialTimeSeries({}, { contract_value: 0 }, tickets, null, [], 0)
    expect(series).toHaveLength(1)
    expect(series[0].dailyTM).toBe(200) // only the approved 2h × $100, not 12h × $100
    expect(series[0].tmValue).toBe(200)
  })

  it('drops tickets rolled into a COR so they are not double-billed against corValue', () => {
    // A $1,000 T&M ticket linked to an approved COR. The COR's
    // total_approved_value already contains that $1,000 — the chart's
    // separate tmValue line must not add it a second time.
    const tickets = [
      {
        id: 'linked',
        work_date: '2026-12-08',
        status: 'approved',
        assigned_cor_id: 'cor-1',
        t_and_m_workers: [{ hours: 10, rate: 100 }]
      }
    ]
    const corStats = { total_approved_value: 1000 }
    const series = buildFinancialTimeSeries({}, { contract_value: 0 }, tickets, corStats, [], 0)
    expect(series).toHaveLength(1)
    expect(series[0].tmValue).toBe(0)
    expect(series[0].corValue).toBe(1000)
  })

  it('still seeds the x-axis from a rejected or COR-linked ticket so neighboring buckets render', () => {
    // Guard against a regression where filtering ticket from tmByDate also
    // drops its date from the chart's x-axis coverage.
    const projectData = { laborByDate: [{ date: '2026-12-08', cost: 500 }] }
    const tickets = [
      {
        id: 'rej',
        work_date: '2026-12-08',
        status: 'rejected',
        t_and_m_workers: [{ hours: 10, rate: 100 }]
      }
    ]
    const series = buildFinancialTimeSeries(projectData, { contract_value: 0 }, tickets, null, [], 0)
    expect(series.map(d => d.date)).toEqual(['2026-12-08'])
    expect(series[0].dailyLabor).toBe(500)
    expect(series[0].dailyTM).toBe(0)
  })
})
