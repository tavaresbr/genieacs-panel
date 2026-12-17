const DAY = 86_400_000;

export const OFFLINE_COLUMNS = Object.freeze([
  { header: 'Série', field: 'serial' },
  { header: 'Modelo', field: 'model' },
  { header: 'PPPoE', field: 'pppoe' },
  { header: 'Último contato', field: 'lastInform' },
  { header: 'Dias sem contato', field: 'daysText' },
  { header: 'ID do cliente', field: 'customerId' }
]);

/**
 * Aparelhos sem contato há mais de `days` dias, os mais antigos primeiro. Quem
 * nunca informou entra no fim, sem contagem de dias ("nunca visto").
 *
 * Puro: recebe os aparelhos no formato de `getDevicesForExport`.
 */
export function offlineReport(devices, { days = 7, now = Date.now() } = {}) {
  const rows = [];
  let neverSeen = 0;
  for (const device of devices || []) {
    const at = device._lastInform ? new Date(device._lastInform).getTime() : Number.NaN;
    const known = Number.isFinite(at);
    const daysOffline = known ? Math.floor((now - at) / DAY) : null;
    if (known && daysOffline < days) continue;
    if (!known) neverSeen += 1;
    rows.push({
      serial: device.SerialNumber ?? '',
      model: device.productclass ?? '',
      pppoe: device.pppoe ?? '',
      lastInform: known ? device._lastInform : '',
      daysOffline,
      customerId: device.customerId ?? ''
    });
  }
  rows.sort((a, b) => (b.daysOffline ?? -1) - (a.daysOffline ?? -1));
  // Quem nunca informou vai para o fim, e não para o topo como "infinito".
  rows.sort((a, b) => Number(a.daysOffline === null) - Number(b.daysOffline === null));
  return {
    summary: { total: rows.length, neverSeen, over30: rows.filter((r) => (r.daysOffline ?? 0) >= 30).length },
    rows
  };
}

export const offlineCsvRow = (row) => ({ ...row, daysText: row.daysOffline === null ? 'nunca visto' : String(row.daysOffline) });
