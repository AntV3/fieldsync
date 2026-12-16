/**
 * Regression: TMTicketEditModal's `isValidDate` round-tripped a YYYY-MM-DD
 * value through `new Date('<date>T00:00:00').toISOString().slice(0, 10)`
 * and compared it to the original.
 *
 * In any positive-UTC-offset timezone (Asia/Tokyo UTC+9, Australia/Sydney
 * UTC+10/11, Asia/Hong_Kong UTC+8, Europe/Istanbul UTC+3, etc.) the
 * `toISOString()` of local midnight falls BACK a day, so the compared
 * value never matches. The modal rejected every valid work date in those
 * timezones with the generic "Enter a valid work date." validation error
 * and disabled Save — even when the user opened the modal on an existing
 * ticket and changed nothing. Field foremen outside North America were
 * locked out of editing their own tickets.
 *
 * The fix compares local-date parts directly rather than round-tripping
 * through UTC.
 */

process.env.TZ = 'Asia/Tokyo'

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'

import TMTicketEditModal from '../components/tm/TMTicketEditModal'

const BASE_TICKET = {
  id: 't-1',
  work_date: '2026-12-15',
  ce_pco_number: 'CE-001',
  notes: 'Patch concrete',
  t_and_m_workers: [
    { name: 'Alex', role: 'Laborer', hours: 8, overtime_hours: 0, time_started: null, time_ended: null, labor_class_id: null }
  ],
  t_and_m_items: []
}

describe('TMTicketEditModal date validator — valid dates in positive-UTC-offset timezones', () => {
  afterEach(() => cleanup())

  function mount() {
    return render(
      <TMTicketEditModal
        isOpen
        ticket={BASE_TICKET}
        activeClasses={[]}
        catalog={[]}
        rateLookup={{}}
        showBillable={false}
        onClose={() => {}}
        onSave={() => Promise.resolve()}
      />
    )
  }

  it("accepts a valid YYYY-MM-DD work date in Asia/Tokyo once the form is dirty", async () => {
    // Pre-fix: changing the work date to any valid YYYY-MM-DD surfaces
    // "Enter a valid work date." because new Date('<any>T00:00:00')
    // .toISOString().slice(0,10) === <any - 1 day> in UTC+9, so the
    // round-trip comparison never matches. Foremen in positive-offset
    // regions could not save edits to their own tickets.
    mount()
    const dateInput = document.querySelector('input[type="date"]')
    expect(dateInput).toBeTruthy()
    // Change to a different but valid work date so the form becomes dirty
    // and the validationError (if any) renders.
    fireEvent.change(dateInput, { target: { value: '2026-12-16' } })
    await waitFor(() => {
      expect(screen.queryByText(/Enter a valid work date\./i)).toBeNull()
    })
    // And the Save button is enabled (not blocked by the validator).
    const saveBtn = screen.getByRole('button', { name: /save/i })
    expect(saveBtn).not.toBeDisabled()
  })
})
