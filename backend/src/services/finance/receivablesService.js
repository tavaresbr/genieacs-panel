/**
 * Contas a receber do provedor: os lançamentos manuais
 * (`finance_receivables`) e as cobranças da conta Asaas DELE (`asaas_charges`),
 * lidas na hora e juntadas em memória — nunca `billing_charges`, que é a
 * cobrança da plataforma ao provedor. Todo acesso por `tdb`.
 */
import { tdb, tinsertReturningId } from '../../config/database.js';
import AsaasCharge, { OPEN_STATUSES } from '../../models/AsaasCharge.js';
import { roleHas } from '../../config/permissions.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { normalizeTaxId } from '../../utils/taxId.js';
import AddonService from '../addonService.js';
import AsaasImportService from '../asaasImportService.js';
import AsaasProviderCustomerService from '../asaasProviderCustomerService.js';
import AsaasProviderService from '../asaasProviderService.js';
import ModuleService from '../moduleService.js';
import { PAID_STATUSES } from '../reports/receiptsReport.js';
import { inBatches } from '../reports/delinquencyReport.js';
import { contactKey } from '../waContactService.js';
import { monthRange, statusOf, summarize } from './financeDates.js';
import {
  LIMITS, PAGE_SIZE, cents, columnsFrom, date, hasSettledRange, listFilters, notes, numberOrNull, oneOf,
  queryReader, settlement, text, whereSettledBetween
} from './financeInput.js';
import { fail, findRow } from './financeStore.js';

const TABLE = 'finance_receivables';
const STATUS_FILTERS = ['all', 'open', 'overdue', 'received'];
const SOURCE_FILTERS = ['all', 'asaas', 'manual'];

/** CPF ou CNPJ guardado só com dígitos (é por eles que o dossiê e a exclusão do titular acham a linha). */
function documentColumn(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') fail('invalidDocument');
  if (!value.trim()) return null;
  const digits = normalizeTaxId(value);
  if (digits.length !== 11 && digits.length !== 14) fail('invalidDocument');
  return digits;
}

/** Os campos editáveis: nome na API → coluna e validação. */
const FIELDS = {
  customerName: ['customer_name', (v) => text(v, 160, 'customerRequired')],
  document: ['document', documentColumn],
  description: ['description', (v) => text(v, 255, 'descriptionRequired')],
  amountCents: ['amount_cents', cents],
  dueDate: ['due_date', date],
  notes: ['notes', notes]
};

/**
 * O que a pessoa pode ver e fazer do Asaas agora. Com o módulo ou o add-on
 * fechado (as mesmas portas de `/api/asaas`) é como não ter Asaas.
 */
async function asaasAccess(user) {
  const open = await ModuleService.isEnabled('asaas')
    && await ModuleService.userAllowed('asaas', user)
    && !(await AddonService.refusalFor('asaas'));
  const config = open ? await AsaasProviderService.getConfig() : null;
  const configured = Boolean(config && AsaasProviderService.isReady(config));
  return {
    configured,
    webhookEnabled: configured && config.webhookEnabled,
    canRefresh: configured && roleHas(user?.role, 'asaas.config'),
    // As duas capacidades que a baixa na ficha do cliente exige.
    canSettle: configured && config.allowWriteCharges
      && roleHas(user?.role, 'contacts.edit') && roleHas(user?.role, 'asaas.act')
  };
}

/** Quando o painel leu o Asaas pela última vez: o fim da última importação ou, sem ele, a linha mais nova. */
async function lastReadAt() {
  const finished = (await AsaasImportService.getLastRun())?.finishedAt;
  if (finished) return finished;
  const newest = await tdb('asaas_charges').max({ at: 'last_seen_at' }).first();
  return newest?.at ? new Date(newest.at).toISOString() : null;
}

function manualEntry(row, today) {
  return {
    id: `manual:${row.id}`,
    source: 'manual',
    dueDate: row.due_date,
    customerName: row.customer_name,
    document: row.document ?? null,
    description: row.description,
    notes: row.notes ?? null,
    amountCents: Number(row.amount_cents),
    status: statusOf({ dueDate: row.due_date, settledAt: row.received_at }, today),
    settledAt: row.received_at ?? null,
    settledAmountCents: numberOrNull(row.received_amount_cents),
    invoiceUrl: null
  };
}

/** O nome do cliente fica em branco até `nameCharges`, que só busca os das linhas que precisam dele. */
function asaasEntry(row, today) {
  const paid = PAID_STATUSES.includes(row.status);
  const amountCents = Number(row.value_cents ?? 0);
  return {
    id: `asaas:${row.asaas_id}`,
    source: 'asaas',
    dueDate: row.due_date,
    customerName: '',
    customerAsaasId: row.customer_asaas_id,
    document: row.document ?? null,
    description: row.description ?? '',
    notes: null,
    amountCents,
    // Paga é paga mesmo que o gateway não tenha dito o dia.
    status: paid ? 'settled' : statusOf({ dueDate: row.due_date }, today),
    settledAt: paid ? row.payment_date ?? null : null,
    settledAmountCents: paid ? amountCents : null,
    invoiceUrl: row.invoice_url ?? null
  };
}

/** O recorte de situação e período sobre uma das fontes; `settled` diz o que é "recebida" nela. */
function narrow(query, filters, today, { open, settled, settledOn }) {
  const { status, from, to } = filters;
  if (hasSettledRange(filters)) {
    settled(query);
    whereSettledBetween(query, settledOn, filters);
  }
  if (status === 'overdue') {
    // O atraso antigo não pode sumir por causa do período escolhido na tela.
    open(query);
    query.where('due_date', '<', today);
  } else {
    if (status === 'open') open(query);
    if (status === 'received') settled(query);
    if (from) query.where('due_date', '>=', from);
    if (to) query.where('due_date', '<=', to);
  }
  // Uma a mais que o teto, para saber que ele cortou.
  return query.orderBy('due_date', 'asc').orderBy('id', 'asc').limit(LIMITS.rows + 1);
}

const MANUAL = {
  settledOn: 'received_at',
  open: (query) => query.whereNull('received_at'),
  settled: (query) => query.whereNotNull('received_at')
};
const ASAAS = {
  settledOn: 'payment_date',
  open: (query) => query.whereIn('status', OPEN_STATUSES),
  settled: (query) => query.whereIn('status', PAID_STATUSES)
};

/** As cobranças que entram na tela: em aberto ou pagas, não apagadas (estornada não é conta a receber). */
const charges = () => tdb('asaas_charges')
  .where({ deleted: false })
  .whereIn('status', [...OPEN_STATUSES, ...PAID_STATUSES])
  .whereNotNull('due_date');

/** Preenche o nome das cobranças do Asaas entre as linhas; as manuais já o têm. */
async function nameCharges(entries) {
  const charged = entries.filter((entry) => entry.source === 'asaas');
  const ids = [...new Set(charged.map((entry) => entry.customerAsaasId).filter(Boolean))];
  const customers = await inBatches(ids, (chunk) => tdb('asaas_customers').whereIn('asaas_id', chunk).select('asaas_id', 'name'));
  const names = new Map(customers.map((c) => [c.asaas_id, c.name]));
  for (const entry of charged) entry.customerName = names.get(entry.customerAsaasId) ?? '';
}

/** O contato de cada CPF/CNPJ (a junção da inadimplência), com preferência para o que tem contrato. */
async function contactsByDocument(documents) {
  const wanted = [...new Set(documents.filter(Boolean))];
  const rows = await inBatches(wanted, (chunk) => tdb('sgp_contacts').whereIn('document', chunk)
    .orderBy('id', 'asc').select('id', 'document', 'contract'));
  const out = new Map();
  for (const row of rows) {
    const known = out.get(String(row.document));
    if (!known || (!known.contract && row.contract)) out.set(String(row.document), row);
  }
  return out;
}

/** Contrato e botão de receber, só para as linhas que vão sair. */
async function present(entries, access) {
  const contacts = await contactsByDocument(entries.map((entry) => entry.document));
  return entries.map(({ invoiceUrl, document, description, customerAsaasId, ...entry }) => {
    const contact = document ? contacts.get(document) : null;
    const open = entry.status !== 'settled';
    return {
      ...entry,
      document,
      contract: contact?.contract ? String(contact.contract) : null,
      description,
      invoiceUrl,
      canSettle: entry.source === 'manual' ? open : open && access.canSettle && Boolean(contact)
    };
  });
}

function parseFilters(query) {
  const source = oneOf(queryReader(query)('source') || 'all', SOURCE_FILTERS, 'invalidFilter');
  return { ...listFilters(query, STATUS_FILTERS), source };
}

/** Nome, descrição ou, quando o que se digitou é um número de documento, os dígitos dele. */
function matcher(q) {
  if (!q) return () => true;
  const term = q.toLowerCase();
  const digits = /^[\d./\s-]+$/.test(q) ? normalizeTaxId(q) : '';
  return (entry) => entry.customerName.toLowerCase().includes(term)
    || entry.description.toLowerCase().includes(term)
    || (digits !== '' && String(entry.document ?? '').includes(digits));
}

const byDue = (a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id, 'en', { numeric: true });

/**
 * As duas fontes, filtradas e em ordem de vencimento, até o teto. `truncated`
 * diz que ficou linha de fora: os vencimentos mais novos, de uma origem ou da
 * junção. Só com busca os nomes já vêm preenchidos (é neles que ela procura).
 */
async function collect(filters, access, today) {
  const { source } = filters;
  const manual = source === 'asaas' ? [] : await narrow(tdb(TABLE), filters, today, MANUAL);
  const asaas = source === 'manual' || !access.configured ? [] : await narrow(charges(), filters, today, ASAAS);
  const overflowed = manual.length > LIMITS.rows || asaas.length > LIMITS.rows;
  const all = [
    ...manual.slice(0, LIMITS.rows).map((row) => manualEntry(row, today)),
    ...asaas.slice(0, LIMITS.rows).map((row) => asaasEntry(row, today))
  ];
  if (filters.q) await nameCharges(all);
  const entries = all.filter(matcher(filters.q)).sort(byDue);
  return { entries: entries.slice(0, LIMITS.rows), truncated: overflowed || entries.length > LIMITS.rows };
}

/** Os quatro cartões: tudo o que falta receber e o recebido no mês, qualquer que seja o filtro. */
async function summaryOf(access, today) {
  const { from } = monthRange(today);
  const manual = await tdb(TABLE)
    .where((q) => q.whereNull('received_at').orWhere('received_at', '>=', from))
    .select('due_date', 'amount_cents', 'received_at', 'received_amount_cents');
  const rows = manual.map((row) => ({
    dueDate: row.due_date,
    amountCents: row.amount_cents,
    settledAt: row.received_at,
    settledAmountCents: row.received_amount_cents
  }));
  if (access.configured) {
    const asaas = await charges()
      .where((q) => q.whereIn('status', OPEN_STATUSES).orWhere('payment_date', '>=', from))
      .select('due_date', 'value_cents', 'status', 'payment_date');
    for (const row of asaas) {
      const paid = PAID_STATUSES.includes(row.status);
      rows.push({
        dueDate: row.due_date,
        amountCents: row.value_cents,
        settledAt: paid ? row.payment_date : null,
        settledAmountCents: paid ? row.value_cents : null
      });
    }
  }
  return summarize(rows, today);
}

/** A linha manual já gravada, como a lista a devolve. */
async function savedRow(id, today) {
  const [row] = await present([manualEntry(await findRow(TABLE, id), today)], { canSettle: false });
  return row;
}

class ReceivablesService {
  static async list(query = {}, { user } = {}, today = hojeNoFuso()) {
    const filters = parseFilters(query);
    const access = await asaasAccess(user);
    const { entries, truncated } = await collect(filters, access, today);
    const start = (filters.page - 1) * PAGE_SIZE;
    const page = entries.slice(start, start + PAGE_SIZE);
    if (!filters.q) await nameCharges(page);
    return {
      rows: await present(page, access),
      total: entries.length,
      truncated,
      page: filters.page,
      pageSize: PAGE_SIZE,
      summary: await summaryOf(access, today),
      asaas: { ...access, lastReadAt: access.configured ? await lastReadAt() : null }
    };
  }

  /** As linhas do recorte, sem paginação, para a planilha. */
  static async exportRows(query = {}, { user } = {}, today = hojeNoFuso()) {
    const filters = parseFilters(query);
    const { entries, truncated } = await collect(filters, await asaasAccess(user), today);
    if (truncated) fail('tooManyRows', 422);
    if (!filters.q) await nameCharges(entries);
    return entries;
  }

  static async create(body = {}, { username = null } = {}, today = hojeNoFuso()) {
    const id = await tinsertReturningId(TABLE, { ...columnsFrom(FIELDS, body), created_by: username });
    return savedRow(id, today);
  }

  static async update(id, body = {}, today = hojeNoFuso()) {
    const row = await findRow(TABLE, id);
    const columns = columnsFrom(FIELDS, body, { partial: true });
    await tdb(TABLE).where({ id: row.id }).update({ ...columns, updated_at: new Date() });
    return savedRow(row.id, today);
  }

  static async remove(id, today = hojeNoFuso()) {
    const row = await savedRow(id, today);
    const deleted = await tdb(TABLE).where({ id: Number(id) }).del();
    return { row, deleted };
  }

  static async receive(id, body = {}, today = hojeNoFuso()) {
    const row = await findRow(TABLE, id);
    const { date: receivedAt, amount } = settlement(body.receivedAt, body.receivedAmountCents, row.amount_cents, today);
    // O `whereNull` faz o segundo clique não reescrever a primeira baixa.
    const changed = await tdb(TABLE).where({ id: row.id }).whereNull('received_at')
      .update({ received_at: receivedAt, received_amount_cents: amount, updated_at: new Date() });
    if (!changed) fail('alreadyReceived', 409);
    return savedRow(row.id, today);
  }

  static async unreceive(id, today = hojeNoFuso()) {
    const row = await findRow(TABLE, id);
    const changed = await tdb(TABLE).where({ id: row.id }).whereNotNull('received_at')
      .update({ received_at: null, received_amount_cents: null, updated_at: new Date() });
    if (!changed) fail('notReceived', 409);
    return savedRow(row.id, today);
  }

  /**
   * A baixa de uma cobrança do Asaas é a da ficha do cliente (`settleCharge`,
   * com as travas dela); aqui só se acha a chave do contato pelo documento.
   */
  static async receiveCharge(chargeId, input = {}) {
    const charge = await AsaasCharge.getByAsaasId(chargeId);
    if (!charge || charge.deleted) fail('notFound', 404);
    const contact = charge.document ? (await contactsByDocument([charge.document])).get(charge.document) : null;
    if (!contact) fail('chargeWithoutContact', 409);
    const key = contactKey({ contract: contact.contract, contactId: contact.id });
    const result = await AsaasProviderCustomerService.settleCharge(key, charge.asaas_id, { paymentDate: input.paymentDate });
    return { key, charge: result.charge };
  }
}

export default ReceivablesService;
