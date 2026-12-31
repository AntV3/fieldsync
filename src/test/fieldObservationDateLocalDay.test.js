/**
 * fieldObservationOps.addFieldObservation must stamp observation_date in the
 * foreman's LOCAL calendar day, not the UTC day.
 *
 * Regression guard for the health-check finding:
 *   const now = observedAt || new Date().toISOString()
 *   const observationDate = now.split('T')[0]   // UTC day
 *
 * In every US timezone the UTC day rolls forward 4-8 h before local midnight,
 * so an observation logged at 18:00 PST (02:00 UTC next day) was bucketed on
 * TOMORROW's date. The field-side grouping in FieldObservations.jsx,
 * the office FieldObservationsList filters/groupings, and the unique-day
 * count in the Field Observations PDF (fieldObservationsPdfGenerator.js)
 * all read that DATE column verbatim, so late-afternoon observations
 * appeared on the wrong local day across every surface.
 *
 * The DB default (NOW() AT TIME ZONE 'utc')::DATE never fires because the
 * client always provides observation_date, so the fix is purely client-side.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getLocalDateString } from '../lib/utils'

vi.mock('../lib/supabaseClient', () => ({
  supabase: null,
  isSupabaseConfigured: true
}))

describe('fieldObservationOps.addFieldObservation observation_date timezone', () => {
  let fieldObservationOps
  let captured

  beforeEach(async () => {
    captured = null
    vi.resetModules()

    vi.doMock('../lib/db/client', async () => {
      const actual = await vi.importActual('../lib/db/client')
      return {
        ...actual,
        isSupabaseConfigured: true,
        getClient: () => ({
          from() {
            return {
              insert(row) {
                captured = row
                return {
                  select() {
                    return {
                      single: async () => ({ data: { id: 'obs-1', ...row }, error: null })
                    }
                  }
                }
              }
            }
          }
        })
      }
    })

    const mod = await import('../lib/db/fieldObservationOps')
    fieldObservationOps = mod.fieldObservationOps
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.doUnmock('../lib/db/client')
  })

  it('stamps observation_date on the local calendar day', async () => {
    // 2026-12-05 at 01:15 UTC == 2026-12-04 at 17:15 PST.
    // The broken code (now.split('T')[0]) stamped '2026-12-05' here.
    vi.useFakeTimers()
    const latePst = new Date('2026-12-05T01:15:00.000Z')
    vi.setSystemTime(latePst)
    vi.spyOn(Date.prototype, 'getFullYear').mockReturnValue(2026)
    vi.spyOn(Date.prototype, 'getMonth').mockReturnValue(11) // December (0-indexed)
    vi.spyOn(Date.prototype, 'getDate').mockReturnValue(4)

    await fieldObservationOps.addFieldObservation('proj-1', 'co-1', {
      description: 'North wall pour complete'
    })

    expect(captured).toBeTruthy()
    expect(captured.observation_date).toBe('2026-12-04')
    expect(captured.observation_date).not.toBe('2026-12-05')
  })

  it('derives observation_date from a caller-supplied observedAt as a local day', async () => {
    // 01:30 UTC on 2026-11-21 == 17:30 PST on 2026-11-20.
    vi.spyOn(Date.prototype, 'getFullYear').mockReturnValue(2026)
    vi.spyOn(Date.prototype, 'getMonth').mockReturnValue(10) // November
    vi.spyOn(Date.prototype, 'getDate').mockReturnValue(20)

    await fieldObservationOps.addFieldObservation('proj-1', 'co-1', {
      description: 'South wall inspection',
      observedAt: '2026-11-21T01:30:00.000Z'
    })

    expect(captured.observation_date).toBe('2026-11-20')
    // observed_at is the raw timestamp; the fix only affects the DATE column.
    expect(captured.observed_at).toBe('2026-11-21T01:30:00.000Z')
  })

  it('uses the user local day when time matches that day in UTC too', async () => {
    // 2026-12-04 at 14:00 UTC — same calendar day in both PST and UTC.
    vi.useFakeTimers()
    const midday = new Date('2026-12-04T14:00:00.000Z')
    vi.setSystemTime(midday)

    await fieldObservationOps.addFieldObservation('proj-1', 'co-1', {
      description: 'Midday observation'
    })

    expect(captured.observation_date).toBe(getLocalDateString(midday))
  })
})
