import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';

/** As situações do Asaas que querem dizer "o dinheiro entrou". */
export const PAID_STATUSES = Object.freeze(['RECEIVED', 'CONFIRMED', 'RECEIVED_IN_CASH']);
export const RECEIPTS_MAX = 50000;

export const money = (cents) => ((Number(cents) || 0) / 100).toFixed(2).replace('.', ',');

export const RECEIPTS_COLUMNS = Object.freeze([
  { header: 'Data', field: 'date' },
  { header: 'Pagamentos', field: 'count' },
  { header: 'Total (R$)', field: 'totalText' }
]);

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * Recebimentos dos últimos `days` dias, por dia, a partir das cobranças da conta
 * Asaas do provedor (`asaas_charges`, pela data de pagamento). Só vê o que está
 * no Asaas: o SGP não entrega o histórico de faturas pagas, então pagamentos
 * dele não entram. `firstPayment` diz desde quando o painel tem dado.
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
  const first = await tdb('asaas_charges').whereIn('status', PAID_STATUSES).whereNotNull('payment_date').min({ d: 'payment_date' }).first();
  const rows = [...byDay.values()].sort((a, b) => (a.date < b.date ? 1 : -1));
  return {
    summary: {
      count: found.length,
      totalCents: total,
      avgCents: found.length ? Math.round(total / found.length) : 0,
      firstPayment: first?.d ?? null,
      byType: [...byType.entries()].map(([type, cents]) => ({ type, cents })).sort((a, b) => b.cents - a.cents)
    },
    rows
  };
}

export const receiptsCsvRow = (row) => ({ ...row, totalText: money(row.totalCents) });
