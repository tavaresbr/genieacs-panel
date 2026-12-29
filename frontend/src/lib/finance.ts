/**
 * O que as telas do financeiro dividem: os códigos que o servidor aceita, na
 * ordem em que as listas os mostram (`services/finance/financeLists.js`), e os
 * textos e cores de cada um.
 */
import type { TranslationKey } from '@/lib/i18n/dictionary'

export const FINANCE_CATEGORIES = [
  'link', 'poles', 'energy', 'rent', 'payroll', 'taxes', 'equipment', 'vehicles', 'services', 'other'
] as const
export type FinanceCategory = (typeof FINANCE_CATEGORIES)[number]

export const PAYMENT_METHODS = ['boleto', 'pix', 'transfer', 'card', 'cash', 'auto_debit'] as const
export type PaymentMethod = (typeof PAYMENT_METHODS)[number]

export type FinanceStatus = 'open' | 'due_today' | 'overdue' | 'settled'
export type FinanceKind = 'payables' | 'receivables'
/** O cartão do resumo em que se clicou. */
export type SummaryPick = 'open' | 'dueToday' | 'overdue' | 'settled'

export const categoryLabelKey = (code: FinanceCategory): TranslationKey => `finance.category.${code}`
export const methodLabelKey = (code: PaymentMethod): TranslationKey => `finance.method.${code}`

/** A etiqueta de uma situação; a quitada é "Paga" no que sai e "Recebida" no que entra. */
export function statusBadge(status: FinanceStatus, kind: FinanceKind): { className: string; labelKey: TranslationKey } {
  switch (status) {
    case 'open': return { className: 'modern-badge-info', labelKey: 'finance.status.open' }
    case 'due_today': return { className: 'modern-badge-warning', labelKey: 'finance.status.dueToday' }
    case 'overdue': return { className: 'modern-badge-error', labelKey: 'finance.status.overdue' }
    case 'settled': return {
      className: 'modern-badge-success',
      labelKey: kind === 'payables' ? 'finance.status.paid' : 'finance.status.received'
    }
  }
}
