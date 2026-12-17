import { tdb } from '../../config/database.js';

export const SWAPS_MAX = 20000;

export const SWAPS_COLUMNS = Object.freeze([
  { header: 'Quando', field: 'occurredAt' },
  { header: 'ID do cliente', field: 'customerId' },
  { header: 'PPPoE', field: 'pppoe' },
  { header: 'Contrato', field: 'contract' },
  { header: 'Aparelho anterior', field: 'previousDeviceId' },
  { header: 'Aparelho novo', field: 'deviceId' },
  { header: 'Casado por', field: 'matchedBy' },
  { header: 'Vai e volta', field: 'flappingText' },
  { header: 'Repetições', field: 'repeatCount' }
]);

/** Trocas de aparelho dos últimos `days` dias (`device_swaps`), as mais recentes primeiro. */
export async function swapsReport({ days = 90, now = new Date() } = {}) {
  const since = new Date(now.getTime() - days * 86_400_000);
  const found = await tdb('device_swaps')
    .where('occurred_at', '>=', since)
    .orderBy('occurred_at', 'desc')
    .limit(SWAPS_MAX)
    .select('occurred_at', 'customer_id', 'pppoe_username', 'contract', 'previous_device_id',
      'device_id', 'matched_by', 'flapping', 'repeat_count', 'acknowledged_at');
  const rows = found.map((r) => ({
    occurredAt: r.occurred_at ? new Date(r.occurred_at).toISOString() : '',
    customerId: r.customer_id ?? '',
    pppoe: r.pppoe_username ?? '',
    contract: r.contract ?? '',
    previousDeviceId: r.previous_device_id ?? '',
    deviceId: r.device_id ?? '',
    matchedBy: r.matched_by ?? '',
    flapping: Boolean(r.flapping),
    repeatCount: Number(r.repeat_count) || 1,
    open: !r.acknowledged_at
  }));
  return {
    summary: {
      total: rows.length,
      flapping: rows.filter((r) => r.flapping).length,
      open: rows.filter((r) => r.open).length
    },
    rows
  };
}

export const swapsCsvRow = (row) => ({ ...row, flappingText: row.flapping ? 'sim' : 'não' });
