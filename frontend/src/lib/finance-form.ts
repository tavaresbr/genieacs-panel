/**
 * As regras puras das telas do financeiro: o formulário da conta a pagar, o
 * período inicial da lista e o valor como o campo o escreve.
 */
import type { PayableCreate, PayableRecurrence } from '@/lib/api'
import type { FinanceCategory, PaymentMethod } from '@/lib/finance'
import type { TranslationKey } from '@/lib/i18n/dictionary'
import { parseAmountToCents } from '@/lib/utils'

export interface PayableForm {
  supplier: string
  category: FinanceCategory
  description: string
  amount: string
  dueDate: string
  paymentMethod: PaymentMethod | ''
  notes: string
  recurrence: PayableRecurrence
  installments: string
  paid: boolean
}

export type PayableFormErrors = Partial<Record<keyof PayableForm, TranslationKey>>

export const emptyPayableForm = (): PayableForm => ({
  supplier: '',
  category: 'other',
  description: '',
  amount: '',
  dueDate: '',
  paymentMethod: '',
  notes: '',
  recurrence: 'none',
  installments: '2',
  paid: false
})

export function validatePayable(form: PayableForm):
  | { ok: true; body: PayableCreate }
  | { ok: false; errors: PayableFormErrors } {
  const errors: PayableFormErrors = {}
  const supplier = form.supplier.trim()
  const description = form.description.trim()
  const amountCents = parseAmountToCents(form.amount)
  const installments = /^\d+$/.test(form.installments.trim()) ? Number(form.installments) : 0
  const parcelled = form.recurrence === 'installments'

  if (!supplier) errors.supplier = 'finance.form.error.supplier'
  if (!description) errors.description = 'finance.form.error.description'
  if (amountCents === null || amountCents <= 0) errors.amount = 'finance.form.error.amount'
  if (!form.dueDate) errors.dueDate = 'finance.form.error.dueDate'
  if (parcelled && (installments < 2 || installments > 60)) errors.installments = 'finance.form.error.installments'
  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    body: {
      supplier,
      category: form.category,
      description,
      amountCents: amountCents as number,
      dueDate: form.dueDate,
      paymentMethod: form.paymentMethod || null,
      notes: form.notes.trim() || null,
      recurrence: form.recurrence,
      ...(parcelled ? { installments } : {}),
      ...(form.paid ? { paid: true } : {})
    }
  }
}

/** O mês de `today` (`AAAA-MM-DD`), do primeiro ao último dia. */
export function defaultPeriod(today: string): { from: string; to: string } {
  const [year, month] = today.split('-').map(Number)
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const prefix = today.slice(0, 7)
  return { from: `${prefix}-01`, to: `${prefix}-${String(last).padStart(2, '0')}` }
}

/** Hoje no fuso em que o servidor conta vencimentos e baixas. */
export const financeToday = (now: Date = new Date()): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(now)

/** Os centavos como o campo de valor os mostra: sem milhar, para reler sem dúvida. */
export const amountInput = (cents: number): string => (cents / 100).toFixed(2).replace('.', ',')
