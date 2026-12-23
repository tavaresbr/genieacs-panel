import WhatsAppAccount from '../models/WhatsAppAccount.js';
import WaConversation from '../models/WaConversation.js';
import WaMessage from '../models/WaMessage.js';
import WaMediaService from './waMediaService.js';
import MetaMediaService from './metaMediaService.js';
import { MEDIA_NODES } from '../utils/wa/metaEcho.js';

/**
 * O histórico do app do WhatsApp Business (coexistência), campo `history` — B4.
 *
 * Diferenças DELIBERADAS em relação ao tempo real (`WaInboundService`), porque
 * aqui são milhares de mensagens antigas e não notícia nova:
 *  - `created_at` é o carimbo ORIGINAL (a ordem real importa; no tempo real o
 *    painel usa a chegada, porque um servidor que reconecta despeja carimbos
 *    antigos);
 *  - NÃO mexe em `last_inbound_at` (reabriria a janela de 24 h de todo cliente
 *    antigo), em não lidas, atribuição, bot, opt-out, push nem IA;
 *  - uma conversa que só existe pelo histórico entra ENCERRADA (ver
 *    `WaConversation.applyHistoryRange`);
 *  - idempotente: o `external_id` único é a deduplicação, e os ids já presentes
 *    são consultados em bloco, então a reentrega custa uma consulta por conversa.
 *
 * Duas formas de entrega (documentação da Meta):
 *  - `value.history[]`: `{ metadata:{phase,chunk_order,progress}, threads:[{id, context, messages:[...]}] }`,
 *    ou `{ errors:[{code:2593109,...}] }` quando o provedor recusou compartilhar;
 *  - `value.messages[]` no mesmo campo: a mídia que o `media_placeholder` anunciou,
 *    com o id para baixar pela Graph.
 *
 * Não foi visto payload real (a B0 captura): o que não se reconhece é pulado com
 * motivo, nunca adivinhado.
 */

const PHONE_DIGITS = /^\d{5,20}$/;
const MESSAGE_ID = /^[\w.=+/-]{1,200}$/;
const MAX_THREADS = 2000;
const MAX_MESSAGES = 20000;
const MAX_BODY = 4096;
/** Quanto uma entrega pode levar: passou, devolve parcial e a Meta reenvia (o que já entrou é pulado). */
const DEFAULT_BUDGET_MS = 25_000;

/** `META_WA_HISTORY_BUDGET_MS` (0 a 120000) troca o prazo sem novo deploy. */
export function historyBudgetMs() {
  const raw = process.env.META_WA_HISTORY_BUDGET_MS;
  const value = raw === undefined || raw === '' ? NaN : Number(raw);
  return Number.isInteger(value) && value >= 0 && value <= 120_000 ? value : DEFAULT_BUDGET_MS;
}
const DECLINED_CODE = 2593109;

const PLACEHOLDER_BODY = '📎 Mídia anterior à conexão (o arquivo não veio no histórico)';
const UNSUPPORTED_BODY = '📎 Mensagem anterior à conexão (tipo sem suporte no histórico)';

const DELIVERY = Object.freeze({
  READ: 'read', PLAYED: 'read', DELIVERED: 'delivered', SENT: 'sent', PENDING: 'sent'
});

const digits = (value) => String(value ?? '').replace(/\D/g, '');
const count = (map, key) => { map[key] = (map[key] ?? 0) + 1; };

/** Uma mensagem de `threads[].messages[]` → a linha a gravar, ou o motivo de pular. */
function toRow({ message, conversationId, phone, business }) {
  const id = typeof message?.id === 'string' ? message.id : '';
  if (!MESSAGE_ID.test(id)) return { reason: 'no_message_id' };
  const seconds = Number(message.timestamp);
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return { reason: 'bad_timestamp' };
  const at = new Date(seconds * 1000);

  // Quem falou: o cliente (`from` é o telefone dele, ou ausente quando só há identificador)
  // ou o provedor (`from` é o número de exibição dele). Outra coisa: não adivinha.
  const from = digits(message.from);
  let direction;
  if (!from || from === phone) direction = 'in';
  else if (business && from === business) direction = 'out';
  else return { reason: 'unknown_sender' };

  const type = typeof message.type === 'string' ? message.type : '';
  let body;
  if (type === 'text') {
    body = typeof message.text?.body === 'string' ? message.text.body.slice(0, MAX_BODY) : '';
    if (!body) return { reason: 'empty_text' };
  } else if (type === 'media_placeholder') {
    body = PLACEHOLDER_BODY;
  } else if (MEDIA_NODES[type]) {
    const caption = typeof message[type]?.caption === 'string' ? message[type].caption.slice(0, MAX_BODY) : '';
    body = caption || PLACEHOLDER_BODY;
  } else {
    body = UNSUPPORTED_BODY;
  }

  const status = typeof message.history_context?.status === 'string' ? message.history_context.status : '';
  return {
    at,
    row: {
      conversation_id: conversationId,
      direction,
      external_id: id,
      body,
      is_note: false,
      // ERROR vira nulo, e não `failed`: uma linha `failed` pode ser reenfileirada pelo
      // operador, e reenviar uma mensagem antiga ao cliente é o pior resultado possível.
      delivery_status: direction === 'out' ? (DELIVERY[status] ?? null) : null,
      created_at: at,
      updated_at: at
    }
  };
}

async function importThread({ thread, business, summary, deadline }) {
  const phone = digits(thread?.id || thread?.context?.wa_id);
  const messages = Array.isArray(thread?.messages) ? thread.messages : [];
  if (!PHONE_DIGITS.test(phone)) {
    // Cliente só com identificador da Meta: o painel identifica por telefone/LID.
    summary.skipped.no_phone = (summary.skipped.no_phone ?? 0) + messages.length;
    return;
  }
  const conversation = await WaConversation.ensure({
    accountId: summary.accountId,
    externalThreadId: `${phone}@s.whatsapp.net`,
    waPhone: phone,
    waLid: '',
    pushName: ''
  });

  const rows = [];
  let latest = null;
  for (const message of messages) {
    if (summary.seen >= MAX_MESSAGES) { count(summary.skipped, 'over_limit'); continue; }
    summary.seen += 1;
    const out = toRow({ message, conversationId: conversation.id, phone, business });
    if (!out.row) { count(summary.skipped, out.reason); continue; }
    rows.push(out.row);
    if (!latest || out.at > latest) latest = out.at;
  }
  if (!rows.length) return;

  // Reentrega: o que já existe não entra de novo.
  const existing = await WaMessage.existingExternalIds(rows.map((row) => row.external_id));
  const fresh = rows.filter((row) => !existing.has(row.external_id));
  summary.duplicate += rows.length - fresh.length;
  if (Date.now() >= deadline && fresh.length) { summary.incomplete = true; return; }
  summary.stored += await WaMessage.insertHistory(fresh);
  if (fresh.length && latest) await WaConversation.applyHistoryRange(conversation.id, latest);
}

/** `history[].errors`: o provedor recusou compartilhar (2593109) ou a Meta falhou. */
async function noteErrors(account, entry, summary) {
  const first = Array.isArray(entry.errors) ? entry.errors[0] : null;
  const code = Number(first?.code);
  const tag = code === DECLINED_CODE ? 'history_declined' : `history_error_${Number.isSafeInteger(code) ? code : 'unknown'}`;
  await WhatsAppAccount.update(account.id, { meta_sync_error: tag });
  summary.declined = code === DECLINED_CODE;
}

/** A mídia que o `media_placeholder` anunciou: baixa e anexa à linha que já existe. */
async function attachMedia(account, messages, summary) {
  summary.media = {};
  for (const message of messages.slice(0, 500)) {
    const type = typeof message?.type === 'string' ? message.type : '';
    const node = MEDIA_NODES[type];
    if (!node || typeof message.id !== 'string') { count(summary.media, 'not_media'); continue; }
    // eslint-disable-next-line no-await-in-loop
    // A linha DESTE número: o mesmo id pode existir em outro número do provedor, na outra direção.
    const row = await WaMessage.getByExternalId(message.id, { accountId: account.id });
    if (!row) { count(summary.media, 'no_message'); continue; }
    if (row.attachment_path) { count(summary.media, 'already_attached'); continue; }
    // eslint-disable-next-line no-await-in-loop
    const baixada = await MetaMediaService.baixarDoEco(account, message[type]?.id);
    if (!baixada.ok) { count(summary.media, baixada.reason); continue; }
    const caption = typeof message[type]?.caption === 'string' ? message[type].caption.slice(0, MAX_BODY) : '';
    // eslint-disable-next-line no-await-in-loop
    const anexo = await WaMediaService.armazenar({
      account,
      conversationId: row.conversation_id,
      externalId: message.id,
      dados: { key: { id: message.id } },
      mensagem: { [node]: { base64: baixada.base64, mimetype: baixada.mimetype || message[type]?.mime_type || '' } }
    });
    if (!anexo) { count(summary.media, 'not_stored'); continue; }
    // eslint-disable-next-line no-await-in-loop
    await WaMessage.setAttachmentByExternalId(message.id, { ...anexo, body: caption || null }, { direction: row.direction });
    count(summary.media, 'attached');
  }
}

class MetaHistoryService {
  /**
   * @param {object} account a conta resolvida (já no contexto do provedor dela)
   * @param {object} value o `value` da mudança `history`
   * @returns {Promise<object>} resumo sem dado pessoal; `incomplete: true` pede reentrega
   */
  static async handle(account, value) {
    const summary = {
      accountId: account.id, seen: 0, stored: 0, duplicate: 0, skipped: {}, threads: 0, incomplete: false
    };
    const business = digits(value?.metadata?.display_phone_number);
    const deadline = Date.now() + historyBudgetMs();

    if (Array.isArray(value?.messages)) await attachMedia(account, value.messages, summary);

    const entries = Array.isArray(value?.history) ? value.history : [];
    for (const entry of entries) {
      if (Array.isArray(entry?.errors) && entry.errors.length) {
        // eslint-disable-next-line no-await-in-loop
        await noteErrors(account, entry, summary);
        continue;
      }
      const threads = Array.isArray(entry?.threads) ? entry.threads.slice(0, MAX_THREADS) : [];
      for (const thread of threads) {
        if (summary.incomplete) break;
        summary.threads += 1;
        // Sequencial: `WaConversation.ensure` é get-or-create sem transação.
        // eslint-disable-next-line no-await-in-loop
        await importThread({ thread, business, summary, deadline });
      }
      if (Number.isFinite(Number(entry?.metadata?.progress))) summary.progress = Number(entry.metadata.progress);
      if (Number.isFinite(Number(entry?.metadata?.phase))) summary.phase = Number(entry.metadata.phase);
    }
    delete summary.accountId;
    return summary;
  }
}

export default MetaHistoryService;
