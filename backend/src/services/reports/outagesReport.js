import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { inicioDoDiaSp } from '../accountingExportService.js';
import { shiftDay } from './compare.js';

export const OUTAGES_MAX = 20000;

export const OUTAGES_COLUMNS = Object.freeze([
  { header: 'Início', field: 'startedAt' },
  { header: 'Fim', field: 'resolvedAt' },
  { header: 'Ponto da rede', field: 'node' },
  { header: 'Situação', field: 'statusText' },
  { header: 'Duração (min)', field: 'minutesText' },
  { header: 'Aparelhos afetados', field: 'devices' }
]);

const iso = (v) => (v ? new Date(v).toISOString() : '');

/**
 * Quedas dos últimos `days` dias de calendário no fuso do provedor (hoje
 * incluído): duração, aparelhos afetados e reincidência por ponto.
 */
export async function outagesReport({ days = 30, now = new Date() } = {}) {
  // A mesma janela do gráfico por dia: do começo do primeiro dia até agora.
  // Com "agora - days × 24 h" o total contava quedas da véspera que não tinham coluna.
  const lastDay = hojeNoFuso(now);
  const firstDay = shiftDay(lastDay, -(days - 1));
  const since = new Date(inicioDoDiaSp(firstDay));
  const incidents = await tdb('outage_incidents')
    .where('started_at', '>=', since)
    .where('started_at', '<', now)
    .orderBy('started_at', 'desc')
    .limit(OUTAGES_MAX)
    .select('id', 'node_id', 'node_name', 'status', 'started_at', 'resolved_at');
  const counts = new Map();
  const ids = incidents.map((i) => i.id);
  for (let i = 0; i < ids.length; i += 500) {
    // eslint-disable-next-line no-await-in-loop -- poucas rodadas
    const part = await tdb('outage_incident_devices').whereIn('incident_id', ids.slice(i, i + 500))
      .select('incident_id').count({ n: '*' }).groupBy('incident_id');
    for (const p of part) counts.set(p.incident_id, Number(p.n));
  }
  const rows = incidents.map((i) => {
    const start = new Date(i.started_at).getTime();
    const end = i.resolved_at ? new Date(i.resolved_at).getTime() : null;
    return {
      startedAt: iso(i.started_at),
      resolvedAt: iso(i.resolved_at),
      node: i.node_name || i.node_id,
      open: !i.resolved_at,
      minutes: end === null ? null : Math.max(0, Math.round((end - start) / 60_000)),
      devices: counts.get(i.id) || 0
    };
  });
  const closed = rows.filter((r) => r.minutes !== null);
  const byNode = new Map();
  for (const r of rows) byNode.set(r.node, (byNode.get(r.node) || 0) + 1);
  // Quedas por dia (no fuso do provedor), com os dias sem queda em zero, para o gráfico.
  const perDay = new Map();
  for (const i of incidents) {
    const day = hojeNoFuso(new Date(i.started_at));
    perDay.set(day, (perDay.get(day) || 0) + 1);
  }
  const daily = [];
  for (let t = Date.parse(`${firstDay}T00:00:00Z`); t <= Date.parse(`${lastDay}T00:00:00Z`); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    daily.push({ date, count: perDay.get(date) || 0 });
  }
  return {
    summary: {
      daily,
      total: rows.length,
      open: rows.filter((r) => r.open).length,
      avgMinutes: closed.length ? Math.round(closed.reduce((s, r) => s + r.minutes, 0) / closed.length) : 0,
      devices: rows.reduce((s, r) => s + r.devices, 0),
      byNode: [...byNode].map(([node, count]) => ({ node, count })).sort((a, b) => b.count - a.count).slice(0, 5)
    },
    rows
  };
}

export const outagesCsvRow = (row) => ({
  ...row,
  statusText: row.open ? 'em andamento' : 'resolvida',
  minutesText: row.minutes === null ? '' : String(row.minutes)
});
