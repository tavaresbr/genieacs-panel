import { describe, expect, it } from 'vitest'
import { EMPTY_RESELLER_FILTERS, filterResellerReport, resellerPeriodRange, bpFromPercent, centsFromReais, percentFromBp, reaisFromCents, referralActions, resellerCsv, resellerForContracts, windowMonthsFromInput } from '@/lib/referrals'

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
  const labels = { state: (s: string) => s, kind: (k: string) => k, status: (s: string) => s, header: ['Cliente', 'Tipo', 'Situação', 'Valor', 'Data'], clientHeader: ['Cliente', 'Situação', 'Vencimento', 'Dias em atraso'] }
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
    expect(csv.startsWith('﻿Cliente;Situação;Vencimento;Dias em atraso')).toBe(true)
    expect(csv).toContain('Cliente;Tipo;Situação;Valor;Data')
    expect(csv).toContain(`"'=HYPERLINK(""x"")";commission;accrued;12,34;2026-01-02`)
    expect(csv).toContain('"Ana; B.";clawback;reversed;-5,00;2026-01-03')
  })
})

describe('relatório da revenda: CSV com clientes', () => {
  it('lista os clientes mesmo sem lançamentos no extrato', () => {
    const csv = resellerCsv({
      isReseller: true,
      summary: { linkCount: 1, lateCount: 1, dueCents: 0, paidCents: 0 },
      links: [{ id: 1, displayName: 'Marcelo L.', state: 'late', daysLate: 4, openAmount: null, dueDate: '2026-12-07', monthsLeft: 23, canRemind: true, nextRemindAt: null }],
      statement: [],
    }, { state: (s) => s, kind: (k) => k, status: (s) => s, header: ['a'], clientHeader: ['Cliente', 'Situação', 'Vencimento', 'Dias'] }, (d) => d)
    expect(csv).toContain('Marcelo L.;late;2026-12-07;4')
  })
})

describe('filtros do relatório da revenda', () => {
  const now = new Date(2026, 11, 12) // 12/12/2026
  const link = (id: number, name: string, state: 'late' | 'ok' | 'ended' | 'none') =>
    ({ id, displayName: name, state, daysLate: state === 'late' ? 4 : 0, openAmount: null, dueDate: null, monthsLeft: 10, canRemind: false, nextRemindAt: null })
  const data = {
    isReseller: true,
    summary: { linkCount: 3, lateCount: 1, dueCents: 0, paidCents: 0 },
    links: [link(1, 'Marcelo L.', 'late'), link(2, 'Foraco S.', 'ok'), link(3, 'Francileia C.', 'ok')],
    statement: [
      { id: 1, kind: 'commission', status: 'paid', amountCents: 300, client: 'Foraco S.', createdAt: '2026-10-05T10:00:00Z', paidAt: '2026-11-10T10:00:00Z' },
      { id: 2, kind: 'commission', status: 'accrued', amountCents: 200, client: 'Marcelo L.', createdAt: '2026-12-02T10:00:00Z', paidAt: null },
      { id: 3, kind: 'bonus', status: 'accrued', amountCents: 5000, client: 'Francileia C.', createdAt: '2026-12-03T10:00:00Z', paidAt: null },
      { id: 4, kind: 'clawback', status: 'reversed', amountCents: -100, client: 'Foraco S.', createdAt: '2026-09-01T10:00:00Z', paidAt: null },
    ],
  } as const
  const run = (patch: Partial<typeof EMPTY_RESELLER_FILTERS>) => {
    const r = filterResellerReport(data as never, { ...EMPTY_RESELLER_FILTERS, ...patch }, now)
    return { ...r, statement: r.statement ?? [] }
  }

  it('sem filtro devolve tudo e recalcula o resumo', () => {
    const r = run({})
    expect(r.statement).toHaveLength(4)
    expect(r.summary).toMatchObject({ linkCount: 3, lateCount: 1, dueCents: 5200, paidCents: 300 })
  })
  it('mês passado usa a data do pagamento para o que foi pago', () => {
    expect(run({ period: 'lastMonth' }).statement.map((e) => e.id)).toEqual([1])
  })
  it('este mês pega o lançado em dezembro', () => {
    expect(run({ period: 'thisMonth' }).statement.map((e) => e.id)).toEqual([2, 3])
  })
  it('tipo e situação do lançamento', () => {
    expect(run({ kind: 'bonus' }).statement.map((e) => e.id)).toEqual([3])
    expect(run({ entryStatus: 'paid' }).summary.paidCents).toBe(300)
  })
  it('cliente em atraso filtra a lista de clientes', () => {
    const r = run({ clientState: 'late' })
    expect(r.links.map((l) => l.displayName)).toEqual(['Marcelo L.'])
    expect(r.summary.linkCount).toBe(1)
  })
  it('busca por nome ignora acento e caixa, nos dois blocos', () => {
    const r = run({ query: 'francile' })
    expect(r.links).toHaveLength(1)
    expect(r.statement.map((e) => e.id)).toEqual([3])
  })
  it('período personalizado inclui o dia final', () => {
    const r = run({ period: 'custom', from: '2026-12-03', to: '2026-12-03' })
    expect(r.statement.map((e) => e.id)).toEqual([3])
    expect(resellerPeriodRange({ period: 'custom', from: '', to: '' }, now)).toEqual({ start: null, end: null })
  })
})
