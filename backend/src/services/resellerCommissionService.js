import { logSafe } from '../utils/logger.js';
import AppState from '../models/AppState.js';
import Reseller from '../models/Reseller.js';
import Setting from '../models/Setting.js';
import { currentTenantId } from '../config/tenantContext.js';
import SgpService from './sgpService.js';
import {
  DEFAULT_INVOICE_PATTERN, commissionCents, countsForLink, invoiceKey
} from './resellerRules.js';

/** Contratos lidos no SGP por passada da conferência (uma ida por contrato). */
export const RECONCILE_BATCH = 50;

/** Uma varredura completa por provedor a cada 24 horas. */
const SWEEP_INTERVAL_MS = 24 * 3600_000;

/**
 * Vínculos cuja janela fechou há menos que isto continuam na conferência: o
 * estorno de uma fatura paga no último mês da janela aparece depois que ela
 * fecha, e sem esta folga a comissão dele nunca seria desfeita.
 */
const CLOSED_WINDOW_GRACE_MS = 45 * 24 * 3600_000;

const STATE_KEY = 'reseller_commission_state';

/**
 * Quantas faturas pedir ao SGP por contrato. O pedido seria de 120 (24
 * mensalidades da janela e as avulsas), mas `SgpService.listInvoices` limita
 * `limit` a 24 antes de mandar ao SGP, e só ordena DEPOIS — então 24 é o
 * máximo que dá para pedir. Resposta com exatamente esse tamanho pode estar
 * cortada (o SGP que manda as mais antigas primeiro deixaria a fatura recém
 * paga de fora): fica um aviso no log com o contrato.
 */
export const RECONCILE_INVOICE_LIMIT = 24;

/** Revenda suspensa ou encerrada: o lançamento nasce retido, nada se perde. */
const HOLD_STATUSES = new Set(['suspended', 'ended']);

/** As passadas em andamento, por provedor: o agendador não as sobrepõe. */
const running = new Set();

function stripAccents(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** A chave do lançamento, cabendo os sufixos `:re:rev` nos 64 da coluna. */
const keyOf = (invoice) => invoiceKey(invoice).slice(0, 56);

/** Sufixo da comissão nova de uma fatura paga de novo depois do clawback. */
const REPAID_SUFFIX = ':re';
const CLAWBACK_SUFFIX = ':rev';

/** O teto do texto de `resellerInvoicePattern`: o bastante para uma descrição, pouco para uma armadilha. */
export const MAX_INVOICE_PATTERN_LENGTH = 200;

/**
 * Confere, sem compilar, se a expressão é segura de rodar em toda fatura: curta
 * e sem repetição dentro de repetição — `(a+)+`, `(a*)*`, `(a|b+)*`, `(a{2,})+`
 * —, a forma que faz o motor de regex travar (ReDoS). A conferência é
 * conservadora: grupo repetido que contém repetição ou alternância é recusado.
 */
export function isSafeInvoicePattern(raw) {
  const source = String(raw ?? '');
  if (source.length > MAX_INVOICE_PATTERN_LENGTH) return false;
  const repeats = (at) => {
    const c = source[at];
    if (c === '+' || c === '*') return true;
    return c === '{' && /^\{\d+(,\d*)?\}/.test(source.slice(at));
  };
  const stack = [];
  let inClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const c = source[i];
    if (c === '\\') { i += 1; continue; }
    if (inClass) { if (c === ']') inClass = false; continue; }
    if (c === '[') { inClass = true; continue; }
    if (c === '(') { stack.push({ risky: false }); continue; }
    if (c === '|' && stack.length) { stack[stack.length - 1].risky = true; continue; }
    if (c === ')') {
      const group = stack.pop();
      if (!group) continue;
      const repeated = repeats(i + 1);
      if (repeated && group.risky) return false;
      // O que o grupo contém conta para o grupo de fora.
      if (stack.length && (group.risky || repeated)) stack[stack.length - 1].risky = true;
      continue;
    }
    if (stack.length && repeats(i)) stack[stack.length - 1].risky = true;
  }
  return true;
}

/**
 * O padrão da descrição que rende comissão. O texto varia por instalação do
 * SGP, então o provedor pode trocá-lo em `resellerInvoicePattern` (expressão
 * regular, sem diferença de maiúsculas e acentos). Inválido, longo demais ou
 * com repetição aninhada cai no padrão.
 */
async function invoicePattern() {
  const raw = String(await Setting.getByKey('resellerInvoicePattern').catch(() => null) ?? '').trim();
  if (!raw) return DEFAULT_INVOICE_PATTERN;
  if (!isSafeInvoicePattern(raw)) {
    console.warn('[revenda] resellerInvoicePattern recusado (longo demais ou com repetição aninhada): usando o padrão');
    return DEFAULT_INVOICE_PATTERN;
  }
  try {
    return new RegExp(stripAccents(raw), 'i');
  } catch {
    return DEFAULT_INVOICE_PATTERN;
  }
}

async function readState() {
  const raw = await AppState.get(STATE_KEY);
  if (!raw) return { cursorId: 0, lastCompletedAt: null };
  try {
    const parsed = JSON.parse(raw);
    return { cursorId: Number(parsed.cursorId) || 0, lastCompletedAt: parsed.lastCompletedAt ?? null };
  } catch {
    return { cursorId: 0, lastCompletedAt: null };
  }
}

const writeState = (state) => AppState.upsert(STATE_KEY, JSON.stringify(state));

/**
 * O motor de comissão da revenda (modalidade 2 do programa de indicação).
 *
 * A fonte da verdade é o SGP: o evento `payment_confirmed` só dispara a
 * leitura das faturas do contrato, e a conferência diária faz a mesma leitura
 * para o que o evento perdeu. Os dois caminhos são `reconcileContract`, e o
 * índice único `(link, kind, invoice_key)` do livro é o que garante uma linha
 * por fatura, não importa quantas vezes nem por qual caminho a leitura rode.
 *
 * Os valores saem do VÍNCULO (`commission_bp`, `bonus_cents` congelados na
 * confirmação), nunca dos valores atuais da revenda.
 */
class ResellerCommissionService {
  /**
   * Lê as faturas do contrato e acerta o livro do vínculo dele.
   *
   * - fatura que conta (`countsForLink`) → `commission` (`accrued`, ou `held`
   *   com a revenda suspensa/encerrada); a primeira traz também o `bonus`;
   * - lançamento `commission` cuja fatura o SGP agora dá como NÃO paga:
   *   `accrued|held` → `reversed`; `paid` → `clawback` negativo (`<chave>:rev`),
   *   o abatimento no próximo acerto — nunca se mexe num valor que já saiu.
   *
   * Fatura que sumiu da resposta do SGP (paginação, limite) não é estornada:
   * só o "não paga" explícito desfaz.
   *
   * A fatura que volta a paga depois do estorno é comissionada de novo:
   * - a linha `reversed` volta a `accrued` (ou `held`), por atualização
   *   condicional sobre `reversed`;
   * - a linha que já tinha saído (`paid`, com o clawback `<chave>:rev`) fica
   *   como está, e nasce uma comissão nova `<chave>:re` — o índice único a
   *   mantém em uma linha. Uma segunda ida e volta da mesma fatura depois
   *   dessa não é coberta (`:re` não ganha `:re:re`).
   *
   * @returns {Promise<{ accrued: number, reversed: number }>} linhas novas
   *   (comissão e bônus) e estornos feitos (reversed + clawback).
   */
  static async reconcileContract(contract) {
    const result = { accrued: 0, reversed: 0 };
    const link = await Reseller.linkByClient(contract);
    if (!link) return result;
    const reseller = await Reseller.getById(link.reseller_id);
    if (!reseller) return result;

    const { invoices = [] } = await SgpService.listInvoices({
      contract: String(contract), onlyOpen: false, includeClosed: true, limit: RECONCILE_INVOICE_LIMIT
    });
    if ((invoices ?? []).length >= RECONCILE_INVOICE_LIMIT) {
      console.warn(`[revenda] contrato ${JSON.stringify(logSafe(contract, 64))}: o SGP devolveu ${RECONCILE_INVOICE_LIMIT} faturas, a lista pode estar cortada`);
    }
    const pattern = await invoicePattern();
    const status = HOLD_STATUSES.has(reseller.status) ? 'held' : 'accrued';
    const base = { reseller_id: reseller.id, link_id: link.id, status };

    const ledger = await Reseller.ledgerOfLink(link.id);
    const commissions = new Map(ledger.filter((l) => l.kind === 'commission').map((l) => [l.invoice_key, l]));
    const bonuses = new Map(ledger.filter((l) => l.kind === 'bonus').map((l) => [l.invoice_key, l]));
    const clawbacks = new Set(ledger.filter((l) => l.kind === 'clawback').map((l) => l.invoice_key));

    // A comissão da fatura paga sob `key`: nova, de volta do estorno, ou — se
    // a de antes já saiu e foi abatida — uma nova sob `key:re`.
    // O mesmo caminho serve ao bônus (`kind` 'bonus', chave 'bonus').
    const accrue = async (key, amount, kind = 'commission') => {
      const existing = (kind === 'bonus' ? bonuses : commissions).get(key);
      if (!existing) {
        const row = await Reseller.insertLedger({ ...base, kind, invoice_key: key, amount_cents: amount });
        if (row) result.accrued += 1;
        return;
      }
      if (existing.status === 'reversed') {
        if (await Reseller.transitionLedger(existing.id, 'reversed', { status })) result.accrued += 1;
        return;
      }
      if (existing.status === 'paid' && clawbacks.has(`${key}${CLAWBACK_SUFFIX}`) && !key.endsWith(REPAID_SUFFIX)) {
        await accrue(`${key}${REPAID_SUFFIX}`, amount, kind);
      }
    };

    let counted = false;
    for (const invoice of invoices ?? []) {
      const key = keyOf(invoice);
      if (!key || !countsForLink(invoice, link, { pattern })) continue;
      // O bônus não depende do percentual: vínculo a 0% ainda ganha o bônus.
      counted = true;
      const amount = commissionCents(invoice.amount, link.commission_bp);
      if (amount <= 0) continue;
      // eslint-disable-next-line no-await-in-loop -- poucas faturas por contrato
      await accrue(key, amount);
    }

    // O bônus na primeira mensalidade paga do vínculo; o índice único o
    // mantém em uma linha só, então tentar de novo a cada leitura é inofensivo.
    // Ele acompanha a fatura que o rendeu: estornado e pago de novo, volta como
    // a comissão (`reversed` → `accrued`; já pago e abatido → `bonus:re`).
    if (counted && Number(link.bonus_cents) > 0) {
      await accrue('bonus', Number(link.bonus_cents), 'bonus');
    }

    const unpaid = new Set((invoices ?? []).filter((i) => !i.paid).map(keyOf).filter(Boolean));
    if (unpaid.size === 0) return result;
    const current = await Reseller.ledgerOfLink(link.id);
    const baseOf = (key) => (key.endsWith(REPAID_SUFFIX) ? key.slice(0, -REPAID_SUFFIX.length) : key);
    // O bônus se desfaz quando nenhuma fatura paga que conta sustenta mais o
    // vínculo E toda fatura que o rendeu (as da comissão) aparece agora como NÃO
    // paga. Fatura que sumiu da resposta não desfaz nada, como na comissão; e
    // sem comissão no livro (vínculo a 0%) não há como saber qual o rendeu.
    const earners = current.filter((l) => l.kind === 'commission').map((l) => baseOf(l.invoice_key));
    const bonusLost = !counted && earners.length > 0 && earners.every((key) => unpaid.has(key));
    for (const entry of current) {
      if (entry.kind !== 'commission' && entry.kind !== 'bonus') continue;
      if (entry.kind === 'bonus' ? !bonusLost : !unpaid.has(baseOf(entry.invoice_key))) continue;
      if (entry.status === 'accrued' || entry.status === 'held') {
        // eslint-disable-next-line no-await-in-loop
        if (await Reseller.transitionLedger(entry.id, entry.status, { status: 'reversed' })) result.reversed += 1;
      } else if (entry.status === 'paid') {
        // eslint-disable-next-line no-await-in-loop
        const row = await Reseller.insertLedger({
          reseller_id: entry.reseller_id,
          link_id: entry.link_id,
          kind: 'clawback',
          invoice_key: `${entry.invoice_key}${CLAWBACK_SUFFIX}`,
          amount_cents: -Math.abs(Number(entry.amount_cents)),
          // Com a revenda suspensa o abatimento também fica retido, e volta
          // com as comissões em `releaseHeld`.
          status
        });
        if (row) result.reversed += 1;
      }
    }
    return result;
  }

  /**
   * O gancho do evento `payment_confirmed`. Nunca lança — como
   * `WaDunningService.onPayment`, o erro vira um aviso no log — e só vai ao
   * SGP quando o contrato tem vínculo de revenda.
   */
  static async onPayment(contract) {
    try {
      if (!contract) return;
      if (!(await Reseller.linkByClient(contract))) return;
      await this.reconcileContract(contract);
    } catch (error) {
      console.warn(`[revenda] comissão do contrato ${JSON.stringify(logSafe(contract, 64))}: ${JSON.stringify(logSafe(error.code || error.message, 300))}`);
    }
  }

  /**
   * A conferência diária, dentro do escopo do provedor (o laço do agendador).
   *
   * Uma varredura de todos os vínculos de janela aberta a cada 24 horas, em
   * páginas de no máximo `batch` contratos por passada, retomando do cursor em
   * `app_state` — então a varredura de um provedor com muitos vínculos se
   * espalha por várias voltas do agendador em vez de segurar uma delas. Um
   * contrato que falha é registrado e pulado; os outros seguem.
   *
   * `force` começa a varredura mesmo dentro das 24 horas (testes, botão).
   *
   * @returns {Promise<{ ran: boolean, contracts: number, failed: number, accrued: number, reversed: number }>}
   */
  static async schedulerPass({ now = new Date(), force = false, batch = RECONCILE_BATCH } = {}) {
    const summary = { ran: false, contracts: 0, failed: 0, accrued: 0, reversed: 0 };
    const tenantKey = String(currentTenantId() ?? 'none');
    if (running.has(tenantKey)) return summary;
    running.add(tenantKey);
    try {
      const state = await readState();
      const midSweep = state.cursorId > 0;
      const last = state.lastCompletedAt ? new Date(state.lastCompletedAt).getTime() : 0;
      const due = !last || now.getTime() - last >= SWEEP_INTERVAL_MS;
      if (!force && !midSweep && !due) return summary;

      summary.ran = true;
      const limit = Math.max(1, Number(batch) || RECONCILE_BATCH);
      const links = await Reseller.linksForReconcile({
        afterId: state.cursorId, since: new Date(now.getTime() - CLOSED_WINDOW_GRACE_MS), limit
      });
      for (const link of links) {
        summary.contracts += 1;
        try {
          // eslint-disable-next-line no-await-in-loop -- uma ida ao SGP por vez
          const r = await this.reconcileContract(link.client_contract);
          summary.accrued += r.accrued;
          summary.reversed += r.reversed;
        } catch (error) {
          summary.failed += 1;
          console.warn(`[revenda] conferência do contrato ${JSON.stringify(logSafe(link.client_contract, 64))}: ${JSON.stringify(logSafe(error.code || error.message, 300))}`);
        }
      }
      // Página cheia: há mais, a próxima passada segue daqui. Menos que isso,
      // a varredura terminou e o relógio de 24 horas recomeça.
      if (links.length >= limit) {
        await writeState({ cursorId: Number(links[links.length - 1].id), lastCompletedAt: state.lastCompletedAt });
      } else {
        await writeState({ cursorId: 0, lastCompletedAt: now.toISOString() });
      }
      return summary;
    } finally {
      running.delete(tenantKey);
    }
  }

  /**
   * A revenda reativada: os lançamentos retidos (`held`: bônus, comissões e
   * abatimentos) dos vínculos cuja
   * janela ainda corre voltam a `accrued`. Os de janela já vencida ficam
   * retidos — a suspensão adia, não estica a janela, e perdê-los é decisão
   * do operador, não daqui. A exceção é o abatimento (`clawback`): ele volta
   * SEMPRE, com a janela aberta ou não, porque retê-lo deixaria a revenda
   * com um dinheiro que já saiu e foi estornado.
   *
   * @returns {Promise<{ released: number, kept: number }>}
   */
  static async releaseHeld(resellerId, { now = new Date() } = {}) {
    const links = new Map((await Reseller.linksOf(resellerId)).map((l) => [Number(l.id), l]));
    const held = await Reseller.ledgerOf(resellerId, { status: 'held' });
    let released = 0;
    let kept = 0;
    for (const entry of held) {
      const link = links.get(Number(entry.link_id));
      const end = link?.ends_at ? new Date(link.ends_at).getTime() : null;
      const open = entry.kind === 'clawback' || (link && (end === null || now.getTime() < end));
      // eslint-disable-next-line no-await-in-loop
      if (open && await Reseller.transitionLedger(entry.id, 'held', { status: 'accrued' })) released += 1;
      else kept += 1;
    }
    return { released, kept };
  }
}

export default ResellerCommissionService;
