import DeviceService from '../deviceService.js';

/**
 * Aparelhos com o sinal óptico fora do padrão.
 *
 * "Fora do padrão" é a faixa `Danger` do painel (RX abaixo de −27 dBm), a mesma
 * que a lista de equipamentos pinta de vermelho; com `bucket: 'poor'` entra
 * também a `Poor`. Aparelho sem leitura (`Unknown`) NÃO entra: falta de medida
 * não é sinal ruim, e listá-lo mandaria o técnico a campo sem motivo.
 *
 * Puro: recebe os aparelhos já lidos (o formato de `getDevicesForExport`).
 *
 * @param {object[]} devices
 * @param {{ bucket?: 'danger'|'poor' }} [options]
 * @returns {{ summary: { total:number, danger:number, poor:number },
 *   rows: Array<{ serial, model, pppoe, rxPower:number, lastInform, customerId }> }}
 */
export function weakSignalReport(devices, { bucket = 'danger' } = {}) {
  const wanted = bucket === 'poor' ? new Set(['Danger', 'Poor']) : new Set(['Danger']);
  const rows = [];
  let danger = 0;
  let poor = 0;
  for (const device of devices || []) {
    const faixa = DeviceService.rxBucket(device.rxpower);
    if (!wanted.has(faixa)) continue;
    if (faixa === 'Danger') danger += 1; else poor += 1;
    rows.push({
      serial: device.SerialNumber ?? '',
      model: device.productclass ?? '',
      pppoe: device.pppoe ?? '',
      rxPower: Number(device.rxpower),
      lastInform: device._lastInform ?? '',
      customerId: device.customerId ?? ''
    });
  }
  rows.sort((a, b) => a.rxPower - b.rxPower);
  return { summary: { total: rows.length, danger, poor }, rows };
}

export const WEAK_SIGNAL_COLUMNS = Object.freeze([
  { header: 'Série', field: 'serial' },
  { header: 'Modelo', field: 'model' },
  { header: 'PPPoE', field: 'pppoe' },
  { header: 'RX (dBm)', field: 'rxText' },
  { header: 'Último contato', field: 'lastInform' },
  { header: 'ID do cliente', field: 'customerId' }
]);

/** A linha da planilha: o RX com vírgula decimal, como o Excel em português lê. */
export const weakSignalCsvRow = (row) => ({ ...row, rxText: String(row.rxPower).replace('.', ',') });
