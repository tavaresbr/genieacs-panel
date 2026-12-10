import { describe, expect, it } from 'vitest'
import { missingForSgp, suggestLogin, suggestPassword } from '../src/lib/pre-registration'

const FULL = { street: 'Rua A', district: 'Centro', city: 'Fortaleza', state: 'CE', zip: '60125-120' }

describe('missingForSgp', () => {
  it('nothing is missing from a whole record', () => {
    expect(missingForSgp({ document: '111.444.777-35', address: FULL })).toEqual([])
    expect(missingForSgp({ document: '12345678000195', address: FULL })).toEqual([])
  })

  it('lists the document and each address part that is lacking', () => {
    expect(missingForSgp({ document: null, address: null })).toEqual(['document', 'street', 'district', 'city', 'zip', 'state'])
    expect(missingForSgp({ document: '123', address: { ...FULL, zip: '60125', state: 'Ceará', district: ' ' } }))
      .toEqual(['document', 'district', 'zip', 'state'])
  })
})

describe('suggestLogin / suggestPassword', () => {
  it('builds first.last without accents', () => {
    expect(suggestLogin('Maria da Conceição Silva')).toBe('maria.silva')
    expect(suggestLogin('Zé')).toBe('ze')
    expect(suggestLogin('')).toBe('')
  })

  it('makes a 10-character password out of unambiguous characters', () => {
    const password = suggestPassword()
    expect(password).toMatch(/^[a-hjkmnp-z2-9]{10}$/)
  })
})
