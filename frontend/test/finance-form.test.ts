import { describe, expect, it } from 'vitest'

import {
  amountInput, defaultPeriod, emptyPayableForm, emptyReceivableForm, freshnessNotice, summaryPickFilters,
  validatePayable, validateReceivable, withoutSettled, type PayableForm, type ReceivableForm
} from '@/lib/finance-form'

const conta = (patch: Partial<PayableForm> = {}): PayableForm => ({
  ...emptyPayableForm(),
  supplier: ' Link Brasil ',
  category: 'link',
  description: 'Trânsito IP',
  amount: '1.234,56',
  dueDate: '2027-01-29',
  ...patch
})

const erros = (patch: Partial<PayableForm>) => {
  const resultado = validatePayable(conta(patch))
  return resultado.ok ? {} : resultado.errors
}

describe('validatePayable', () => {
  it('monta o corpo com o valor em centavos e os vazios como null', () => {
    expect(validatePayable(conta())).toEqual({
      ok: true,
      body: {
        supplier: 'Link Brasil',
        category: 'link',
        description: 'Trânsito IP',
        amountCents: 123456,
        dueDate: '2027-01-29',
        paymentMethod: null,
        notes: null,
        recurrence: 'none'
      }
    })
  })

  it('recusa valor vazio, zero ou ambíguo', () => {
    for (const amount of ['', '0', '0,00', '1.234']) {
      expect(erros({ amount }).amount, amount).toBe('finance.form.error.amount')
    }
  })

  it('pede fornecedor, descrição e vencimento', () => {
    expect(erros({ supplier: '  ', description: '', dueDate: '' })).toEqual({
      supplier: 'finance.form.error.supplier',
      description: 'finance.form.error.description',
      dueDate: 'finance.form.error.dueDate'
    })
  })

  it('aceita de 2 a 60 parcelas quando parcelada', () => {
    for (const installments of ['', '1', '61', '2,5']) {
      expect(erros({ recurrence: 'installments', installments }).installments, installments)
        .toBe('finance.form.error.installments')
    }
    const resultado = validatePayable(conta({ recurrence: 'installments', installments: '60', paid: true }))
    expect(resultado).toMatchObject({ ok: true, body: { recurrence: 'installments', installments: 60, paid: true } })
  })

  it('não parcelada ignora as parcelas', () => {
    const resultado = validatePayable(conta({ recurrence: 'monthly', installments: '1' }))
    expect(resultado.ok).toBe(true)
    if (resultado.ok) expect(resultado.body).not.toHaveProperty('installments')
  })
})

describe('defaultPeriod', () => {
  it('é o mês corrente, do primeiro ao último dia', () => {
    expect(defaultPeriod('2026-12-29')).toEqual({ from: '2026-12-01', to: '2026-12-31' })
    expect(defaultPeriod('2028-02-10')).toEqual({ from: '2028-02-01', to: '2028-02-29' })
  })
})

describe('amountInput', () => {
  it('escreve os centavos de um jeito que o campo relê', () => {
    expect(amountInput(123456)).toBe('1234,56')
    expect(amountInput(5)).toBe('0,05')
  })
})

describe('summaryPickFilters', () => {
  const hoje = '2026-12-29'
  const semBaixa = { settledFrom: '', settledTo: '' }
  const semRecorte = { q: '' }

  it('"Pago no mês" filtra pelo dia da baixa e limpa o período de vencimento', () => {
    expect(summaryPickFilters('settled', 'payables', hoje))
      .toEqual({ status: 'paid', from: '', to: '', settledFrom: '2026-12-01', settledTo: '2026-12-31', ...semRecorte, category: '' })
    expect(summaryPickFilters('settled', 'receivables', hoje))
      .toEqual({ status: 'received', from: '', to: '', settledFrom: '2026-12-01', settledTo: '2026-12-31', ...semRecorte, source: 'all' })
  })

  it('os outros cartões desfazem o recorte por baixa', () => {
    expect(summaryPickFilters('open', 'payables', hoje)).toEqual({ status: 'open', from: '', to: '', ...semBaixa, ...semRecorte, category: '' })
    expect(summaryPickFilters('dueToday', 'payables', hoje)).toEqual({ status: 'open', from: hoje, to: hoje, ...semBaixa, ...semRecorte, category: '' })
    expect(summaryPickFilters('overdue', 'receivables', hoje))
      .toEqual({ status: 'overdue', ...semBaixa, ...semRecorte, source: 'all' })
  })

  it('sair do recorte por baixa pelo cartão "Em atraso" devolve o período do mês', () => {
    let filtros = { status: 'all', ...defaultPeriod(hoje), ...semBaixa }
    filtros = { ...filtros, ...summaryPickFilters('settled', 'receivables', hoje, filtros) }
    filtros = { ...filtros, ...summaryPickFilters('overdue', 'receivables', hoje, filtros) }
    // "Todas" na barra: sem recorte ligado, a tela só troca a situação.
    filtros = { ...filtros, status: 'all' }
    expect(filtros).toEqual({ status: 'all', from: '2026-12-01', to: '2026-12-31', ...semBaixa, q: '', source: 'all' })
  })

  it('"Em atraso" sem recorte por baixa não mexe no período escolhido', () => {
    expect(summaryPickFilters('overdue', 'payables', hoje, semBaixa))
      .toEqual({ status: 'overdue', ...semBaixa, ...semRecorte, category: '' })
  })

  it('o cartão desfaz categoria, origem e busca, que ele não considera', () => {
    for (const pick of ['open', 'dueToday', 'overdue', 'settled'] as const) {
      const antesPagar = { category: 'link', q: 'energia' }
      expect({ ...antesPagar, ...summaryPickFilters(pick, 'payables', hoje) }, pick)
        .toMatchObject({ category: '', q: '' })
      const antesReceber = { source: 'asaas', q: 'maria' }
      expect({ ...antesReceber, ...summaryPickFilters(pick, 'receivables', hoje) }, pick)
        .toMatchObject({ source: 'all', q: '' })
    }
  })

  it('tirar o recorte por baixa devolve o período do mês', () => {
    expect(withoutSettled(hoje)).toEqual({ from: '2026-12-01', to: '2026-12-31', ...semBaixa })
  })
})

const lancamento = (patch: Partial<ReceivableForm> = {}): ReceivableForm => ({
  ...emptyReceivableForm(),
  customerName: ' Torre Sul ',
  description: 'Aluguel de espaço',
  amount: '1.200,00',
  dueDate: '2026-12-10',
  ...patch
})

describe('validateReceivable', () => {
  it('monta o corpo com o documento opcional como null', () => {
    expect(validateReceivable(lancamento())).toEqual({
      ok: true,
      body: {
        customerName: 'Torre Sul',
        document: null,
        description: 'Aluguel de espaço',
        amountCents: 120000,
        dueDate: '2026-12-10',
        notes: null
      }
    })
  })

  it('tira a máscara do CPF e do CNPJ', () => {
    for (const [document, digits] of [['123.456.789-09', '12345678909'], ['12.345.678/0001-95', '12345678000195']]) {
      expect(validateReceivable(lancamento({ document })), document).toMatchObject({ ok: true, body: { document: digits } })
    }
  })

  it('recusa documento que não tem 11 nem 14 dígitos', () => {
    for (const document of ['1234567890', '123456789012', 'abc12345678909', '-']) {
      const resultado = validateReceivable(lancamento({ document }))
      expect(resultado.ok ? null : resultado.errors.document, document).toBe('finance.form.error.document')
    }
  })

  it('pede cliente, descrição, valor e vencimento', () => {
    expect(validateReceivable(emptyReceivableForm())).toEqual({
      ok: false,
      errors: {
        customerName: 'finance.form.error.customer',
        description: 'finance.form.error.description',
        amount: 'finance.form.error.amount',
        dueDate: 'finance.form.error.dueDate'
      }
    })
  })
})

describe('freshnessNotice', () => {
  it('avisa o Asaas não ligado, o webhook desligado ou nada', () => {
    expect(freshnessNotice({ configured: false, webhookEnabled: false })).toBe('not_configured')
    expect(freshnessNotice({ configured: true, webhookEnabled: false })).toBe('webhook_off')
    expect(freshnessNotice({ configured: true, webhookEnabled: true })).toBeNull()
  })
})
