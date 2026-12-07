import Reseller from '../models/Reseller.js';
import BillingStatusService from './billingStatusService.js';
import SgpService from './sgpService.js';
import { tdb } from '../config/database.js';

/** Leituras simultâneas no SGP e o tempo total que o painel espera por elas. */
export const OPEN_AMOUNT_CONCURRENCY = 4;
const DEFAULT_BUDGET_MS = 8000;
/** Faturas pedidas por cliente: o SGP filtra e ordena depois de cortar. */
const INVOICES_PER_READ = 6;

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
        const { invoices } = await SgpService.listInvoices({ contract, onlyOpen: true, limit: INVOICES_PER_READ });
        const match = (invoices || []).find((i) => !i.paid && String(i.dueDate || '').slice(0, 10) === row.dueDate);
        const amount = match?.amount;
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

/** Meses inteiros de `now` até `end`; 0 se já passou. */
export function monthsUntil(end, now = new Date()) {
  if (end.getTime() <= now.getTime()) return 0;
  let months = (end.getFullYear() - now.getFullYear()) * 12 + (end.getMonth() - now.getMonth());
  const anchor = new Date(now);
  anchor.setMonth(anchor.getMonth() + months);
  if (anchor.getTime() > end.getTime()) months -= 1;
  return Math.max(months, 0);
}

/**
 * O painel da revenda no portal. Privacidade: dos clientes vinculados sai só o
 * primeiro nome com a inicial do sobrenome e a situação da fatura — nunca
 * telefone, endereço, documento, e-mail, contrato nem id.
 */
class ResellerPortalService {
  static async panelFor(contract, now = new Date()) {
    const account = contract ? await Reseller.getByContract(contract) : null;
    if (!account || account.status !== 'active') return { isReseller: false };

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
      const row = {
        displayName: shortName(nameOf.get(String(link.client_contract))),
        state,
        daysLate: late ? status.daysOverdue : 0,
        openAmount: null,
        dueDate: !ended && status?.oldestDueDate ? status.oldestDueDate : null,
        monthsLeft: link.ends_at ? monthsUntil(new Date(link.ends_at), now) : null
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
    return {
      isReseller: true,
      summary: {
        linkCount: links.length,
        lateCount: rows.filter((r) => r.state === 'late').length,
        dueCents: sum('accrued'),
        paidCents: sum('paid')
      },
      links: rows
    };
  }
}

export default ResellerPortalService;
