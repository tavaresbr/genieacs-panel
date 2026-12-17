export const MODELS_COLUMNS = Object.freeze([
  { header: 'Fabricante', field: 'manufacturer' },
  { header: 'Modelo', field: 'model' },
  { header: 'Firmware', field: 'firmware' },
  { header: 'Aparelhos', field: 'count' },
  { header: 'Situação', field: 'statusText' }
]);

/**
 * Quantos aparelhos por modelo e firmware. "Divergente" é o firmware que não é o
 * mais comum DAQUELE modelo — o painel não conhece o firmware oficial de cada
 * fabricante, então a conta é relativa à própria base. Em empate, vale o
 * firmware que aparece primeiro em ordem alfabética (estável entre leituras).
 *
 * Puro: recebe os aparelhos no formato de `getDevicesForExport`.
 */
export function modelsReport(devices) {
  const byModel = new Map();
  for (const device of devices || []) {
    const manufacturer = String(device.manufacturer ?? '').trim();
    const model = String(device.productclass ?? '').trim() || '—';
    const firmware = String(device.softwareId ?? '').trim() || '—';
    const key = `${manufacturer}\u0000${model}`;
    if (!byModel.has(key)) byModel.set(key, { manufacturer, model, firmwares: new Map() });
    const entry = byModel.get(key);
    entry.firmwares.set(firmware, (entry.firmwares.get(firmware) || 0) + 1);
  }
  const rows = [];
  let divergent = 0;
  let total = 0;
  for (const { manufacturer, model, firmwares } of byModel.values()) {
    const sorted = [...firmwares].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
    const dominant = sorted[0][0];
    for (const [firmware, count] of sorted) {
      const isDominant = firmware === dominant;
      total += count;
      if (!isDominant) divergent += count;
      rows.push({ manufacturer, model, firmware, count, dominant: isDominant });
    }
  }
  rows.sort((a, b) => a.manufacturer.localeCompare(b.manufacturer)
    || a.model.localeCompare(b.model) || b.count - a.count);
  return { summary: { total, models: byModel.size, divergent }, rows };
}

export const modelsCsvRow = (row) => ({ ...row, statusText: row.dominant ? 'mais comum' : 'divergente' });
