import { getDb, tdb, tinsertReturningId, isUniqueViolation } from '../config/database.js';
import { variantesTelefoneBr } from '../utils/wa/waDestino.js';
import WaMetaContact from './WaMetaContact.js';

const PHONE_DOMAIN = '@s.whatsapp.net';

/**
 * O evento traz um telefone que NÃO é o desta conversa (as duas grafias do
 * nono dígito contam como o mesmo)? Sem telefone de um dos lados, não há o que
 * comparar.
 */
function outroNumero(conversation, waPhone) {
  const gravado = String(conversation?.wa_phone_e164 ?? '');
  const novo = String(waPhone ?? '');
  if (!gravado || !novo || gravado === novo) return false;
  const grafias = new Set(variantesTelefoneBr(gravado));
  return !variantesTelefoneBr(novo).some((v) => grafias.has(v));
}

/**
 * Os estados em que uma saída ainda NÃO saiu: recusada, na fila ou no meio do
 * envio. Uma resposta assim não respondeu ninguém — o cliente continua
 * esperando. `delivery_status` nulo (o eco do celular do provedor) não está
 * aqui: aquela mensagem saiu.
 */
export const NAO_SAIU = Object.freeze(['failed', 'queued', 'sending']);

/**
 * Por quanto tempo uma saída na fila ainda conta como resposta. A fila despacha
 * em segundos; sem esta folga, a conversa piscaria como "esperando" entre o
 * atendente apertar Enviar e a mensagem sair. Passado isso, é fila parada
 * (número desconectado) e a resposta deixa de contar.
 */
export const CARENCIA_DA_FILA_MS = 2 * 60 * 1000;

/** One thread with one contact on one connected number. */
class WaConversation {
  static async getById(id) {
    return (await tdb('wa_conversations').where({ id }).first()) || null;
  }

  /**
   * Conta uma tentativa de documento errada, ATOMICAMENTE: um único UPDATE
   * condicional abre a janela (quando não há ou venceu) ou soma um. Ler o
   * contador, somar em memória e gravar deixava duas mensagens simultâneas
   * gastarem uma tentativa só — e quem tenta CPFs em rajada ganhava tentativas
   * grátis. A ordem das atribuições importa no MySQL (a segunda enxerga a
   * primeira): o contador lê a janela ANTES de ela ser reaberta.
   *
   * @returns {Promise<{ attempts: number, windowAt: Date|null }>}
   */
  static async countDocumentAttempt(id, { windowMs, now = new Date() } = {}) {
    const db = getDb();
    const cutoff = new Date(now.getTime() - windowMs);
    const vencida = 'bot_doc_window_at IS NULL OR bot_doc_window_at < ?';
    await tdb('wa_conversations').where({ id }).update({
      bot_doc_attempts: db.raw(`CASE WHEN ${vencida} THEN 1 ELSE COALESCE(bot_doc_attempts, 0) + 1 END`, [cutoff]),
      bot_doc_window_at: db.raw(`CASE WHEN ${vencida} THEN ? ELSE bot_doc_window_at END`, [cutoff, now]),
      updated_at: now
    });
    const row = await this.getById(id);
    return { attempts: Number(row?.bot_doc_attempts || 0), windowAt: row?.bot_doc_window_at ?? null };
  }

  static async getByThread(accountId, externalThreadId) {
    return (
      (await tdb('wa_conversations')
        .where({ account_id: accountId, external_thread_id: externalThreadId })
        .first()) || null
    );
  }

  /**
   * The thread already open under the OTHER spelling of the same mobile.
   *
   * A conversation started from the panel is keyed by the number the ERP holds
   * — with the ninth digit — while WhatsApp still addresses many older accounts
   * by the twelve-digit form. Without this the subscriber's answer would open a
   * second thread beside the one the operator is waiting in.
   */
  static async getByPhoneSpelling(accountId, externalThreadId) {
    const thread = String(externalThreadId ?? '');
    if (!thread.endsWith(PHONE_DOMAIN)) return null;
    const digits = thread.slice(0, -PHONE_DOMAIN.length);
    for (const spelling of variantesTelefoneBr(digits)) {
      if (spelling === digits) continue;
      const found = await this.getByThread(accountId, `${spelling}${PHONE_DOMAIN}`);
      if (found) return found;
    }
    return null;
  }

  /**
   * A conversa que já existe com ESTA pessoa NESTE número, por identidade.
   *
   * O WhatsApp endereça o mesmo contato de dois jeitos: pelo telefone
   * (`5593…@s.whatsapp.net`) e pelo LID (`150…@lid`). O fio (`external_thread_id`)
   * muda junto, e sem isto o evento que chega por LID abria uma segunda
   * conversa com quem o atendente já estava falando. Primeiro o telefone, nas
   * duas grafias do nono dígito; depois o LID. Sempre na mesma conta e nunca em
   * grupo: grupo não é pessoa, e a mesma pessoa em outro número do provedor é
   * outra conversa de propósito. A mais antiga vence.
   */
  static async getByIdentity(accountId, { waPhone = '', waLid = '' } = {}) {
    const base = () => tdb('wa_conversations').where({ account_id: accountId, is_group: false }).orderBy('id', 'asc');
    const grafias = waPhone ? variantesTelefoneBr(waPhone) : [];
    if (waPhone && !grafias.includes(String(waPhone))) grafias.push(String(waPhone));
    if (grafias.length) {
      const porTelefone = await base().whereIn('wa_phone_e164', grafias).first();
      if (porTelefone) return porTelefone;
    }
    if (waLid) {
      // O mesmo LID gravado com OUTRO telefone não vale: ver `find`.
      const porLid = (await base().where({ wa_lid: String(waLid) })).find((c) => !outroNumero(c, waPhone));
      if (porLid) return porLid;
    }
    return null;
  }

  /**
   * A conversa a que um evento pertence, SEM criar nada: pelo fio, pela outra
   * grafia do nono dígito e, fora de grupo, pela identidade (telefone ou LID).
   * É a busca do `ensure`, e também a de quem só quer saber "de que conversa
   * veio isto?" — a edição de mensagem, que não pode abrir conversa.
   *
   * Uma conversa cujo telefone é OUTRO que o do evento (chegou pelo mesmo LID)
   * não serve: a resposta, o vínculo com o contrato e o histórico dela são do
   * número gravado, não de quem escreveu agora.
   */
  static async find({ accountId, externalThreadId, waPhone = '', waLid = '', isGroup = false }) {
    const porFio = (await this.getByThread(accountId, externalThreadId))
      || (await this.getByPhoneSpelling(accountId, externalThreadId));
    if (porFio && (isGroup || !outroNumero(porFio, waPhone))) return porFio;
    return isGroup ? null : this.getByIdentity(accountId, { waPhone, waLid });
  }

  /**
   * O LID passou a chegar com outro telefone: as conversas do número antigo
   * ficam como estão (vínculo, histórico e o que está na fila continuam indo
   * para ele), mas largam o LID — e o fio `…@lid`, que passa a ser o do
   * telefone delas —, para a conversa do número novo poder ficar com os dois.
   * Sem isso, o próximo evento só com o LID cairia na conversa antiga.
   */
  static async releaseLid({ accountId, externalThreadId, waPhone, waLid }) {
    const lidThread = `${waLid}@lid`;
    const linhas = await tdb('wa_conversations')
      .where({ account_id: accountId, is_group: false })
      .where((q) => q.where({ wa_lid: String(waLid) }).orWhereIn('external_thread_id', [externalThreadId, lidThread]))
      .select('id', 'wa_phone_e164', 'external_thread_id');
    for (const linha of linhas) {
      if (!outroNumero(linha, waPhone)) continue;
      const patch = { wa_lid: null, updated_at: new Date() };
      if (linha.external_thread_id === externalThreadId || linha.external_thread_id === lidThread) {
        const doFone = `${linha.wa_phone_e164}${PHONE_DOMAIN}`;
        // eslint-disable-next-line no-await-in-loop -- quase sempre uma linha só
        const ocupado = await this.getByThread(accountId, doFone);
        // O fio do telefone antigo já é de outra conversa: um nome que nenhum
        // evento usa (o destino do envio é o telefone, não o fio).
        patch.external_thread_id = ocupado ? `antigo:${linha.id}` : doFone;
      }
      // eslint-disable-next-line no-await-in-loop
      await tdb('wa_conversations').where({ id: linha.id }).update(patch);
    }
  }

  /**
   * Finds or creates the thread an inbound event belongs to.
   *
   * `external_thread_id` is the key because it is what both server flavors send
   * back on every event; phone and LID are attributes of the contact that may
   * arrive later, or only one of the two ever. Quando o fio não acha, a
   * identidade acha (`getByIdentity`): uma pessoa, uma conversa por número.
   */
  static async ensure({ accountId, externalThreadId, waPhone, waLid, pushName, isGroup = false, groupName = null }) {
    if (!isGroup && waPhone && waLid) await this.releaseLid({ accountId, externalThreadId, waPhone, waLid });
    const existing = await this.find({ accountId, externalThreadId, waPhone, waLid, isGroup });
    const now = new Date();
    // Sem nome vindo do evento, a agenda do app (campo `smb_app_state_sync`) dá um:
    // é assim que o contato que chegou DEPOIS da sincronização ganha o nome do
    // provedor. Só consulta quando a conversa ainda não tem nome.
    const fromAgenda = async () => {
      if (pushName || existing?.push_name || isGroup) return '';
      const thread = String(externalThreadId ?? '');
      const phone = waPhone || (thread.endsWith(PHONE_DOMAIN) ? thread.slice(0, -PHONE_DOMAIN.length) : '');
      return (await WaMetaContact.nameFor(accountId, phone)) || '';
    };
    pushName = pushName || (await fromAgenda());
    if (existing) {
      // Only fill gaps. A pushName the operator already corrected, or a phone
      // learned from a richer event, must not be overwritten by a later event
      // that happens to carry less.
      const patch = {};
      if (waPhone && !existing.wa_phone_e164) patch.wa_phone_e164 = waPhone;
      if (waLid && !existing.wa_lid) patch.wa_lid = waLid;
      if (pushName && !existing.push_name) patch.push_name = pushName;
      if (isGroup && !existing.is_group) patch.is_group = true;
      if (isGroup && groupName && !existing.group_name) patch.group_name = groupName;
      if (Object.keys(patch).length === 0) return existing;
      await tdb('wa_conversations').where({ id: existing.id }).update({ ...patch, updated_at: now });
      return this.getById(existing.id);
    }
    let id;
    try {
      id = await tinsertReturningId('wa_conversations', {
        account_id: accountId,
        external_thread_id: externalThreadId,
        wa_phone_e164: waPhone || null,
        wa_lid: waLid || null,
        push_name: pushName || null,
        ...(isGroup ? { is_group: true, group_name: groupName || null } : {}),
        created_at: now,
        updated_at: now
      });
    } catch (error) {
      // Dois cliques, ou um clique e uma mensagem de entrada ao mesmo tempo: a
      // outra chamada criou a conversa primeiro. Vale a que ficou.
      if (!isUniqueViolation(error)) throw error;
      const winner = await this.find({ accountId, externalThreadId, waPhone, waLid, isGroup });
      if (!winner) throw error;
      return winner;
    }
    return this.getById(id);
  }

  /**
   * O que o histórico importado faz com a conversa: só avança `last_message_at` se
   * a mensagem for mais NOVA, e NUNCA mexe em `last_inbound_at` (reabriria a janela
   * de 24 h de todo cliente antigo), em não lidas nem em atribuição. Uma conversa
   * que só existe por causa do histórico (sem mensagem ao vivo) entra ENCERRADA e
   * "atendida", para não lotar "Abertas" nem "Sem resposta" com milhares de fios
   * antigos; o cliente que escrever de novo a reabre pelo caminho de sempre.
   */
  static async applyHistoryRange(id, latest) {
    const row = await this.getById(id);
    if (!row) return;
    const patch = {};
    if (!row.last_message_at) {
      patch.last_message_at = latest;
      patch.engaged_at = row.engaged_at || latest;
      patch.closed_at = latest;
    } else if (new Date(row.last_message_at) < latest) {
      patch.last_message_at = latest;
    }
    if (Object.keys(patch).length) await this.update(id, patch);
  }

  /**
   * O nome que o provedor deu ao contato na agenda do app (B5): preenche o nome de
   * exibição de uma conversa que JÁ EXISTE e ainda não tem nome. Nunca cria
   * conversa, nunca troca um nome que já esteja lá (o do operador ou o do cliente).
   *
   * @returns {Promise<'named'|'has_name'|'no_conversation'>}
   */
  static async fillNameFromContact(accountId, phone, name) {
    const conversation = (await this.getByThread(accountId, `${phone}@s.whatsapp.net`))
      || (await this.getByPhoneSpelling(accountId, phone));
    if (!conversation) return 'no_conversation';
    if (conversation.push_name) return 'has_name';
    await this.update(conversation.id, { push_name: name });
    return 'named';
  }

  static async update(id, patch) {
    await tdb('wa_conversations')
      .where({ id })
      .update({ ...patch, updated_at: new Date() });
    return this.getById(id);
  }

  /**
   * Encerra SÓ se ainda está aberta: `UPDATE ... WHERE closed_at IS NULL`.
   * Devolve a conversa quando esta chamada foi a que encerrou e `null` quando
   * outra chegou antes (duplo clique, dois atendentes). Quem recebe `null` não
   * grava nota, não manda pesquisa nem convite: o encerramento já foi de outro.
   */
  static async closeIfOpen(id, patch) {
    const changed = await tdb('wa_conversations')
      .where({ id })
      .whereNull('closed_at')
      .update({ ...patch, updated_at: new Date() });
    return Number(changed) > 0 ? this.getById(id) : null;
  }

  /**
   * `%` e `_` são os curingas do LIKE. Antes eram tirados do termo, e quem
   * buscava `joao_silva` (um login PPPoE comum) procurava `joaosilva` e não
   * achava. Agora são escapados com `!` — o mesmo escape de
   * `BillingCharge.bySupersededGatewayId`, que os três bancos aceitam igual;
   * a barra invertida não serve porque o MySQL a interpreta dentro do
   * literal `'\'`. Todo `like ?` que recebe este termo leva `LIKE_ESCAPE`.
   */
  static likeTerm(term) {
    return String(term ?? '').trim().toLowerCase().replace(/[!%_]/g, (c) => `!${c}`);
  }

  static LIKE_ESCAPE = "escape '!'";

  /** A partir de quantos caracteres a busca procura também o nome do assinante. */
  static CLIENT_NAME_MIN = 2;

  /**
   * The inbox page.
   *
   * `status` picks which pile: the open threads, the filed ones, or both.
   * `search` matches the two columns the thread carries itself — the pushed
   * WhatsApp name and the contract — plus the phone, which is compared as
   * digits because that is how it is stored. The subscriber's name lives in
   * `sgp_links`, so the caller resolves it to `searchContracts` in one batched
   * query and hands the result down; matching it here would mean a join per row.
   */
  /** Quantas conversas abertas têm mensagem não lida (conversas, não mensagens). */
  static async countUnread() {
    const waiting = await this.awaitingOperatorIds();
    const [row] = await tdb('wa_conversations')
      .where('is_group', false)
      .whereNull('closed_at')
      .where((q) => this.unreadOrWaiting(q, waiting))
      .count({ total: '*' });
    return Number(row?.total || 0);
  }

  /**
   * "Não lidas": mensagem ainda não aberta OU cliente esperando resposta de
   * atendente. O mesmo recorte serve ao selo e à lista, para os dois nunca
   * divergirem.
   */
  static unreadOrWaiting(query, waitingIds) {
    query.where('unread_count', '>', 0);
    if (waitingIds.length > 0) query.orWhereIn('id', waitingIds);
    return query;
  }

  /**
   * Restringe uma consulta de SAÍDAS às que valem como resposta: as que saíram.
   * A recusada (`failed`) nunca vale; a que está na fila ou no meio do envio
   * (`queued`/`sending`) vale só enquanto é recente (`CARENCIA_DA_FILA_MS`) —
   * com o número desconectado ela fica lá para sempre, e a conversa não pode
   * sair de "Não lidas" por causa de uma resposta que o cliente não recebeu.
   * `delivery_status` nulo (eco do celular) sempre vale.
   */
  static naoFalhou(query, { now = new Date() } = {}) {
    const recente = new Date(now.getTime() - CARENCIA_DA_FILA_MS);
    return query.where((q) => q
      .whereNull('delivery_status')
      .orWhereNotIn('delivery_status', [...NAO_SAIU])
      .orWhere((fila) => fila.whereIn('delivery_status', ['queued', 'sending']).where('created_at', '>=', recente)));
  }

  /**
   * Conversas abertas (de cliente) cuja ÚLTIMA mensagem do cliente é mais nova
   * que a última resposta de atendente (`source = 'operator'`, painel ou
   * celular): o cliente falou e ninguém de gente respondeu. Resposta do bot,
   * cobrança, campanha, alerta e nota interna não contam — nem a resposta que
   * não saiu (`naoFalhou`). Só os últimos 30 dias e no máximo 1000 conversas,
   * para a consulta ficar barata.
   */
  static async awaitingOperatorIds({ days = 30, max = 1000, now = new Date() } = {}) {
    const desde = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    const candidatas = await tdb('wa_conversations')
      .where('is_group', false)
      .whereNull('closed_at')
      .where('last_inbound_at', '>=', desde)
      .orderBy('last_inbound_at', 'desc')
      .limit(max)
      .pluck('id');
    const esperando = [];
    const LOTE = 400;
    for (let i = 0; i < candidatas.length; i += LOTE) {
      const ids = candidatas.slice(i, i + LOTE);
      // eslint-disable-next-line no-await-in-loop -- lotes para não estourar o IN
      const entradas = await tdb('wa_messages')
        .whereIn('conversation_id', ids).where({ direction: 'in', is_note: false })
        .groupBy('conversation_id').select('conversation_id').max({ ultima: 'id' });
      if (entradas.length === 0) continue;
      // eslint-disable-next-line no-await-in-loop
      const respostas = new Map((await this.naoFalhou(tdb('wa_messages')
        .whereIn('conversation_id', entradas.map((r) => r.conversation_id))
        .where({ direction: 'out', is_note: false, source: 'operator' }), { now })
        .groupBy('conversation_id').select('conversation_id').max({ ultima: 'id' }))
        .map((r) => [Number(r.conversation_id), Number(r.ultima)]));
      for (const r of entradas) {
        if (Number(r.ultima) > (respostas.get(Number(r.conversation_id)) ?? 0)) esperando.push(Number(r.conversation_id));
      }
    }
    return esperando;
  }

  static async listRecent({
    limit = 50, offset = 0, status = 'open', search = '', searchContracts = [], searchContactIds = [], assignee = null, tagId = null, unread = false,
    searchClientName = false
  } = {}) {
    const query = tdb('wa_conversations');

    // Grupos moram só na aba "Grupos"; nas outras pilhas e nas contagens só
    // entra cliente. A busca por nome ou telefone acha os dois.
    if (status === 'groups') query.where('is_group', true);
    else if (!String(search ?? '').trim()) query.where('is_group', false);

    // "Não lidas": conversas abertas com mensagem ainda não aberta, ou com o
    // cliente esperando resposta de atendente.
    if (unread) {
      const waiting = await this.awaitingOperatorIds();
      query.whereNull('closed_at').where((q) => this.unreadOrWaiting(q, waiting));
    }

    // Uma etiqueta: subconsulta no vínculo, também escopada, e não junção.
    if (tagId) {
      query.whereIn('id', tdb('wa_conversation_tags').where({ tag_id: tagId }).select('conversation_id'));
    }

    // "Minhas" e "Sem atendente": um recorte por cima de qualquer pilha.
    if (assignee === 'unassigned') query.whereNull('assigned_user_id');
    else if (assignee?.userId) query.where('assigned_user_id', assignee.userId);

    const raw = String(search ?? '').trim();

    if (status === 'groups') { /* só o recorte de grupo, acima */ } else if (status === 'closed') query.whereNotNull('closed_at');
    else if (status === 'noreply') query.whereNull('closed_at').whereNull('engaged_at');
    else if (status !== 'all') {
      query.whereNull('closed_at');
      // "Abertas" é onde há gente dos dois lados. A conversa que só recebeu
      // envio automático mora em "Sem resposta" — mas uma busca pelo nome ou
      // pelo telefone a encontra daqui também, porque quem procura um cliente
      // não sabe, nem precisa saber, em qual das duas pilhas ele está.
      if (!raw) query.whereNotNull('engaged_at');
    }

    const term = this.likeTerm(raw);
    if (raw) {
      const like = `%${term}%`;
      const digits = term.replace(/\D/g, '');
      query.where((match) => {
        // The operator typed something, but only blanks: no searchable text
        // left behind. Falling through to "no filter" would hand back the
        // whole inbox under a search term, and every row of it would read as
        // a match.
        if (!term) {
          match.whereRaw('1 = 0');
          return;
        }
        match
          .whereRaw(`lower(push_name) like ? ${this.LIKE_ESCAPE}`, [like])
          .orWhereRaw(`lower(contract) like ? ${this.LIKE_ESCAPE}`, [like]);
        // Stored as digits only, so what the operator typed has to be reduced
        // the same way: "(93) 98111-0001" and 5593981110001 are one number
        // written twice, and only one of the two spellings is in the column.
        if (digits) match.orWhere('wa_phone_e164', 'like', `%${digits}%`);
        if (searchContracts.length > 0) match.orWhereIn('contract', searchContracts);
        // A client with no contract is bound by row, so a name search reaches
        // their thread through `sgp_contact_id`.
        if (searchContactIds.length > 0) match.orWhereIn('sgp_contact_id', searchContactIds);
        // O nome do assinante, por SUBCONSULTA: a lista de contratos que casam
        // ia e voltava do banco como um `IN (...)` sem teto, e "a" casava a base
        // inteira. Escopadas como a de etiquetas, e só a partir de 2 caracteres.
        if (searchClientName && raw.length >= WaConversation.CLIENT_NAME_MIN) {
          const nome = (tabela) => tdb(tabela).whereRaw(`lower(client_name) like ? ${this.LIKE_ESCAPE}`, [like]);
          match
            .orWhereIn('contract', nome('sgp_links').whereNotNull('contract').select('contract'))
            .orWhereIn('contract', nome('sgp_contacts').whereNotNull('contract').select('contract'))
            // O cliente sem contrato é vinculado pela linha (`sgp_contact_id`).
            .orWhereIn('sgp_contact_id', nome('sgp_contacts').whereNull('contract').select('id'));
        }
      });
    }

    // A conversa que ainda não tem mensagem (`last_message_at` nulo: aberta pelo
    // painel, ou só com histórico por vir) entra pela data de criação — no
    // Postgres o nulo ia para o TOPO da lista, nos outros para o fim. O id
    // desempata: com a mesma hora, a ordem mudava de uma página para a outra.
    return query
      .orderByRaw('coalesce(last_message_at, created_at) desc, id desc')
      .limit(limit)
      .offset(offset);
  }
}

export default WaConversation;
