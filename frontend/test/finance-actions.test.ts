import { describe, expect, it } from 'vitest'

import type { Receivable } from '@/lib/api'
import { receivableActions } from '@/lib/finance'

const linha = (patch: Partial<Receivable> = {}): Receivable => ({
  id: 'asaas:pay_1',
  source: 'asaas',
  dueDate: '2026-12-31',
  customerName: 'Maria',
  document: '11122233344',
  contract: '1042',
  description: 'Mensalidade',
  notes: null,
  amountCents: 9990,
  status: 'open',
  settledAt: null,
  settledAmountCents: null,
  invoiceUrl: 'https://asaas.com/i/pay_1',
  canSettle: true,
  ...patch
})

describe('receivableActions', () => {
  it('só dá link de fatura para endereço http(s)', () => {
    expect(receivableActions(linha()).invoiceUrl).toBe('https://asaas.com/i/pay_1')
    for (const invoiceUrl of ['javascript:alert(1)', ' javascript:alert(1)', 'data:text/html,<p>x</p>', '//mau.example', '', null]) {
      expect(receivableActions(linha({ invoiceUrl })).invoiceUrl, String(invoiceUrl)).toBeNull()
    }
  })

  it('linha do Asaas nunca edita, exclui nem desfaz', () => {
    for (const status of ['open', 'due_today', 'overdue', 'settled'] as const) {
      expect(receivableActions(linha({ status })), status).toMatchObject({ edit: false, remove: false, unreceive: false })
    }
  })

  it('Asaas sem canSettle não recebe e, em aberto, avisa somente leitura', () => {
    expect(receivableActions(linha({ canSettle: false }))).toMatchObject({ receive: false, readOnly: true })
    expect(receivableActions(linha({ canSettle: false, status: 'settled' }))).toMatchObject({ receive: false, readOnly: false })
    expect(receivableActions(linha())).toMatchObject({ receive: true, readOnly: false })
  })

  it('linha manual edita e exclui; desfaz só quando recebida', () => {
    const manual = { id: 'manual:1', source: 'manual' as const, invoiceUrl: null }
    expect(receivableActions(linha(manual)))
      .toEqual({ receive: true, readOnly: false, edit: true, unreceive: false, remove: true, invoiceUrl: null })
    expect(receivableActions(linha({ ...manual, status: 'settled', canSettle: false })))
      .toEqual({ receive: false, readOnly: false, edit: true, unreceive: true, remove: true, invoiceUrl: null })
  })
})
