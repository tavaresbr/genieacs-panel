import { addMonths } from './affiliateService.js';

/** Fatura que rende comissão: a mensalidade (instalação, multa etc. não). */
export const DEFAULT_INVOICE_PATTERN = /mensalidade/;

/** Comissão em centavos: `amount` em reais, `bp` em pontos-base; piso. */
export function commissionCents(amount, bp) {
  return Math.floor(Math.round(Number(amount) * 100) * Number(bp) / 10000);
}

/** Fim da janela de comissão; sem dias de brinde no fim do mês. */
export function windowEnd(startedAt, months) {
  return addMonths(startedAt, months);
}

/** A chave estável da fatura: o id do SGP, senão o número do documento. */
export function invoiceKey(invoice) {
  return String(invoice?.sgpId || invoice?.id || '');
}

function stripAccents(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function toDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  if (value === null || value === undefined || value === '') return null;
  const parsed = new Date(DATE_ONLY.test(String(value)) ? `${value}T00:00:00Z` : value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const startOfDay = (date) => Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());

/**
 * A fatura conta para o vínculo? Paga, mensalidade, valor positivo e paga em
 * [started_at, ends_at). O SGP dá a data de pagamento só como AAAA-MM-DD: nesse
 * caso a comparação é por dia (UTC), não por instante.
 */
export function countsForLink(invoice, link, { pattern = DEFAULT_INVOICE_PATTERN } = {}) {
  if (!invoice?.paid || !(Number(invoice.amount) > 0)) return false;
  if (!pattern.test(stripAccents(invoice.description).toLowerCase())) return false;
  const paid = toDate(invoice.paidAt);
  const start = toDate(link?.started_at);
  const end = toDate(link?.ends_at);
  if (!paid || !start || !end) return false;
  const dayOnly = typeof invoice.paidAt === 'string' && DATE_ONLY.test(invoice.paidAt);
  const p = paid.getTime();
  const s = dayOnly ? startOfDay(start) : start.getTime();
  const e = dayOnly ? startOfDay(end) : end.getTime();
  return p >= s && p < e;
}
