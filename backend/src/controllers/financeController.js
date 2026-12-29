import AuditLog from '../models/AuditLog.js';
import AsaasProviderController from './asaasProviderController.js';
import PayablesService from '../services/finance/payablesService.js';
import PayableAttachmentService from '../services/finance/payableAttachmentService.js';
import ReceivablesService from '../services/finance/receivablesService.js';
import { CATEGORIES, PAYMENT_METHODS } from '../services/finance/financeLists.js';
import { hojeNoFuso } from '../utils/wa/waCobranca.js';
import { toCsvWith } from '../utils/csv.js';
import { auditAsaasSettle } from '../utils/asaasSettleAudit.js';
import { createErrorResponse } from '../utils/helpers.js';
import { translateError } from '../i18n/index.js';

export { CATEGORIES, PAYMENT_METHODS };

// A planilha é sempre em português, como as demais do painel.
const CATEGORY_LABELS = {
  link: 'Link', poles: 'Postes', energy: 'Energia', rent: 'Aluguel', payroll: 'Folha',
  taxes: 'Impostos', equipment: 'Equipamentos', vehicles: 'Veículos', services: 'Serviços', other: 'Outros'
};
const STATUS_LABELS = { open: 'Em aberto', due_today: 'Vence hoje', overdue: 'Vencida', settled: 'Paga' };

const PAYABLE_COLUMNS = [
  { header: 'Vencimento', field: 'dueDate' },
  { header: 'Fornecedor', field: 'supplier' },
  { header: 'Descrição', field: 'description' },
  { header: 'Categoria', field: 'category' },
  { header: 'Valor (R$)', field: 'amount' },
  { header: 'Situação', field: 'status' },
  { header: 'Pago em', field: 'paidAt' },
  { header: 'Valor pago (R$)', field: 'paidAmount' }
];

const RECEIVABLE_STATUS_LABELS = { ...STATUS_LABELS, settled: 'Recebida' };
const SOURCE_LABELS = { asaas: 'Asaas', manual: 'Manual' };

const RECEIVABLE_COLUMNS = [
  { header: 'Vencimento', field: 'dueDate' },
  { header: 'Cliente', field: 'customerName' },
  { header: 'Documento', field: 'document' },
  { header: 'Descrição', field: 'description' },
  { header: 'Origem', field: 'source' },
  { header: 'Valor (R$)', field: 'amount' },
  { header: 'Situação', field: 'status' },
  { header: 'Recebido em', field: 'settledAt' },
  { header: 'Valor recebido (R$)', field: 'settledAmount' }
];

const brDate = (iso) => (iso ? iso.split('-').reverse().join('/') : '');
const brMoney = (cents) => (cents === null ? '' : (cents / 100).toFixed(2).replace('.', ','));

function handleError(req, res, error) {
  if (error?.translationKey) {
    return res.status(error.status || 400).json(
      createErrorResponse(translateError(req.t, error), null, error.code || null)
    );
  }
  console.error('Finance error:', error);
  return res.status(500).json(createErrorResponse(req.t('finance.error.failed')));
}

/** O erro de qualquer ação vira resposta aqui. */
const action = (run) => async (req, res) => {
  try {
    return await run(req, res);
  } catch (error) {
    return handleError(req, res, error);
  }
};

const auditPayable = (req, name, row, detail = {}) => AuditLog.fromRequest(req, {
  action: name,
  subjectType: 'finance_payable',
  subjectId: row.id,
  detail: { supplier: row.supplier, amountCents: row.amountCents, dueDate: row.dueDate, ...detail }
});

/** A conta do mês seguinte que o ato criou sozinho, quando criou. */
const successor = (nextId) => (nextId ? { nextId } : {});

/** A trilha do anexo guarda tamanho e tipo, nunca o nome do arquivo. */
const auditAttachment = (req, name, { row, size, mime }) => auditPayable(req, name, {
  id: row.id, supplier: row.supplier, amountCents: Number(row.amount_cents), dueDate: row.due_date
}, { size, mime });

const auditReceivable = (req, name, row, detail = {}) => AuditLog.fromRequest(req, {
  action: name,
  subjectType: 'finance_receivable',
  subjectId: row.id.split(':')[1],
  // Sem nome nem documento: o cliente pode ser um assinante, e a trilha não entra na exclusão dele.
  detail: { amountCents: row.amountCents, dueDate: row.dueDate, ...detail }
});

/** A planilha de uma das listas, registrada na trilha. */
async function sendCsv(req, res, { report, filename, columns, rows }) {
  const csv = toCsvWith(columns, rows);
  await AuditLog.fromRequest(req, {
    action: AuditLog.ACTIONS.FINANCE_EXPORTED,
    subjectType: 'finance',
    subjectId: report,
    detail: { report, count: rows.length }
  });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}-${hojeNoFuso()}.csv"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.send(csv);
}

async function sendPayablesCsv(req, res) {
  const rows = await PayablesService.exportRows(req.query);
  return sendCsv(req, res, {
    report: 'payables',
    filename: 'contas-a-pagar',
    columns: PAYABLE_COLUMNS,
    rows: rows.map((row) => ({
      ...row,
      dueDate: brDate(row.dueDate),
      category: CATEGORY_LABELS[row.category] ?? row.category,
      amount: brMoney(row.amountCents),
      status: STATUS_LABELS[row.status],
      paidAt: brDate(row.paidAt),
      paidAmount: brMoney(row.paidAmountCents)
    }))
  });
}

async function sendReceivablesCsv(req, res) {
  const rows = await ReceivablesService.exportRows(req.query, { user: req.user });
  return sendCsv(req, res, {
    report: 'receivables',
    filename: 'contas-a-receber',
    columns: RECEIVABLE_COLUMNS,
    rows: rows.map((row) => ({
      ...row,
      dueDate: brDate(row.dueDate),
      source: SOURCE_LABELS[row.source],
      amount: brMoney(row.amountCents),
      status: RECEIVABLE_STATUS_LABELS[row.status],
      settledAt: brDate(row.settledAt),
      settledAmount: brMoney(row.settledAmountCents)
    }))
  });
}

class FinanceController {
  static options(req, res) {
    res.json({ success: true, data: { categories: CATEGORIES, paymentMethods: PAYMENT_METHODS } });
  }

  static listPayables = action(async (req, res) => {
    if (req.query.format === 'csv') return sendPayablesCsv(req, res);
    return res.json({ success: true, data: await PayablesService.list(req.query) });
  });

  static createPayable = action(async (req, res) => {
    const { rows, next } = await PayablesService.create(req.body, { username: req.user?.username });
    // Uma linha na trilha por ato, não por parcela.
    await auditPayable(req, AuditLog.ACTIONS.FINANCE_PAYABLE_CREATED, rows[0], {
      count: rows.length, ...successor(next?.id)
    });
    return res.status(201).json({ success: true, data: { rows, next } });
  });

  static updatePayable = action(async (req, res) => {
    const row = await PayablesService.update(req.params.id, req.body);
    await auditPayable(req, AuditLog.ACTIONS.FINANCE_PAYABLE_UPDATED, row);
    return res.json({ success: true, data: { row } });
  });

  static removePayable = action(async (req, res) => {
    const { row, scope, deleted, nextId } = await PayablesService.remove(req.params.id, req.query.scope);
    await auditPayable(req, AuditLog.ACTIONS.FINANCE_PAYABLE_DELETED, row, {
      scope, count: deleted, ...successor(nextId)
    });
    return res.json({ success: true, data: { deleted } });
  });

  static payPayable = action(async (req, res) => {
    const { row, next } = await PayablesService.pay(req.params.id, req.body);
    await auditPayable(req, AuditLog.ACTIONS.FINANCE_PAYABLE_PAID, row, {
      paidAt: row.paidAt, paidAmountCents: row.paidAmountCents, ...successor(next?.id)
    });
    return res.json({ success: true, data: { row, next } });
  });

  static unpayPayable = action(async (req, res) => {
    const row = await PayablesService.unpay(req.params.id);
    await auditPayable(req, AuditLog.ACTIONS.FINANCE_PAYABLE_UNPAID, row);
    return res.json({ success: true, data: { row } });
  });

  static attachPayable = action(async (req, res) => {
    const attached = await PayableAttachmentService.attach(req.params.id, req.body, req.query.name);
    await auditAttachment(req, AuditLog.ACTIONS.FINANCE_PAYABLE_ATTACHED, attached);
    return res.json({ success: true, data: { hasAttachment: true, attachmentName: attached.fileName } });
  });

  /** Os bytes, sem deixar o navegador interpretá-los (como `ContactController.proofFile`). */
  static payableAttachment = action(async (req, res) => {
    const { buffer, mime, fileName } = await PayableAttachmentService.file(req.params.id);
    const encoded = encodeURIComponent(fileName).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res.set({
      'Content-Type': mime,
      'Content-Length': String(buffer.length),
      'Content-Disposition': `inline; filename*=UTF-8''${encoded}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "sandbox; default-src 'none'",
      'Cache-Control': 'private, no-store'
    });
    return res.status(200).end(buffer);
  });

  static detachPayable = action(async (req, res) => {
    const detached = await PayableAttachmentService.detach(req.params.id);
    await auditAttachment(req, AuditLog.ACTIONS.FINANCE_PAYABLE_DETACHED, detached);
    return res.json({ success: true, data: { hasAttachment: false, attachmentName: null } });
  });

  static listReceivables = action(async (req, res) => {
    if (req.query.format === 'csv') return sendReceivablesCsv(req, res);
    return res.json({ success: true, data: await ReceivablesService.list(req.query, { user: req.user }) });
  });

  static createReceivable = action(async (req, res) => {
    const row = await ReceivablesService.create(req.body, { username: req.user?.username });
    await auditReceivable(req, AuditLog.ACTIONS.FINANCE_RECEIVABLE_CREATED, row);
    return res.status(201).json({ success: true, data: { row } });
  });

  static updateReceivable = action(async (req, res) => {
    const row = await ReceivablesService.update(req.params.id, req.body);
    await auditReceivable(req, AuditLog.ACTIONS.FINANCE_RECEIVABLE_UPDATED, row);
    return res.json({ success: true, data: { row } });
  });

  static removeReceivable = action(async (req, res) => {
    const { row, deleted } = await ReceivablesService.remove(req.params.id);
    await auditReceivable(req, AuditLog.ACTIONS.FINANCE_RECEIVABLE_DELETED, row);
    return res.json({ success: true, data: { deleted } });
  });

  static receiveReceivable = action(async (req, res) => {
    const row = await ReceivablesService.receive(req.params.id, req.body);
    await auditReceivable(req, AuditLog.ACTIONS.FINANCE_RECEIVABLE_RECEIVED, row, {
      receivedAt: row.settledAt, receivedAmountCents: row.settledAmountCents
    });
    return res.json({ success: true, data: { row } });
  });

  static unreceiveReceivable = action(async (req, res) => {
    const row = await ReceivablesService.unreceive(req.params.id);
    await auditReceivable(req, AuditLog.ACTIONS.FINANCE_RECEIVABLE_UNRECEIVED, row);
    return res.json({ success: true, data: { row } });
  });

  /**
   * "Atualizar do Asaas": a mesma partida de `/api/asaas/import`, que responde
   * por conta própria; a trilha só entra se a leitura começou (202).
   */
  static refreshAsaas = action(async (req, res) => {
    await AsaasProviderController.startImport(req, res);
    if (res.statusCode !== 202) return;
    await AuditLog.fromRequest(req, {
      action: AuditLog.ACTIONS.FINANCE_ASAAS_REFRESH,
      subjectType: 'finance',
      subjectId: 'asaas'
    });
  });

  static receiveAsaasCharge = action(async (req, res) => {
    const { key, charge } = await ReceivablesService.receiveCharge(req.params.chargeId, req.body ?? {});
    await auditAsaasSettle(req, key, charge.id);
    return res.json({ success: true, data: { charge } });
  });
}

export default FinanceController;
