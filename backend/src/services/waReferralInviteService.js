import WaConversationService from './waConversationService.js';
import CustomerReferralService from './customerReferralService.js';
import SgpContact from '../models/SgpContact.js';
import Tenant from '../models/Tenant.js';
import WaMarketingOptOut from '../models/WaMarketingOptOut.js';
import WaSendService from './waSendService.js';
import WaBotConfigService from './waBotConfigService.js';
import { currentTenantId } from '../config/tenantContext.js';
import { DEFAULT_LOCALE, translatorFor } from '../i18n/index.js';

/** O primeiro nome, com a inicial maiúscula (o cadastro do SGP vem em caixa alta). */
function firstName(name) {
  const first = String(name ?? '').trim().split(/\s+/)[0];
  return first ? first.charAt(0).toLocaleUpperCase('pt-BR') + first.slice(1).toLocaleLowerCase('pt-BR') : '';
}

const unavailable = (reason) => ({ available: false, reason, variant: null, text: null, defaultOn: false });

/**
 * O convite "Indique e Ganhe" que o atendente pode mandar ao encerrar uma
 * conversa. Dois textos, de acordo com quem está do outro lado:
 * - assinante vinculado a um contrato: o link PESSOAL dele (o mesmo das
 *   campanhas) e a mensalidade por cliente indicado;
 * - sem vínculo: o link GERAL da empresa e a recompensa em dinheiro.
 *
 * O texto é montado aqui, no servidor, e é fixo: o link pessoal leva um token
 * assinado que o navegador não deve nem poder montar.
 */
class WaReferralInviteService {
  /** @returns {Promise<{available: boolean, reason: string|null, variant: 'linked'|'general'|null, text: string|null}>} */
  static async preview(conversation) {
    if (!conversation) return unavailable('not_found');
    if (conversation.is_group) return unavailable('is_group');
    if (conversation.closed_at) return unavailable('already_closed');
    // Quem pediu para não receber promoção não recebe convite: é promoção.
    if (await WaMarketingOptOut.isActive({ waPhone: conversation.wa_phone_e164, waLid: conversation.wa_lid })) {
      return unavailable('marketing_opt_out');
    }
    // O que o envio recusaria depois (sem destino, sem número, fora da janela de
    // 24 h do número oficial): dizer agora, antes de encerrar.
    const refusal = await WaSendService.refusalFor(conversation);
    if (refusal) return unavailable(refusal);
    // Se a caixa do convite ja vem marcada na janela de encerrar (Configuracoes > Chatbot).
    const defaultOn = (await WaBotConfigService.getConfig()).closeInvite?.defaultOn === true;
    const provider = (await Tenant.findPortalContactById(currentTenantId()))?.name || '';
    const t = translatorFor(DEFAULT_LOCALE);

    // Vínculo que não vale como o de quem escreve (só o CPF/CNPJ digitado, ou
    // um vínculo antigo num contrato que não é o do telefone): o nome do
    // titular e o link pessoal dele não vão. Cai no convite geral (ou nenhum,
    // se não houver).
    const naoConfiavel = conversation.contract
      && await WaConversationService.isUntrustedBinding(conversation);

    if (conversation.contract && !naoConfiavel) {
      const base = await CustomerReferralService.baseUrl();
      const link = base ? CustomerReferralService.buildLink(base, conversation.contract) : null;
      if (!link) return unavailable('no_base_url');
      const contact = await SgpContact.getByContract(conversation.contract);
      const nome = firstName(contact?.client_name || conversation.push_name);
      return {
        available: true,
        reason: null,
        variant: 'linked',
        defaultOn,
        text: t('whatsapp.referral.inviteLinked', { nome: nome ? `, ${nome}` : '', provedor: provider, link })
      };
    }

    const general = await CustomerReferralService.generalLink();
    if (!general) return unavailable('no_general_link');
    const nome = firstName(conversation.push_name);
    return {
      available: true,
      reason: null,
      variant: 'general',
      defaultOn,
      text: t('whatsapp.referral.inviteGeneral', { nome: nome ? `, ${nome}` : '', provedor: provider, link: general })
    };
  }
}

export default WaReferralInviteService;
