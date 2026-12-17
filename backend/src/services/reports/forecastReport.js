import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { money } from './receiptsReport.js';

export const FORECAST_COLUMNS = Object.freeze([
  { header: 'Vencimento', field: 'month' },
  { header: 'Cobranças', field: 'count' },
  { header: 'Total (R$)', field: 'totalText' }
]);

/**
 * O que ainda se espera receber: as cobranças em aberto da conta Asaas
 * (`PENDING`/`OVERDUE`), por mês de vencimento; o que já venceu vai junto na
 * linha "vencido". É a soma do que está cobrado, não uma estimativa: não
 * considera inadimplência futura nem contratos do SGP, que não guardam fatura.
 */
export async function forecastReport({ today } = {}) {
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? '')) ? today : hojeNoFuso(new Date());
  const open = await tdb('asaas_charges')
    .whereIn('status', ['PENDING', 'OVERDUE'])
    .where({ deleted: false })
    .select('due_date', 'value_cents', 'status');
  const buckets = new Map();
  let total = 0;
  let overdue = 0;
  let next30 = 0;
  const limit30 = new Date(Date.parse(`${hoje}T00:00:00Z`) + 30 * 86_400_000).toISOString().slice(0, 10);
  for (const c of open) {
    const cents = Number(c.value_cents) || 0;
    const due = String(c.due_date ?? '');
    const late = Boolean(due) && due < hoje;
    const key = late ? 'overdue' : (due ? due.slice(0, 7) : 'noDate');
    const b = buckets.get(key) ?? { month: key, count: 0, totalCents: 0 };
    b.count += 1;
    b.totalCents += cents;
    buckets.set(key, b);
    total += cents;
    if (late) overdue += cents;
    else if (due && due <= limit30) next30 += cents;
  }
  const order = (k) => (k === 'overdue' ? '0' : k === 'noDate' ? '9' : `1${k}`);
  const rows = [...buckets.values()].sort((a, b) => (order(a.month) < order(b.month) ? -1 : 1));
  return {
    summary: { count: open.length, totalCents: total, overdueCents: overdue, next30Cents: next30 },
    rows
  };
}

export const forecastCsvRow = (row) => ({
  ...row,
  month: row.month === 'overdue' ? 'Vencido' : row.month === 'noDate' ? 'Sem data' : row.month,
  totalText: money(row.totalCents)
});
