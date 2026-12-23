import Setting from '../models/Setting.js';
import { TranslatableError } from '../i18n/index.js';

/** The `settings` key that holds the tenant's service cities (JSON list). */
export const SERVICE_CITIES_KEY = 'service_cities';
export const SERVICE_CITIES_MAX = 50;
export const CITY_MAX_LENGTH = 80;

/** The 27 Brazilian federative units. */
export const BRAZILIAN_STATES = Object.freeze([
  'AC', 'AL', 'AP', 'AM', 'BA', 'CE', 'DF', 'ES', 'GO', 'MA', 'MT', 'MS', 'MG', 'PA',
  'PB', 'PR', 'PE', 'PI', 'RJ', 'RN', 'RS', 'RO', 'RR', 'SC', 'SP', 'SE', 'TO'
]);
const STATES = new Set(BRAZILIAN_STATES);

/** Os nomes por extenso, na ordem de `BRAZILIAN_STATES`. */
const STATE_NAMES = [
  'acre', 'alagoas', 'amapa', 'amazonas', 'bahia', 'ceara', 'distrito federal', 'espirito santo', 'goias',
  'maranhao', 'mato grosso', 'mato grosso do sul', 'minas gerais', 'para', 'paraiba', 'parana', 'pernambuco',
  'piaui', 'rio de janeiro', 'rio grande do norte', 'rio grande do sul', 'rondonia', 'roraima',
  'santa catarina', 'sao paulo', 'sergipe', 'tocantins'
];
const STATE_BY_NAME = new Map(STATE_NAMES.map((name, i) => [name, BRAZILIAN_STATES[i]]));

/**
 * A UF de um texto: a sigla em qualquer caixa, ou o nome por extenso (o que o
 * SGP e agendas importadas costumam trazer). `null` quando não é um estado.
 */
export function stateCodeOf(value) {
  const text = String(value ?? '').trim();
  const code = text.toUpperCase();
  if (STATES.has(code)) return code;
  const name = text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
  return STATE_BY_NAME.get(name) ?? null;
}

export class ServiceCitiesError extends TranslatableError {
  constructor(key, { code = 'invalid_service_cities', status = 400, vars = null } = {}) {
    super(key, vars, { code, status });
    this.name = 'ServiceCitiesError';
  }
}

/** Case- and accent-insensitive comparison key. */
function foldKey(city, state) {
  const folded = city.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').replace(/\s+/g, ' ');
  return `${folded}|${state}`;
}

/**
 * Validates and normalises a payload: trimmed cities, uppercase UF, duplicates
 * (case/accent-insensitive, same state) dropped keeping the first.
 * @throws {ServiceCitiesError}
 */
export function normalizeServiceCities(input) {
  if (!Array.isArray(input)) throw new ServiceCitiesError('serviceCities.invalid');
  if (input.length > SERVICE_CITIES_MAX) {
    throw new ServiceCitiesError('serviceCities.tooMany', { code: 'too_many_cities', vars: { max: SERVICE_CITIES_MAX } });
  }
  const seen = new Set();
  const out = [];
  for (const item of input) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new ServiceCitiesError('serviceCities.invalid');
    const city = typeof item.city === 'string' ? item.city.trim().replace(/\s+/g, ' ') : '';
    if (!city || city.length > CITY_MAX_LENGTH) {
      throw new ServiceCitiesError('serviceCities.invalidCity', { code: 'invalid_city', vars: { max: CITY_MAX_LENGTH } });
    }
    const state = typeof item.state === 'string' ? item.state.trim().toUpperCase() : '';
    if (!STATES.has(state)) throw new ServiceCitiesError('serviceCities.invalidState', { code: 'invalid_state' });
    const key = foldKey(city, state);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ city, state });
  }
  return out;
}

/** The saved list; `[]` when unset or when the stored JSON is malformed. */
export async function getServiceCities() {
  const raw = await Setting.getByKey(SERVICE_CITIES_KEY);
  if (!raw) return [];
  let parsed = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return []; }
  }
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter((c) => c && typeof c.city === 'string' && typeof c.state === 'string')
    .map((c) => ({ city: c.city, state: c.state }));
}

/** Validates, saves and returns the normalised list. */
export async function saveServiceCities(input) {
  const cities = normalizeServiceCities(input);
  await Setting.upsert(SERVICE_CITIES_KEY, JSON.stringify(cities));
  return cities;
}

export default { getServiceCities, saveServiceCities, normalizeServiceCities };
