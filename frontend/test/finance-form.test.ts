import { describe, expect, it } from 'vitest'

import { amountInput, defaultPeriod, emptyPayableForm, validatePayable, type PayableForm } from '@/lib/finance-form'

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
