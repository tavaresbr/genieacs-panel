import Reseller from '../models/Reseller.js';
import BillingStatusService from './billingStatusService.js';
import { readOpenInvoice } from './resellerInvoice.js';
import { tdb } from '../config/database.js';
import { monthsUntil } from './resellerRules.js';
import ResellerReminderService from './resellerReminderService.js';
import CustomerReferralService from './customerReferralService.js';
import CustomerReferral from '../models/CustomerReferral.js';
import { contactOfKey } from './resellerLoginService.js';

export { monthsUntil };

/** Lançamentos do extrato que o portal devolve (os mais recentes). */
const STATEMENT_MAX = 200;

/** Leituras simultâneas no SGP e o tempo total que o painel espera por elas. */
export const OPEN_AMOUNT_CONCURRENCY = 4;
const DEFAULT_BUDGET_MS = 8000;

/**
 * Lê o valor da fatura em aberto de cada candidato, 4 por vez, dentro de um
 * orçamento total de tempo. O que não terminou no prazo fica `null` e a
 * resposta segue. O valor só vale se a fatura é a do `dueDate` mostrado.
 */
async function readOpenAmounts(candidates) {
  const budget = Number(process.env.RESELLER_SGP_BUDGET_MS) || DEFAULT_BUDGET_MS;
  const deadline = Date.now() + budget;
  let timer;
  const expired = new Promise((resolve) => { timer = setTimeout(resolve, budget); });
  const queue = [...candidates];
  const worker = async () => {
    while (queue.length && Date.now() < deadline) {
      const { row, contract } = queue.shift();
      try {
        // eslint-disable-next-line no-await-in-loop -- 4 trabalhadores, cada um um por vez
        const amount = (await readOpenInvoice(contract, row.dueDate))?.amount;
        // Só grava enquanto o prazo vale; a leitura tardia é descartada.
        if (Date.now() <= deadline) row.openAmount = typeof amount === 'number' && Number.isFinite(amount) ? amount : null;
      } catch {
        row.openAmount = null;
      }
    }
  };
  const workers = Array.from({ length: OPEN_AMOUNT_CONCURRENCY }, worker);
  try {
    await Promise.race([Promise.all(workers), expired]);
  } finally {
    clearTimeout(timer);
    queue.length = 0;
  }
}

/** Faturas lidas no SGP por chamada do painel (uma ida por cliente atrasado). */
export const OPEN_AMOUNT_MAX = 20;

/** "ANA LIMA SOUZA" -> "Ana S."; nome de uma palavra só -> "Ana". */
export function shortName(full) {
  const words = String(full ?? '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
  const first = cap(words[0]);
  return words.length > 1 ? `${first} ${words[words.length - 1].charAt(0).toUpperCase()}.` : first;
}

/**
 * O painel da revenda no portal. Privacidade: dos clientes vinculados sai só o
 * primeiro nome com a inicial do sobrenome e a situação da fatura — nunca
 * telefone, endereço, documento, e-mail nem contrato. O `id` é o do próprio
 * vínculo da revenda (o servidor confere que é dela ao lembrar).
 */
class ResellerPortalService {
  static async panelFor(contract, now = new Date(), { includeInactive = false } = {}) {
    const account = contract ? await Reseller.getByContract(contract) : null;
    // `includeInactive` é só da visão do administrador ("Ver como revenda"): a
    // suspensa ou encerrada também pode ser vista; o portal da revenda não.
    if (!account || (account.status !== 'active' && !(includeInactive && ['suspended', 'ended'].includes(account.status)))) {
      return { isReseller: false };
    }

    // Mais recente primeiro; só os vínculos DESTA revenda.
    const links = (await Reseller.linksOf(account.id))
      .sort((a, b) => new Date(b.started_at) - new Date(a.started_at) || b.id - a.id);
    const contracts = links.map((l) => l.client_contract);
    const [statuses, names, ledger] = await Promise.all([
      BillingStatusService.forContracts(contracts, now),
      contracts.length
        ? tdb('sgp_contacts').whereIn('contract', contracts).select('contract', 'client_name')
        : [],
      Reseller.ledgerOf(account.id)
    ]);
    const nameOf = new Map(names.map((n) => [String(n.contract), n.client_name]));
    const reminders = await ResellerReminderService.portalState(links, now);

    const rows = [];
    const candidates = [];
    for (const link of links) {
      const status = statuses.get(String(link.client_contract)) || null;
      const ended = link.ends_at && new Date(link.ends_at).getTime() <= now.getTime();
      const late = !ended && status?.status === 'overdue';
      let state = 'none';
      if (ended) state = 'ended';
      else if (late) state = 'late';
      else if (status) state = 'ok';
      const remind = reminders.get(link.id) || { canRemind: false, nextRemindAt: null };
      const row = {
        id: link.id,
        displayName: shortName(nameOf.get(String(link.client_contract))),
        state,
        daysLate: late ? status.daysOverdue : 0,
        openAmount: null,
        dueDate: !ended && status?.oldestDueDate ? status.oldestDueDate : null,
        monthsLeft: link.ends_at ? monthsUntil(new Date(link.ends_at), now) : null,
        canRemind: late && remind.canRemind,
        nextRemindAt: late ? remind.nextRemindAt : null
      };
      rows.push(row);
      if (row.dueDate) candidates.push({ row, contract: link.client_contract });
    }

    // Quem está atrasado primeiro (o mais atrasado antes), depois os demais; o
    // que passar do teto fica sem valor.
    candidates.sort((x, y) => (y.row.state === 'late') - (x.row.state === 'late') || y.row.daysLate - x.row.daysLate);
    await readOpenAmounts(candidates.slice(0, OPEN_AMOUNT_MAX));

    const sum = (status) => ledger.filter((r) => r.status === status)
      .reduce((total, r) => total + Number(r.amount_cents || 0), 0);
    const linkName = new Map(links.map((l) => [l.id, shortName(nameOf.get(String(l.client_contract)))]));
    const statement = [...ledger]
      .sort((a, b) => b.id - a.id)
      .slice(0, STATEMENT_MAX)
      .map((r) => ({
        id: r.id,
        kind: r.kind,
        status: r.status,
        amountCents: Number(r.amount_cents || 0),
        client: linkName.get(r.link_id) ?? '',
        createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at,
        paidAt: r.paid_at instanceof Date ? r.paid_at.toISOString() : r.paid_at ?? null
      }));
    // Indicações em andamento: só primeiro nome e situação (nada de telefone, contrato ou nota).
    const [pendingRows, pendingCount] = await Promise.all([
      CustomerReferral.listPendingByReferrer(account.contract),
      CustomerReferral.countPendingByReferrer(account.contract)
    ]);
    const pending = pendingRows.map((r) => ({
      id: r.id,
      name: shortName(r.name),
      status: r.status,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : r.created_at
    }));
    const self = await contactOfKey(account.contract);
    let link = null;
    try {
      link = CustomerReferralService.buildLink(await CustomerReferralService.baseUrl(), account.contract);
    } catch { /* sem endereço do portal: o cartão do link simplesmente não aparece */ }
    return {
      isReseller: true,
      name: shortName(self?.client_name),
      link,
      rates: { bonusCents: account.bonus_cents, commissionBp: account.commission_bp, windowMonths: account.window_months },
      statement,
      summary: {
        linkCount: links.length,
        lateCount: rows.filter((r) => r.state === 'late').length,
        dueCents: sum('accrued'),
        paidCents: sum('paid'),
        pendingCount
      },
      pending,
      links: rows
    };
  }
}

export default ResellerPortalService;
