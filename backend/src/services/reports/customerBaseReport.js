import { tdb } from '../../config/database.js';
import { TranslatableError } from '../../i18n/index.js';
import SgpClient from '../../models/SgpClient.js';
import WaConversation from '../../models/WaConversation.js';
import { canonicalizeAddressCity, normalizeCityName } from '../../utils/brCities.js';
import { CITY_MAX_LENGTH, getServiceCities } from '../serviceCitiesService.js';

/** Teto de linhas da resposta e da planilha; passando dele, refine o filtro. */
export const CUSTOMER_REPORT_MAX = 20000;

export const CUSTOMER_COLUMNS = Object.freeze([
  { header: 'Contrato', field: 'contract' },
  { header: 'Cliente', field: 'name' },
  { header: 'Situação', field: 'status' },
  { header: 'Plano', field: 'plan' },
  { header: 'Cidade', field: 'city' },
  { header: 'Login', field: 'login' }
]);

/** O endereço dentro do JSON de `address_parts` (texto, ou já objeto); `null` se não há. */
function addressOfParts(raw) {
  if (!raw) return null;
  try {
    const parts = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parts && typeof parts === 'object' ? parts : null;
  } catch {
    return null;
  }
}

/**
 * A cidade de um endereço, já na grafia canônica (lista do IBGE, ou as cidades
 * de atuação quando falta o estado): "SANTAREM" e "Santarém" viram a mesma.
 * Sem correspondência, a cidade volta como foi escrita. Vazio se não há.
 */
export function cityOfAddress(address, serviceCities = []) {
  if (!address || typeof address !== 'object') return '';
  const city = String(address.city ?? '').trim();
  if (!city) return '';
  return String(canonicalizeAddressCity({ city, state: address.state }, serviceCities).city ?? city).trim();
}

/** A cidade dentro do JSON de `address_parts` (texto, ou já objeto); vazio se não há. */
export function cityOf(raw, serviceCities = []) {
  return cityOfAddress(addressOfParts(raw), serviceCities);
}

/** O termo do filtro de cidade como chega do pedido: aparado e no teto de um nome de cidade. */
export const capCityFilter = (value) => String(value ?? '').trim().slice(0, CITY_MAX_LENGTH);

/**
 * O filtro por cidade, sem diferenciar caixa, acento nem espaços (um filtro
 * salvo com a grafia antiga continua valendo). O termo é normalizado uma vez só,
 * fora do laço. `null` quando não há filtro (vazio ou só espaços); um termo que
 * não sobra nada depois de normalizado (só acentos soltos) não casa com ninguém.
 *
 * @returns {((city: unknown) => boolean) | null}
 */
export function cityMatcher(wanted) {
  const term = capCityFilter(wanted);
  if (!term) return null;
  const key = normalizeCityName(term);
  if (!key) return () => false;
  return (city) => normalizeCityName(city) === key;
}

/**
 * O endereço do cliente dono do contrato: o que o operador corrigiu no cadastro
 * (`overrides.address`, guardado como `{ value, by, at }`) vale sobre o que o SGP mandou.
 */
function clientAddressOf(client) {
  const own = client?.overrides?.address;
  const edited = own && typeof own === 'object' ? (own.value && typeof own.value === 'object' ? own.value : own) : null;
  if (edited) return edited;
  return client?.address && typeof client.address === 'object' ? client.address : null;
}

/** A cidade (canônica) do cliente dono do contrato. Vazio se não há. */
export function clientCityOf(client, serviceCities = []) {
  return cityOfAddress(clientAddressOf(client), serviceCities);
}

/**
 * A cidade dos clientes (`sgp_clients`) por `client_ref`, já com a correção do
 * operador sobre a do SGP; quem não tem cidade no cadastro não entra no mapa.
 */
export async function clientCities(refs, serviceCities = []) {
  const unique = [...new Set(refs.filter(Boolean).map(String))];
  const byClient = new Map();
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    for (const row of await tdb('sgp_clients').whereIn('sgp_client_id', chunk).select('sgp_client_id', 'address', 'overrides')) {
      const city = clientCityOf(SgpClient.parse(row), serviceCities);
      if (city) byClient.set(String(row.sgp_client_id), city);
    }
  }
  return byClient;
}

/**
 * Base de clientes: os contratos sincronizados do SGP, com a situação e o
 * plano. CPF/CNPJ, telefone e endereço completo ficam de fora de propósito —
 * a planilha é de gestão, não de contato (para isso há a de Contatos).
 *
 * @param {{ status?: string, plan?: string, city?: string, q?: string }} [filters]
 */
export async function customerBaseReport({ status, plan, city, q } = {}) {
  const query = tdb('sgp_contacts')
    .select('contract', 'client_name', 'status_label', 'plan', 'login', 'address_parts', 'client_ref')
    .orderBy('client_name', 'asc')
    .limit(CUSTOMER_REPORT_MAX + 1);
  if (status) query.where('status_label', String(status));
  if (plan) query.where('plan', String(plan));
  const text = String(q ?? '').trim().toLowerCase();
  if (text) {
    // O escape é o do projeto (`!`), que os três bancos aceitam igual: a barra
    // invertida em `escape '\\'` é erro de sintaxe no MySQL.
    const like = `%${WaConversation.likeTerm(text)}%`;
    query.where((b) => b.whereRaw(`lower(client_name) like ? ${WaConversation.LIKE_ESCAPE}`, [like])
      .orWhereRaw(`lower(contract) like ? ${WaConversation.LIKE_ESCAPE}`, [like]));
  }
  const found = await query;
  if (found.length > CUSTOMER_REPORT_MAX) {
    throw new TranslatableError('reports.exportTooLarge', null, { status: 413, code: 'export_too_large' });
  }
  const serviceCities = await getServiceCities();
  const cityByClient = await clientCities(found.map((r) => r.client_ref), serviceCities);
  const inCity = cityMatcher(city);
  const rows = found.map((r) => ({
    contract: r.contract ?? '',
    name: r.client_name ?? '',
    status: r.status_label ?? '',
    plan: r.plan ?? '',
    city: (r.client_ref && cityByClient.get(String(r.client_ref))) || cityOf(r.address_parts, serviceCities),
    login: r.login ?? ''
  })).filter((r) => !inCity || inCity(r.city));
  const byStatus = {};
  const byPlan = new Map();
  const byCity = new Map();
  for (const row of rows) {
    const c = row.city || '—';
    byCity.set(c, (byCity.get(c) || 0) + 1);
    const s = row.status || '—';
    byStatus[s] = (byStatus[s] || 0) + 1;
    const p = row.plan || '—';
    byPlan.set(p, (byPlan.get(p) || 0) + 1);
  }
  return {
    summary: {
      total: rows.length,
      byStatus,
      byPlan: [...byPlan].map(([name, count]) => ({ plan: name, count })).sort((a, b) => b.count - a.count),
      byCity: [...byCity].map(([name, count]) => ({ city: name, count })).sort((a, b) => b.count - a.count)
    },
    rows
  };
}
