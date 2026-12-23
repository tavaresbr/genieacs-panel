import path from 'node:path';
import { lstat, stat, unlink } from 'node:fs/promises';
import WaConversation from '../models/WaConversation.js';
import WaMessage from '../models/WaMessage.js';
import { isUniqueViolation, tdb } from '../config/database.js';
import WaMarketingOptOut from '../models/WaMarketingOptOut.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import WhatsAppConfigService, { WaError } from './whatsappConfigService.js';
import { DATA_DIR } from '../config/paths.js';
import { displayName, normalizeType, outDir } from './waAttachmentService.js';
import { ATTACHMENT_TYPES } from '../config/waAttachmentTypes.js';
import { safeContentType } from './waMediaFile.js';
import { clientForAccount } from './evolutionClient.js';
import {
  normalizeMetaButtons,
  normalizeMetaHeader,
  readMetaError,
  readSentId,
  sanitizeMetaFilename,
  sanitizeMetaLink,
  sanitizeMetaParam,
  sendAudioRequest,
  sendMediaRequest,
  sendTemplateRequest,
  sendTextRequest
} from '../utils/wa/evolutionApi.js';
import { decidirEnvioCloud } from '../utils/wa/waJanelaMeta.js';
import { destinoWa, normalizarTelefoneBr } from '../utils/wa/waDestino.js';
import { sign as signMediaToken } from '../utils/wa/waMediaToken.js';
import WaAssignmentService from './waAssignmentService.js';

/** Teto do texto (WhatsApp) e da legenda de mídia; com a assinatura acima disso, sai sem ela. */
const TEXT_LIMIT = 4096;
const CAPTION_LIMIT = 1000;
const SIGNATURE_NAME_LIMIT = 40;
const CUSTOMER_NAME_LIMIT = 20;
/**
 * Prazo do pedido de envio de mídia ao Evolution. O texto cabe nos 15 s do cliente; um PDF para
 * um grupo, não: o servidor baixa o arquivo, sobe para o WhatsApp e cifra para cada participante.
 * Estourar o prazo DEPOIS de o servidor enviar era o que reenviava o arquivo pela fila.
 */
export const MEDIA_SEND_TIMEOUT_MS = 90_000;
/**
 * Teto da RESPOSTA de um envio de mídia. Com o webhook em base64 (que o painel liga em toda
 * instância), o Evolution devolve o arquivo inteiro em base64 na própria resposta do envio: um
 * PDF de 788 KB já passava do 1 MiB padrão do cliente, a resposta era descartada DEPOIS de o
 * servidor enviar, e a fila reenviava. O maior anexo de saída (16 MB) dá ~22 MB em base64.
 */
export const MEDIA_SEND_MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

/**
 * O teto da resposta para UM anexo, porque ela é guardada inteira na memória. O eco em
 * base64 ocupa ~1,37× o arquivo; o dobro cobre isso, a miniatura e o envelope. Sem o
 * tamanho do arquivo, vale o teto máximo.
 */
export function mediaResponseCap(attachmentBytes) {
  const bytes = Number(attachmentBytes);
  if (!Number.isFinite(bytes) || bytes <= 0) return MEDIA_SEND_MAX_RESPONSE_BYTES;
  return Math.min(MEDIA_SEND_MAX_RESPONSE_BYTES, Math.max(1024 * 1024, bytes * 2 + 64 * 1024));
}

async function attachmentBytes(attachmentPath) {
  try {
    return (await stat(path.resolve(DATA_DIR, attachmentPath))).size;
  } catch {
    return null;
  }
}

const INVISIBLE_MARKS = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * O que o CLIENTE vê de um login. O login é metade de uma credencial do painel (e os
 * antigos podem ser e-mail): sai só o primeiro nome (`joao.silva@…` → `Joao`). Vazio
 * quando não sobra nada com cara de nome.
 */
export function customerName(login) {
  const first = String(login ?? '')
    .replace(INVISIBLE_MARKS, '')
    .split('@')[0]
    // Só letra (e acento combinante) é nome: ponto, barra, `+`, dígito ou controle separam.
    .split(/[^\p{L}\p{M}]+/u)
    .find(Boolean) || '';
  if ((first.match(/\p{L}/gu)?.length ?? 0) < 2) return '';
  const [head, ...rest] = [...first.toLowerCase()].slice(0, CUSTOMER_NAME_LIMIT);
  return head.toUpperCase() + rest.join('');
}

/**
 * O nome que vai na assinatura: sem as marcas de formatação do WhatsApp (`*`, `_`,
 * `~`, crase), sem quebra de linha ou caractere de controle, e curto. Vazio = sem assinatura.
 */
export function signatureName(value) {
  return String(value ?? '')
    // Marcas invisíveis e de direção: deixariam o texto da mensagem se disfarçar.
    .replace(INVISIBLE_MARKS, '')
    // eslint-disable-next-line no-control-regex -- é exatamente o que se quer tirar
    .replace(/[\u0000-\u001f\u007f\u2028\u2029*_~`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, SIGNATURE_NAME_LIMIT)
    .trim();
}

/** O texto com a assinatura, ou `null` quando não cabe no limite. */
export function signedText(text, name, limit) {
  const clean = signatureName(name);
  if (!clean || !String(text ?? '').trim()) return null;
  const signed = `*${clean}:*\n${text}`;
  return signed.length <= limit ? signed : null;
}

/**
 * De onde veio uma mensagem de saída, para o rótulo no balão: `user` (alguém do
 * painel), `phone` (digitada no celular da empresa: o eco chega com id do
 * servidor e sem usuário), `bot`, `campaign` ou `alert`. Entrada = `null`.
 */
export function originOf(row) {
  if (!row || row.direction !== 'out') return null;
  const source = row.source || 'operator';
  if (source !== 'operator') return source;
  if (row.sent_by) return 'user';
  return row.external_id ? 'phone' : 'system';
}

/** De quanto em quanto tempo um número fora do ar pode ser reconsultado no Evolution. */
const LIVE_CHECK_MS = 30_000;
/** id da conta → quando foi a última consulta ao vivo (por processo). */
const liveChecks = new Map();

/** Column widths from `wa_messages`; truncating here beats a driver error. */
const BODY_ATTACHMENT_PATH_LIMIT = 255;
const ATTACHMENT_TYPE_LIMIT = 128;

/**
 * Who composed an outbound message — `wa_messages.source`.
 *
 * All three automatic senders write `sent_by: NULL`, so that column answers
 * "was a human behind this" and nothing else. It cannot tell the bot's own
 * reply from a dunning message or a technical alert, and the bot's ceiling was
 * reading it as if it could: three campaign messages in an hour and the bot
 * went silent on a subscriber it had never answered.
 *
 * 'operator' is also what an INBOUND row carries, and that is not a fudge.
 * `source` names which of the panel's senders composed the text; the panel
 * composed none of an inbound message, and neither did any of its automatic
 * senders — so the honest value is the one that means "not one of them". It is
 * the column default, which is how `waInboundService` gets it without saying
 * so: an outbound echo of the provider typing on their own phone is literally
 * an operator's message, and every reader here looks at outbound rows anyway.
 */
export const WA_MESSAGE_SOURCES = Object.freeze(['operator', 'bot', 'campaign', 'alert']);

/** O `clientToken` do envio do atendente: um UUID, ou outro id que o navegador gere. */
const CLIENT_TOKEN = /^[A-Za-z0-9_-]{8,48}$/;

/** `null` quando não veio; recusa (400) o que não tem a forma combinada. */
function normalizeClientToken(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !CLIENT_TOKEN.test(value)) {
    throw new WaError('whatsapp.error.invalidClientToken', { code: 'invalid_client_token', status: 400 });
  }
  return value;
}

/** O que a rota de upload grava dentro da pasta de saída: `<ano>/<mês>/<uuid>.<ext>`. */
const UPLOADED_FILE = /^\d{4}\/\d{2}\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.[a-z0-9]+$/;

/**
 * O pedido repetido (mesmo `clientToken`) sobe o anexo outra vez, e a linha que vale é a da
 * primeira: o arquivo novo ficaria no disco sem dono para sempre. Apaga só o que tem a forma
 * exata de um upload deste provedor e que nenhuma mensagem nem campanha aponta. Nunca lança:
 * o pedido repetido tem de receber a resposta dele.
 */
async function discardReplayUpload(attachment) {
  try {
    const anexo = normalizeAttachment(attachment);
    const prefix = `${outDir()}/`;
    if (!anexo?.path.startsWith(prefix) || !UPLOADED_FILE.test(anexo.path.slice(prefix.length))) return;
    // Pelo nome (um UUID), e não pelo caminho inteiro: outra grafia do mesmo arquivo também conta.
    const file = `%${path.posix.basename(anexo.path)}%`;
    if (await tdb('wa_messages').where('attachment_path', 'like', file).first('id')) return;
    if (await tdb('wa_broadcasts').where('attachment_path', 'like', file).first('id')) return;
    const absolute = path.resolve(DATA_DIR, anexo.path);
    if ((await lstat(absolute)).isFile()) await unlink(absolute);
  } catch (error) {
    // Caminho recusado ou arquivo que já não está: nada a fazer.
    if (error instanceof WaError || error?.code === 'ENOENT') return;
    console.warn(`[wa] anexo repetido não apagado: ${JSON.stringify(String(error?.code || error?.message).slice(0, 200))}`);
  }
}

/**
 * Composing and delivering one outbound message.
 *
 * The two halves are deliberately apart. `enqueue()` is what a request touches:
 * it validates, writes a `queued` row and returns — the operator's reply box
 * must not wait on an Evolution server that may be slow, restarting, or gone.
 * `dispatch()` is what the outbox worker calls later, out of any request.
 *
 * Nothing here loops or retries: how often to try, and how many times, is the
 * worker's business (`waOutboxWorker.js`).
 */
class WaSendService {
  /**
   * Writes an outbound message into the outbox.
   *
   * The refusals below all happen BEFORE the row exists, because a message that
   * can never be sent is worse as a permanently failed row than as an error the
   * operator sees while the text is still in the box.
   *
   * What is deliberately NOT checked here is the opt-out list. An opt-out means
   * the provider does not *initiate* contact; it must never stop an operator
   * answering someone who wrote in. Campaigns and alerts enforce it — the reply
   * box does not.
   *
   * O pedido de não receber PROMOÇÃO é a exceção, e vale para todo remetente,
   * operador incluído: uma mensagem promocional (`marketing`, ou um modelo da
   * Meta de categoria MARKETING) não sai para quem pediu para parar. A Meta
   * recusaria o modelo de qualquer jeito, e cada recusa dessas pesa na nota
   * do número. O que não é promoção — cobrança, aviso, atendimento — sai.
   */
  static async enqueue(args = {}) {
    return (await this.enqueueOnce(args)).message;
  }

  /**
   * A linha que este `clientToken` já criou, ou `null`.
   *
   * Na mesma conversa é o mesmo envio repetido (a resposta se perdeu e o atendente
   * clicou de novo): devolve a linha. Em outra conversa o token não pode valer por
   * dois envios diferentes, e a recusa é melhor que devolver a mensagem errada.
   */
  static async priorSend(clientToken, conversation) {
    const existing = await WaMessage.getByClientToken(clientToken);
    if (!existing) return null;
    if (Number(existing.conversation_id) !== Number(conversation.id)) {
      throw new WaError('whatsapp.error.clientTokenConflict', { code: 'client_token_conflict', status: 409 });
    }
    // A mensagem daquele pedido foi APAGADA no painel: devolvê-la como "já enviada" faria a tela
    // limpar a caixa sem nada sair. É conflito, e quem envia manda de novo com outro token.
    if (existing.deleted_at) {
      throw new WaError('whatsapp.error.clientTokenConflict', { code: 'client_token_conflict', status: 409 });
    }
    return existing;
  }

  /**
   * `enqueue` que também diz se a linha nasceu agora (`created`).
   *
   * Com `clientToken`, o mesmo pedido repetido devolve a linha da primeira vez, sem
   * criar outra e sem repetir os efeitos na conversa. Sem ele, cada chamada cria uma.
   *
   * @returns {Promise<{ message: object, created: boolean }>}
   */
  static async enqueueOnce({
    conversationId,
    body,
    attachment,
    isNote = false,
    userId = null,
    source = 'operator',
    metaTemplate = null,
    replyToId = null,
    marketing = false,
    billing = false,
    essential = false,
    answersMessageId = null,
    clientToken = null
  } = {}) {
    // Defaulting to 'operator' rather than to the caller's intent: a sender
    // that forgets to say must never end up claiming to be the bot, because
    // the bot's ceiling counts exactly this column. An unrecognised value
    // throws instead of being coerced — coercing it to 'operator' would take
    // the bot's own replies out of its own count, which is the loop the
    // ceiling exists to stop, and it would do it silently.
    if (!WA_MESSAGE_SOURCES.includes(source)) {
      throw new Error(`waSend: unknown message source '${source}'`);
    }

    const token = normalizeClientToken(clientToken);
    const conversation = await this.requireConversation(conversationId);
    // Antes de qualquer outra recusa: o pedido repetido tem de receber a linha que
    // já existe mesmo que a conversa tenha mudado desde então (janela, número).
    if (token) {
      const prior = await this.priorSend(token, conversation);
      if (prior) {
        await discardReplayUpload(attachment);
        return { message: prior, created: false };
      }
    }
    const text = String(body ?? '').trim();
    const anexo = normalizeAttachment(attachment);

    if (!text && !anexo && !metaTemplate) {
      throw new WaError('whatsapp.error.messageEmpty', { code: 'message_empty', status: 400 });
    }
    // O WhatsApp recusa texto acima de ~4096 caracteres: dizer agora, com o texto
    // ainda na caixa, em vez de uma linha que falha sete vezes na fila.
    if (isNote !== true && text.length > 4096) {
      throw new WaError('whatsapp.error.messageTooLong', { code: 'message_too_long', status: 400 });
    }

    const note = isNote === true;
    if (!note) {
      // An internal note skips both checks on purpose: it is an annotation on
      // the thread, and refusing to record one because the number happens to be
      // disconnected would lose the operator's own words.
      if (!destinationFor(conversation)) {
        throw new WaError('whatsapp.error.noDestination', { code: 'no_destination', status: 409 });
      }
    }
    const modelo = note ? null : normalizeMetaTemplate(metaTemplate);
    let textoDoModelo = null;
    let promocional = false;
    if (!note) {
      const account = await this.resolveAccount(conversation);
      if (!account) {
        throw new WaError('whatsapp.error.noAccount', { code: 'no_account', status: 409 });
      }
      // O modelo escolhido pelo atendente na conversa é conferido contra o
      // número que vai enviar: aprovado, suportado e com todos os parâmetros.
      // Os automáticos (régua, campanha, aviso) chegam já montados por uma
      // ligação conferida na hora de salvar.
      if (modelo && source === 'operator') {
        const { default: WaMetaTemplateService } = await import('./waMetaTemplateService.js');
        const row = await WaMetaTemplateService.checkForAccount(account, modelo);
        textoDoModelo = WaMetaTemplateService.renderBody(row, modelo.params);
      }
      // Número oficial fora da janela de 24 h sem modelo aprovado: a Meta vai
      // recusar. Dizer agora, com o texto ainda na caixa, é melhor que uma
      // linha que falha sozinha minutos depois.
      if (cloudDecision(account, conversation, modelo) === 'refuse') throw windowClosed();
      promocional = marketing === true
        || (modelo ? await WaMarketingOptOut.isMarketingTemplate(modelo, account?.id ?? null) : false);
      if (promocional && await marketingRefused(conversation)) throw marketingOptOut();
    }

    // A resposta só cita uma mensagem desta mesma conversa; qualquer outro id
    // é ignorado, não um erro: a citação é um enfeite e não deve perder o texto.
    const citada = !note && Number.isInteger(Number(replyToId)) && Number(replyToId) > 0
      ? await WaMessage.getById(Number(replyToId))
      : null;

    const now = new Date();
    let message;
    try {
      message = await WaMessage.create({
        // Só quando veio: quem não é o envio do atendente não toca na coluna.
        ...(token ? { client_token: token } : {}),
        conversation_id: conversation.id,
        direction: 'out',
        reply_to_id: citada && Number(citada.conversation_id) === Number(conversation.id) ? citada.id : null,
        // Só o bot preenche: é a trava "nunca duas vezes pela mesma mensagem"
        // de `waBotService.rotear`. Não é citação e não vai para o WhatsApp.
        answers_message_id: source === 'bot' && Number.isInteger(Number(answersMessageId)) && Number(answersMessageId) > 0
          ? Number(answersMessageId)
          : null,
        body: text || textoDoModelo || (modelo ? modelo.name : null),
        meta_template: modelo ? JSON.stringify(modelo) : null,
        attachment_path: anexo?.path ?? null,
        attachment_type: anexo?.type ?? null,
        attachment_name: anexo?.name ?? null,
        is_note: note,
        // Promoção: o envio confere de novo o pedido de parar na hora de sair.
        marketing: promocional,
        // Cobrança: única saída que passa por uma conversa encerrada sem mensagens.
        // `essential`: o que o cliente pediu na hora (código de acesso ao portal,
        // aviso da própria troca de Wi-Fi) — também passa por conversa encerrada
        // "sem enviar nada". Mesma coluna da cobrança: "passa pela marca".
        billing: billing === true || essential === true,
        // A note has no delivery state at all. 'queued' would hand it to the
        // worker, and the one thing a note must never do is reach the customer.
        delivery_status: note ? null : 'queued',
        sent_by: userId || null,
        source,
        created_at: now,
        updated_at: now
      });
    } catch (error) {
      // Dois pedidos iguais ao mesmo tempo: os dois passaram pela busca acima e o
      // índice único `(tenant_id, client_token)` deixou entrar só um. Quem perdeu
      // devolve a linha de quem ganhou, sem mexer na conversa outra vez.
      if (!token || !isUniqueViolation(error)) throw error;
      const prior = await this.priorSend(token, conversation);
      if (!prior) throw error;
      await discardReplayUpload(attachment);
      return { message: prior, created: false };
    }

    // The conversation list is ordered by this column, so a thread the operator
    // just answered has to rise even before the worker despatches the message.
    //
    // Só o que tem gente por trás mexe na caixa de entrada. A cobrança, a
    // campanha e o alerta ficam no histórico da conversa, mas não a trazem
    // para o topo nem para "Abertas": com a régua ligada, cada fatura do mês
    // viraria uma conversa ali. A exceção é a conversa que ainda não teve
    // gente (`engaged_at` nulo) — ela vive em "Sem resposta", e é lá que o
    // envio automático a ordena.
    const humano = source === 'operator';
    // Quem responde uma conversa sem dono passa a ser o dono dela.
    if (humano && !note && userId) await WaAssignmentService.claimOnReply(conversation, userId, { now });
    if (humano) {
      await WaConversation.update(conversation.id, {
        last_message_at: now,
        ...(conversation.engaged_at ? {} : { engaged_at: now })
      });
    } else if (source === 'bot' || !conversation.engaged_at) {
      await WaConversation.update(conversation.id, { last_message_at: now });
    }
    return { message, created: true };
  }

  /**
   * Sends one already-claimed message and reports the id the server gave it.
   *
   * Throws — every failure is a `WaError` the worker records verbatim. It does
   * not touch the row: the worker owns the outbox state machine, and splitting
   * that ownership is how a message ends up both 'sent' and retried.
   *
   * @returns {Promise<{ accountId: number, externalId: string|null }>}
   */
  static async dispatch(message) {
    const conversation = await this.requireConversation(message.conversation_id);
    const number = destinationFor(conversation);
    if (!number) {
      throw new WaError('whatsapp.error.noDestination', { code: 'no_destination', status: 409 });
    }
    const account = await this.resolveAccount(conversation);
    if (!account) {
      throw new WaError('whatsapp.error.noAccount', { code: 'no_account', status: 409 });
    }

    const config = await WhatsAppConfigService.getConfig();
    const client = clientForAccount(
      account,
      config,
      WhatsAppConfigService.decryptInstanceToken(account)
    );
    // A promoção confere o pedido de parar outra vez: numa campanha longa, o
    // cliente pode ter mandado "parar" depois de a mensagem entrar na fila.
    if ((message.marketing === true || Number(message.marketing) === 1) && await marketingRefused(conversation)) {
      throw marketingOptOut();
    }
    // De novo na hora do envio, e esta é a que vale: a campanha anda por
    // horas, e a janela que estava aberta no enfileiramento pode ter fechado.
    const modelo = parseMetaTemplate(message.meta_template);
    const decisao = cloudDecision(account, conversation, modelo);
    if (decisao === 'refuse') throw windowClosed();
    if (decisao === 'template') {
      const pronto = resolveTemplateHeader(modelo, message, config);
      const { data } = await sendCloud(() => client.sendOrThrow(sendTemplateRequest(account.name, number, pronto)));
      return { accountId: account.id, externalId: readSentId(data), sentAs: 'template' };
    }
    const aEnviar = await this.withSignature(message, conversation, config);
    const externalId = WhatsAppAccount.isCloud(account)
      ? await sendCloud(() => sendThrough(client, account, aEnviar, number, config))
      : await sendThrough(client, account, aEnviar, number, config);
    return { accountId: account.id, externalId, sentAs: 'text' };
  }

  /**
   * Ensaio do envio: o que `enqueue` recusaria para uma mensagem comum (não nota,
   * sem modelo) nesta conversa, sem gravar nada. Devolve o código da recusa ou
   * `null` quando daria para enviar. Serve para dizer "não dá" ANTES de uma ação
   * que depende do envio (o convite ao encerrar), em vez de depois.
   *
   * @returns {Promise<'no_destination'|'no_account'|'window_closed'|null>}
   */
  static async refusalFor(conversation) {
    if (!destinationFor(conversation)) return 'no_destination';
    const account = await this.resolveAccount(conversation);
    if (!account) return 'no_account';
    if (cloudDecision(account, conversation, null) === 'refuse') return 'window_closed';
    return null;
  }

  /**
   * Which connected number carries this thread.
   *
   * The conversation's own account comes first: a customer who wrote to the
   * support number must be answered from the support number, or the reply
   * arrives from a stranger. Only when that number is not connected does the
   * purpose routing take over — and it routes on the SAME purpose, so a billing
   * thread falls back to another billing number before it falls back to any.
   */
  static async resolveAccount(conversation) {
    const own = conversation.account_id
      ? await WhatsAppAccount.getById(conversation.account_id)
      : null;
    if (own && own.status === 'connected') return own;
    // O status no banco vem dos avisos de conexão do Evolution, e um aviso de
    // reconexão perdido deixa um número que está funcionando preso em
    // "conectando". Antes de recusar o envio (ou de desviar para outro
    // número), pergunta ao servidor — no máximo uma vez a cada 30 s por
    // número, para a fila não martelar o Evolution enquanto ele está fora.
    if (own && await this.confirmLive(own)) return { ...own, status: 'connected' };
    return WhatsAppAccount.getForPurpose(own?.purpose || 'general');
  }

  /** Para os testes: esquece quando cada número foi consultado ao vivo. */
  static forgetLiveChecks() {
    liveChecks.clear();
  }

  static async confirmLive(account) {
    const agora = Date.now();
    const ultima = liveChecks.get(account.id) ?? 0;
    if (agora - ultima < LIVE_CHECK_MS) return false;
    liveChecks.set(account.id, agora);
    try {
      // Import tardio: o serviço de instâncias é pesado e não depende deste.
      const { default: EvolutionInstanceService } = await import('./evolutionInstanceService.js');
      const { account: atual } = await EvolutionInstanceService.checkStatus(account.id);
      return atual?.status === 'connected';
    } catch (error) {
      console.warn(`waSend: live status check for account ${account.id} failed: ${error?.message || error}`);
      return false;
    }
  }

  static async requireConversation(conversationId) {
    const id = Number(conversationId);
    const conversation = Number.isInteger(id) ? await WaConversation.getById(id) : null;
    if (!conversation) {
      // No dedicated key: "route not found" is what a missing thread is, and
      // inventing a string here would put it out of step with the locale files.
      throw new WaError('common.routeNotFound', { code: 'conversation_not_found', status: 404 });
    }
    return conversation;
  }

  /** Os nomes de quem mandou estas mensagens (id → nome), para `publicMessage`. */
  static async namesFor(rows) {
    const ids = (rows ?? []).map((row) => row?.sent_by).filter(Boolean);
    if (!ids.length) return new Map();
    try {
      return await WaAssignmentService.names(ids);
    } catch (error) {
      console.warn(`waSend: nomes de quem mandou: ${error?.message || error}`);
      return new Map();
    }
  }

  /**
   * A mensagem como o cliente a recebe: com o nome do atendente quando o ajuste
   * está ligado e foi uma pessoa do painel que digitou. Só na hora do envio, e
   * sem gravar: o corpo guardado continua limpo (busca, resumo, IA). Nota,
   * bot, campanha, alerta, modelo da Meta, áudio e grupo nunca levam nome.
   */
  static async withSignature(message, conversation, config) {
    try {
      if (config?.signAgentName !== true) return message;
      if (message.is_note || (message.source || 'operator') !== 'operator' || !message.sent_by) return message;
      if (conversation?.is_group || message.meta_template) return message;
      if (message.attachment_path && mediaKind(message.attachment_type) === 'audio') return message;
      const names = await this.namesFor([message]);
      const signed = signedText(message.body, customerName(names.get(Number(message.sent_by))), message.attachment_path ? CAPTION_LIMIT : TEXT_LIMIT);
      return signed ? { ...message, body: signed } : message;
    } catch (error) {
      // A assinatura nunca bloqueia o envio.
      console.warn(`waSend: assinatura: ${error?.message || error}`);
      return message;
    }
  }

  /**
   * The message shape the browser may see.
   *
   * Built field by field like `publicAccount`, and for the same reason: a
   * column added later must not reach the browser by default.
   */
  static publicMessage(row, names = null) {
    if (!row) return null;
    return {
      id: row.id,
      conversationId: row.conversation_id,
      direction: row.direction,
      body: row.deleted_at ? null : (row.body ?? null),
      // No `url`. The stored value is a path on the panel's disk, which is
      // useless to a browser — it fetches by message id now — and is a shape of
      // the server's filesystem that nothing outside needs to know. What the
      // screen actually draws from is `type` and `name`.
      attachment: row.attachment_path && !row.deleted_at
        ? {
          type: row.attachment_type || null,
          name: row.attachment_name || null
        }
        : null,
      isNote: Boolean(row.is_note),
      replyToId: row.reply_to_id ?? null,
      myReaction: row.my_reaction || null,
      deletedAt: row.deleted_at || null,
      externalId: row.external_id || null,
      deliveryStatus: row.delivery_status || null,
      deliveryError: row.delivery_error || null,
      attempts: Number(row.attempts || 0),
      // When the outbox will try again. A message waiting out a backoff is
      // `queued` with an error on it, which reads on screen exactly like one
      // that has given up — this is the field that tells the two apart, so the
      // bubble can say "trying again" instead of showing a failure that is not
      // one yet. NULL is a row with nothing to wait for: never tried, or done.
      nextAttemptAt: row.next_attempt_at || null,
      sentBy: row.sent_by ?? null,
      // O id que o navegador deu a este envio (idempotência); `null` no que não veio dele.
      clientToken: row.client_token || null,
      // Envio sem confirmação do servidor (pode ter chegado): o balão avisa e não reenvia sozinho.
      unconfirmed: row.delivery_status === 'failed' && String(row.delivery_error || '').startsWith('maybe_sent'),
      // Quem mandou, em texto (só de uma pessoa do painel) e de onde a mensagem veio.
      sentByName: row.sent_by && names ? (names.get(Number(row.sent_by)) ?? null) : null,
      origin: originOf(row),
      // The column is NOT NULL, so the fallback is only for a row a test or a
      // fixture built by hand; the browser's type has no null in it.
      source: row.source || 'operator',
      // `template` quando saiu como modelo aprovado da Meta (fora da janela).
      sentAs: row.sent_as || null,
      readAt: row.read_at || null,
      // Em grupo: quem escreveu (nome e número); vazio numa conversa comum.
      senderName: row.sender_name || null,
      senderPhone: row.sender_phone || null,
      createdAt: row.created_at || null,
      updatedAt: row.updated_at || null
    };
  }
}

function windowClosed() {
  return new WaError('whatsapp.error.metaWindowClosed', { code: 'meta_window_closed', status: 409 });
}

/** Quem está do outro lado pediu para não receber promoção. */
function marketingOptOut() {
  return new WaError('whatsapp.error.marketingOptOut', { code: 'marketing_opt_out', status: 409 });
}

async function marketingRefused(conversation) {
  return WaMarketingOptOut.isActive({ waPhone: conversation.wa_phone_e164, waLid: conversation.wa_lid });
}

/** A regra da janela para ESTE número e ESTA conversa. */
function cloudDecision(account, conversation, modelo) {
  return decidirEnvioCloud({
    isCloud: WhatsAppAccount.isCloud(account),
    sameAccount: Number(account.id) === Number(conversation.account_id),
    lastInboundAt: conversation.last_inbound_at,
    hasTemplate: Boolean(modelo)
  });
}

/**
 * Envio por número oficial: a recusa por janela (131047) vira o código do
 * painel, que a fila trata como definitivo — repetir não muda a resposta.
 */
async function sendCloud(fn) {
  try {
    return await fn();
  } catch (error) {
    const corpo = String(error?.translationVars?.body ?? error?.details ?? '');
    if (error?.code === 'http_error' && readMetaError(corpo).windowClosed) throw windowClosed();
    throw error;
  }
}

/**
 * O modelo da Meta como ele vai para a fila: nome, idioma e os parâmetros já
 * prontos, na ordem do `{{1}}`, `{{2}}`…, mais o cabeçalho (mídia só por link
 * https, nome de arquivo curto; ou a marca `attachment`, resolvida no envio) e
 * os sufixos dos botões de URL dinâmica. Qualquer coisa fora disso é ignorada.
 */
export function normalizeMetaTemplate(input) {
  if (!input || typeof input !== 'object') return null;
  const name = String(input.name ?? '').trim().slice(0, 255);
  const language = String(input.language ?? '').trim().slice(0, 16);
  if (!/^[a-z0-9_]+$/.test(name) || !/^[A-Za-z]{2,3}(_[A-Za-z0-9]{2,8})?$/.test(language)) return null;
  const params = (Array.isArray(input.params) ? input.params : []).slice(0, 20).map(sanitizeMetaParam);
  const header = normalizeMetaHeader(input.header);
  const buttons = normalizeMetaButtons(input.buttons);
  return {
    name,
    language,
    params,
    ...(header ? { header } : {}),
    ...(buttons.length ? { buttons } : {})
  };
}

/**
 * O cabeçalho `attachment` vira o link do anexo DESTA mensagem — o mesmo
 * endereço assinado que o envio de mídia comum usa. Sem anexo, sem endereço
 * público ou com endereço que não é https, recusa: a Meta não aceita modelo
 * de mídia sem a mídia.
 */
function resolveTemplateHeader(modelo, message, config) {
  if (modelo?.header?.source !== 'attachment') return modelo;
  if (!message.attachment_path) {
    throw new WaError('whatsapp.error.metaHeaderMissing', { code: 'meta_header_missing', status: 409 });
  }
  const url = publicMediaUrl(config?.webhookBaseUrl, message.id);
  if (!url) throw new WaError('whatsapp.error.noPublicUrl', { code: 'no_public_url', status: 409 });
  const link = sanitizeMetaLink(url);
  if (!link) throw new WaError('whatsapp.error.metaHeaderMissing', { code: 'meta_header_missing', status: 409 });
  const header = { type: modelo.header.type, link };
  if (header.type === 'document') {
    const filename = sanitizeMetaFilename(message.attachment_name);
    if (filename) header.filename = filename;
  }
  return { ...modelo, header };
}

function parseMetaTemplate(raw) {
  if (!raw) return null;
  try {
    return normalizeMetaTemplate(typeof raw === 'string' ? JSON.parse(raw) : raw);
  } catch {
    return null;
  }
}

/**
 * Where this thread's messages go, in the form Evolution accepts as `number`.
 *
 * `destinoWa` decides between the phone and the LID; the normalisation below
 * only strips punctuation and adds the Brazilian country code to a number that
 * clearly lacks one. It never invents the ninth digit — see `waDestino.js`:
 * guessing it hits an old mobile and misses a landline, and the miss is silent
 * because the wrong number exists and belongs to someone else.
 */
export function destinationFor(conversation) {
  // Grupo: o destino é o JID do grupo (`...@g.us`), nunca um telefone.
  if (conversation?.is_group) {
    const jid = String(conversation.external_thread_id || '').toLowerCase();
    return /^[0-9-]{5,40}@g\.us$/.test(jid) ? jid : null;
  }
  const destino = destinoWa(conversation, conversation);
  if (!destino) return null;
  // A LID is not a phone number and must keep its domain, or the server reads
  // fifteen digits as an international number and delivers nowhere.
  if (destino.tipo === 'lid') return `${destino.valor}@lid`;
  return normalizarTelefoneBr(destino.valor) || null;
}

/** O `kind` de cada tipo da lista única, para o envio não adivinhar pelo prefixo. */
const KIND_BY_TYPE = new Map(ATTACHMENT_TYPES.map((row) => [row.type, row.kind]));

/**
 * Evolution's media vocabulary has exactly four words. The column holds a MIME
 * type, so the mapping is by family — and anything unrecognised is a
 * 'document', which is the one kind that carries any bytes at all.
 *
 * Um tipo da lista (`config/waAttachmentTypes.js`) usa o `kind` que está lá —
 * é a mesma linha que a tela e o upload leem. O prefixo fica como reserva para
 * o que não está na lista: linhas antigas e anexos de bot/alerta.
 */
export function mediaKind(attachmentType) {
  const raw = String(attachmentType || '').trim().toLowerCase();
  if (['image', 'video', 'audio', 'document'].includes(raw)) return raw;
  const known = KIND_BY_TYPE.get(normalizeType(raw));
  if (known) return known;
  if (raw.startsWith('image/')) return 'image';
  if (raw.startsWith('video/')) return 'video';
  if (raw.startsWith('audio/')) return 'audio';
  return 'document';
}

/**
 * The address the Evolution server can fetch this message's attachment at.
 *
 * `attachment_path` is a path on the panel's own disk, relative to `DATA_DIR`.
 * Handing that to Evolution — which is what this service did until now — asks
 * another machine to open a file it has no idea about, and the send fails, or
 * worse, succeeds with nothing attached.
 *
 * The origin comes from `webhookBaseUrl` because it is the ONLY address the
 * panel has been told the Evolution server can reach it on: it is where the
 * events arrive from. Deriving it from the request would be worse than
 * guessing — a despatch happens in a worker, with no request in sight.
 *
 * @returns {string|null} null when nothing has told the panel its public origin
 */
export function publicMediaUrl(webhookBaseUrl, messageId) {
  let origin;
  try {
    ({ origin } = new URL(String(webhookBaseUrl || '')));
  } catch {
    return null;
  }
  if (!origin || origin === 'null') return null;
  // The token is minted here, at despatch, and nowhere else: it is good for
  // fifteen minutes, which covers the fetch the server is about to make and
  // nothing beyond it.
  return `${origin}/api/whatsapp-media/${messageId}?t=${encodeURIComponent(signMediaToken(messageId))}`;
}

/**
 * Confina um caminho vindo do request à pasta de saída DESTE provedor.
 *
 * O caminho chega do navegador, e a única coisa que ele deveria ser é o que a
 * rota de upload acabou de devolver — `wa-media/t<id>/out/<ano>/<mês>/<uuid>`.
 * Nada, entre aqui e `wa_messages.attachment_path`, verificava isso: o único
 * confinamento do sistema era o `inside(ROOT, …)` de `waMediaFile.js`, com
 * `ROOT = DATA_DIR`. E `DATA_DIR` é onde ficam `db-config.json`, com as
 * credenciais do banco em texto claro, e o `panel.sqlite` inteiro.
 *
 * O raciocínio em `waMediaFile.js` — "o arquivo é o daquela linha que quem
 * chamou já podia ler" — vale para a leitura e falha aqui, porque quem chama
 * ESCREVE o caminho daquela linha. Por isso a checagem mora deste lado, no
 * único caller que aceita anexo vindo de request: `waBroadcastService`,
 * `waBotService` e `waAlertService` não passam nenhum.
 *
 * `path.resolve` colapsa `..` ANTES da comparação de prefixo, que é a única
 * ordem que funciona, e um caminho absoluto guardado perde para o `resolve` e
 * cai fora do prefixo do mesmo jeito.
 */
function confinarCaminho(relativo) {
  const raiz = path.resolve(DATA_DIR, outDir());
  const alvo = path.resolve(DATA_DIR, relativo);
  if (alvo !== raiz && !alvo.startsWith(raiz + path.sep)) {
    throw new WaError('whatsapp.error.attachmentNotAllowed', {
      code: 'attachment_not_allowed',
      status: 400
    });
  }
  return alvo;
}

/**
 * O tipo de um arquivo da pasta de saída, pela extensão com que o upload o
 * gravou. O upload confere os primeiros bytes contra a lista e grava o arquivo
 * com a extensão PRINCIPAL do tipo aprovado — então a extensão no disco é o
 * veredito do upload, e a única fonte confiável do tipo daqui em diante.
 */
const TYPE_BY_STORED_EXTENSION = new Map(
  ATTACHMENT_TYPES.filter((row) => !row.convertTo).map((row) => [row.extensions[0], row.type])
);

/**
 * Accepts the request body's `attachment`, in either naming convention.
 *
 * Só o caminho vem do navegador. O tipo e o nome que o corpo trazia iam
 * direto para o `mimetype` e o `fileName` do envio: um `.txt` com HTML dentro
 * passava pelo upload e saía para o assinante como `Fatura.html`, `text/html`
 * — a lista que deixa HTML de fora contornada no passo seguinte. Agora o tipo
 * sai da extensão gravada e o nome passa pela mesma limpeza do upload,
 * terminando na extensão desse tipo.
 */
export function normalizeAttachment(attachment) {
  if (!attachment || typeof attachment !== 'object') return null;
  const caminho = String(attachment.url ?? attachment.path ?? '').trim();
  if (!caminho) return null;
  // Truncado ANTES de confinar, e não depois: o que a coluna vai guardar é o
  // que precisa ter sido verificado. Cortar um caminho já aprovado devolveria
  // à linha uma string que ninguém checou.
  const guardado = caminho.slice(0, BODY_ATTACHMENT_PATH_LIMIT);
  confinarCaminho(guardado);
  const type = TYPE_BY_STORED_EXTENSION.get(path.extname(guardado).toLowerCase());
  if (!type) {
    throw new WaError('whatsapp.error.attachmentNotAllowed', {
      code: 'attachment_not_allowed',
      status: 400
    });
  }
  const pedido = String(attachment.name ?? attachment.fileName ?? '').trim();
  const name = pedido ? displayName(encodeURIComponent(pedido), type) : null;
  return {
    path: guardado,
    type: type.slice(0, ATTACHMENT_TYPE_LIMIT),
    name: name ? name.slice(0, BODY_ATTACHMENT_PATH_LIMIT) : null
  };
}

/**
 * Picks the route, sends once, and returns the server's message id.
 *
 * The audio branch is the delicate one. `sendMedia` with `mediatype: 'audio'`
 * delivers a FILE the recipient has to download; `sendWhatsAppAudio` delivers
 * the voice bubble that plays in place. Measured on the source system's real
 * account: three recordings made in the panel came out as attachments.
 */
/**
 * Todo envio de mensagem abre a própria conexão (`agent: false` no transporte), em vez de
 * reaproveitar uma da reserva de keep-alive: um socket que o servidor já fechou falha depois
 * de o pedido ser escrito, e a fila leria isso como envio sem confirmação.
 */
const FRESH_CONNECTION = Object.freeze({ agent: false });

async function sendThrough(client, account, message, number, config) {
  const { flavor, name } = account;
  const caption = String(message.body || '');

  // A mensagem respondida, para o cliente ver a resposta ligada à citação (texto e mídia).
  const citada = message.reply_to_id ? await WaMessage.getById(message.reply_to_id) : null;
  const quotedId = citada?.external_id || null;

  if (!message.attachment_path) {
    const { data } = await client.sendOrThrow({
      ...sendTextRequest(flavor, name, number, caption, quotedId),
      ...FRESH_CONNECTION
    });
    return readSentId(data);
  }

  // Everything below this line is about the attachment, so a message without
  // one never reaches it — the refusal cannot touch a plain text send.
  const mediaUrl = publicMediaUrl(config?.webhookBaseUrl, message.id);
  if (!mediaUrl) {
    // Refused rather than sent, and this is the same lesson the portal link
    // already taught: a send that "succeeds" with an address nobody can open
    // costs the operator a conversation with a customer to find out. Failing
    // here puts the reason in `delivery_error`, where the bubble shows it.
    throw new WaError('whatsapp.error.noPublicUrl', { code: 'no_public_url', status: 409 });
  }

  const kind = mediaKind(message.attachment_type);
  // O áudio é convertido pelo servidor: o eco não guarda proporção com o arquivo daqui.
  const maxBytes = kind === 'audio'
    ? MEDIA_SEND_MAX_RESPONSE_BYTES
    : mediaResponseCap(await attachmentBytes(message.attachment_path));
  // Número oficial não tem a rota de voz do Baileys: o áudio vai como mídia.
  if (kind === 'audio' && !WhatsAppAccount.isCloud(account)) {
    // Null on Evolution GO, whose PTT route has never been measured — and a
    // guessed path is exactly the mistake this integration already paid for.
    const request = sendAudioRequest(flavor, name, { number, url: mediaUrl });
    if (request) {
      const result = await client.send({ ...request, timeoutMs: MEDIA_SEND_TIMEOUT_MS, maxBytes, ...FRESH_CONNECTION });
      // ONLY a non-2xx falls through to sendMedia. Retrying after a 2xx sends
      // the audio twice, and nobody can unsend the second copy. A transport
      // failure or a 401 does not reach here at all: `send` throws on those,
      // and they would fail the same way on the media route.
      if (result.ok) return readSentId(result.data);
      // 500/504 (ou "timed out") é o servidor que começou e não terminou: o áudio pode ter saído, e
      // cair para o `sendMedia` abaixo o mandaria de novo. Vira falha ambígua da fila (espera o eco).
      if (result.status === 500 || result.status === 504 || /time(?:d)?[ _-]?out/i.test(JSON.stringify(result.data ?? ''))) {
        throw new WaError('whatsapp.error.httpError', {
          code: 'http_error',
          status: 502,
          vars: { status: result.status, body: JSON.stringify(result.data ?? '').slice(0, 300) }
        });
      }
    }
  }

  const { data } = await client.sendOrThrow({ ...sendMediaRequest(flavor, name, {
    number,
    type: kind,
    url: mediaUrl,
    caption,
    fileName: message.attachment_name || '',
    // O tipo sem parâmetros e só se for um tipo MIME de verdade — a coluna veio
    // de um request. Sem tipo guardado, nada: o servidor deduz como fazia antes.
    mimetype: message.attachment_type ? safeContentType(message.attachment_type) : undefined,
    quotedId
  }), timeoutMs: MEDIA_SEND_TIMEOUT_MS, maxBytes, ...FRESH_CONNECTION });
  return readSentId(data);
}

export default WaSendService;
