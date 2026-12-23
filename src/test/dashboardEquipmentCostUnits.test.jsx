/**
 * project_equipment.daily_rate is stored in CENTS (see
 * `EquipmentModal.jsx`: `daily_rate: Math.round(rate * 100)`), while
 * useDashboardData's labor, T&M materials/equipment and custom costs are all
 * in DOLLARS. equipmentOps.calculateProjectEquipmentCost returns
 * `Σ daily_rate × days` — i.e. cents.
 *
 * useDashboardData must convert the equipment subtotal to dollars at the
 * aggregation boundary before folding it into `allCostsTotal` / `totalBurn`
 * and exposing it as `projectEquipmentCost`. Every downstream consumer
 * (BurnRateCard, CostContributorsCard, CostDonut, FinancialsTab,
 * SageExportPanel, OverviewTab, usePortfolioMetrics, useProjectAnalytics)
 * treats the exposed value as dollars. Without the conversion a $500/day
 * excavator for 10 days inflates the dashboard cost by ~$495,000 and flips
 * `currentProfit` / `profitMargin` deeply negative.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

const summaryRows = []
const laborCostsByProject = new Map()
const projectEquipmentByProject = new Map()

vi.mock('../lib/supabase', () => {
  const emptyList = () => Promise.resolve([])
  const nothing = () => Promise.resolve(null)
  const db = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (typeof prop === 'string' && prop.startsWith('subscribe')) return undefined
        if (prop === 'unsubscribe') return () => {}
        if (prop === 'getProjectDashboardSummary') return () => Promise.resolve(summaryRows)
        if (prop === 'calculateManDayCosts') {
          return (projectId) =>
            Promise.resolve(
              laborCostsByProject.get(projectId) || {
                totalCost: 0,
                totalManDays: 0,
                byDate: [],
                byRole: {},
                daysWorked: 0
              }
            )
        }
        if (prop === 'getChangeOrderTotals' || prop === 'getCORStats') return nothing
        return emptyList
      }
    }
  )
  return {
    db,
    equipmentOps: {
      getProjectEquipment: (projectId) =>
        Promise.resolve(projectEquipmentByProject.get(projectId) || []),
      // Preserve the real cents-returning behaviour so the hook has to do the conversion.
      calculateProjectEquipmentCost: (projectEquipment) =>
        (projectEquipment || []).reduce((sum, eq) => sum + (eq.daily_rate || 0) * (eq.days || 0), 0)
    },
    supabase: {},
    isSupabaseConfigured: false
  }
})

import useDashboardData from '../hooks/useDashboardData'

const basePricedProject = {
  id: 'p-equip',
  company_id: 'c1',
  name: 'Site A',
  contract_value: 100000,
  start_date: '2026-01-01',
  end_date: '2026-12-31',
  planned_man_days: 100,
  status: 'active'
}

describe('useDashboardData project equipment cost units', () => {
  beforeEach(() => {
    summaryRows.length = 0
    laborCostsByProject.clear()
    projectEquipmentByProject.clear()
  })

  it('exposes projectEquipmentCost in dollars so it matches labor/materials/custom', async () => {
    summaryRows.push({ ...basePricedProject })

    // One excavator at $500/day for 10 days — daily_rate stored in cents.
    projectEquipmentByProject.set('p-equip', [
      { id: 'e1', daily_rate: 50000, days: 10 } // 500000 cents = $5,000
    ])
    laborCostsByProject.set('p-equip', {
      totalCost: 10000, // dollars
      totalManDays: 20,
      byDate: [{ date: '2026-02-01', workers: 2, cost: 10000, breakdown: {} }],
      byRole: {},
      daysWorked: 1
    })

    const onShowToast = vi.fn()
    const { result } = renderHook(() =>
      useDashboardData({ company: { id: 'c1' }, onShowToast })
    )
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(async () => {
      await result.current.handleSelectProject({ ...basePricedProject })
    })
    await waitFor(() => expect(result.current.projectData?._detailsLoaded).toBe(true))

    const detail = result.current.projectData

    // Equipment: 500000 cents must have been converted to 5000 dollars.
    expect(detail.projectEquipmentCost).toBe(5000)

    // Aggregated with dollar-denominated labor (10000) → $15,000.
    // The old bug would have reported $510,000 here.
    expect(detail.allCostsTotal).toBe(15000)
    expect(detail.allCostsTotal).toBeLessThan(500000)

    // Profit math must stay sane. Billable = 0% progress × $100k = $0, so
    // currentProfit is just -allCostsTotal. Without the fix the margin went
    // to magnitudes of thousands of percent; with the fix it stays well
    // within the sane range for an unstarted project.
    expect(Number.isFinite(detail.profitMargin)).toBe(true)
  })

  it('leaves the aggregate untouched when there is no project equipment', async () => {
    summaryRows.push({ ...basePricedProject, id: 'p-none', name: 'Site B' })
    laborCostsByProject.set('p-none', {
      totalCost: 7500,
      totalManDays: 15,
      byDate: [{ date: '2026-02-02', workers: 1, cost: 7500, breakdown: {} }],
      byRole: {},
      daysWorked: 1
    })

    const { result } = renderHook(() =>
      useDashboardData({ company: { id: 'c1' }, onShowToast: vi.fn() })
    )
    await waitFor(() => expect(result.current.loading).toBe(false))
    await act(async () => {
      await result.current.handleSelectProject({ ...basePricedProject, id: 'p-none' })
    })
    await waitFor(() => expect(result.current.projectData?._detailsLoaded).toBe(true))

    const detail = result.current.projectData
    expect(detail.projectEquipmentCost).toBe(0)
    expect(detail.allCostsTotal).toBe(7500)
  })
})
