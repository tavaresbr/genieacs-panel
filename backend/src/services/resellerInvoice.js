import SgpService from './sgpService.js';

/** Faturas pedidas por cliente: o SGP filtra e ordena depois de cortar. */
export const INVOICES_PER_READ = 6;

/**
 * A fatura em aberto do contrato que vence em `dueDate` (a mais antiga, a da
 * situação financeira), lida do SGP na hora. `null` se não há (paga, ou outra).
 * Lança o erro do SGP: quem chama decide o que fazer. Só a revenda usa: o painel
 * do portal (valor) e o lembrete (qual fatura citar).
 */
export async function readOpenInvoice(contract, dueDate) {
  const { invoices } = await SgpService.listInvoices({ contract, onlyOpen: true, limit: INVOICES_PER_READ });
  return (invoices || []).find((i) => !i.paid && String(i.dueDate || '').slice(0, 10) === dueDate) || null;
}
