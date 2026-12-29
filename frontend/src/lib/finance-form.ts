/**
 * As regras puras das telas do financeiro: os formulários, o período inicial
 * da lista, o aviso do Asaas e o valor como o campo o escreve.
 */
import type { PayableCreate, PayableRecurrence, ReceivableInput, ReceivableList } from '@/lib/api'
import type { FinanceCategory, FinanceKind, PaymentMethod, SummaryPick } from '@/lib/finance'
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

export interface ReceivableForm {
  customerName: string
  document: string
  description: string
  amount: string
  dueDate: string
  notes: string
  received: boolean
}

export type ReceivableFormErrors = Partial<Record<keyof ReceivableForm, TranslationKey>>

export const emptyReceivableForm = (): ReceivableForm => ({
  customerName: '',
  document: '',
  description: '',
  amount: '',
  dueDate: '',
  notes: '',
  received: false
})

/** `received` não vai no corpo: a baixa é uma segunda chamada, depois de criar. */
export function validateReceivable(form: ReceivableForm):
  | { ok: true; body: ReceivableInput }
  | { ok: false; errors: ReceivableFormErrors } {
  const errors: ReceivableFormErrors = {}
  const customerName = form.customerName.trim()
  const description = form.description.trim()
  const amountCents = parseAmountToCents(form.amount)
  const typed = form.document.trim()
  // Só a máscara de CPF/CNPJ sai; uma letra no meio é erro, não se descarta.
  const document = typed.replace(/[./\s-]/g, '')

  if (!customerName) errors.customerName = 'finance.form.error.customer'
  if (typed && !/^(\d{11}|\d{14})$/.test(document)) errors.document = 'finance.form.error.document'
  if (!description) errors.description = 'finance.form.error.description'
  if (amountCents === null || amountCents <= 0) errors.amount = 'finance.form.error.amount'
  if (!form.dueDate) errors.dueDate = 'finance.form.error.dueDate'
  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    body: {
      customerName,
      document: document || null,
      description,
      amountCents: amountCents as number,
      dueDate: form.dueDate,
      notes: form.notes.trim() || null
    }
  }
}

/** O que a faixa do Asaas tem de avisar sobre as mensalidades da lista. */
export function freshnessNotice(
  asaas: Pick<ReceivableList['asaas'], 'configured' | 'webhookEnabled'>
): 'not_configured' | 'webhook_off' | null {
  if (!asaas.configured) return 'not_configured'
  return asaas.webhookEnabled ? null : 'webhook_off'
}

/** O mês de `today` (`AAAA-MM-DD`), do primeiro ao último dia. */
export function defaultPeriod(today: string): { from: string; to: string } {
  const [year, month] = today.split('-').map(Number)
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const prefix = today.slice(0, 7)
  return { from: `${prefix}-01`, to: `${prefix}-${String(last).padStart(2, '0')}` }
}

/** Sem o recorte por dia da baixa, de volta ao período de vencimento do mês. */
export const withoutSettled = (today: string) => ({ settledFrom: '', settledTo: '', ...defaultPeriod(today) })

/**
 * Os filtros de cada cartão do resumo, para a lista mostrar o que o cartão
 * somou. "Pago/Recebido no mês" conta pelo dia da baixa, então o período de
 * vencimento sai; "Em aberto" soma todos os meses, e sai também. O cartão não
 * olha categoria, origem nem busca: saem junto.
 */
export function summaryPickFilters(
  pick: SummaryPick, kind: FinanceKind, today: string, current?: { settledFrom: string; settledTo: string }
) {
  const rest = kind === 'payables' ? { q: '', category: '' as const } : { q: '', source: 'all' as const }
  return { ...rest, ...cardFilters(pick, kind, today, current) }
}

/** A situação e o período de cada cartão. */
function cardFilters(
  pick: SummaryPick, kind: FinanceKind, today: string, current?: { settledFrom: string; settledTo: string }
) {
  const none = { settledFrom: '', settledTo: '' }
  if (pick === 'open') return { status: 'open' as const, from: '', to: '', ...none }
  if (pick === 'dueToday') return { status: 'open' as const, from: today, to: today, ...none }
  if (pick === 'overdue') {
    // As vencidas não olham o período; saindo do recorte por baixa, que o
    // esvaziou, volta o do mês. Senão fica o que a pessoa escolheu.
    const leaving = Boolean(current?.settledFrom || current?.settledTo)
    return { status: 'overdue' as const, ...(leaving ? withoutSettled(today) : none) }
  }
  const month = defaultPeriod(today)
  return {
    status: kind === 'payables' ? 'paid' as const : 'received' as const,
    from: '',
    to: '',
    settledFrom: month.from,
    settledTo: month.to
  }
}

/** Os centavos como o campo de valor os mostra: sem milhar, para reler sem dúvida. */
export const amountInput = (cents: number): string => (cents / 100).toFixed(2).replace('.', ',')
