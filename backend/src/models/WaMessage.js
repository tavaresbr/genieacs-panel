import { getDb, tdb, tinsertReturningId, tbatchInsert, isUniqueViolation } from '../config/database.js';
import { runUnscoped } from '../config/tenantContext.js';
import { ATTACHMENT_TYPES, ATTACHMENT_TYPE_ALIASES } from '../config/waAttachmentTypes.js';

/** How long a message may sit in 'sending' before another pass may retake it. */
export const RECLAIM_MS = 5 * 60 * 1000;

/** Sources whose messages are held behind an earlier sibling in retry wait: the bot, alerts and the dunning ruler send replies in parts. */
export const ORDERED_SOURCES = ['bot', 'alert', 'campaign'];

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

/**
 * A ordem em que o eco escolhe a linha, quando mais de uma serve.
 *
 * Primeiro a que está saindo agora (`sending`), depois a que já saiu e ainda não tem id
 * (`sent`), depois a que parou sem confirmação (`failed` + `maybe_sent`) e, só se nenhuma
 * despachada servir, a que voltou para a fila (`queued`). Sem isto, com duas mensagens de
 * mesmo corpo, o eco da que ACABOU de sair confirmava a mais antiga, que estava na fila e
 * nunca tinha saído: ela virava `sent` com o id da outra e não era mais enviada.
 * Dentro da mesma faixa vale a mais antiga, que é a ordem de envio.
 */
export const ECHO_BAND = Object.freeze({ sending: 0, sent: 1, failed: 2, queued: 3 });

/** Quantas vezes o eco relê as candidatas quando a linha escolhida muda de estado antes da escrita. */
const ECHO_REREADS = 3;

/** Quantas candidatas o eco lê de cada vez. */
const ECHO_CANDIDATES = 50;

/** O erro da linha apagada que ainda esperava na fila: fechada sem sair, e sem `maybe_sent`. */
export const DELETED_MARK = 'deleted';
const DELETED_ERROR = `${DELETED_MARK} | apagada antes de sair`;

/** O erro da linha que ficou em 'sending' além do prazo e não pode sair duas vezes. */
const INTERRUPTED_ERROR = 'maybe_sent | interrupted | o envio foi interrompido (reinício do painel) antes da confirmação';

function echoFollows(echoedAt, claimedAt) {
  if (!claimedAt) return false;
  return new Date(echoedAt).getTime() >= new Date(claimedAt).getTime() - ECHO_CLOCK_SKEW_MS;
}

/**
 * Das candidatas, a que este eco confirma: as que batem em mídia, tipo e nome, e entre elas
 * a da melhor faixa (`ECHO_BAND`); na mesma faixa, a mais antiga (a lista já vem por id).
 */
function pickEchoRow(candidatas, { hasMedia, fileName, kind, echoedAt }) {
  // Mídia casa com mídia e, quando o eco diz o nome do arquivo, o nome tem de bater: dois PDFs
  // sem legenda têm o mesmo corpo (nulo), e o eco de um não pode confirmar o outro.
  const nome = String(fileName || '').trim().toLowerCase();
  const servem = candidatas.filter((row) => {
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
  let escolhida = null;
  for (const row of servem) {
    const faixa = ECHO_BAND[row.delivery_status];
    if (faixa === undefined) continue;
    if (!escolhida || faixa < ECHO_BAND[escolhida.delivery_status]) escolhida = row;
  }
  return escolhida;
}

class WaMessage {
  static async getById(id) {
    return (await tdb('wa_messages').where({ id }).first()) || null;
  }

  /** A linha que o envio com este `clientToken` criou, no provedor corrente. */
  static async getByClientToken(clientToken) {
    return (await tdb('wa_messages').where({ client_token: clientToken }).first()) || null;
  }

  /**
   * A linha com este id externo. O id é cunhado pelo WhatsApp e é o mesmo nas
   * duas pontas, então com dois números no mesmo provedor a mensagem de um para
   * o outro aparece duas vezes (saída num, entrada no outro) e uma não é
   * duplicata da outra. Quem chama diz qual quer:
   *
   * - `direction`: a linha daquela direção. É a chave do índice único
   *   `(tenant_id, external_id, direction)` — no máximo uma no provedor.
   * - `accountId`: só a que é de uma conversa DAQUELE número.
   *
   * Sem nenhum dos dois a resposta é ambígua (a mais antiga do provedor): só
   * serve para perguntar "existe alguma?".
   */
  static async getByExternalId(externalId, { accountId = null, direction = null } = {}) {
    const consulta = tdb('wa_messages').where({ external_id: externalId });
    if (direction) consulta.where({ direction });
    if (accountId) {
      consulta.whereIn('conversation_id', tdb('wa_conversations').where({ account_id: accountId }).select('id'));
    }
    return (await consulta.orderBy('id', 'asc').first()) || null;
  }

  /**
   * Aplica uma edição do WhatsApp à linha, SE ela for mais nova que a última
   * aplicada: `UPDATE ... WHERE edited_at IS NULL OR edited_at < ?`, num passo
   * só, para duas edições concorrentes não se atropelarem. O corpo de antes da
   * primeira edição fica em `original_body` e nunca mais é trocado.
   *
   * @param {number} id
   * @param {{ body: string, editedAt: Date }} edicao `editedAt` em segundos inteiros
   * @returns {Promise<boolean>} se esta edição foi a aplicada
   */
  static async applyEdit(id, { body, editedAt }) {
    const db = getDb();
    const mudou = await tdb('wa_messages')
      .where({ id })
      .where((q) => q.whereNull('edited_at').orWhere('edited_at', '<', editedAt))
      .update({
        // Antes de `body` de propósito: no MySQL uma atribuição enxerga as
        // anteriores do mesmo UPDATE, e aqui `body` ainda é o texto antigo.
        original_body: db.raw('CASE WHEN edited_at IS NULL THEN body ELSE original_body END'),
        body,
        edited_at: editedAt,
        updated_at: new Date()
      });
    return Number(mudou) > 0;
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

  /**
   * Aplica o anexo baixado depois (mídia do histórico) à linha que só tinha o
   * marcador. Com `direction`, só a linha daquela direção: o mesmo id pode
   * existir duas vezes no provedor (saída num número, entrada no outro).
   */
  static async setAttachmentByExternalId(externalId, patch, { direction = null } = {}) {
    const consulta = tdb('wa_messages').where({ external_id: externalId });
    if (direction) consulta.where({ direction });
    return consulta.update({ ...patch, updated_at: new Date() });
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
   * seguidos, casar pelo fim trocaria os dois ids entre si. Antes da idade vem a
   * faixa (`ECHO_BAND`): a linha já despachada ganha da que voltou para a fila.
   *
   * O limite que sobra: o eco só dispensa a nova tentativa se chegar ANTES de o
   * pedido dela partir (o recuo de 30 s, ou o instante entre a releitura de
   * `WaOutboxWorker.deliver` e o pedido). Depois disso o segundo envio já saiu.
   *
   * @returns {Promise<number|null>} o id adotado, ou null para inserir normal.
   */
  static async adoptEcho({
    conversationId, body, externalId, hasMedia = undefined, fileName = '', kind = '', echoedAt = new Date()
  }) {
    // Eco repetido: o id já tem linha DE SAÍDA. Adotar outra violaria o índice único
    // `(tenant_id, external_id, direction)`. A linha de ENTRADA com o mesmo id (a mesma
    // mensagem vista pelo outro número do provedor) não é eco repetido e não impede a adoção.
    if (await this.getByExternalId(externalId, { direction: 'out' })) return null;
    // A linha escolhida pode mudar de estado entre a leitura e a escrita (a fila a pega, o
    // envio falha, o atendente a reenvia). A escrita confere o estado LIDO; se ele mudou,
    // lê de novo e decide de novo, em vez de gravar por cima do que não viu.
    for (let volta = 0; volta < ECHO_REREADS; volta += 1) {
      // eslint-disable-next-line no-await-in-loop -- cada volta depende do que a anterior encontrou
      const candidatas = await this.echoCandidates({ conversationId, body });
      const candidata = pickEchoRow(candidatas, { hasMedia, fileName, kind, echoedAt });
      if (!candidata) return null;

      const lido = candidata.delivery_status;
      // `sending` e `sent` só recebem o id: quem fecha a linha em `sending` é o próprio envio
      // (`recordSent`, ou `recordFailure` ao ver o id). As outras duas saem do estado em que
      // estavam: confirmadas pelo eco, estão enviadas, sem erro pendurado.
      const confirma = lido === 'failed' || lido === 'queued';
      // eslint-disable-next-line no-await-in-loop
      const mudou = await tdb('wa_messages')
        // O `whereNull` de novo, e não é redundante: entre a leitura e esta escrita a
        // confirmação de saída pode ter gravado o `external_id`. Aí esta atualização casa
        // zero linhas, a releitura não acha mais a linha, quem chamou insere, e o índice
        // único decide — que é o mesmo desenho da garra do outbox.
        .where({ id: candidata.id, delivery_status: lido })
        .whereNull('external_id')
        .whereNull('deleted_at')
        .update({
          external_id: externalId,
          updated_at: new Date(),
          ...(confirma ? { delivery_status: 'sent', delivery_error: null, next_attempt_at: null } : {})
        });
      if (mudou > 0) return candidata.id;
    }
    return null;
  }

  /**
   * As linhas de saída que um eco com este corpo pode ser, da mais antiga para a mais nova.
   *
   * Separada do `adoptEcho` porque é a leitura que ele repete quando perde uma corrida.
   *
   * O que serve:
   *
   * - `sending` e `sent` sem id: o despacho já aconteceu;
   * - `failed` com `maybe_sent`: o envio SEM CONFIRMAÇÃO (ver `recordFailure`). A fila parou
   *   nele, e o eco é a prova de que o servidor enviou. Só a marcada: uma recusa de verdade
   *   não saiu;
   * - `queued` que já teve tentativa (`attempts >= 1`) ou leva a marca `echo_pending`: a
   *   tentativa anterior pode ter saído (502 de um proxy depois de o servidor enviar, texto
   *   automático que falhou sem confirmação), e o eco dispensa a nova. A que o atendente
   *   reenviou (`requeue` zera `attempts` e o erro) não entra: ali manda o novo envio.
   *
   * Todas dentro da janela de `ECHO_RETRY_WINDOW_MS` desde a última tentativa: um "ok"
   * digitado no celular hoje não pode confirmar um "ok" que ficou sem id na semana passada.
   * A linha que nunca passou pela fila (sem `claimed_at`) é medida pela criação.
   *
   * Linha apagada não é adotada: quem apagou não quer vê-la confirmada.
   */
  static async echoCandidates({ conversationId, body }) {
    const desde = new Date(Date.now() - ECHO_RETRY_WINDOW_MS);
    return tdb('wa_messages')
      .where({ conversation_id: conversationId, direction: 'out', is_note: false })
      .whereNull('external_id')
      .whereNull('deleted_at')
      .where((q) => q
        .where('claimed_at', '>=', desde)
        .orWhere((nunca) => nunca.whereNull('claimed_at').where('created_at', '>=', desde)))
      .where((q) => q
        .whereIn('delivery_status', ['sending', 'sent'])
        .orWhere((unconfirmed) => unconfirmed
          .where({ delivery_status: 'failed' })
          .where('delivery_error', 'like', 'maybe_sent%'))
        .orWhere((retrying) => retrying
          .where({ delivery_status: 'queued' })
          .where((q2) => q2.where('attempts', '>=', 1).orWhere('delivery_error', 'like', 'echo_pending%'))))
      .where((q) => {
        if (body === null) return q.whereNull('body');
        // Com a assinatura do atendente ligada, o eco traz "*Nome:*\ntexto" e a linha
        // guarda só "texto": casa com qualquer um dos dois.
        const semAssinatura = SIGNED_ECHO.exec(body)?.[1];
        return semAssinatura ? q.whereIn('body', [body, semAssinatura]) : q.where({ body });
      })
      .orderBy('id', 'asc')
      .limit(ECHO_CANDIDATES);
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
      // A apagada não volta: reenviar mandaria ao cliente o que o atendente tirou da tela.
      .whereNull('deleted_at')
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
      .whereNull('deleted_at')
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

  /**
   * Registra que o envio deu certo: estado e `external_id` numa ÚNICA escrita.
   *
   * Em duas (estado primeiro, id depois) a linha ficava um instante `sent` sem id, que é
   * justamente quando o eco do Evolution chega — e ele a tratava como mais uma candidata.
   *
   * - Promove a `sent` a linha em `sending`, a `queued` (outro processo a devolveu à fila
   *   enquanto este envio estava aberto) e a `failed` com `maybe_sent` (o `claim` de outro
   *   processo a deu por interrompida): o servidor respondeu que enviou. A `failed` sem a
   *   marca é uma recusa de verdade e continua `failed`; `delivered`/`read` não regridem.
   * - O id da RESPOSTA manda: se um eco já gravou outro id nesta linha (o eco de uma
   *   mensagem vizinha, de mesmo corpo), ele é trocado, com um aviso no log. Resposta sem
   *   id não apaga o que o eco gravou.
   * - A violação do índice único (`external_id` já em outra linha) SOBE: quem chama
   *   (`WaOutboxWorker.gravarEnvio`) sabe o que ela significa.
   *
   * A escrita confere o que foi lido e relê se a linha mudou no meio (até 3 vezes).
   *
   * @returns {Promise<object|null>} a linha como ficou, ou null se ela não existe
   */
  static async recordSent(id, { externalId = null, sentAs = null } = {}) {
    for (let volta = 0; volta < 3; volta += 1) {
      // eslint-disable-next-line no-await-in-loop -- cada volta depende do que a anterior encontrou
      const row = await this.getById(id);
      if (!row) return null;
      const promove = ['sending', 'queued'].includes(row.delivery_status)
        || (row.delivery_status === 'failed' && String(row.delivery_error || '').startsWith('maybe_sent'));
      const trocaId = Boolean(externalId) && row.external_id !== externalId;
      const patch = { sent_as: sentAs, updated_at: new Date() };
      if (promove) Object.assign(patch, { delivery_status: 'sent', delivery_error: null, next_attempt_at: null });
      if (trocaId) patch.external_id = externalId;
      // eslint-disable-next-line no-await-in-loop
      const mudou = await tdb('wa_messages')
        .where({ id, delivery_status: row.delivery_status })
        .modify((q) => (row.external_id ? q.where({ external_id: row.external_id }) : q.whereNull('external_id')))
        .update(patch);
      if (mudou > 0) {
        if (trocaId && row.external_id) {
          console.warn(`[wa] mensagem ${Number(id)}: o id da resposta do envio substituiu o que o eco tinha gravado`);
        }
        return this.getById(id);
      }
    }
    return this.getById(id);
  }

  /**
   * Fecha o que foi apagado e ainda esperava para sair, no provedor corrente.
   *
   * A tela não deixa apagar uma mensagem `queued`/`sending`, mas a falha apagada e depois
   * reenviada (antes de o reenvio recusar a apagada) e dados antigos chegam a esse estado.
   * Ninguém a tomava nem a fechava: ficava "na fila" para sempre, com a saúde mostrando
   * fila parada. Ela vira `failed` com `deleted | apagada antes de sair` — sem `maybe_sent`,
   * porque não saiu.
   *
   * A apagada presa em `sending` além do prazo, sem id, é de uma passada que morreu no meio
   * do envio: pode ter saído, então fica como qualquer interrompida (`maybe_sent`).
   *
   * @returns {Promise<number>} quantas linhas foram fechadas
   */
  static async closeDeletedPending() {
    const now = new Date();
    const fechadas = await tdb('wa_messages')
      .where({ delivery_status: 'queued' })
      .whereNotNull('deleted_at')
      .whereNull('external_id')
      .update({ delivery_status: 'failed', delivery_error: DELETED_ERROR, next_attempt_at: null, updated_at: now });
    const interrompidas = await tdb('wa_messages')
      .where({ delivery_status: 'sending' })
      .whereNotNull('deleted_at')
      .whereNull('external_id')
      .where('claimed_at', '<', new Date(now.getTime() - RECLAIM_MS))
      .update({ delivery_status: 'failed', delivery_error: INTERRUPTED_ERROR, next_attempt_at: null, updated_at: now });
    return Number(fechadas || 0) + Number(interrompidas || 0);
  }

  /**
   * Solta a linha que ficou em `sending` COM `external_id` além do prazo.
   *
   * O eco gravou o id enquanto o envio estava aberto e o processo morreu antes de fechar a
   * linha. A fila só olha `external_id` nulo, então ninguém mais a tocava e o balão ficava
   * "enviando" até um recibo chegar. Com id, ela saiu: vira `sent`.
   *
   * @returns {Promise<number>} quantas linhas foram soltas
   */
  static async releaseStuckSending() {
    const now = new Date();
    return tdb('wa_messages')
      .where({ delivery_status: 'sending' })
      .whereNotNull('external_id')
      .where('claimed_at', '<', new Date(now.getTime() - RECLAIM_MS))
      .update({ delivery_status: 'sent', delivery_error: null, next_attempt_at: null, updated_at: now });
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
   *
   * A apagada que ainda espera NÃO é filtrada aqui, de propósito: o provedor é visitado
   * uma vez e a passada a fecha (`closeDeletedPending`).
   */
  static async providersWithSendable() {
    const now = new Date();
    const rows = await runUnscoped(
      'the outbox worker asks which providers have anything due before opening a scope for each',
      // tenant-scope-exempt: só `tenant_id` sai daqui; a fila é lida no escopo de cada um.
      () => getDb()('wa_messages')
        .distinct('tenant_id')
        .where((q) => q
          .where((fila) => fila.whereNull('external_id').where((due) => sendable(due, now)))
          // O provedor que só tem uma linha presa em 'sending' já com id (`releaseStuckSending`)
          // também é visitado: sem isto ela esperava a próxima mensagem dele para ser solta.
          .orWhere((presa) => presa
            .where({ delivery_status: 'sending' })
            .whereNotNull('external_id')
            .where('claimed_at', '<', new Date(now.getTime() - RECLAIM_MS))))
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
      .whereNull('deleted_at')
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
  static async listSendable(limit, options = {}) {
    return (await this.listSendableRows(limit, options)).map((row) => row.id);
  }

  /**
   * O mesmo, com o que a passada precisa para não furar a ordem DENTRO dela: conversa,
   * origem e criação de cada linha (ver `WaOutboxWorker.passForTenant`).
   *
   * A apagada não entra: quem a fecha é `closeDeletedPending`, e o `claim` a recusa.
   *
   * @returns {Promise<Array<{id:number, conversation_id:number, source:string, created_at:Date}>>}
   */
  static async listSendableRows(limit, { bulk } = {}) {
    const now = new Date();
    // O `limit` vale DEPOIS de tirar as irmãs seguradas: cortado no SQL, uma só parte em espera
    // na ponta da fila escondia as mensagens de todas as outras conversas. A janela de "irmã" é
    // conta de datas, que cada banco escreve de um jeito, então a fila é lida em levas.
    const size = Math.max(limit * 20, LIST_PAGE_MIN);
    const escolhidas = [];
    for (let page = 0; page < LIST_MAX_PAGES && escolhidas.length < limit; page += 1) {
      const query = tdb('wa_messages')
        .whereNull('external_id')
        .whereNull('deleted_at')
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
      const livres = new Set(await this.withoutOvertakers(rows, now));
      escolhidas.push(...rows.filter((row) => livres.has(row.id)));
      if (rows.length < size) break;
    }
    return escolhidas.slice(0, limit);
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
    // A apagada que ainda esperava na fila não sai: é fechada aqui (ver `closeDeletedPending`).
    const apagada = await tdb('wa_messages')
      .where({ id, delivery_status: 'queued' })
      .whereNotNull('deleted_at')
      .whereNull('external_id')
      .update({ delivery_status: 'failed', delivery_error: DELETED_ERROR, next_attempt_at: null, updated_at: now });
    if (apagada > 0) return null;
    const interrompida = await tdb('wa_messages')
      .where({ id, delivery_status: 'sending' })
      .whereNull('external_id')
      // A apagada também para aqui: nem o texto automático apagado é retomado.
      .where((q) => q.whereNotNull('attachment_path').orWhere('source', 'operator').orWhere('attempts', '>=', MAX_ATTEMPTS)
        .orWhereNotNull('deleted_at'))
      .where('claimed_at', '<', stale)
      .update({
        delivery_status: 'failed',
        delivery_error: INTERRUPTED_ERROR,
        next_attempt_at: null,
        updated_at: now
      });
    if (interrompida > 0) return null;
    const changed = await tdb('wa_messages')
      .where({ id })
      .whereNull('external_id')
      .whereNull('deleted_at')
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
