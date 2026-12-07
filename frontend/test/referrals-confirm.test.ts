import { describe, expect, it } from 'vitest'
import { bpFromPercent, centsFromReais, percentFromBp, reaisFromCents, referralActions } from '@/lib/referrals'

const base = { status: 'new', confirmedAt: null, rewardStatus: 'none', resellerId: null } as const

describe('referralActions', () => {
  it('offers confirm for an unconfirmed new or contacted referral', () => {
    expect(referralActions({ ...base, status: 'new' })).toEqual(['confirm'])
    expect(referralActions({ ...base, status: 'contacted' })).toEqual(['confirm'])
  })
  it('offers grant for a confirmed referral with a reward due', () => {
    expect(referralActions({ ...base, status: 'won', confirmedAt: '2026-12-01', rewardStatus: 'due' })).toEqual(['grant'])
  })
  it('offers nothing once rewarded or granted', () => {
    expect(referralActions({ ...base, status: 'rewarded', confirmedAt: '2026-12-01', rewardStatus: 'granted' })).toEqual([])
    expect(referralActions({ ...base, status: 'rewarded' })).toEqual([])
  })
  it('offers nothing for a confirmed reseller referral', () => {
    expect(referralActions({ ...base, status: 'won', confirmedAt: '2026-12-01', resellerId: 3 })).toEqual([])
  })
})

describe('money and percent conversions', () => {
  it('converts reais to cents', () => {
    expect(centsFromReais('50,00')).toBe(5000)
    expect(centsFromReais('abc')).toBeNull()
    expect(centsFromReais('')).toBeNull()
  })
  it('converts percent to basis points', () => {
    expect(bpFromPercent('5')).toBe(500)
    expect(bpFromPercent('5,5')).toBe(550)
    expect(bpFromPercent('5.5')).toBe(550)
    expect(bpFromPercent('x')).toBeNull()
    expect(bpFromPercent('-1')).toBeNull()
    expect(bpFromPercent('101')).toBeNull()
  })
  it('converts back for display', () => {
    expect(reaisFromCents(5000)).toBe('50,00')
    expect(percentFromBp(500)).toBe('5')
    expect(percentFromBp(550)).toBe('5,5')
  })
})
