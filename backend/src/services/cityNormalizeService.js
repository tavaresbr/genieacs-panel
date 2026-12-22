import { tdb } from '../config/database.js';
import SgpClient from '../models/SgpClient.js';
import { matchAddressCity } from '../utils/brCities.js';
import { getServiceCities } from './serviceCitiesService.js';

const BATCH = 500;
const SAMPLES = 10;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (v === undefined || v === null ? '' : String(v).trim());

/**
 * The operator-typed address blocks of one `overrides` object. Each field is kept
 * as `{ value, by, at }` (see contactProfileService): `address` holds one address
 * object, `extraAddresses` a list of them. Returns the address objects to look at.
 */
function addressesIn(overrides) {
  const found = [];
  const main = overrides?.address?.value;
  if (isObject(main)) found.push(main);
  const extra = overrides?.extraAddresses?.value;
  if (Array.isArray(extra)) for (const a of extra) if (isObject(a)) found.push(a);
  return found;
}

/**
 * Fixes the spelling of the city (and fills the state when the tenant's service
 * cities settle it) in the addresses an operator typed, `sgp_clients.overrides`
 * only: `sgp_clients.address` and `sgp_contacts.address_parts` are SGP mirrors
 * rewritten by every sync and are never touched.
 *
 * Idempotent; `apply: false` (default) only reports. Runs inside the current
 * tenant scope.
 *
 * @returns {Promise<{ applied: boolean, scanned: number, changed: number, unmatched: number,
 *   samples: Array<{ from: string, to: string, count: number }> }>}
 */
export async function run({ apply = false } = {}) {
  const serviceCities = await getServiceCities();
  let scanned = 0;
  let changed = 0;
  let unmatched = 0;
  const samples = new Map();
  let lastId = 0;

  for (;;) {
    const rows = await tdb('sgp_clients').where('id', '>', lastId).orderBy('id', 'asc').limit(BATCH).select('id', 'overrides');
    if (rows.length === 0) break;
    lastId = rows[rows.length - 1].id;
    for (const row of rows) {
      const client = SgpClient.parse(row);
      const overrides = client.overrides;
      if (!isObject(overrides)) continue;
      const addresses = addressesIn(overrides);
      if (addresses.length === 0) continue;
      scanned += 1;
      let dirty = false;
      for (const address of addresses) {
        const city = text(address.city);
        if (!city) continue;
        const next = matchAddressCity({ city, state: address.state }, serviceCities);
        if (!next) {
          unmatched += 1;
          continue;
        }
        const cityChanged = next.city !== address.city;
        const stateChanged = next.state !== text(address.state);
        if (!cityChanged && !stateChanged) continue;
        changed += 1;
        dirty = true;
        const label = (c, st) => (st ? `${c}/${st}` : c);
        const key = `${label(city, text(address.state))}\u0000${label(next.city, next.state)}`;
        samples.set(key, (samples.get(key) ?? 0) + 1);
        address.city = next.city;
        address.state = next.state;
      }
      if (dirty && apply) await SgpClient.update(client.id, { overrides });
    }
    if (rows.length < BATCH) break;
  }

  return {
    applied: Boolean(apply),
    scanned,
    changed,
    unmatched,
    samples: [...samples]
      .map(([key, count]) => {
        const [from, to] = key.split('\u0000');
        return { from, to, count };
      })
      .sort((a, b) => b.count - a.count)
      .slice(0, SAMPLES)
  };
}

export default { run };
