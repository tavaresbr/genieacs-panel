/**
 * Contratos do mesmo cadastro (CPF/CNPJ) no Módulo SGP da conversa.
 *
 * O servidor deixa agir (fatura, liberação em confiança, chamado) em qualquer
 * contrato que a busca desta conversa devolveu: o vínculo guarda UM contrato
 * principal, mas o cadastro inteiro é do mesmo cliente. Só ficam de fora:
 * - contrato achado numa busca manual por outro CPF (`searchedDocument`): o
 *   servidor não o conhece pela conversa, então precisa vincular antes;
 * - contrato "irmão" de um vínculo só pelo CPF digitado (`boundVia: 'document'`),
 *   que ninguém conferiu.
 */
export interface ContractGateInput {
  /** O contrato escolhido na lista. */
  contract: string | null
  /** O contrato vinculado à conversa (o principal). */
  boundContract: string | null
  boundVia: string | null
  /** CPF/CNPJ digitado na busca manual, quando a lista veio dela. */
  searchedDocument: string | null
}

export function contractActionBlocked(input: ContractGateInput): boolean {
  const { contract, boundContract, boundVia, searchedDocument } = input
  if (!contract) return false
  if (searchedDocument) return contract !== boundContract
  if (contract === boundContract) return false
  return boundVia === 'document'
}

export type InvoiceBadgeTone = 'danger' | 'warning' | 'ok'

export interface InvoiceBadge {
  tone: InvoiceBadgeTone
  /** Faturas vencidas (tom `danger`) ou abertas a vencer (tom `warning`). */
  count: number
}

/** O selo de faturas de um contrato: vencidas, a vencer ou em dia; null sem a contagem. */
export function invoiceBadge(item: { openCount?: number; overdueCount?: number }): InvoiceBadge | null {
  if (typeof item.openCount !== 'number') return null
  const overdue = typeof item.overdueCount === 'number' ? item.overdueCount : 0
  if (overdue > 0) return { tone: 'danger', count: overdue }
  if (item.openCount > 0) return { tone: 'warning', count: item.openCount }
  return { tone: 'ok', count: 0 }
}
