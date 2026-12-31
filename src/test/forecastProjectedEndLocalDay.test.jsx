/**
 * Regression — the dashboard "Projected End" / "Est. finish" tiles rendered
 * the forecast/EV date-only string with `new Date(str).toLocaleDateString(...)`.
 *
 * `forecastCalculations.calculateForecastSchedule` and
 * `earnedValueCalculations.calculateProjectedEndDate` return
 * `projected.toISOString().split('T')[0]` — the UTC calendar day. The UI then
 * parses that bare YYYY-MM-DD with `new Date(...)`, which the ECMAScript spec
 * reads as UTC midnight. In every negative-UTC-offset zone (every US
 * timezone) that lands a day earlier in local time, so the dashboard renders
 * "Jul 9" for a projection the forecast actually computed as "Jul 10".
 *
 * Same symptom for `schedule.plannedEnd` (passed through from
 * `projects.end_date`, a DATE column) and the shared `ProjectionCard`
 * date renderer fed by `useProjectAnalytics` (estimated completion and
 * planned completion).
 *
 * This file pins America/Los_Angeles so the drift is observable; under UTC
 * the whole bug class is invisible and every assertion would pass vacuously.
 */

// Must run before any Date is observed in this file's scope.
process.env.TZ = 'America/Los_Angeles'

import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import React from 'react'

import ForecastChart from '../components/charts/ForecastChart'
import { ProjectionsPanel } from '../components/dashboard/ProjectionCard'

// Recharts queries the container size on render; jsdom reports 0 and the
// chart silently renders nothing. Metric tiles above the chart render
// regardless, which is what every assertion below reads.
Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
  configurable: true,
  value: () => ({ width: 500, height: 300, top: 0, left: 0, right: 500, bottom: 300, x: 0, y: 0, toJSON: () => ({}) })
})

describe('Projected End / Est. finish — date-only strings render on the local day', () => {
  it('ForecastChart Schedule tab renders schedule.projectedEnd and plannedEnd on the local day', () => {
    const forecast = {
      cost: {
        bestEstimate: 100000,
        etc: 20000,
        range: { optimistic: 90000, pessimistic: 110000 },
        burnRateTrend: 'stable',
        weeklyForecast: [{ date: '2026-12-01', actual: 100 }],
      },
      schedule: {
        projectedEnd: '2027-07-10',
        plannedEnd: '2027-05-15',
        slippage: 56,
        confidence: 'medium',
        velocity: 0.2,
        plannedVelocity: 0.25,
        progressTrend: 'stable',
        weeklyProgress: [{ date: '2026-12-01', actual: 10, planned: 20 }],
      },
      confidence: 'medium',
      insights: [],
    }

    render(<ForecastChart forecast={forecast} contractValue={100000} />)
    // Flip to the Schedule tab — the Projected End tile lives in the
    // ScheduleForecastView branch.
    fireEvent.click(screen.getByRole('button', { name: /Schedule/i }))

    // Local Jul 10, not UTC-parse-to-Jul-9.
    expect(screen.getByText(/Jul 10, 2027/)).toBeInTheDocument()
    // Local May 15, not UTC-parse-to-May-14.
    expect(screen.getByText(/May 15, 2027/)).toBeInTheDocument()
  })

  it('ProjectionsPanel formats both completion-date fields on the local day', () => {
    render(
      <ProjectionsPanel
        estimatedCompletionCost={1200000}
        estimatedFinalMargin={10}
        estimatedCompletionDate="2027-07-10"
        originalBudget={1000000}
        plannedMargin={15}
        plannedCompletionDate="2027-05-15"
      />
    )

    expect(screen.getByText(/Jul 10, 2027/)).toBeInTheDocument()
    expect(screen.getByText(/planned: May 15, 2027/)).toBeInTheDocument()
  })

  it('ProjectionsPanel formatDate returns N/A for unparseable strings', () => {
    render(
      <ProjectionsPanel
        estimatedCompletionCost={1200000}
        estimatedFinalMargin={10}
        estimatedCompletionDate="not-a-date"
        originalBudget={1000000}
        plannedMargin={15}
        plannedCompletionDate={null}
      />
    )
    expect(screen.getByText(/N\/A/)).toBeInTheDocument()
  })
})
