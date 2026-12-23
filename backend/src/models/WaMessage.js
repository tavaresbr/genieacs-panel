import { getDb, tdb, tinsertReturningId, tbatchInsert, isUniqueViolation } from '../config/database.js';
import { runUnscoped } from '../config/tenantContext.js';
import { ATTACHMENT_TYPES, ATTACHMENT_TYPE_ALIASES } from '../config/waAttachmentTypes.js';

/** How long a message may sit in 'sending' before another pass may retake it. */
export const RECLAIM_MS = 5 * 60 * 1000;

/** Sources whose messages are held behind an earlier sibling in retry wait: the bot, alerts and the dunning ruler send replies in parts. */
const ORDERED_SOURCES = ['bot', 'alert', 'campaign'];

/** How close in time two messages are to count as parts of the same reply. */
export const SIBLING_WINDOW_MS = 2 * 60 * 1000;

/**
 * Attempts a message gets before the outbox gives up on it.
 *
 * `WaMessage.claim()` increments the counter, so the value read after a claim
 * is the number of the attempt now under way.
 *
 * Seven, not the three this started with. Three only made sense while the
 * attempts were instantaneous: a failed row went straight back to 'queued', the
 * loop woke five seconds later, and the whole allowance burned in fifteen
 * seconds — so an Evolution restart taking twenty failed every message in the
 * queue for good. What matters is not the count but the window the count buys
 * with the worker's backoff, and that window has to outlast a restart.
 */
export const MAX_ATTEMPTS = 7;

/** Tamanho mínimo de cada leva de `listSendable`, e quantas levas ele olha no máximo. */
const LIST_PAGE_MIN = 50;
const LIST_MAX_PAGES = 100;

/**
 * What the outbox may take, as one WHERE both the listing and the claim use.
 *
 * A queued row is only sendable once its backoff has run out. `next_attempt_at`
 * NULL means due now, and it has to: the column arrived in migration 0018 with
 * every existing row already written, so any other reading would strand an
 * install's whole queue the moment it upgraded. The index behind this test is
 * `(delivery_status, next_attempt_at)`, added by the same migration.
 *
 * The stale branch deliberately ignores the due time. A row stuck in 'sending'
 * is a pass that died mid-send, not a backoff: retaking it after the cutoff is
 * what makes a crash recoverable, and making that wait on a due time written by
 * an earlier failure would leave the row untouchable for as long as the backoff
 * had grown.
 */
function sendable(query, now) {
  const cutoff = new Date(now.getTime() - RECLAIM_MS);
  return query
    .where((ready) => ready
      .where({ delivery_status: 'queued' })
      .where((due) => due.whereNull('next_attempt_at').orWhere('next_attempt_at', '<=', now)))
    .orWhere((stale) => stale
      .where({ delivery_status: 'sending' })
      .where('claimed_at', '<', cutoff));
}

/**
 * What putting a failed row back in the queue means, in one place.
 *
 * `attempts` to zero and `next_attempt_at` to NULL — due now. Whoever pressed
 * the button decided the reason for the failure is over, and holding them to a
 * backoff computed from attempts that no longer apply would be the panel
 * arguing with the operator.
 */
function requeuePatch() {
  return {
    delivery_status: 'queued',
    delivery_error: null,
    claimed_at: null,
    attempts: 0,
    next_attempt_at: null,
    updated_at: new Date()
  };
}

/**
 * `wa_messages` is the outbox. There is no separate queue table: an outbound
 * message is a row whose `delivery_status` walks
 * queued → sending → sent → delivered → read, or → failed.
 */
/** Quanto tempo depois da tentativa o eco ainda adota uma linha que voltou para a fila. */
const ECHO_RETRY_WINDOW_MS = 10 * 60 * 1000;

/** O texto que o WaSendService assina: `*Nome:*` numa linha e o texto na seguinte. */
const SIGNED_ECHO = /^\*[^*\n]{1,40}:\*\n([\s\S]+)$/;

/** Folga entre o relógio do servidor (carimbo em segundos) e o do painel. */
const ECHO_CLOCK_SKEW_MS = 60 * 1000;

/** `image`, `video`, `audio` ou `document`, como `mediaKind` manda; vazio sem tipo guardado. */
function attachmentKind(attachmentType) {
  const raw = String(attachmentType || '').split(';')[0].trim().toLowerCase();
  if (!raw) return '';
  const known = ATTACHMENT_TYPES.find((row) => row.type === (ATTACHMENT_TYPE_ALIASES[raw] || raw));
  if (known) return known.kind;
  return /^(image|video|audio)(\/|$)/.exec(raw)?.[1] || 'document';
}

function echoFollows(echoedAt, claimedAt) {
  if (!claimedAt) return false;
  return new Date(echoedAt).getTime() >= new Date(claimedAt).getTime() - ECHO_CLOCK_SKEW_MS;
}

class WaMessage {
  static async getById(id) {
    return (await tdb('wa_messages').where({ id }).first()) || null;
  }

  /** A linha que o envio com este `clientToken` criou, no provedor corrente. */
  static async getByClientToken(clientToken) {
    return (await tdb('wa_messages').where({ client_token: clientToken }).first()) || null;
  }

  static async getByExternalId(externalId) {
    return (await tdb('wa_messages').where({ external_id: externalId }).first()) || null;
  }

  /** Quais destes ids externos já têm linha (do provedor corrente). Em blocos: a lista pode ter milhares. */
  static async existingExternalIds(ids) {
    const found = new Set();
    for (let i = 0; i < ids.length; i += 500) {
      // eslint-disable-next-line no-await-in-loop
      const rows = await tdb('wa_messages').whereIn('external_id', ids.slice(i, i + 500)).select('external_id');
      for (const row of rows) found.add(row.external_id);
    }
    return found;
  }

  /**
   * Linhas do histórico da Meta, de uma vez. O índice único de `external_id` é a
   * deduplicação: se uma corrida fizer o bloco falhar por duplicata, cai para
   * linha a linha e pula só as repetidas.
   *
   * @returns {Promise<number>} quantas linhas entraram
   */
  static async insertHistory(rows) {
    if (!rows.length) return 0;
    try {
      await tbatchInsert('wa_messages', rows, 100);
      return rows.length;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    let inserted = 0;
    for (const row of rows) {
      try {
        // eslint-disable-next-line no-await-in-loop
        await tinsertReturningId('wa_messages', row);
        inserted += 1;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    return inserted;
  }

  /** Aplica o anexo baixado depois (mídia do histórico) à linha que só tinha o marcador. */
  static async setAttachmentByExternalId(externalId, patch) {
    return tdb('wa_messages').where({ external_id: externalId }).update({ ...patch, updated_at: new Date() });
  }

  /**
   * A linha de saída que este eco É, se ela já existe aqui.
   *
   * O servidor ecoa toda mensagem que sai como evento de entrada. Quando o eco
   * de uma mensagem que o PAINEL mandou chega antes de a confirmação de saída
   * gravar o `external_id`, o eco não tinha como se reconhecer — a única
   * deduplicação de entrada é por `external_id`, e a linha do operador ainda
   * está com ele nulo, que é a premissa exata da corrida. Então o eco inseria
   * uma linha nova, e a conversa ficava com DUAS bolhas iguais: a do operador,
   * congelada em "enviada" para sempre, e a do eco, que recebe os recibos.
   *
   * Para quem lê a tela, isso é o cliente ter recebido a mensagem duas vezes —
   * o oposto do que o tratamento de unicidade no worker existe para evitar.
   *
   * Adotar em vez de inserir resolve as três pontas de uma vez: uma bolha só, o
   * `external_id` na linha que o operador vê, e o recibo passando a encontrá-la.
   *
   * A mais ANTIGA primeiro, que é a ordem de envio: com dois textos iguais
   * seguidos, casar pelo fim trocaria os dois ids entre si.
   *
   * @returns {Promise<number|null>} o id adotado, ou null para inserir normal.
   */
  static async adoptEcho({
    conversationId, body, externalId, hasMedia = undefined, fileName = '', kind = '', echoedAt = new Date()
  }) {
    // Eco repetido: o id já tem linha. Adotar outra violaria o índice único.
    if (await this.getByExternalId(externalId)) return null;
    const desde = new Date(Date.now() - ECHO_RETRY_WINDOW_MS);
    const candidatas = await tdb('wa_messages')
      .where({ conversation_id: conversationId, direction: 'out', is_note: false })
      .whereNull('external_id')
      .where((q) => q
        // Estas duas são os estados em que o despacho já aconteceu.
        .whereIn('delivery_status', ['sending', 'sent'])
        // O envio SEM CONFIRMAÇÃO (ver `recordFailure`): a fila parou nele, e o eco é a prova de
        // que o servidor enviou. Só a marcada: uma recusa de verdade não saiu.
        .orWhere((unconfirmed) => unconfirmed
          .where({ delivery_status: 'failed' })
          .where('delivery_error', 'like', 'maybe_sent%')
          .where('claimed_at', '>=', desde))
        // O texto automático que falhou sem confirmação e espera a nova tentativa: o eco a dispensa.
        .orWhere((retrying) => retrying
          .where({ delivery_status: 'queued' })
          .where('delivery_error', 'like', 'echo_pending%')
          .where('claimed_at', '>=', desde)))
      .where((q) => {
        if (body === null) return q.whereNull('body');
        // Com a assinatura do atendente ligada, o eco traz "*Nome:*\ntexto" e a linha
        // guarda só "texto": casa com qualquer um dos dois.
        const semAssinatura = SIGNED_ECHO.exec(body)?.[1];
        return semAssinatura ? q.whereIn('body', [body, semAssinatura]) : q.where({ body });
      })
      .orderBy('id', 'asc')
      .limit(20);
    // Mídia casa com mídia e, quando o eco diz o nome do arquivo, o nome tem de bater: dois PDFs
    // sem legenda têm o mesmo corpo (nulo), e o eco de um não pode confirmar o outro.
    const nome = String(fileName || '').trim().toLowerCase();
    const candidata = candidatas.find((row) => {
      if (hasMedia === undefined) return true;
      if (Boolean(row.attachment_path) !== Boolean(hasMedia)) return false;
      if (!hasMedia) return true;
      // Imagem não confirma PDF, áudio não confirma vídeo.
      const guardadoKind = attachmentKind(row.attachment_type);
      if (kind && guardadoKind && kind !== guardadoKind) return false;
      const guardado = String(row.attachment_name || '').trim().toLowerCase();
      if (nome && guardado) return nome === guardado;
      // Sem nome para comparar: o eco tem de ser posterior à tentativa de envio.
      return echoFollows(echoedAt, row.claimed_at);
    });
    if (!candidata) return null;

    // O `whereNull` de novo, e não é redundante: entre a leitura acima e esta
    // escrita, a confirmação de saída pode ter gravado o `external_id`. Aí esta
    // atualização casa zero linhas, quem chamou insere, e o índice único decide
    // — que é o mesmo desenho da garra do outbox.
    const naoConfirmada = candidata.delivery_status === 'failed';
    const aguardando = candidata.delivery_status === 'queued';
    const mudou = await tdb('wa_messages')
      .where({ id: candidata.id })
      .whereNull('external_id')
      // Se o atendente a reenviou nesse meio-tempo, não é mais esta adoção que manda.
      .modify((q) => {
        if (naoConfirmada) q.where({ delivery_status: 'failed' });
        // A fila pode tê-la pego agora mesmo; o eco continua valendo para a tentativa anterior.
        if (aguardando) q.whereIn('delivery_status', ['queued', 'sending']);
      })
      .update({
        external_id: externalId,
        updated_at: new Date(),
        // Confirmada pelo eco: está enviada, sem erro pendurado.
        ...(naoConfirmada || aguardando ? { delivery_status: 'sent', delivery_error: null, next_attempt_at: null } : {})
      });
    return mudou > 0 ? candidata.id : null;
  }

  /**
   * One page of a thread, newest first.
   *
   * `before` is a keyset cursor — the id of the oldest row the caller already
   * has — and not an offset. This table grows while it is being read: a
   * customer answering mid-scroll shifts every offset by one, so an offset
   * page would repeat a message or skip one, and the operator would never know
   * which. A cursor on the id cannot move.
   *
   * Ordered by `id` rather than `created_at` for the same reason: two rows can
   * share a timestamp, and a tie makes the page boundary arbitrary. Insertion
   * order is arrival order here — `created_at` is when the panel received the
   * message, not when the sender typed it.
   */
  static async listForConversation(conversationId, { limit = 100, before = null } = {}) {
    const query = tdb('wa_messages')
      .where({ conversation_id: conversationId })
      .orderBy('id', 'desc')
      .limit(limit);
    if (Number.isInteger(before) && before > 0) query.where('id', '<', before);
    return query;
  }

  /**
   * Puts a failed message back in the queue, as itself.
   *
   * The screen's old "resend" was not this: it read the row's `body` and sent a
   * NEW message, which left the failed row sitting there and produced a second
   * one — and it did nothing at all for a message whose content was an
   * attachment, because there was no body to read. Requeuing the row keeps its
   * attachment, its `source`, its place in the thread and its id, so a
   * subscriber sees one message rather than a duplicate every time a send is
   * retried.
   *
   * `attempts` goes back to zero and `next_attempt_at` to NULL, which means due
   * now: an operator pressing this has decided the reason for the failure is
   * over, and making them wait out a backoff computed from attempts that are no
   * longer relevant would be the panel arguing with them.
   *
   * Only a `failed` row is eligible, and the WHERE says so rather than the
   * caller: requeuing a `sent` row would send a subscriber the same message
   * twice, and requeuing a `queued` one would reset a backoff that is doing its
   * job. The affected-row count is the answer, so two operators pressing at
   * once cannot both win.
   *
   * @returns {Promise<object|null>} the requeued row, or null when not eligible
   */
  static async requeue(id) {
    // Só o que nunca saiu: uma linha `failed` com `external_id` (a Meta recusou
    // depois de aceitar) não é reenviável — o envio exige `external_id` nulo, e
    // ela ficaria 'queued' para sempre dizendo que foi reenfileirada.
    const changed = await tdb('wa_messages')
      .where({ id, delivery_status: 'failed' })
      .whereNull('external_id')
      .update(requeuePatch());
    return changed > 0 ? this.getById(id) : null;
  }

  /**
   * The same thing, for every failure inside a window.
   *
   * One statement rather than a loop over `requeue`, because the case this
   * exists for is a campaign whose thousands of recipients failed against a
   * server that was restarting, and thousands of round trips is not a recovery.
   *
   * It lives here and not in the controller so that the patch and the
   * `delivery_status: 'failed'` rule have ONE definition. Written out twice
   * they agree only until somebody changes one — and the half that would have
   * been forgotten is the one no test reaches through a screen.
   *
   * Scoped like everything else on this model: `tdb` puts the caller's provider
   * in the WHERE, so an operator at one ISP cannot put another ISP's queue back
   * on the wire.
   *
   * @returns {Promise<number>} how many rows went back to the queue
   */
  static async requeueFailedSince(since) {
    return tdb('wa_messages')
      .where({ delivery_status: 'failed' })
      .whereNull('external_id')
      // O envio sem confirmação pode ter chegado: reenviar em massa duplicaria. Só um a um, por decisão do atendente.
      .where((q) => q.whereNull('delivery_error').orWhere('delivery_error', 'not like', 'maybe_sent%'))
      .where('created_at', '>=', since)
      .update(requeuePatch());
  }

  static async create(message) {
    const id = await tinsertReturningId('wa_messages', message);
    return this.getById(id);
  }

  /**
   * Reserva a mensagem RECEBIDA para o bot responder: um UPDATE condicional, então
   * de dois processos que a leem ao mesmo tempo só um recebe `true`. A reserva
   * vence em `ttlMs` (5 min): quem morreu no meio não silencia o cliente para sempre.
   */
  static async claimForBot(id, ttlMs = 5 * 60_000) {
    const now = new Date();
    const changed = await tdb('wa_messages')
      .where({ id, direction: 'in' })
      .where((q) => q.whereNull('bot_claimed_at').orWhere('bot_claimed_at', '<', new Date(now.getTime() - ttlMs)))
      .update({ bot_claimed_at: now });
    return changed > 0;
  }

  /** Grava a falha de um envio só se a linha continua sem `external_id` (o eco não a confirmou). */
  static async recordFailureIfUnsent(id, patch) {
    const changed = await tdb('wa_messages')
      .where({ id })
      .whereNull('external_id')
      .update({ ...patch, updated_at: new Date() });
    return changed > 0;
  }

  /** A linha que o eco confirmou durante o envio: sai de 'sending' para 'sent' (sem pisar num recibo que já chegou). */
  static async markSentIfSending(id) {
    return tdb('wa_messages')
      .where({ id, delivery_status: 'sending' })
      .update({ delivery_status: 'sent', delivery_error: null, next_attempt_at: null, updated_at: new Date() });
  }

  static async update(id, patch) {
    await tdb('wa_messages')
      .where({ id })
      .update({ ...patch, updated_at: new Date() });
    return this.getById(id);
  }

  /**
   * Os provedores que têm alguma mensagem para a fila levar agora.
   *
   * O worker acorda a cada cinco segundos e visitava TODO provedor ativo para
   * perguntar isto a cada um: uma consulta pela lista de provedores e mais uma
   * por provedor, com a fila vazia em todos — que é o estado normal de um
   * painel. Doze consultas por minuto por provedor para ouvir "nada".
   *
   * Perguntar uma vez para todos exige atravessar o escopo, e a resposta é o
   * único dado que atravessa: ids de provedor, nunca uma linha de mensagem. Cada
   * provedor da lista continua sendo servido pelo `listSendable` dele, dentro
   * do escopo dele, e é ali que a fila é lida de fato.
   *
   * O critério é o MESMO `sendable` da listagem e da garra. Um critério próprio
   * aqui divergiria dos dois na primeira vez que alguém mexesse num deles, e o
   * provedor com mensagem vencida ficaria sem visita — uma fila parada sem erro.
   */
  static async providersWithSendable() {
    const now = new Date();
    const rows = await runUnscoped(
      'the outbox worker asks which providers have anything due before opening a scope for each',
      // tenant-scope-exempt: só `tenant_id` sai daqui; a fila é lida no escopo de cada um.
      () => getDb()('wa_messages')
        .distinct('tenant_id')
        .whereNull('external_id')
        .where((q) => sendable(q, now))
    );
    return rows.map((row) => Number(row.tenant_id)).filter(Number.isInteger);
  }

  /**
   * Tira da vez a mensagem que passaria na frente de uma irmã em espera.
   *
   * As partes de uma mesma resposta (a fatura em resumo, PIX e linha digitável)
   * nascem juntas e têm que chegar na ordem. Se a primeira falha e fica na
   * espera de uma nova tentativa, as outras estavam prontas e saíam antes dela.
   * Aqui uma mensagem espera enquanto houver, na mesma conversa e da mesma
   * origem (o robô, os avisos e a régua, que mandam em partes; o atendente digita
   * uma mensagem de cada vez), outra mais antiga (criada até `SIBLING_WINDOW_MS` antes) na espera
   * de retentativa. Passada a janela, ou esgotadas as tentativas (a linha vira
   * 'failed'), ela volta a ser enviada: uma falha não segura a conversa.
   */
  static async withoutOvertakers(rows, now) {
    if (rows.length === 0) return [];
    const conversations = [...new Set(rows.map((row) => row.conversation_id))];
    const waiting = await tdb('wa_messages')
      .whereIn('conversation_id', conversations)
      .whereNull('external_id')
      .where({ delivery_status: 'queued' })
      .whereIn('source', ORDERED_SOURCES)
      .where('next_attempt_at', '>', now)
      .select('id', 'conversation_id', 'source', 'created_at');
    if (waiting.length === 0) return rows.map((row) => row.id);
    return rows
      .filter((row) => !waiting.some((early) => early.conversation_id === row.conversation_id
        && early.source === row.source
        && early.id < row.id
        && new Date(row.created_at).getTime() - new Date(early.created_at).getTime() <= SIBLING_WINDOW_MS))
      .map((row) => row.id);
  }

  /**
   * Ids the outbox worker should try next, oldest first.
   *
   * `bulk: true` só as automáticas (`source='campaign'`), que saem no ritmo do
   * worker; `bulk: false` todas as outras, que saem na hora. Sem a opção, a
   * fila inteira.
   */
  static async listSendable(limit, { bulk } = {}) {
    const now = new Date();
    // O `limit` vale DEPOIS de tirar as irmãs seguradas: cortado no SQL, uma só parte em espera
    // na ponta da fila escondia as mensagens de todas as outras conversas. A janela de "irmã" é
    // conta de datas, que cada banco escreve de um jeito, então a fila é lida em levas.
    const size = Math.max(limit * 20, LIST_PAGE_MIN);
    const ids = [];
    for (let page = 0; page < LIST_MAX_PAGES && ids.length < limit; page += 1) {
      const query = tdb('wa_messages')
        .whereNull('external_id')
        .where((q) => sendable(q, now));
      if (bulk === true) query.where('source', 'campaign');
      else if (bulk === false) query.whereNot('source', 'campaign');
      // `id` desempata: as mensagens de uma mesma resposta (a fatura em partes)
      // nascem no mesmo instante e têm que sair na ordem em que foram escritas.
      // eslint-disable-next-line no-await-in-loop -- a próxima leva só é lida se esta não bastou
      const rows = await query
        .orderBy('created_at')
        .orderBy('id')
        .limit(size)
        .offset(page * size)
        .select('id', 'conversation_id', 'source', 'created_at');
      // eslint-disable-next-line no-await-in-loop
      ids.push(...await this.withoutOvertakers(rows, now));
      if (rows.length < size) break;
    }
    return ids.slice(0, limit);
  }

  /**
   * Quantas automáticas (`source='campaign'`: régua, cobrança avulsa e campanhas)
   * já saíram desde `since` — a conta do limite por dia.
   *
   * `claimed_at` é o instante da última tentativa, e uma linha enviada não é
   * mais tentada, então é a hora do envio. Só conta o que de fato saiu.
   */
  static async countBulkSentSince(since) {
    const row = await tdb('wa_messages')
      .where({ source: 'campaign', direction: 'out' })
      .whereIn('delivery_status', ['sent', 'delivered', 'read'])
      .where('claimed_at', '>=', since)
      .count({ n: '*' })
      .first();
    return Number(row?.n) || 0;
  }

  /**
   * Takes ownership of one message, or reports that someone else already has it.
   *
   * This is a conditional UPDATE checked by affected-row count rather than
   * `SELECT ... FOR UPDATE SKIP LOCKED`, because SQLite has no such clause. The
   * WHERE repeats the eligibility test — the same `sendable` predicate the
   * listing uses — so two concurrent passes cannot both win: whoever's UPDATE
   * lands first changes the status, and the loser's UPDATE matches zero rows.
   * Repeating the due time in it also means a row that came due between the
   * listing and the claim is the only kind that can slip through, which is a
   * message sent on time rather than one sent early.
   *
   * @returns {Promise<object|null>} the claimed row, or null when not claimable
   */
  static async claim(id) {
    const now = new Date();
    const stale = new Date(now.getTime() - RECLAIM_MS);
    // Uma linha presa em 'sending' além do prazo é de uma passada que morreu NO MEIO do envio
    // (reinício, atualização): o servidor pode ter enviado, e retomá-la mandava a mensagem de
    // novo cinco minutos depois. Ela para em "não confirmado" e o atendente decide.
    // Só quem não pode sair duas vezes (anexo ou digitada por uma pessoa; `duplicateIsWorse`): o
    // texto automático é retomado, como em qualquer falha sem confirmação — até `MAX_ATTEMPTS`:
    // um processo que morre sempre no meio do envio (ou um registro de sucesso que nunca grava)
    // mandaria o mesmo texto a cada 5 minutos para sempre.
    const interrompida = await tdb('wa_messages')
      .where({ id, delivery_status: 'sending' })
      .whereNull('external_id')
      .where((q) => q.whereNotNull('attachment_path').orWhere('source', 'operator').orWhere('attempts', '>=', MAX_ATTEMPTS))
      .where('claimed_at', '<', stale)
      .update({
        delivery_status: 'failed',
        delivery_error: 'maybe_sent | interrupted | o envio foi interrompido (reinício do painel) antes da confirmação',
        next_attempt_at: null,
        updated_at: now
      });
    if (interrompida > 0) return null;
    const changed = await tdb('wa_messages')
      .where({ id })
      .whereNull('external_id')
      .where((q) => sendable(q, now))
      .update({
        delivery_status: 'sending',
        claimed_at: now,
        attempts: getDb().raw('attempts + 1'),
        updated_at: now
      });
    return changed > 0 ? this.getById(id) : null;
  }

  /**
   * Applies a delivery receipt.
   *
   * Never walks the status backwards: a 'delivered' event arriving after 'read'
   * (the two can cross on the wire) must not turn the blue ticks grey again.
   */
  /**
   * A Meta recusou depois de aceitar. Só mexe em quem ainda está a caminho:
   * uma mensagem já entregue ou lida não "falha" por um evento atrasado.
   */
  static async markFailedByExternalId(externalIds, errorText) {
    return tdb('wa_messages')
      .whereIn('external_id', externalIds)
      .whereIn('delivery_status', ['sending', 'sent'])
      .update({
        delivery_status: 'failed',
        delivery_error: String(errorText || '').slice(0, 500),
        updated_at: new Date()
      });
  }

  static async applyReceipt(externalIds, status) {
    const rank = { sent: 1, delivered: 2, read: 3 };
    const weaker = Object.keys(rank).filter((s) => rank[s] < rank[status]);
    const patch = { delivery_status: status, updated_at: new Date() };
    if (status === 'read') patch.read_at = new Date();
    return tdb('wa_messages')
      .whereIn('external_id', externalIds)
      .whereIn('delivery_status', ['sending', ...weaker])
      .update(patch);
  }
}

export default WaMessage;
