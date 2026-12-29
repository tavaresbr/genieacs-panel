import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { money } from './receiptsReport.js';

export const FORECAST_COLUMNS = Object.freeze([
  { header: 'Vencimento', field: 'month' },
  { header: 'Cobranças', field: 'count' },
  { header: 'Total (R$)', field: 'totalText' },
  { header: 'Contratos SGP com fatura em aberto', field: 'sgpContracts' }
]);

/**
 * O que ainda se espera receber: as cobranças em aberto da conta Asaas
 * (`PENDING`/`OVERDUE`), por mês de vencimento; o que já venceu vai junto na
 * linha "vencido". É a soma do que está cobrado, não uma estimativa: não
 * considera inadimplência futura.
 *
 * O SGP entra só como contagem: o painel não guarda as faturas dele, apenas a
 * data da fatura em aberto mais antiga de cada contrato já consultado
 * (`sgp_billing_status`). Cada contrato conta uma vez, no mês dessa fatura, e
 * sem valor; `summary.sgp.checked` diz quantos contratos foram consultados
 * — a contagem é um piso, nunca o total.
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
  // SGP: contratos consultados com fatura em aberto, no mês da mais antiga.
  const snapshots = await tdb('sgp_billing_status').select('oldest_due_date');
  let sgpContracts = 0;
  let sgpOverdue = 0;
  let sgpNext30 = 0;
  for (const s of snapshots) {
    const due = String(s.oldest_due_date ?? '').slice(0, 10);
    if (!due) continue;
    const late = due < hoje;
    const key = late ? 'overdue' : due.slice(0, 7);
    const b = buckets.get(key) ?? { month: key, count: 0, totalCents: 0 };
    b.sgpContracts = (b.sgpContracts ?? 0) + 1;
    buckets.set(key, b);
    sgpContracts += 1;
    if (late) sgpOverdue += 1;
    else if (due <= limit30) sgpNext30 += 1;
  }
  const [{ n: totalContracts }] = await tdb('sgp_contacts').whereNotNull('contract').count({ n: '*' });
  const order = (k) => (k === 'overdue' ? '0' : k === 'noDate' ? '9' : `1${k}`);
  const rows = [...buckets.values()].map((b) => ({ ...b, sgpContracts: b.sgpContracts ?? 0 })).sort((a, b) => (order(a.month) < order(b.month) ? -1 : 1));
  return {
    summary: {
      count: open.length, totalCents: total, overdueCents: overdue, next30Cents: next30,
      sgp: { contracts: sgpContracts, overdue: sgpOverdue, next30: sgpNext30, checked: snapshots.length, totalContracts: Number(totalContracts) || 0 }
    },
    rows
  };
}

export const forecastCsvRow = (row) => ({
  ...row,
  month: row.month === 'overdue' ? 'Vencido' : row.month === 'noDate' ? 'Sem data' : row.month,
  totalText: money(row.totalCents)
});
