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

/** O SGP pagina; 24 é o teto de `listInvoices`, e a janela padrão é de 24 meses. */
const INVOICE_LIMIT = 24;

/** Revenda suspensa ou encerrada: o lançamento nasce retido, nada se perde. */
const HOLD_STATUSES = new Set(['suspended', 'ended']);

/** As passadas em andamento, por provedor: o agendador não as sobrepõe. */
const running = new Set();

function stripAccents(value) {
  return String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** A chave do lançamento, cabendo o sufixo `:rev` nos 64 da coluna. */
const keyOf = (invoice) => invoiceKey(invoice).slice(0, 60);

/**
 * O padrão da descrição que rende comissão. O texto varia por instalação do
 * SGP, então o provedor pode trocá-lo em `resellerInvoicePattern` (expressão
 * regular, sem diferença de maiúsculas e acentos). Inválido cai no padrão.
 */
async function invoicePattern() {
  const raw = String(await Setting.getByKey('resellerInvoicePattern').catch(() => null) ?? '').trim();
  if (!raw) return DEFAULT_INVOICE_PATTERN;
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
   * Lacuna conhecida, fora do escopo: a fatura que volta de não paga para paga
   * DEPOIS do estorno não é reaccruada — a chave `commission` já existe
   * (`reversed`) e o índice único recusa a segunda linha.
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

    const { invoices } = await SgpService.listInvoices({
      contract: String(contract), onlyOpen: false, includeClosed: true, limit: INVOICE_LIMIT
    });
    const pattern = await invoicePattern();
    const status = HOLD_STATUSES.has(reseller.status) ? 'held' : 'accrued';
    const base = { reseller_id: reseller.id, link_id: link.id, status };

    let counted = false;
    for (const invoice of invoices ?? []) {
      const key = keyOf(invoice);
      if (!key || !countsForLink(invoice, link, { pattern })) continue;
      counted = true;
      const amount = commissionCents(invoice.amount, link.commission_bp);
      if (amount <= 0) continue;
      // eslint-disable-next-line no-await-in-loop -- poucas faturas por contrato
      const row = await Reseller.insertLedger({ ...base, kind: 'commission', invoice_key: key, amount_cents: amount });
      if (row) result.accrued += 1;
    }

    // O bônus na primeira mensalidade paga do vínculo; o índice único o
    // mantém em uma linha só, então tentar de novo a cada leitura é inofensivo.
    if (counted && Number(link.bonus_cents) > 0) {
      const row = await Reseller.insertLedger({
        ...base, kind: 'bonus', invoice_key: 'bonus', amount_cents: Number(link.bonus_cents)
      });
      if (row) result.accrued += 1;
    }

    const unpaid = new Set((invoices ?? []).filter((i) => !i.paid).map(keyOf).filter(Boolean));
    if (unpaid.size === 0) return result;
    const commissions = await Reseller.ledgerOfLink(link.id, { kind: 'commission' });
    for (const entry of commissions) {
      if (!unpaid.has(entry.invoice_key)) continue;
      if (entry.status === 'accrued' || entry.status === 'held') {
        // eslint-disable-next-line no-await-in-loop
        if (await Reseller.transitionLedger(entry.id, entry.status, { status: 'reversed' })) result.reversed += 1;
      } else if (entry.status === 'paid') {
        // eslint-disable-next-line no-await-in-loop
        const row = await Reseller.insertLedger({
          reseller_id: entry.reseller_id,
          link_id: entry.link_id,
          kind: 'clawback',
          invoice_key: `${entry.invoice_key}:rev`,
          amount_cents: -Math.abs(Number(entry.amount_cents)),
          status: 'accrued'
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
      console.warn(`[revenda] comissão do contrato ${contract}: ${error.code || error.message}`);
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
          console.warn(`[revenda] conferência do contrato ${link.client_contract}: ${error.code || error.message}`);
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
   * A revenda reativada: os lançamentos retidos (`held`) dos vínculos cuja
   * janela ainda corre voltam a `accrued`. Os de janela já vencida ficam
   * retidos — a suspensão adia, não estica a janela, e perdê-los é decisão
   * do operador, não daqui.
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
      const open = link && (end === null || now.getTime() < end);
      // eslint-disable-next-line no-await-in-loop
      if (open && await Reseller.transitionLedger(entry.id, 'held', { status: 'accrued' })) released += 1;
      else kept += 1;
    }
    return { released, kept };
  }
}

export default ResellerCommissionService;
