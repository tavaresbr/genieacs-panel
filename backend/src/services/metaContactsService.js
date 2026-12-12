import WaConversation from '../models/WaConversation.js';
import WaMetaContact from '../models/WaMetaContact.js';
import { historyBudgetMs } from './metaHistoryService.js';

/**
 * Os contatos da agenda do app do WhatsApp Business (campo `smb_app_state_sync`, B5).
 *
 * O que o painel faz com eles:
 *  - GUARDA o par telefone → nome em `wa_meta_contacts` (um por número conectado), e
 *    o apaga quando a Meta avisa que o contato saiu da agenda;
 *  - usa o nome para PREENCHER o nome de exibição de uma conversa que ainda não tem
 *    nome: a que já existe agora (aqui) e a que nascer depois (`WaConversation.ensure`).
 * Nunca cria conversa, nunca troca um nome que já está na conversa (o do operador ou
 * o que o cliente se deu) e remover da agenda NÃO apaga o nome já posto na conversa:
 * ela é do painel.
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
    const summary = { saved: 0, removed: 0, named: 0, has_name: 0, no_conversation: 0, skipped: {}, incomplete: false };
    const deadline = Date.now() + historyBudgetMs();
    for (const item of items) {
      if (item?.type !== 'contact') { count(summary.skipped, 'not_contact'); continue; }
      if (item.action !== 'add' && item.action !== 'remove') { count(summary.skipped, 'unknown_action'); continue; }
      const phone = String(item.contact?.phone_number ?? '').replace(/\D/g, '');
      if (!PHONE_DIGITS.test(phone)) { count(summary.skipped, 'no_phone'); continue; }
      if (Date.now() >= deadline) { summary.incomplete = true; break; }
      // Sequencial: cada contato é uma ou duas leituras e no máximo duas escritas.
      if (item.action === 'remove') {
        // eslint-disable-next-line no-await-in-loop
        if (await WaMetaContact.remove(account.id, phone)) summary.removed += 1;
        else count(summary.skipped, 'not_saved');
        continue;
      }
      const name = nomeDoContato(item.contact, phone);
      if (!name) { count(summary.skipped, 'no_name'); continue; }
      // eslint-disable-next-line no-await-in-loop
      await WaMetaContact.upsert(account.id, phone, name);
      summary.saved += 1;
      // eslint-disable-next-line no-await-in-loop
      const result = await WaConversation.fillNameFromContact(account.id, phone, name);
      summary[result] += 1;
    }
    return summary;
  }
}

export default MetaContactsService;
