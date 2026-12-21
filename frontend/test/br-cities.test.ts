import { describe, expect, it } from 'vitest'
import { BR_STATES, canonicalCity, isBrState, normalizeCity } from '../src/lib/br-cities'

describe('br-cities', () => {
  it('knows the 27 states', () => {
    expect(BR_STATES).toHaveLength(27)
    expect(isBrState('PA')).toBe(true)
    expect(isBrState('XX')).toBe(false)
  })

  it('compares spellings without case or accents', () => {
    expect(normalizeCity('  SANTARÉM ')).toBe('santarem')
    expect(canonicalCity(['Itaituba', 'Santarém'], 'SANTAREM')).toBe('Santarém')
    expect(canonicalCity(['Itaituba'], 'Marabá')).toBeNull()
    expect(canonicalCity(['Itaituba'], '')).toBeNull()
  })
})
