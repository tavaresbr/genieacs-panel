import WaConversation from '../models/WaConversation.js';
import { historyBudgetMs } from './metaHistoryService.js';

/**
 * Os contatos da agenda do app do WhatsApp Business (campo `smb_app_state_sync`, B5).
 *
 * O que o painel faz com eles — e só isto: preenche o NOME de exibição de uma
 * conversa que já existe e ainda não tem nome. Não cria conversa, não cria
 * contato, não guarda a agenda (o plano evitou de propósito coletar a agenda
 * inteira do provedor). Consequência declarada: um contato cuja conversa ainda não
 * existe no momento do evento não deixa rastro — o nome só chega às conversas que
 * já estão aqui.
 *
 * Formato (documentação da Meta): `value.state_sync[]`:
 *   `{ type:'contact', action:'add'|'remove', contact:{ full_name, first_name, phone_number, user_id }, metadata:{timestamp} }`
 * `phone_number` some quando o contato adotou nome de usuário.
 */

const PHONE_DIGITS = /^\d{5,20}$/;
const MAX_NAME = 120;
const MAX_ITEMS = 20_000;
const count = (map, key) => { map[key] = (map[key] ?? 0) + 1; };

/** O nome do contato como texto de exibição: sem controle, aparado, e nunca o próprio número. */
export function nomeDoContato(contact, phone) {
  const raw = String(contact?.full_name || contact?.first_name || '');
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
  if (!name) return '';
  const nameDigits = name.replace(/\D/g, '');
  return nameDigits && nameDigits === phone ? '' : name;
}

class MetaContactsService {
  /**
   * @param {object} account a conta resolvida (já no contexto do provedor dela)
   * @param {object} value o `value` da mudança `smb_app_state_sync`
   * @returns {Promise<object>} resumo sem nome nem telefone; `incomplete: true` pede reentrega
   */
  static async handle(account, value) {
    const items = Array.isArray(value?.state_sync) ? value.state_sync.slice(0, MAX_ITEMS) : [];
    const summary = { named: 0, has_name: 0, no_conversation: 0, skipped: {}, incomplete: false };
    const deadline = Date.now() + historyBudgetMs();
    for (const item of items) {
      if (item?.type !== 'contact') { count(summary.skipped, 'not_contact'); continue; }
      // Remover da agenda não apaga o nome que já está na conversa: ela é do painel.
      if (item.action === 'remove') { count(summary.skipped, 'removed'); continue; }
      if (item.action !== 'add') { count(summary.skipped, 'unknown_action'); continue; }
      const phone = String(item.contact?.phone_number ?? '').replace(/\D/g, '');
      if (!PHONE_DIGITS.test(phone)) { count(summary.skipped, 'no_phone'); continue; }
      const name = nomeDoContato(item.contact, phone);
      if (!name) { count(summary.skipped, 'no_name'); continue; }
      if (Date.now() >= deadline) { summary.incomplete = true; break; }
      // Sequencial: cada contato é uma ou duas leituras e no máximo uma escrita.
      // eslint-disable-next-line no-await-in-loop
      const result = await WaConversation.fillNameFromContact(account.id, phone, name);
      summary[result] += 1;
    }
    return summary;
  }
}

export default MetaContactsService;
