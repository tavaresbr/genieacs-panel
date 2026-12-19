import { logSafe } from '../utils/logger.js';
import Reseller from '../models/Reseller.js';
import SgpLink from '../models/SgpLink.js';
import Setting from '../models/Setting.js';
import Tenant from '../models/Tenant.js';
import WaConversation from '../models/WaConversation.js';
import WaOptOut from '../models/WaOptOut.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import WaSendService from './waSendService.js';
import BillingStatusService from './billingStatusService.js';
import { contactOfKey } from './resellerLoginService.js';
import { shortName } from './resellerPortalService.js';
import { whatsappPhoneOf } from './contactProfileService.js';
import { normalizarTelefoneBr } from '../utils/wa/waDestino.js';
import { tdb, tinsert, isUniqueViolation } from '../config/database.js';
import { currentTenantId } from '../config/tenantContext.js';
import { DEFAULT_LOCALE, translatorFor } from '../i18n/index.js';

/** Quantos nomes cabem na mensagem de atraso; o resto vira "e mais N". */
const MAX_NAMES = 5;
/** A varredura de atrasos roda no máximo a cada 6 horas por provedor (o registro de avisos impede repetir). */
const LATE_PASS_INTERVAL_MS = 6 * 60 * 60 * 1000;
const lastLatePass = new Map();
/** Quem já foi avisado de um atraso não recebe outro aviso do mesmo cliente dentro deste prazo. */
const REPEAT_DAYS = 30;
const SEEDED_KEY = 'resellerNoticesSeeded';

const firstWord = (name) => String(name ?? '').trim().split(/\s+/)[0] || '';

/**
 * Avisos à revenda por WhatsApp: comissão paga e cliente dela que atrasou.
 * Mensagem livre pela conta de cobrança (como o aviso de indicação), desligável
 * em Configurações (`resellerNotices`, ligado por padrão) e sem falhar quem a
 * chamou: aviso que não sai nunca derruba o acerto nem a varredura.
 */
class ResellerNoticeService {
  static async enabled() {
    return String(await Setting.getByKey('resellerNotices') ?? 'true') !== 'false';
  }

  /** Envia `body(nome, provedor)` à revenda. `false` quando não há como (sem número, opt-out, sem conta). */
  static async #send(reseller, body) {
    const contact = await contactOfKey(reseller.contract);
    if (!contact) return false;
    const links = await SgpLink.getByContracts([reseller.contract]);
    const to = normalizarTelefoneBr(whatsappPhoneOf(links[0] ?? null, contact).phone);
    if (!to) return false;
    if (await WaOptOut.isActive({ waPhone: to, category: 'marketing' })) return false;
    const account = await WhatsAppAccount.getForPurpose('billing');
    if (!account) return false;
    const provider = await Tenant.findPortalContactById(currentTenantId());
    const conversation = await WaConversation.ensure({
      accountId: account.id,
      externalThreadId: `${to}@s.whatsapp.net`,
      waPhone: to,
      pushName: contact.client_name || null
    });
    await WaSendService.enqueue({
      conversationId: conversation.id,
      body: body(firstWord(contact.client_name), provider?.name || ''),
      source: 'campaign'
    });
    return true;
  }

  /** O acerto fechou: "Pagamos R$ X de comissão". Nunca lança. */
  static async commissionPaid(reseller, { paidCents, count }) {
    try {
      if (!(paidCents > 0) || !count || !(await this.enabled())) return false;
      const t = translatorFor(DEFAULT_LOCALE);
      const valor = (paidCents / 100).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
      return await this.#send(reseller, (nome, provedor) => t('whatsapp.reseller.notice.paid', { nome, provedor, valor, quantidade: count }));
    } catch (error) {
      console.warn(`[revenda] aviso de comissão paga: ${JSON.stringify(logSafe(error?.code || error?.message, 200))}`);
      return false;
    }
  }

  /**
   * Os clientes que passaram a atrasar desde o último aviso, numa mensagem só
   * por revenda. A vaga é reservada antes de enviar (um atraso, um aviso) e
   * devolvida se a mensagem não sair, para a próxima varredura tentar de novo.
   */
  static async latePass({ now = new Date(), force = false } = {}) {
    const summary = { ran: false, notified: 0 };
    const key = String(currentTenantId() ?? 'none');
    if (!force && now.getTime() - (lastLatePass.get(key) ?? 0) < LATE_PASS_INTERVAL_MS) return summary;
    lastLatePass.set(key, now.getTime());
    if (!(await this.enabled())) return summary;
    summary.ran = true;

    // Primeira varredura do provedor: o que já está atrasado vira linha de base,
    // sem mensagem, para ligar o recurso não disparar uma rajada de avisos.
    const silent = !(await Setting.getByKey(SEEDED_KEY));

    for (const reseller of await Reseller.list()) {
      if (reseller.status !== 'active') continue;
      try {
        // eslint-disable-next-line no-await-in-loop
        if (await this.#lateFor(reseller, now, silent)) summary.notified += 1;
      } catch (error) {
        console.warn(`[revenda] aviso de atraso: ${JSON.stringify(logSafe([error?.code, error?.message].filter(Boolean).join(' '), 300))}`);
      }
    }
    if (silent) await Setting.upsert(SEEDED_KEY, now.toISOString());
    return summary;
  }

  static async #lateFor(reseller, now, silent = false) {
    const links = (await Reseller.linksOf(reseller.id))
      .filter((l) => !(l.ends_at && new Date(l.ends_at).getTime() <= now.getTime()));
    if (!links.length) return false;
    const statuses = await BillingStatusService.forContracts(links.map((l) => l.client_contract), now);
    const recent = new Set((await tdb('reseller_notices')
      .where({ reseller_id: reseller.id, kind: 'late' })
      .where('created_at', '>=', new Date(now.getTime() - REPEAT_DAYS * 86_400_000))
      .select('link_id')).map((r) => Number(r.link_id)));
    const claimed = [];
    for (const link of links) {
      if (recent.has(Number(link.id))) continue;
      const status = statuses.get(String(link.client_contract));
      if (status?.status !== 'overdue' || !status.oldestDueDate) continue;
      const ref = String(status.oldestDueDate instanceof Date ? status.oldestDueDate.toISOString() : status.oldestDueDate).slice(0, 10);
      try {
        // eslint-disable-next-line no-await-in-loop
        await tinsert('reseller_notices', { reseller_id: reseller.id, link_id: link.id, kind: 'late', ref, created_at: now });
        claimed.push({ ...link, ref });
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    if (!claimed.length || silent) return false;

    try {
      const names = await tdb('sgp_contacts').whereIn('contract', claimed.map((l) => l.client_contract)).select('contract', 'client_name');
      const nameOf = new Map(names.map((n) => [String(n.contract), shortName(n.client_name)]));
      const listed = claimed.map((l) => nameOf.get(String(l.client_contract))).filter(Boolean);
      const t = translatorFor(DEFAULT_LOCALE);
      const shown = listed.slice(0, MAX_NAMES).join(', ');
      const extra = Math.max(claimed.length - Math.min(listed.length, MAX_NAMES), 0);
      const lista = extra > 0 ? t('whatsapp.reseller.notice.lateMore', { nomes: shown, mais: extra }) : shown;
      const sent = await this.#send(reseller, (nome, provedor) => t(
        claimed.length === 1 ? 'whatsapp.reseller.notice.lateOne' : 'whatsapp.reseller.notice.late',
        { nome, provedor, clientes: lista || t('whatsapp.reseller.notice.someClients'), quantidade: claimed.length }
      ));
      if (!sent) await this.#releaseClaims(reseller, claimed);
      return sent;
    } catch (error) {
      await this.#releaseClaims(reseller, claimed);
      throw error;
    }
  }

  static async #releaseClaims(reseller, claimed) {
    for (const l of claimed) {
      // eslint-disable-next-line no-await-in-loop
      await tdb('reseller_notices')
        .where({ reseller_id: reseller.id, kind: 'late', link_id: l.id, ref: l.ref })
        .delete()
        .catch(() => {});
    }
  }
}

export default ResellerNoticeService;
