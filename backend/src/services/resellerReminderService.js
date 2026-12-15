import Reseller from '../models/Reseller.js';
import SgpContact from '../models/SgpContact.js';
import WaOptOut from '../models/WaOptOut.js';
import WaTemplate from '../models/WaTemplate.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import AddonService from './addonService.js';
import BillingStatusService from './billingStatusService.js';
import WaDunningService from './waDunningService.js';
import WaConversationService from './waConversationService.js';
import WaMetaTemplateService from './waMetaTemplateService.js';
import ResellerService from './resellerService.js';
import { readOpenInvoice } from './resellerInvoice.js';
import { WaError } from './whatsappConfigService.js';
import { isUniqueViolation, tdb, tinsertReturningId, withDeadlockRetry } from '../config/database.js';
import { chaveDaFatura, diasEntre, renderCobranca, variaveisDeCobranca } from '../utils/wa/waCobranca.js';
import { dentroDaJanela } from '../utils/wa/waJanela.js';
import { logSafe } from '../utils/logger.js';
import WaSendService from './waSendService.js';
import { DEFAULT_LOCALE, translatorFor } from '../i18n/index.js';

/** No máximo 1 lembrete a cada 7 dias por vínculo. */
export const REMIND_INTERVAL_MS = 7 * 86_400_000;
/** Se a régua automática cobrou o contrato nos últimos 3 dias, o lembrete espera. */
export const DUNNING_GUARD_MS = 3 * 86_400_000;

const refuse = (key, code, status = 409, details = null) => new WaError(key, { code, status, details });

/**
 * O lembrete que a revenda pede ao cliente atrasado dela: uma mensagem de
 * WhatsApp com o modelo do provedor, pelo número do provedor, na hora. A
 * revenda nunca vê nem digita telefone nem texto — manda só o id do próprio
 * vínculo, e o servidor confere que é dela.
 *
 * Duas travas contra duplicidade: a linha em `reseller_reminders` é gravada
 * ANTES de a mensagem entrar na fila, e o índice único
 * `(tenant, link, invoice_key, seq)` com `seq` = lembretes anteriores da fatura
 * que já não seguram o limite faz o segundo de dois toques simultâneos perder a corrida.
 */
class ResellerReminderService {
  /** O modelo escolhido, se ainda existe e está ativo. */
  static async activeTemplate() {
    const id = await ResellerService.reminderTemplateId();
    if (!id) return null;
    const template = await WaTemplate.getById(id);
    return template && template.active ? template : null;
  }

  /** Quando o vínculo pode receber o próximo lembrete: `Map<linkId, Date>` só dos que ainda esperam. */
  static async waitingUntil(linkIds, now = new Date()) {
    const ids = [...new Set((linkIds || []).map(Number).filter(Boolean))];
    const out = new Map();
    if (!ids.length) return out;
    const rows = await tdb('reseller_reminders')
      .whereIn('link_id', ids)
      .where({ status: 'queued' })
      .where('created_at', '>', new Date(now.getTime() - REMIND_INTERVAL_MS))
      .select('link_id', 'created_at');
    for (const row of rows) {
      const until = new Date(new Date(row.created_at).getTime() + REMIND_INTERVAL_MS);
      const key = Number(row.link_id);
      if (!out.has(key) || until > out.get(key)) out.set(key, until);
    }
    return out;
  }

  /**
   * O que o portal mostra por vínculo: `canRemind` (há modelo e o limite de 7
   * dias não vale) e `nextRemindAt` (ISO, só enquanto o limite vale). Quem chama
   * só usa para cliente atrasado; as demais recusas aparecem ao tocar.
   */
  static async portalState(links, now = new Date()) {
    const out = new Map();
    const template = await this.activeTemplate();
    // Sem o complemento ou sem conta de cobrança o envio falharia: o botão nem aparece.
    const canSend = !!template && await AddonService.allows('whatsapp') && !!(await WhatsAppAccount.getForPurpose('billing'));
    const waiting = await this.waitingUntil(links.map((l) => l.id), now);
    for (const link of links) {
      const until = waiting.get(Number(link.id)) || null;
      out.set(link.id, { canRemind: canSend && !until, nextRemindAt: until ? until.toISOString() : null });
    }
    return out;
  }

  /**
   * Lembra o cliente do vínculo. Recusas 409 (`code`): `no_template`,
   * `not_late`, `too_soon` (com `nextRemindAt`), `dunning_recent`,
   * `outside_hours`, `cannot_send`. O vínculo de outra revenda é 404.
   *
   * @returns {Promise<{ nextRemindAt: string }>}
   */
  static async remind({ resellerId, linkId, now = new Date() }) {
    const numeric = /^\d+$/.test(String(linkId ?? '')) ? Number(linkId) : 0;
    const link = numeric
      ? await tdb('reseller_links').where({ id: numeric, reseller_id: resellerId }).first()
      : null;
    if (!link) throw refuse('whatsapp.reseller.remind.linkNotFound', 'link_not_found', 404);

    const template = await this.activeTemplate();
    if (!template) throw refuse('whatsapp.reseller.remind.noTemplate', 'no_template');

    const contract = String(link.client_contract);
    const ended = link.ends_at && new Date(link.ends_at).getTime() <= now.getTime();
    const status = ended ? null : (await BillingStatusService.forContracts([contract], now)).get(contract);
    if (!status || status.status !== 'overdue' || !status.oldestDueDate) {
      throw refuse('whatsapp.reseller.remind.notLate', 'not_late');
    }
    // O limite de 7 dias vem antes da leitura ao vivo do SGP: toque repetido não custa chamada.
    const waiting = (await this.waitingUntil([link.id], now)).get(Number(link.id));
    if (waiting) {
      throw refuse('whatsapp.reseller.remind.tooSoon', 'too_soon', 409, { nextRemindAt: waiting.toISOString() });
    }

    let invoice;
    try {
      invoice = await readOpenInvoice(contract, String(status.oldestDueDate).slice(0, 10));
    } catch (error) {
      console.warn(`[reseller] lembrete: SGP indisponível: ${JSON.stringify(logSafe(error?.code || error?.message, 80))}`);
      throw refuse('whatsapp.reseller.remind.sgpUnavailable', 'sgp_unavailable', 502);
    }
    // A fatura mudou desde a foto (paga, ou outra): fresca do SGP, vale a de agora.
    if (!invoice || !((diasEntre(invoice.dueDate, now) ?? 0) > 0)) {
      throw refuse('whatsapp.reseller.remind.notLate', 'not_late');
    }

    const recentDunning = await tdb('wa_dunning_sends')
      .where({ contract, kind: 'step', status: 'queued' })
      .where('created_at', '>', new Date(now.getTime() - DUNNING_GUARD_MS))
      .first('id');
    if (recentDunning) throw refuse('whatsapp.reseller.remind.dunningRecent', 'dunning_recent');

    const rule = await WaDunningService.getRule();
    if (!dentroDaJanela(rule.window, now)) throw refuse('whatsapp.reseller.remind.outsideHours', 'outside_hours');

    // Daqui em diante, o que impede o envio sem dizer ao revendedor o porquê
    // (o cliente pode ter pedido para não ser incomodado).
    const cannot = () => refuse('whatsapp.reseller.remind.cannotSend', 'cannot_send');
    if (!(await AddonService.allows('whatsapp'))) throw cannot();
    const account = await WhatsAppAccount.getForPurpose('billing');
    if (!account) throw cannot();
    // Pausa da régua (comprovante ou operador): o SGP ainda pode mostrar atraso, mas não se cobra.
    if ((await WaDunningService.pausedContracts(now, [contract])).has(contract)) throw cannot();
    const { current: phone } = await WaConversationService.contractPhones(contract);
    if (!phone) throw cannot();
    if ((await WaOptOut.activePhones([phone], 'billing')).has(phone)) throw cannot();
    const clientName = (await SgpContact.getByContract(contract))?.client_name ?? '';
    const vars = variaveisDeCobranca(invoice, clientName, now);
    const body = renderCobranca(template.body, vars);
    const metaTemplate = body === null ? null : WaMetaTemplateService.buildPayload(template, vars, body);
    if (body === null || metaTemplate?.incomplete) throw cannot();

    // A reserva ANTES de enfileirar. `seq` conta as linhas que a fatura já teve
    // (inclusive as que falharam), então o segundo toque simultâneo esbarra no único.
    const invoiceKey = chaveDaFatura(invoice);
    // Só contam as linhas que já não seguram o limite de 7 dias (as pulada e as
    // antigas): o lembrete recém-reservado por outro toque NÃO entra na conta, e
    // por isso o segundo toque calcula o mesmo `seq` e perde no índice único.
    const since = new Date(now.getTime() - REMIND_INTERVAL_MS);
    const previous = await tdb('reseller_reminders')
      .where({ link_id: link.id, invoice_key: invoiceKey })
      .where((q) => q.where({ status: 'skipped' }).orWhere('created_at', '<=', since))
      .count({ n: '*' }).first();
    let claimId;
    try {
      claimId = await withDeadlockRetry(() => tinsertReturningId('reseller_reminders', {
        reseller_id: resellerId,
        link_id: link.id,
        contract,
        invoice_key: invoiceKey,
        seq: Number(previous?.n) || 0,
        template_id: template.id,
        status: 'queued',
        created_at: now
      }));
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const nextRemindAt = new Date(now.getTime() + REMIND_INTERVAL_MS).toISOString();
      throw refuse('whatsapp.reseller.remind.tooSoon', 'too_soon', 409, { nextRemindAt });
    }

    let message;
    try {
      message = await WaDunningService.enqueue({
        account, subscriber: { contract, clientName, phone }, body, metaTemplate
      });
    } catch (error) {
      console.warn(`[reseller] lembrete: não entrou na fila: ${JSON.stringify(logSafe(error?.code || error?.message, 80))}`);
      await tdb('reseller_reminders').where({ id: claimId })
        .update({ status: 'skipped', reason: String(error?.code || 'send_failed').slice(0, 32) });
      throw cannot();
    }
    // A mensagem já está na fila: falhar só em anotar o id NÃO pode liberar novo toque.
    try {
      await tdb('reseller_reminders').where({ id: claimId }).update({ message_id: message.id });
    } catch (error) {
      console.warn(`[reseller] lembrete: enfileirado, mas sem anotar message_id: ${JSON.stringify(logSafe(error?.code || error?.message, 80))}`);
    }
    // A trilha: nota interna na conversa do cliente (só nome da revenda, nunca telefone).
    try {
      const reseller = await Reseller.getById(resellerId);
      const resellerName = (reseller && (await SgpContact.getByContract(reseller.contract))?.client_name) || '';
      await WaSendService.enqueue({
        conversationId: message.conversation_id,
        body: translatorFor(DEFAULT_LOCALE)('whatsapp.reseller.remind.note', { reseller: resellerName || '—' }),
        isNote: true,
        // 'campaign' como o próprio lembrete: a nota não conta como atendimento humano.
        source: 'campaign'
      });
    } catch (error) {
      console.warn(`[reseller] lembrete: enfileirado, mas sem a nota interna: ${JSON.stringify(logSafe(error?.code || error?.message, 80))}`);
    }
    return { nextRemindAt: new Date(now.getTime() + REMIND_INTERVAL_MS).toISOString() };
  }
}

export default ResellerReminderService;
