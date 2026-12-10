/** O que o comprovante de pagamento mostra: só campos que o SGP já devolve. */
export interface PaidInvoice {
  id: string | null
  description: string | null
  amount: number | null
  dueDate: string | null
  paidAt: string | null
}

/** `2026-09-08` → `08/09/2026`; outro formato fica como veio, vazio vira `—`. */
export function formatReceiptDate(value: string | null): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value ?? '')
  if (!match) return value || '—'
  return `${match[3]}/${match[2]}/${match[1]}`
}

/** R$ 129,90 (sempre em reais, como o resto do portal). */
export function formatReceiptAmount(amount: number | null, locale = 'pt-BR'): string {
  if (amount === null || !Number.isFinite(amount)) return '—'
  return amount.toLocaleString(locale, { style: 'currency', currency: 'BRL' })
}

/** O comprovante em texto, para compartilhar ou copiar. */
export function receiptText(
  invoice: PaidInvoice,
  context: { provider: string; contract: string; title: string; labels: { description: string; amount: string; due: string; paidAt: string; document: string; contract: string } },
  locale = 'pt-BR'
): string {
  const lines = [
    `${context.title} — ${context.provider}`,
    `${context.labels.description}: ${invoice.description || '—'}`,
    `${context.labels.amount}: ${formatReceiptAmount(invoice.amount, locale)}`,
    `${context.labels.due}: ${formatReceiptDate(invoice.dueDate)}`,
    `${context.labels.paidAt}: ${formatReceiptDate(invoice.paidAt)}`,
    ...(invoice.id ? [`${context.labels.document}: ${invoice.id}`] : []),
    `${context.labels.contract}: ${context.contract}`
  ]
  return lines.join('\n')
}

export type InstallHint = 'button' | 'ios' | 'none'

/**
 * Como oferecer "Instalar como app": o botão quando o navegador guardou o
 * pedido de instalação; a dica manual no iPhone/iPad (Safari não tem o pedido);
 * nada se já roda como app ou o navegador não instala.
 */
export function installHint(state: { canInstall: boolean; standalone: boolean }, userAgent: string): InstallHint {
  if (state.standalone) return 'none'
  if (state.canInstall) return 'button'
  return /iPad|iPhone|iPod/.test(userAgent) ? 'ios' : 'none'
}
