import { logSafe } from '../utils/logger.js';
import Reseller from '../models/Reseller.js';
import SgpLink from '../models/SgpLink.js';
import Setting from '../models/Setting.js';
import Tenant from '../models/Tenant.js';
import WaConversation from '../models/WaConversation.js';
import WaOptOut from '../models/WaOptOut.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import AddonService from './addonService.js';
import WaDunningService from './waDunningService.js';
import WaSendService from './waSendService.js';
import BillingStatusService from './billingStatusService.js';
import { contactOfKey, contactsOfKeys } from './resellerLoginService.js';
import { shortName } from './resellerPortalService.js';
import ContactProfileService, { whatsappPhoneOf } from './contactProfileService.js';
import { normalizarTelefoneBr } from '../utils/wa/waDestino.js';
import { dentroDaJanela } from '../utils/wa/waJanela.js';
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
/** Revendas cuja linha de base falhou: os ids, separados por vírgula, a refazer sem mensagem. */
const UNSEEDED_KEY = 'resellerNoticesUnseeded';
/** O código de `WaSendService` para o número oficial (Meta) fora da janela de 24 h. */
const WINDOW_CLOSED = 'meta_window_closed';

const firstWord = (name) => String(name ?? '').trim().split(/\s+/)[0] || '';

/**
 * Avisos à revenda por WhatsApp: comissão paga e cliente dela que atrasou.
 * Mensagem livre pela conta de cobrança (como o aviso de indicação), desligável
 * em Configurações (`resellerNotices`, ligado por padrão) e sem falhar quem a
 * chamou: aviso que não sai nunca derruba o acerto nem a varredura. Exige o
 * complemento `whatsapp` e respeita o "não perturbe" de cobrança. O de atraso
 * só sai dentro da janela de envio da régua; o de comissão sai na hora, porque
 * é resposta a um clique do operador e não fica guardado para depois.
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
    if (await WaOptOut.isActive({ waPhone: to, category: 'billing' })) return false;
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
      source: 'campaign',
      billing: true
    });
    return true;
  }

  /** O acerto fechou: "Pagamos R$ X de comissão". Nunca lança. */
  static async commissionPaid(reseller, { paidCents, count }) {
    try {
      if (!(paidCents > 0) || !count || !(await this.enabled())) return false;
      if (!(await AddonService.allows('whatsapp'))) return false;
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
   * A exceção é o número oficial fora da janela de 24 h: a vaga fica, porque
   * sem modelo aprovado repetir não muda a resposta.
   *
   * Fora da janela de envio a varredura não gasta o intervalo de 6 h (`force`
   * pula o intervalo, nunca a janela): a primeira passada dentro dela envia.
   */
  static async latePass({ now = new Date(), force = false } = {}) {
    const summary = { ran: false, notified: 0 };
    const key = String(currentTenantId() ?? 'none');
    if (!force && now.getTime() - (lastLatePass.get(key) ?? 0) < LATE_PASS_INTERVAL_MS) return summary;
    const rule = await WaDunningService.getRule();
    if (!dentroDaJanela(rule.window, now)) return summary;
    lastLatePass.set(key, now.getTime());
    if (!(await this.enabled())) return summary;
    if (!(await AddonService.allows('whatsapp'))) return summary;
    summary.ran = true;

    // Primeira varredura do provedor: o que já está atrasado vira linha de base,
    // sem mensagem, para ligar o recurso não disparar uma rajada de avisos.
    // Quem falhar nela, ou estiver inativa, continua sem linha de base só para
    // si: a primeira varredura que a alcançar é silenciosa.
    const seeding = !(await Setting.getByKey(SEEDED_KEY));
    const unseeded = new Set(String(await Setting.getByKey(UNSEEDED_KEY) ?? '').split(',').filter(Boolean));
    const before = [...unseeded].join(',');
    let windowClosed = 0;

    for (const reseller of await Reseller.list()) {
      const id = String(reseller.id);
      if (reseller.status !== 'active') {
        if (seeding) unseeded.add(id);
        continue;
      }
      const silent = seeding || unseeded.has(id);
      try {
        // eslint-disable-next-line no-await-in-loop
        const outcome = await this.#lateFor(reseller, now, silent);
        if (outcome === WINDOW_CLOSED) windowClosed += 1;
        else if (outcome) summary.notified += 1;
        unseeded.delete(id);
      } catch (error) {
        if (silent) unseeded.add(id);
        console.warn(`[revenda] aviso de atraso: ${JSON.stringify(logSafe([error?.code, error?.message].filter(Boolean).join(' '), 300))}`);
      }
    }
    // A pendência antes da marca geral: se o processo cair entre as duas, a base se refaz.
    const after = [...unseeded].join(',');
    if (after !== before) await Setting.upsert(UNSEEDED_KEY, after);
    if (seeding) await Setting.upsert(SEEDED_KEY, now.toISOString());
    if (windowClosed) {
      console.warn(`[revenda] aviso de atraso: ${windowClosed} revenda(s) fora da janela de 24 h do número oficial; não será reenviado`);
    }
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
      const nameOf = await this.#shortNamesOf(claimed.map((l) => l.client_contract));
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
      if (error?.code === WINDOW_CLOSED) return WINDOW_CLOSED;
      await this.#releaseClaims(reseller, claimed);
      throw error;
    }
  }

  /** `Map<contrato, nome curto>`, com o nome que o operador editou na ficha valendo mais que o do SGP. */
  static async #shortNamesOf(contracts) {
    const contacts = await contactsOfKeys(contracts);
    const edited = await ContactProfileService.editedNames([...contacts.values()]);
    return new Map([...contacts].map(([key, c]) => [key, shortName(edited.get(c.client_ref) ?? c.client_name)]));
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
