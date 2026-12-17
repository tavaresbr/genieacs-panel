import { tdb } from '../../config/database.js';

export const LINK_GAPS_MAX = 20000;

export const LINK_GAPS_COLUMNS = Object.freeze([
  { header: 'Caso', field: 'kindText' },
  { header: 'Contrato', field: 'contract' },
  { header: 'Cliente', field: 'name' },
  { header: 'Situação', field: 'status' },
  { header: 'Plano', field: 'plan' },
  { header: 'Aparelho', field: 'deviceId' }
]);

/**
 * Onde o contrato e o equipamento não se encontram, nos dois sentidos:
 *
 * - `noDevice`: contrato ATIVO no SGP sem nenhuma ONT vinculada;
 * - `inactiveWithDevice`: ONT ainda vinculada a contrato CANCELADO.
 *
 * Só leitura sobre `sgp_contacts` e `sgp_links`.
 * @param {{ kind?: 'noDevice'|'inactiveWithDevice' }} [options]
 */
export async function linkGapsReport({ kind } = {}) {
  const contacts = await tdb('sgp_contacts').whereNotNull('contract')
    .select('contract', 'client_name', 'status_label', 'plan', 'state');
  const links = await tdb('sgp_links').select('contract', 'device_id', 'client_name', 'status_label', 'plan');
  const linked = new Set(links.map((l) => String(l.contract)));
  const stateOf = new Map(contacts.map((c) => [String(c.contract), c.state]));
  const rows = [];
  for (const c of contacts) {
    if (c.state === 'active' && !linked.has(String(c.contract))) {
      rows.push({ kind: 'noDevice', contract: String(c.contract), name: c.client_name ?? '', status: c.status_label ?? '', plan: c.plan ?? '', deviceId: '' });
    }
  }
  for (const l of links) {
    if (stateOf.get(String(l.contract)) === 'cancelled') {
      rows.push({ kind: 'inactiveWithDevice', contract: String(l.contract), name: l.client_name ?? '', status: l.status_label ?? '', plan: l.plan ?? '', deviceId: l.device_id ?? '' });
    }
  }
  const summary = {
    noDevice: rows.filter((r) => r.kind === 'noDevice').length,
    inactiveWithDevice: rows.filter((r) => r.kind === 'inactiveWithDevice').length
  };
  const kept = rows.filter((r) => !kind || r.kind === kind).slice(0, LINK_GAPS_MAX);
  return { summary, rows: kept };
}

export const linkGapsCsvRow = (row) => ({
  ...row,
  kindText: row.kind === 'noDevice' ? 'ativo sem equipamento' : 'equipamento em contrato cancelado'
});
