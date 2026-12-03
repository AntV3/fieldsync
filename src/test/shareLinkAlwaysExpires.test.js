import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'

// Regression for the b5ca382 data-protection policy that every share and
// client-portal link expires. PR #389 removed the dead 'never' branch from
// SignatureLinkGenerator; the same policy violation remained in
// ShareModal.calculateExpiresAt (the `=== 'never'` short-circuit returned
// null) and ClientAccessPanel.handleGrant (the `expiryDays ? ... : null`
// ternary dropped expiresAt to null if expiryDays became falsy). Both are
// unreachable through today's UI, but a future reader restoring a "no
// expiry" option — or a prefilled state from a saved draft — would silently
// bring back non-expiring links.

const here = dirname(fileURLToPath(import.meta.url))
const read = (p) => readFileSync(resolve(here, '..', p), 'utf8')

describe('share and client-portal links always expire', () => {
  it('ShareModal.calculateExpiresAt has no "never" short-circuit', () => {
    const src = read('components/ShareModal.jsx')
    expect(src).not.toMatch(/expirationType\s*===\s*['"]never['"]/)
    const match = src.match(/const calculateExpiresAt\s*=\s*\(\)\s*=>\s*{([\s\S]*?)\n {2}}/)
    expect(match, 'calculateExpiresAt should be defined as a block arrow').toBeTruthy()
    const body = match[1]
    expect(body).not.toMatch(/return\s+null\b/)
    // Every return path produces an ISO date string.
    const returns = body.match(/return[^\n]+/g) || []
    expect(returns.length).toBeGreaterThan(0)
    for (const r of returns) {
      expect(r).toMatch(/\.toISOString\(\)/)
    }
  })

  it('ClientAccessPanel.handleGrant does not short-circuit expiresAt to null', () => {
    const src = read('components/ClientAccessPanel.jsx')
    // The old ternary was: `expiryDays ? new Date(...) : null`
    expect(src).not.toMatch(/expiryDays\s*\?\s*new Date/)
    // EXPIRY_OPTIONS still exists and has no empty-string ("no expiry") entry.
    expect(src).toMatch(/const EXPIRY_OPTIONS\s*=/)
    expect(src).not.toMatch(/value:\s*['"]\s*['"]/)
  })

})
