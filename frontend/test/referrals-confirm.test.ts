import { describe, expect, it } from 'vitest'
import { bpFromPercent, centsFromReais, percentFromBp, reaisFromCents, referralActions, resellerCsv, resellerForContracts, windowMonthsFromInput } from '@/lib/referrals'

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

describe('more conversion cases', () => {
  it('reads reais', () => {
    expect(centsFromReais('49,99')).toBe(4999)
    expect(centsFromReais('0,07')).toBe(7)
    expect(centsFromReais('1.234,50')).toBe(123450)
    expect(centsFromReais('-1,00')).toBeNull()
    expect(centsFromReais('')).toBeNull()
  })
  it('reads percent', () => {
    expect(bpFromPercent('5')).toBe(500)
    expect(bpFromPercent('5,5')).toBe(550)
    expect(bpFromPercent('100')).toBe(10000)
    expect(bpFromPercent('100,01')).toBeNull()
    expect(bpFromPercent('')).toBeNull()
  })
  it('rejects an empty or out-of-range window', () => {
    expect(windowMonthsFromInput('')).toBeNull()
    expect(windowMonthsFromInput('0')).toBeNull()
    expect(windowMonthsFromInput('61')).toBeNull()
    expect(windowMonthsFromInput('12')).toBe(12)
    expect(windowMonthsFromInput('60')).toBe(60)
  })
})

describe('resellerForContracts', () => {
  it('casa pela chave da ficha quando o cliente não tem contrato', () => {
    expect(resellerForContracts(['c:7'], [{ id: 1, contract: 'c:7' }, { id: 2, contract: '10' }])?.id).toBe(1)
  })

  const list = [{ contract: '20', id: 1 }, { contract: '30', id: 2 }]
  it('finds a reseller on any contract', () => {
    expect(resellerForContracts(['10', '30'], list)?.id).toBe(2)
    expect(resellerForContracts(['10'], list)).toBeNull()
    expect(resellerForContracts([], list)).toBeNull()
  })
})

describe('resellerCsv', () => {
  const labels = { state: (s: string) => s, kind: (k: string) => k, status: (s: string) => s, header: ['Cliente', 'Tipo', 'Situação', 'Valor', 'Data'] }
  it('monta o extrato com vírgula decimal, BOM e sem abrir fórmula', () => {
    const csv = resellerCsv({
      isReseller: true,
      summary: { linkCount: 0, lateCount: 0, dueCents: 0, paidCents: 0 },
      links: [],
      statement: [
        { id: 1, kind: 'commission', status: 'accrued', amountCents: 1234, client: '=HYPERLINK("x")', createdAt: '2026-01-02', paidAt: null },
        { id: 2, kind: 'clawback', status: 'reversed', amountCents: -500, client: 'Ana; B.', createdAt: '2026-01-03', paidAt: null },
      ],
    }, labels, (d) => d)
    expect(csv.startsWith('﻿Cliente;Tipo;Situação;Valor;Data')).toBe(true)
    expect(csv).toContain(`"'=HYPERLINK(""x"")";commission;accrued;12,34;2026-01-02`)
    expect(csv).toContain('"Ana; B.";clawback;reversed;-5,00;2026-01-03')
  })
})
