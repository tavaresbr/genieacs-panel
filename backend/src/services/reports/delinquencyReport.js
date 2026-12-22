import { tdb } from '../../config/database.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { TranslatableError } from '../../i18n/index.js';
import { cityOf, clientCities, sameCity } from './customerBaseReport.js';
import { getServiceCities } from '../serviceCitiesService.js';

export const DELINQUENCY_MAX = 20000;
export const RANGES = Object.freeze(['1-7', '8-30', '31-60', '60+']);
const CHUNK = 500;

export const DELINQUENCY_COLUMNS = Object.freeze([
  { header: 'Origem', field: 'source' },
  { header: 'Cliente', field: 'name' },
  { header: 'Documento', field: 'document' },
  { header: 'Contrato', field: 'contract' },
  { header: 'Vencimento', field: 'dueDate' },
  { header: 'Dias de atraso', field: 'daysLate' },
  { header: 'Valor (R$)', field: 'amount' },
  { header: 'Cidade', field: 'city' },
  { header: 'Plano', field: 'plan' }
]);

/** A faixa de atraso (1–7, 8–30, 31–60, +60 dias) de quem está `days` dias atrasado. */
export function rangeOf(days) {
  if (days <= 7) return '1-7';
  if (days <= 30) return '8-30';
  if (days <= 60) return '31-60';
  return '60+';
}

const daysBetween = (due, today) =>
  Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${String(due).slice(0, 10)}T00:00:00Z`)) / 86_400_000);

async function inBatches(values, query) {
  const out = [];
  for (let i = 0; i < values.length; i += CHUNK) {
    // eslint-disable-next-line no-await-in-loop -- poucas rodadas, e o banco responde uma de cada vez
    out.push(...await query(values.slice(i, i + CHUNK)));
  }
  return out;
}

/** Valor em reais como o Excel em português lê: vírgula decimal. */
export const amountText = (cents) => (cents === null || cents === undefined
  ? '' : (Number(cents) / 100).toFixed(2).replace('.', ','));

/**
 * Inadimplência: o que está vencido e não foi pago.
 *
 * Duas fontes, e elas não são iguais — esta é a parte que não se esconde:
 *
 * - **Asaas**: as cobranças (`PENDING`/`OVERDUE`, não apagadas) ficam guardadas
 *   por inteiro, com valor. Entram no valor em aberto.
 * - **SGP**: o painel NÃO guarda as faturas, só a data da fatura em aberto mais
 *   antiga de cada contrato já consultado (`sgp_billing_status`). Entram na
 *   contagem de clientes e por faixa, com valor nulo, e `coverage` diz quantos
 *   contratos foram consultados — a lista do SGP é um piso, nunca o total.
 *
 * @param {{ today?: string, range?: string, q?: string, city?: string, plan?: string }} [options] `today` = AAAA-MM-DD
 */
export async function delinquencyReport({ today, range, q, city, plan } = {}) {
  const hoje = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? '')) ? today : hojeNoFuso(new Date());
  const rows = [];
  const serviceCities = await getServiceCities();

  const charges = await tdb('asaas_charges')
    .whereIn('status', ['PENDING', 'OVERDUE'])
    .where('deleted', false)
    .where('due_date', '<', hoje)
    .select('customer_asaas_id', 'document', 'due_date', 'value_cents')
    .limit(DELINQUENCY_MAX + 1);
  const names = new Map();
  const customerIds = [...new Set(charges.map((c) => c.customer_asaas_id).filter(Boolean))];
  for (const c of await inBatches(customerIds, (chunk) => tdb('asaas_customers').whereIn('asaas_id', chunk).select('asaas_id', 'name'))) {
    names.set(c.asaas_id, c.name);
  }
  for (const c of charges) {
    rows.push({
      source: 'asaas', name: names.get(c.customer_asaas_id) ?? '', document: c.document ?? '', contract: '',
      dueDate: String(c.due_date), daysLate: daysBetween(c.due_date, hoje),
      cents: c.value_cents === null || c.value_cents === undefined ? null : Number(c.value_cents)
    });
  }

  const snapshots = await tdb('sgp_billing_status').select('contract', 'oldest_due_date').limit(DELINQUENCY_MAX + 1);
  const late = snapshots.filter((s) => s.oldest_due_date && String(s.oldest_due_date).slice(0, 10) < hoje);
  const contactNames = new Map();
  for (const c of await inBatches(late.map((s) => s.contract), (chunk) => tdb('sgp_contacts').whereIn('contract', chunk).select('contract', 'client_name', 'document', 'plan', 'address_parts', 'client_ref'))) {
    contactNames.set(String(c.contract), c);
  }
  const cityByClient = await clientCities([...contactNames.values()].map((c) => c.client_ref), serviceCities);
  const cityOfContact = (c) => (c?.client_ref && cityByClient.get(String(c.client_ref))) || cityOf(c?.address_parts, serviceCities);
  for (const s of late) {
    const contact = contactNames.get(String(s.contract));
    rows.push({
      source: 'sgp', name: contact?.client_name ?? '', document: contact?.document ?? '', contract: String(s.contract),
      dueDate: String(s.oldest_due_date).slice(0, 10), daysLate: daysBetween(s.oldest_due_date, hoje), cents: null,
      city: cityOfContact(contact), plan: contact?.plan ?? ''
    });
  }
  // A cobrança do Asaas acha cidade e plano pelo CPF/CNPJ, quando ele também é contrato do SGP.
  const documents = [...new Set(rows.filter((r) => r.source === 'asaas' && r.document).map((r) => r.document))];
  const byDocument = new Map();
  for (const c of await inBatches(documents, (chunk) => tdb('sgp_contacts').whereIn('document', chunk).select('document', 'plan', 'address_parts', 'client_ref'))) {
    if (!byDocument.has(String(c.document))) byDocument.set(String(c.document), c);
  }
  const cityByDocumentClient = await clientCities([...byDocument.values()].map((c) => c.client_ref), serviceCities);
  for (const r of rows) {
    if (r.source !== 'asaas') continue;
    const c = byDocument.get(String(r.document));
    r.city = (c?.client_ref && cityByDocumentClient.get(String(c.client_ref))) || cityOf(c?.address_parts, serviceCities);
    r.plan = c?.plan ?? '';
  }
  if (rows.length > DELINQUENCY_MAX) {
    throw new TranslatableError('reports.exportTooLarge', null, { status: 413, code: 'export_too_large' });
  }

  const [{ n: contracts }] = await tdb('sgp_contacts').whereNotNull('contract').count({ n: '*' });
  const [{ n: asaasCount }] = await tdb('asaas_charges').count({ n: '*' });

  const text = String(q ?? '').trim().toLowerCase();
  const wantedCity = String(city ?? '').trim();
  const wantedPlan = String(plan ?? '').trim();
  const kept = rows
    .filter((r) => (!RANGES.includes(range) || rangeOf(r.daysLate) === range))
    .filter((r) => !wantedCity || sameCity(r.city, wantedCity))
    .filter((r) => !wantedPlan || r.plan === wantedPlan)
    .filter((r) => !text || `${r.name} ${r.contract} ${r.document}`.toLowerCase().includes(text))
    .sort((a, b) => b.daysLate - a.daysLate);

  const byRange = Object.fromEntries(RANGES.map((r) => [r, { count: 0, cents: 0 }]));
  let openCents = 0;
  const customers = new Set();
  for (const r of kept) {
    const slot = byRange[rangeOf(r.daysLate)];
    slot.count += 1;
    if (r.cents !== null) { slot.cents += r.cents; openCents += r.cents; }
    customers.add(r.document || `${r.source}:${r.contract || r.name}`);
  }
  const distinct = (field) => [...new Set(rows.map((r) => r[field]).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return {
    sources: { asaas: Number(asaasCount) > 0, sgp: snapshots.length > 0 },
    coverage: { contracts: Number(contracts), checked: snapshots.length },
    summary: {
      openCents,
      customers: customers.size,
      avgDaysLate: kept.length ? Math.round(kept.reduce((s, r) => s + r.daysLate, 0) / kept.length) : 0,
      byRange,
      cities: distinct('city'),
      plans: distinct('plan')
    },
    rows: kept
  };
}

/** A linha da planilha: valor em reais com vírgula, vazio quando a origem não guarda valor. */
export const delinquencyCsvRow = (r) => ({ ...r, amount: amountText(r.cents) });
