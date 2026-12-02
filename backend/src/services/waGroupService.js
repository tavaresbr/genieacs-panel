import WaConversation from '../models/WaConversation.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import WhatsAppConfigService from './whatsappConfigService.js';
import { clientForAccount } from './evolutionClient.js';
import { groupInfoRequest, settingsFindRequest, settingsSetRequest } from '../utils/wa/evolutionApi.js';

/** O JID de um grupo: dígitos e hífen, domínio `g.us`. */
export const GROUP_JID = /^[0-9-]{5,40}@g\.us$/;

/**
 * Grupos do WhatsApp. Tudo aqui é melhor-esforço: nunca lança, porque o nome do
 * grupo e o ajuste do servidor são acabamento — a mensagem já está gravada.
 */
class WaGroupService {
  /** Busca o nome do grupo no servidor e grava na conversa (só se ainda não tem). */
  static async fetchName(account, conversation) {
    try {
      if (!conversation?.is_group || conversation.group_name) return null;
      if (WhatsAppAccount.isCloud(account)) return null;
      const config = await WhatsAppConfigService.getConfig();
      const client = clientForAccount(account, config, WhatsAppConfigService.decryptInstanceToken(account));
      const request = groupInfoRequest(account.flavor, account.name, conversation.external_thread_id);
      if (!request) return null;
      const { ok, data } = await client.send(request);
      const info = Array.isArray(data) ? data[0] : data;
      const subject = ok && typeof info?.subject === 'string' ? info.subject.trim().slice(0, 128) : '';
      if (!subject) return null;
      await WaConversation.update(conversation.id, { group_name: subject });
      return subject;
    } catch (error) {
      console.warn(`[wa] nome do grupo (conversa ${Number(conversation?.id) || 0}) não obtido: ${JSON.stringify(String(error?.code || error?.message || error).slice(0, 120))}`);
      return null;
    }
  }

  /**
   * Põe `groupsIgnore` do servidor de cada conta Evolution v2 de acordo com a
   * opção (`show` = mostrar grupos). Lê as configurações antes e só troca esse
   * campo. Devolve quantas contas foram ajustadas.
   */
  static async applyToAccounts(show) {
    let done = 0;
    try {
      const config = await WhatsAppConfigService.getConfig();
      const accounts = await WhatsAppAccount.getAll();
      for (const account of accounts) {
        if (WhatsAppAccount.isCloud(account) || account.flavor === 'go') continue;
        try {
          const client = clientForAccount(account, config, WhatsAppConfigService.decryptInstanceToken(account));
          const find = settingsFindRequest(account.flavor, account.name);
          // eslint-disable-next-line no-await-in-loop
          const current = await client.send(find);
          if (!current.ok || typeof current.data !== 'object' || !current.data) continue;
          const set = settingsSetRequest(account.flavor, account.name, { ...current.data, groupsIgnore: !show });
          // eslint-disable-next-line no-await-in-loop
          const result = await client.send(set);
          if (result.ok) done += 1;
        } catch (error) {
          console.warn(`[wa] grupos: instância ${JSON.stringify(String(account.name).slice(0, 40))} não ajustada: ${JSON.stringify(String(error?.code || error?.message || error).slice(0, 120))}`);
        }
      }
    } catch (error) {
      console.warn(`[wa] grupos: ajuste das instâncias falhou: ${JSON.stringify(String(error?.message || error).slice(0, 120))}`);
    }
    return done;
  }
}

export default WaGroupService;
