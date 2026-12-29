/**
 * A leitura do que chega de fora nas contas a pagar e a receber: campos do
 * corpo, filtros da lista e a baixa. Puro, fora o erro do financeiro.
 */
import { isRealDate } from './financeDates.js';
import { fail } from './financeStore.js';

export const PAGE_SIZE = 25;
/**
 * O teto de linhas de um recorte (planilhas e a lista de contas a receber).
 * Objeto, e não constante, para o teste baixar o teto sem gravar 20 mil linhas.
 */
export const LIMITS = { rows: 20_000 };

export function text(value, max, requiredError) {
  const out = typeof value === 'string' ? value.trim() : '';
  if (!out) fail(requiredError);
  if (out.length > max) fail('tooLong');
  return out;
}

export function cents(value) {
  if (!Number.isSafeInteger(value) || value <= 0) fail('invalidAmount');
  return value;
}

export function date(value) {
  if (!isRealDate(value)) fail('invalidDate');
  return value;
}

export function oneOf(value, list, error) {
  if (!list.includes(value)) fail(error);
  return value;
}

export function notes(value) {
  if (value !== undefined && value !== null && typeof value !== 'string') fail('invalidNotes');
  const out = (value ?? '').trim();
  if (out.length > 2000) fail('tooLong');
  return out || null;
}

/** As colunas a gravar a partir do corpo; com `partial`, só o que veio. */
export function columnsFrom(fields, body, { partial = false } = {}) {
  const out = {};
  for (const [field, [column, parse]] of Object.entries(fields)) {
    if (partial && body[field] === undefined) continue;
    out[column] = parse(body[field]);
  }
  return out;
}

export const numberOrNull = (value) => (value === null || value === undefined ? null : Number(value));

/** Um parâmetro da URL como texto; repetido, vale o primeiro. */
export const queryReader = (query) => (name) => String((Array.isArray(query[name]) ? query[name][0] : query[name]) ?? '').trim();

/** Os filtros comuns às duas listas. */
export function listFilters(query, statuses) {
  const one = queryReader(query);
  return {
    status: oneOf(one('status') || 'all', statuses, 'invalidFilter'),
    from: one('from') ? date(one('from')) : null,
    to: one('to') ? date(one('to')) : null,
    settledFrom: one('settledFrom') ? date(one('settledFrom')) : null,
    settledTo: one('settledTo') ? date(one('settledTo')) : null,
    q: one('q').slice(0, 100),
    page: Math.min(Math.max(Number.parseInt(one('page'), 10) || 1, 1), 1_000_000)
  };
}

/** O pedido recorta pelo dia da baixa (pagamento ou recebimento)? */
export const hasSettledRange = ({ settledFrom, settledTo }) => Boolean(settledFrom || settledTo);

/** Só o que foi quitado entre `settledFrom` e `settledTo`; `column` guarda o dia da baixa. */
export function whereSettledBetween(query, column, { settledFrom, settledTo }) {
  query.whereNotNull(column);
  if (settledFrom) query.where(column, '>=', settledFrom);
  if (settledTo) query.where(column, '<=', settledTo);
}

/** A data e o valor de uma baixa: por padrão hoje e o valor da conta; nunca no futuro. */
export function settlement(rawDate, rawAmount, defaultCents, today) {
  const on = rawDate ? date(rawDate) : today;
  if (on > today) fail('futureDate');
  const amount = rawAmount === undefined || rawAmount === null ? Number(defaultCents) : cents(rawAmount);
  return { date: on, amount };
}
