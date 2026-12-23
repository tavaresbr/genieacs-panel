import { runInTenant } from '../config/tenantContext.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import WaInboundService from './waInboundService.js';
import WaMessage from '../models/WaMessage.js';
import { EVENTOS } from '../utils/wa/waEventos.js';
import { efeitoDeAccountUpdate, traduzirEco } from '../utils/wa/metaEcho.js';
import MetaMediaService from './metaMediaService.js';
import MetaHistoryService from './metaHistoryService.js';
import MetaContactsService from './metaContactsService.js';

/**
 * O que a ponte da Meta trata LOCALMENTE (fase B2), além de encaminhar.
 *
 * O Evolution ignora estes dois campos, então o painel passa a tratá-los; o
 * encaminhamento continua exatamente como na B1 (a entrega inteira vai ao
 * Evolution), de modo que um Evolution futuro que trate o eco também continue
 * funcionando — a duplicata é absorvida pelo `external_id` único da mensagem.
 *
 * - `smb_message_echoes`: o que o cliente do provedor escreve NO CELULAR vira
 *   mensagem de saída, pelo caminho que já existe (`WaInboundService`, com
 *   `fromMe`): dedupe, adoção do que o painel enviou e conversa tirada de "sem
 *   resposta", sem acionar bot, opt-out nem atribuição.
 * - `account_update`: desconexão e reconexão do número mudam o estado da conta,
 *   que o alerta `wa_disconnected` já sabe observar.
 *
 * Toda função aqui roda no contexto do provedor da conta e devolve um resumo
 * pequeno e sem dado pessoal (só contadores e motivos).
 */

/** Os campos que o painel trata além de encaminhar. */
export const LOCAL_FIELDS = Object.freeze(['smb_message_echoes', 'account_update', 'history', 'smb_app_state_sync']);
const MAX_ECHOES = 200;

function count(map, key) {
  map[key] = (map[key] ?? 0) + 1;
}

async function tratarEcos(account, value) {
  const echoes = Array.isArray(value?.message_echoes) ? value.message_echoes.slice(0, MAX_ECHOES) : [];
  const summary = { stored: 0, adopted: 0, duplicate: 0, skipped: {}, media: {} };
  for (const echo of echoes) {
    const traduzido = traduzirEco(echo);
    if (!traduzido.ok) {
      count(summary.skipped, traduzido.reason);
      continue;
    }
    // Mídia: baixa pela Graph e entrega os bytes ao caminho de anexo que já
    // existe (`base64` no nó). Sem bytes a mensagem entra sem anexo, com o resumo
    // do tipo, e o motivo vira contador — nunca derruba a mensagem.
    if (traduzido.media) {
      // Reentrega: a mensagem já está aqui, e baixar de novo seria só gastar a Graph.
      // eslint-disable-next-line no-await-in-loop
      // O eco é sempre saída: a entrada de mesmo id (outro número do provedor) não é reentrega dele.
      if (await WaMessage.getByExternalId(traduzido.item.key.id, { direction: 'out' })) {
        summary.duplicate += 1;
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      const baixada = await MetaMediaService.baixarDoEco(account, traduzido.media.id);
      if (baixada.ok) {
        const node = traduzido.item.message[traduzido.media.node];
        node.base64 = baixada.base64;
        if (baixada.mimetype) node.mimetype = baixada.mimetype;
        count(summary.media, 'downloaded');
      } else {
        count(summary.media, baixada.reason);
      }
    }
    // Sequencial de propósito: `WaConversation.ensure` é um get-or-create sem
    // transação, e dois ecos do mesmo cliente em paralelo abririam duas conversas.
    // eslint-disable-next-line no-await-in-loop
    const result = await WaInboundService.handle(account, EVENTOS.MENSAGEM, { data: traduzido.item });
    if (result?.adopted) summary.adopted += 1;
    else if (result?.duplicate) summary.duplicate += 1;
    else if (result?.handled) summary.stored += 1;
    else count(summary.skipped, String(result?.skipped || 'not_handled').slice(0, 40));
  }
  return summary;
}

/** O número de exibição que o evento cita, só dígitos (para escolher o número da WABA). */
function digits(value) {
  return String(value ?? '').replace(/\D/g, '');
}

async function tratarContaAtualizada(account, entryId, value) {
  const efeito = efeitoDeAccountUpdate(value);
  if (!efeito) return { skipped: 'not_handled' };

  // O evento é da WABA, e uma WABA pode ter mais de um número. Quando o evento
  // cita o número, só ele muda; sem número, todos os da WABA (um número a menos
  // conectado de graça seria pior que um alerta a mais).
  const accounts = await WhatsAppAccount.listByMetaWabaId(entryId);
  const phone = digits(value?.phone_number);
  const targets = accounts.filter((row) => row.tenant_id === account.tenant_id
    && (!phone || !digits(row.phone_e164) || digits(row.phone_e164) === phone));
  if (!targets.length) return { skipped: 'other_number' };

  let updated = 0;
  for (const row of targets) {
    const patch = { status: efeito.status, last_error: efeito.last_error };
    if (efeito.status === 'connected') patch.last_seen_at = new Date();
    // eslint-disable-next-line no-await-in-loop
    await WhatsAppAccount.update(row.id, patch);
    updated += 1;
  }
  return { updated, status: efeito.status };
}

/**
 * Trata uma mudança local de uma conta.
 *
 * @param {object} account a conta resolvida pela ponte (linha de `whatsapp_accounts`)
 * @param {{field: string, entryId: string}} unit
 * @param {object} value o `value` da mudança, como a Meta mandou
 * @returns {Promise<object>} resumo sem dado pessoal; LANÇA se o painel não conseguiu tratar
 */
export async function tratarMudancaLocal(account, unit, value) {
  // Só o número do cadastro guiado entra na ponte (a assinatura é do app da plataforma).
  if (account.meta_onboarding !== 'embedded') return { skipped: 'not_embedded' };
  return runInTenant(account.tenant_id, async () => {
    if (unit.field === 'smb_message_echoes') return tratarEcos(account, value);
    if (unit.field === 'account_update') return tratarContaAtualizada(account, unit.entryId, value);
    if (unit.field === 'smb_app_state_sync') {
      const summary = await MetaContactsService.handle(account, value);
      if (summary.incomplete) throw new Error('contacts_budget_exceeded');
      return summary;
    }
    if (unit.field === 'history') {
      const summary = await MetaHistoryService.handle(account, value);
      // Passou do orçamento de tempo: o que entrou fica, e 500 faz a Meta reenviar o resto.
      if (summary.incomplete) throw new Error('history_budget_exceeded');
      return summary;
    }
    return { skipped: 'not_local' };
  });
}
