import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';

/** As situações do Asaas que querem dizer "o dinheiro entrou". */
export const PAID_STATUSES = Object.freeze(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);
export const RECEIPTS_MAX = 50000;

export const money = (cents) => ((Number(cents) || 0) / 100).toFixed(2).replace('.', ',');

export const RECEIPTS_COLUMNS = Object.freeze([
  { header: 'Data', field: 'date' },
  { header: 'Pagamentos', field: 'count' },
  { header: 'Total (R$)', field: 'totalText' },
  { header: 'Pagamentos no SGP', field: 'sgpCount' },
  { header: 'Total no SGP (R$)', field: 'sgpTotalText' }
]);

const AMOUNT_KEYS = /^(valor_?pago|valor_?baixa|valor|amount|value)$/i;

/** "1.234,56", "89.90" ou 89.9 viram centavos; o que não for número vira null. */
export function toCents(raw) {
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? Math.round(raw * 100) : null;
  if (typeof raw !== 'string') return null;
  const t = raw.replace(/[^\d.,-]/g, '');
  if (!t || t === '-') return null;
  const n = Number(t.includes(',') ? t.replace(/\./g, '').replace(',', '.') : t);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : null;
}

/** O valor que o aviso do SGP traz, se trouxer: cada instalação escreve o corpo do seu jeito. */
export function amountFromPayload(text, depth = 0, parsed) {
  let body = parsed;
  if (body === undefined) {
    try { body = JSON.parse(text); } catch { return null; }
  }
  if (!body || typeof body !== 'object' || depth > 3) return null;
  for (const [key, value] of Object.entries(body)) {
    if (AMOUNT_KEYS.test(key)) {
      const cents = toCents(value);
      if (cents !== null) return cents;
    }
  }
  for (const value of Object.values(body)) {
    if (value && typeof value === 'object') {
      const cents = amountFromPayload(null, depth + 1, value);
      if (cents !== null) return cents;
    }
  }
  return null;
}

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Recebimentos dos últimos `days` dias, por dia, a partir das cobranças da conta
 * Asaas do provedor (`asaas_charges`, pela data de pagamento). O SGP não
 * entrega o histórico de faturas pagas; o que o painel tem dele são os AVISOS
 * de pagamento confirmado (`sgp_events`), contados à parte em `summary.sgp`:
 * a quantidade vale sempre, e o valor só onde o aviso traz um (`withAmount`).
 * Um boleto pago nos dois lugares aparece nos dois: não se soma um ao outro.
 * `firstPayment` diz desde quando o painel tem dado.
 */
export async function receiptsReport({ days = 30, today } = {}) {
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? '')) ? today : hojeNoFuso(new Date());
  const since = addDays(hoje, -(days - 1));
  const found = await tdb('asaas_charges')
    .whereIn('status', PAID_STATUSES)
    .where({ deleted: false })
    .whereNotNull('payment_date')
    .where('payment_date', '>=', since)
    .where('payment_date', '<=', hoje)
    .limit(RECEIPTS_MAX)
    .select('payment_date', 'value_cents', 'billing_type');
  const byDay = new Map();
  const byType = new Map();
  let total = 0;
  for (const c of found) {
    const cents = Number(c.value_cents) || 0;
    total += cents;
    const d = byDay.get(c.payment_date) ?? { date: c.payment_date, count: 0, totalCents: 0 };
    d.count += 1;
    d.totalCents += cents;
    byDay.set(c.payment_date, d);
    const t = String(c.billing_type || '—');
    byType.set(t, (byType.get(t) ?? 0) + cents);
  }
  // Avisos do SGP: por dia no fuso do provedor, um por contrato+dia+valor, porque
  // o mesmo pagamento pode chegar pelo webhook e pela reconciliação.
  const sgpDays = new Map();
  const seen = new Set();
  let sgpCount = 0;
  let sgpCents = 0;
  let sgpWithAmount = 0;
  const events = await tdb('sgp_events')
    .where({ type: 'payment_confirmed' })
    .where('received_at', '>=', new Date(Date.parse(`${since}T00:00:00Z`) - 86_400_000))
    .limit(RECEIPTS_MAX)
    .select('contract', 'occurred_at', 'received_at', 'payload');
  for (const e of events) {
    const when = e.occurred_at ?? e.received_at;
    if (!when) continue;
    const day = hojeNoFuso(new Date(when));
    if (day < since || day > hoje) continue;
    const cents = amountFromPayload(e.payload);
    const key = `${e.contract ?? ''}|${day}|${cents ?? ''}`;
    if (e.contract && seen.has(key)) continue;
    seen.add(key);
    const d = sgpDays.get(day) ?? { count: 0, cents: 0 };
    d.count += 1;
    sgpCount += 1;
    if (cents !== null) { d.cents += cents; sgpCents += cents; sgpWithAmount += 1; }
    sgpDays.set(day, d);
  }
  const first = await tdb('asaas_charges').whereIn('status', PAID_STATUSES).whereNotNull('payment_date').min({ d: 'payment_date' }).first();
  for (const day of sgpDays.keys()) if (!byDay.has(day)) byDay.set(day, { date: day, count: 0, totalCents: 0 });
  const rows = [...byDay.values()]
    .map((r) => ({ ...r, sgpCount: sgpDays.get(r.date)?.count ?? 0, sgpTotalCents: sgpDays.get(r.date)?.cents ?? 0 }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
  return {
    summary: {
      count: found.length,
      totalCents: total,
      avgCents: found.length ? Math.round(total / found.length) : 0,
      firstPayment: first?.d ?? null,
      sgp: { count: sgpCount, withAmount: sgpWithAmount, totalCents: sgpCents },
      byType: [...byType.entries()].map(([type, cents]) => ({ type, cents })).sort((a, b) => b.cents - a.cents)
    },
    rows
  };
}

export const receiptsCsvRow = (row) => ({ ...row, totalText: money(row.totalCents), sgpTotalText: money(row.sgpTotalCents) });
