import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { lastMonths, parseDay } from './dates.js';

export const CHURN_COLUMNS = Object.freeze([
  { header: 'Mês', field: 'month' },
  { header: 'Novos', field: 'added' },
  { header: 'Cancelamentos', field: 'cancelled' },
  { header: 'Saldo', field: 'net' }
]);

/**
 * Entradas e saídas por mês, pelas datas de contrato do SGP. Contrato sem data
 * legível fica fora da conta (e `unreadable` diz quantos, para a tela avisar).
 *
 * @param {{ months?: number, today?: string }} [options]
 */
export async function churnReport({ months = 12, today } = {}) {
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? '')) ? today : hojeNoFuso(new Date());
  const list = lastMonths(months, hoje);
  const bucket = new Map(list.map((m) => [m, { month: m, added: 0, cancelled: 0, net: 0 }]));
  const contacts = await tdb('sgp_contacts').whereNotNull('contract')
    .select('contract_created_at', 'contract_cancelled_at', 'status_reason');
  const reasons = new Map();
  let unreadable = 0;
  for (const c of contacts) {
    const created = parseDay(c.contract_created_at);
    const cancelled = parseDay(c.contract_cancelled_at);
    if (!created && c.contract_created_at) unreadable += 1;
    const addedBucket = created && bucket.get(created.slice(0, 7));
    if (addedBucket) addedBucket.added += 1;
    const cancelledBucket = cancelled && bucket.get(cancelled.slice(0, 7));
    if (cancelledBucket) {
      cancelledBucket.cancelled += 1;
      const reason = String(c.status_reason ?? '').trim() || '—';
      reasons.set(reason, (reasons.get(reason) || 0) + 1);
    }
  }
  const rows = list.map((m) => {
    const b = bucket.get(m);
    b.net = b.added - b.cancelled;
    return b;
  });
  return {
    summary: {
      added: rows.reduce((s, r) => s + r.added, 0),
      cancelled: rows.reduce((s, r) => s + r.cancelled, 0),
      net: rows.reduce((s, r) => s + r.net, 0),
      unreadable,
      byReason: [...reasons].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count).slice(0, 10)
    },
    rows
  };
}
