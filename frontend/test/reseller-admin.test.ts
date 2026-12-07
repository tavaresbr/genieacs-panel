import { describe, expect, it } from 'vitest'
import { resellerPayOutcome, resellerRatesFromInput } from '@/lib/referrals'

describe('resellerPayOutcome', () => {
  it('reads the paid amount the server returned, not the one the screen showed', () => {
    expect(resellerPayOutcome({ success: true, data: { paidCents: 1250 } })).toEqual({ kind: 'paid', paidCents: 1250 })
  })
  it('treats 409 amount_changed as "nothing paid" and keeps the current amount', () => {
    expect(resellerPayOutcome({ success: false, code: 'amount_changed', dueCents: 1250 })).toEqual({ kind: 'changed', dueCents: 1250 })
    expect(resellerPayOutcome({ success: false, code: 'amount_changed' })).toEqual({ kind: 'changed', dueCents: null })
    expect(resellerPayOutcome({ success: false, code: 'amount_changed', dueCents: null })).toEqual({ kind: 'changed', dueCents: null })
  })
  it('any other refusal is a plain error', () => {
    expect(resellerPayOutcome({ success: false, code: 'negative_balance' })).toEqual({ kind: 'error' })
    expect(resellerPayOutcome({ success: false })).toEqual({ kind: 'error' })
  })
})

describe('resellerRatesFromInput', () => {
  it('converts the edit dialog fields to bonus cents, basis points and months', () => {
    expect(resellerRatesFromInput({ bonus: '50,00', commission: '5,5', windowMonths: '24' }))
      .toEqual({ bonusCents: 5000, commissionBp: 550, windowMonths: 24 })
  })
  it('refuses any invalid field', () => {
    expect(resellerRatesFromInput({ bonus: 'x', commission: '5', windowMonths: '24' })).toBeNull()
    expect(resellerRatesFromInput({ bonus: '50', commission: '101', windowMonths: '24' })).toBeNull()
    expect(resellerRatesFromInput({ bonus: '50', commission: '5', windowMonths: '0' })).toBeNull()
    expect(resellerRatesFromInput({ bonus: '50', commission: '5', windowMonths: '' })).toBeNull()
  })
})
