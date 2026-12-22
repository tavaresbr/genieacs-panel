import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Brazilian municipalities per state (IBGE), used to canonicalise the spelling
 * of cities typed by hand ("SANTAREM" -> "Santarém").
 *
 * The JSON files in `src/data/br-cities/<UF>.json` (one array of names per
 * state, 5570 in total) are git-tracked copies of the frontend pick list at
 * `frontend/src/lib/br-cities/`, itself generated from the IBGE municipalities
 * API. Keep the two in sync when the list is regenerated.
 */
const DATA_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'br-cities');

const cache = new Map();

/** Case-, accent- and spacing-insensitive comparison key. */
export function normalizeCityName(value) {
  return String(value ?? '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeState(state) {
  const uf = String(state ?? '').trim().toUpperCase();
  return /^[A-Z]{2}$/.test(uf) ? uf : '';
}

/** normalized name -> listed spelling, for one state; `null` when the state has no list. */
function loadState(uf) {
  if (cache.has(uf)) return cache.get(uf);
  let map = null;
  try {
    const names = JSON.parse(fs.readFileSync(path.join(DATA_DIR, `${uf}.json`), 'utf8'));
    map = new Map();
    for (const name of names) {
      const key = normalizeCityName(name);
      if (!map.has(key)) map.set(key, name);
    }
  } catch {
    map = null;
  }
  cache.set(uf, map);
  return map;
}

/** The listed spelling of `city` in `state`, or `null` when it is not a municipality there. */
export function canonicalCity(state, city) {
  const uf = normalizeState(state);
  if (!uf) return null;
  const map = loadState(uf);
  if (!map) return null;
  return map.get(normalizeCityName(city)) ?? null;
}

/**
 * The canonical `{ city, state }` of an address, or `null` when it cannot be
 * matched. With a valid state the state's list decides; with none (or an unknown
 * one) only the tenant's service cities are tried — a unique normalised match
 * also fills the state.
 */
export function matchAddressCity({ city, state } = {}, serviceCities = []) {
  const name = String(city ?? '').trim();
  if (!name) return null;
  const uf = normalizeState(state);
  if (uf && loadState(uf)) {
    const listed = canonicalCity(uf, name);
    return listed ? { city: listed, state: uf } : null;
  }
  const key = normalizeCityName(name);
  const matches = (Array.isArray(serviceCities) ? serviceCities : [])
    .filter((c) => c && normalizeCityName(c.city) === key && normalizeState(c.state));
  const distinct = new Map(matches.map((c) => [normalizeState(c.state), c]));
  if (distinct.size !== 1) return null;
  const [match] = distinct.values();
  const matchState = normalizeState(match.state);
  return { city: canonicalCity(matchState, match.city) ?? String(match.city).trim(), state: matchState };
}

/** Best-effort canonical `{ city, state }`; what cannot be matched comes back unchanged — nothing is invented. */
export function canonicalizeAddressCity(address = {}, serviceCities = []) {
  return matchAddressCity(address, serviceCities) ?? { city: address?.city, state: address?.state };
}

export default { normalizeCityName, canonicalCity, matchAddressCity, canonicalizeAddressCity };
