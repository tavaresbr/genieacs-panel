/**
 * Contas a pagar do provedor (`finance_payables`). Todo acesso por `tdb`/
 * `tinsert`: a linha de outro provedor não existe para quem pergunta (404).
 */
import crypto from 'node:crypto';
import { getDb, tdb, tinsertReturningId } from '../../config/database.js';
import WaConversation from '../../models/WaConversation.js';
import { hojeNoFuso } from '../../utils/wa/waCobranca.js';
import { addMonths, isRealDate, monthRange, statusOf, summarize } from './financeDates.js';
import { CATEGORIES, PAYMENT_METHODS } from './financeLists.js';
import { removeAttachmentFiles } from './payableAttachmentService.js';
import { FinanceError, fail, findPayableRow } from './payableStore.js';

const TABLE = 'finance_payables';
export const PAGE_SIZE = 25;
export const EXPORT_LIMIT = 20_000;
const SUPPLIERS_LIMIT = 200;
const RECURRENCES = ['none', 'monthly', 'installments'];
const STATUS_FILTERS = ['all', 'open', 'overdue', 'paid'];

export { FinanceError };

function text(value, max, requiredError) {
  const out = typeof value === 'string' ? value.trim() : '';
  if (!out) fail(requiredError);
  if (out.length > max) fail('tooLong');
  return out;
}

function cents(value) {
  if (!Number.isSafeInteger(value) || value <= 0) fail('invalidAmount');
  return value;
}

function date(value) {
  if (!isRealDate(value)) fail('invalidDate');
  return value;
}

function oneOf(value, list, error) {
  if (!list.includes(value)) fail(error);
  return value;
}

/** Os campos editáveis: nome na API → coluna e validação. */
const FIELDS = {
  supplier: ['supplier', (v) => text(v, 160, 'supplierRequired')],
  category: ['category', (v) => oneOf(v, CATEGORIES, 'invalidCategory')],
  description: ['description', (v) => text(v, 255, 'descriptionRequired')],
  amountCents: ['amount_cents', cents],
  dueDate: ['due_date', date],
  paymentMethod: ['payment_method', (v) => (
    v === undefined || v === null || v === '' ? null : oneOf(v, PAYMENT_METHODS, 'invalidPaymentMethod')
  )],
  notes: ['notes', (v) => {
    if (v !== undefined && v !== null && typeof v !== 'string') fail('invalidNotes');
    const out = (v ?? '').trim();
    if (out.length > 2000) fail('tooLong');
    return out || null;
  }]
};

/** As colunas a gravar a partir do corpo; com `partial`, só o que veio. */
function columnsFrom(body, { partial = false } = {}) {
  const out = {};
  for (const [field, [column, parse]] of Object.entries(FIELDS)) {
    if (partial && body[field] === undefined) continue;
    out[column] = parse(body[field]);
  }
  return out;
}

const numberOrNull = (value) => (value === null || value === undefined ? null : Number(value));

/** A linha do banco como a API a devolve. Postgres e MySQL devolvem bigint como texto. */
function toPayable(row, today) {
  return {
    id: row.id,
    supplier: row.supplier,
    category: row.category,
    description: row.description,
    amountCents: Number(row.amount_cents),
    dueDate: row.due_date,
    paymentMethod: row.payment_method ?? null,
    notes: row.notes ?? null,
    status: statusOf({ dueDate: row.due_date, settledAt: row.paid_at }, today),
    paidAt: row.paid_at ?? null,
    paidAmountCents: numberOrNull(row.paid_amount_cents),
    recurrence: row.recurrence,
    installmentNo: row.installment_no ?? null,
    installmentTotal: row.installment_total ?? null,
    hasAttachment: Boolean(row.attachment_path),
    attachmentName: row.attachment_name ?? null
  };
}

function parseFilters(query) {
  const one = (name) => String((Array.isArray(query[name]) ? query[name][0] : query[name]) ?? '').trim();
  const status = oneOf(one('status') || 'all', STATUS_FILTERS, 'invalidFilter');
  const from = one('from') ? date(one('from')) : null;
  const to = one('to') ? date(one('to')) : null;
  const category = one('category') ? oneOf(one('category'), CATEGORIES, 'invalidCategory') : null;
  const q = one('q').slice(0, 100);
  const page = Math.min(Math.max(Number.parseInt(one('page'), 10) || 1, 1), 1_000_000);
  return { status, from, to, category, q, page };
}

function filtered({ status, from, to, category, q }, today) {
  const query = tdb(TABLE);
  if (status === 'overdue') {
    // O atraso antigo não pode sumir por causa do período escolhido na tela.
    query.whereNull('paid_at').where('due_date', '<', today);
  } else {
    if (status === 'open') query.whereNull('paid_at');
    if (status === 'paid') query.whereNotNull('paid_at');
    if (from) query.where('due_date', '>=', from);
    if (to) query.where('due_date', '<=', to);
  }
  if (category) query.where({ category });
  if (q) {
    const like = `%${WaConversation.likeTerm(q)}%`;
    query.where((match) => {
      match
        .whereRaw(`lower(supplier) like ? ${WaConversation.LIKE_ESCAPE}`, [like])
        .orWhereRaw(`lower(description) like ? ${WaConversation.LIKE_ESCAPE}`, [like]);
    });
  }
  return query;
}

const ordered = (query) => query.orderBy('due_date', 'asc').orderBy('id', 'asc');

/**
 * A conta do mês seguinte de uma série mensal, se `anchorId` ainda for a mais
 * recente e a série não estiver encerrada; devolve o id criado, ou null.
 * A escrita vem antes da releitura de propósito: ela trava a linha, e quem
 * chegar junto espera e já encontra a conta nova.
 */
async function createNext(trx, seriesId, anchorId) {
  const held = await tdb(TABLE, trx).where({ id: anchorId }).update({ updated_at: new Date() });
  if (!held) return null;
  const last = await tdb(TABLE, trx).where({ series_id: seriesId })
    .orderBy('due_date', 'desc').orderBy('id', 'desc').first();
  if (last.id !== anchorId || last.series_ended) return null;
  return tinsertReturningId(TABLE, {
    supplier: last.supplier,
    category: last.category,
    description: last.description,
    amount_cents: last.amount_cents,
    due_date: addMonths(last.due_date, 1, last.series_day),
    payment_method: last.payment_method,
    notes: last.notes,
    recurrence: last.recurrence,
    series_id: last.series_id,
    series_day: last.series_day
  }, trx);
}

const isMonthly = (row) => row.recurrence === 'monthly' && Boolean(row.series_id);

class PayablesService {
  static async list(query = {}, today = hojeNoFuso()) {
    const filters = parseFilters(query);
    const counted = await filtered(filters, today).count({ total: '*' }).first();
    const rows = await ordered(filtered(filters, today))
      .limit(PAGE_SIZE)
      .offset((filters.page - 1) * PAGE_SIZE);
    // O resumo ignora os filtros: tudo o que está em aberto e o pago no mês.
    const forSummary = await tdb(TABLE)
      .where((q) => q.whereNull('paid_at').orWhere('paid_at', '>=', monthRange(today).from))
      .select('due_date', 'amount_cents', 'paid_at', 'paid_amount_cents');
    const suppliers = await tdb(TABLE).distinct('supplier').orderBy('supplier', 'asc').limit(SUPPLIERS_LIMIT);
    return {
      rows: rows.map((row) => toPayable(row, today)),
      total: Number(counted?.total ?? 0),
      page: filters.page,
      pageSize: PAGE_SIZE,
      summary: summarize(forSummary.map((row) => ({
        dueDate: row.due_date,
        amountCents: row.amount_cents,
        settledAt: row.paid_at,
        settledAmountCents: row.paid_amount_cents
      })), today),
      suppliers: suppliers.map((row) => row.supplier)
    };
  }

  /** As linhas do recorte, sem paginação, para a planilha. */
  static async exportRows(query = {}, today = hojeNoFuso()) {
    const rows = await ordered(filtered(parseFilters(query), today)).limit(EXPORT_LIMIT);
    return rows.map((row) => toPayable(row, today));
  }

  static async create(body = {}, { username = null } = {}, today = hojeNoFuso()) {
    const columns = columnsFrom(body);
    const recurrence = oneOf(body.recurrence ?? 'none', RECURRENCES, 'invalidRecurrence');
    let total = 1;
    if (recurrence === 'installments') {
      total = body.installments;
      if (!Number.isInteger(total) || total < 2 || total > 60) fail('invalidInstallments');
    } else if (body.installments !== undefined && body.installments !== null) {
      fail('invalidInstallments');
    }

    const day = Number(columns.due_date.slice(8, 10));
    const seriesId = recurrence === 'none' ? null : crypto.randomUUID();
    const rows = Array.from({ length: total }, (_, i) => ({
      ...columns,
      due_date: addMonths(columns.due_date, i, day),
      recurrence,
      series_id: seriesId,
      series_day: seriesId ? day : null,
      installment_no: recurrence === 'installments' ? i + 1 : null,
      installment_total: recurrence === 'installments' ? total : null,
      paid_at: body.paid === true && i === 0 ? today : null,
      paid_amount_cents: body.paid === true && i === 0 ? columns.amount_cents : null,
      created_by: username
    }));

    const ids = await getDb().transaction(async (trx) => {
      const out = [];
      for (const row of rows) out.push(await tinsertReturningId(TABLE, row, trx));
      return out;
    });
    const saved = await ordered(tdb(TABLE).whereIn('id', ids));
    return saved.map((row) => toPayable(row, today));
  }

  static async update(id, body = {}, today = hojeNoFuso()) {
    const row = await findPayableRow(id);
    const columns = columnsFrom(body, { partial: true });
    // Mudar o vencimento de uma série muda também o dia que ela deve repetir.
    if (row.series_id && columns.due_date && columns.due_date !== row.due_date) {
      columns.series_day = Number(columns.due_date.slice(8, 10));
    }
    await tdb(TABLE).where({ id: row.id }).update({ ...columns, updated_at: new Date() });
    return toPayable(await findPayableRow(row.id), today);
  }

  /**
   * `following` apaga as não pagas da série com vencimento desta em diante e
   * encerra a repetição. Sem série, é o mesmo que `one`. Com `one`, a mais
   * recente de uma mensal viva deixa antes a do mês seguinte: a série continua
   * e a rotina diária não recria a apagada.
   */
  static async remove(id, scope, today = hojeNoFuso()) {
    const row = await findPayableRow(id);
    const chosen = oneOf(scope || 'one', ['one', 'following'], 'invalidFilter');
    // Os anexos saem do disco só depois de as linhas saírem de vez.
    let files = [];
    const deleted = await getDb().transaction(async (trx) => {
      if (chosen === 'following' && row.series_id) {
        const doomed = () => tdb(TABLE, trx)
          .where({ series_id: row.series_id })
          .whereNull('paid_at')
          .where('due_date', '>=', row.due_date);
        // Escrever antes de ler trava as linhas: um envio junto espera.
        await doomed().update({ updated_at: new Date() });
        files = (await doomed().select('attachment_path')).map((r) => r.attachment_path);
        const count = await doomed().del();
        await tdb(TABLE, trx).where({ series_id: row.series_id })
          .update({ series_ended: true, updated_at: new Date() });
        return count;
      }
      if (isMonthly(row)) await createNext(trx, row.series_id, row.id);
      await tdb(TABLE, trx).where({ id: row.id }).update({ updated_at: new Date() });
      files = (await tdb(TABLE, trx).where({ id: row.id }).select('attachment_path')).map((r) => r.attachment_path);
      return tdb(TABLE, trx).where({ id: row.id }).del();
    });
    await removeAttachmentFiles(files);
    return { row: toPayable(row, today), scope: chosen, deleted };
  }

  /** Quita a conta; numa mensal, a do mês seguinte já nasce junto (`next`). */
  static async pay(id, body = {}, today = hojeNoFuso()) {
    const row = await findPayableRow(id);
    const paidAt = body.paidAt ? date(body.paidAt) : today;
    if (paidAt > today) fail('futureDate');
    const paidAmount = body.paidAmountCents === undefined || body.paidAmountCents === null
      ? Number(row.amount_cents)
      : cents(body.paidAmountCents);
    const nextId = await getDb().transaction(async (trx) => {
      // O `whereNull` faz o segundo clique não reescrever a primeira baixa.
      const changed = await tdb(TABLE, trx).where({ id: row.id }).whereNull('paid_at')
        .update({ paid_at: paidAt, paid_amount_cents: paidAmount, updated_at: new Date() });
      if (!changed) fail('alreadyPaid', 409);
      return isMonthly(row) ? createNext(trx, row.series_id, row.id) : null;
    });
    return {
      row: toPayable(await findPayableRow(row.id), today),
      next: nextId ? toPayable(await findPayableRow(nextId), today) : null
    };
  }

  static async unpay(id, today = hojeNoFuso()) {
    const row = await findPayableRow(id);
    const changed = await tdb(TABLE).where({ id: row.id }).whereNotNull('paid_at')
      .update({ paid_at: null, paid_amount_cents: null, updated_at: new Date() });
    if (!changed) fail('notPaid', 409);
    return toPayable(await findPayableRow(row.id), today);
  }

  /**
   * A rotina diária (dentro de `runInTenant`): cada série mensal viva cuja
   * conta mais recente está paga ou vencida ganha a seguinte — no máximo uma
   * por série a cada chamada. Devolve quantas criou. A série que falha é
   * registrada e não impede as demais.
   */
  static async rollMonthly(today = hojeNoFuso()) {
    const rows = await ordered(tdb(TABLE).where({ recurrence: 'monthly' }).whereNotNull('series_id'))
      .select('id', 'series_id', 'due_date', 'paid_at', 'series_ended');
    // Em ordem de vencimento, a última de cada série é a que fica no mapa.
    const latest = new Map(rows.map((row) => [row.series_id, row]));
    let created = 0;
    for (const row of latest.values()) {
      if (row.series_ended || (!row.paid_at && row.due_date >= today)) continue;
      try {
        if (await getDb().transaction((trx) => createNext(trx, row.series_id, row.id))) created += 1;
      } catch (error) {
        console.error(`[finance] série ${row.series_id} sem a conta do mês seguinte:`, error.message);
      }
    }
    return created;
  }
}

export default PayablesService;
