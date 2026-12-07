import { addMonths } from './affiliateService.js';

/**
 * Fatura que rende comissão: a mensalidade (instalação etc. não). "Multa
 * mensalidade", "Juros mensalidade" e acréscimos também citam a palavra, mas
 * são encargo de atraso, não mensalidade: ficam de fora. Roda sobre a
 * descrição já sem acentos e em minúsculas.
 */
export const DEFAULT_INVOICE_PATTERN = /^(?!.*(?:multa|juros|acrescimo)).*mensalidade/;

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

/**
 * O dia do programa é o de Brasília (America/Sao_Paulo, UTC-3 fixo: não há
 * horário de verão desde 2019). `brasiliaClock` devolve o relógio de parede de
 * lá como um `Date` "UTC falso": os getters UTC dele leem o horário de Brasília.
 */
export const BRASILIA_OFFSET_MS = -3 * 3600_000;
export const brasiliaClock = (date) => new Date(date.getTime() + BRASILIA_OFFSET_MS);

/** Meia-noite (UTC) do dia de Brasília de `date`: o que a data AAAA-MM-DD do SGP representa. */
const startOfDay = (date) => {
  const wall = brasiliaClock(date);
  return Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
};

/**
 * A fatura conta para o vínculo? Paga, mensalidade, valor positivo e paga em
 * [started_at, ends_at). O SGP dá a data de pagamento só como AAAA-MM-DD (dia de
 * Brasília): nesse caso a comparação é por dia de Brasília, não por instante —
 * uma confirmação às 23h30 de lá, já no dia seguinte em UTC, ainda conta o
 * pagamento do mesmo dia.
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

/** Meses inteiros de `now` até `end`, no relógio de Brasília; 0 se já passou. */
export function monthsUntil(end, now = new Date()) {
  if (end.getTime() <= now.getTime()) return 0;
  const to = brasiliaClock(end);
  const from = brasiliaClock(now);
  let months = (to.getUTCFullYear() - from.getUTCFullYear()) * 12 + (to.getUTCMonth() - from.getUTCMonth());
  const anchor = new Date(from);
  anchor.setUTCMonth(anchor.getUTCMonth() + months);
  if (anchor.getTime() > to.getTime()) months -= 1;
  return Math.max(months, 0);
}
