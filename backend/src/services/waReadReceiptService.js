import WaMessage from '../models/WaMessage.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import { tdb } from '../config/database.js';
import WhatsAppConfigService from './whatsappConfigService.js';
import WaSendService, { destinationFor } from './waSendService.js';
import { clientForAccount } from './evolutionClient.js';
import { markReadRequest } from '../utils/wa/evolutionApi.js';

/** No máximo tantas mensagens por aviso: o WhatsApp só precisa da última para fechar a conversa. */
const MAX_IDS = 20;

/** O endereço da conversa como o servidor Evolution o conhece. */
function jidOf(conversation) {
  const destino = destinationFor(conversation);
  if (!destino) return null;
  return destino.includes('@') ? destino : `${destino}@s.whatsapp.net`;
}

/**
 * Avisa o WhatsApp de que as mensagens do cliente foram lidas (tique azul para
 * ele; some a bolinha de "não lida" no celular da empresa).
 *
 * É efeito colateral: NUNCA lança. Abrir a conversa ou enviar uma resposta não
 * pode falhar porque o servidor Evolution estava fora do ar. Só conexão
 * Evolution v2 — a API oficial da Meta e o sabor GO não têm a chamada medida.
 */
class WaReadReceiptService {
  /** O modo configurado: 'off' | 'open' | 'reply'. */
  static async mode() {
    const { markReadMode } = await WhatsAppConfigService.getConfig();
    return markReadMode ?? 'off';
  }

  /** O atendente abriu a conversa (só no modo 'open'). */
  static async onOpen(conversationId) {
    if (await this.mode().catch(() => 'off') !== 'open') return false;
    return this.markConversationRead(conversationId);
  }

  /** Uma resposta do atendente saiu (só no modo 'reply'). */
  static async onOperatorReply(conversationId) {
    if (await this.mode().catch(() => 'off') !== 'reply') return false;
    return this.markConversationRead(conversationId);
  }

  /** @returns {Promise<boolean>} true se o aviso foi aceito pelo servidor. */
  static async markConversationRead(conversationId) {
    try {
      const rows = await tdb('wa_messages')
        .where({ conversation_id: conversationId, direction: 'in' })
        .whereNotNull('external_id')
        .whereNull('read_sent_at')
        .orderBy('id', 'desc')
        .limit(MAX_IDS)
        .select('id', 'external_id');
      if (!rows.length) return false;

      const conversation = await WaSendService.requireConversation(conversationId);
      const remoteJid = jidOf(conversation);
      if (!remoteJid) return false;
      const account = await WaSendService.resolveAccount(conversation);
      if (!account || WhatsAppAccount.isCloud(account)) return false;
      const config = await WhatsAppConfigService.getConfig();
      const client = clientForAccount(account, config, WhatsAppConfigService.decryptInstanceToken(account));
      const request = markReadRequest(account.flavor, account.name, { remoteJid, ids: rows.map((r) => r.external_id) });
      if (!request) return false;

      await client.sendOrThrow(request);
      await tdb('wa_messages').whereIn('id', rows.map((r) => r.id)).update({ read_sent_at: new Date() });
      return true;
    } catch (error) {
      console.warn(`[wa] aviso de leitura (conversa ${Number(conversationId) || 0}) não enviado: ${JSON.stringify(String(error?.code || error?.message || error).slice(0, 120))}`);
      return false;
    }
  }
}

export default WaReadReceiptService;
