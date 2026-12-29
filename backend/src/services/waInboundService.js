import { getDb, isUniqueViolation, tinsertReturningId } from '../config/database.js';
import WaConversation from '../models/WaConversation.js';
import WaMessage from '../models/WaMessage.js';
import WaOptOut from '../models/WaOptOut.js';
import WhatsAppAccount from '../models/WhatsAppAccount.js';
import { EVENTOS } from '../utils/wa/waEventos.js';
import { readMetaError, readQr, readStatus } from '../utils/wa/evolutionApi.js';
import { classificarJid, telefoneDoJid } from '../utils/wa/waJid.js';
import { lerFalhaDeEnvio, lerRecibo } from '../utils/wa/waRecibo.js';
import { pedeSaida } from '../utils/wa/waOptOutTexto.js';
import WaMediaService, { descreverMidia, desembrulhar } from './waMediaService.js';
import { resumoSemTexto } from '../utils/wa/waSemTexto.js';
import WaBotService from './waBotService.js';
import WaAiService from './waAiService.js';
import WaSatisfactionService from './waSatisfactionService.js';
import WaAssignmentService from './waAssignmentService.js';
import WaConversationService from './waConversationService.js';
import WaDunningService, { pareceComprovante } from './waDunningService.js';
import WaMarketingOptOutService from './waMarketingOptOutService.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from '../config/paths.js';
import PushService from './pushService.js';
import WhatsAppConfigService from './whatsappConfigService.js';
import WaInboundQueue from './waInboundQueue.js';
import WaGroupService, { GROUP_JID } from './waGroupService.js';

/**
 * Os quatro tratadores do webhook de entrada.
 *
 * TUDO aqui devolve um resultado, nunca um 4xx, quando o evento é reconhecido —
 * inclusive o que ignoramos de propósito. Os dois servidores Evolution reenviam
 * em não-2xx, então recusar uma mensagem de grupo, que nunca vamos querer, viraria
 * o mesmo grupo batendo na porta para sempre.
 *
 * E tudo que chega é hostil por definição: o webhook é público por padrão de
 * navegador, e sua única credencial é um token na URL. Todo campo que vira
 * coluna passa por corte de tamanho aqui, antes do banco — MySQL trunca em
 * silêncio no modo permissivo, Postgres levanta erro, e nenhum dos dois é o
 * comportamento que queremos descobrir em produção.
 */

/** Tetos. Cada um espelha a coluna correspondente em `config/migrations.js`. */
const MAX = Object.freeze({
  // `body` é TEXT, mas um corpo de megabytes num evento forjado não tem uso
  // legítimo: o WhatsApp limita texto a 65.536 e legenda a 1.024.
  body: 8192,
  externalId: 128,
  threadId: 128,
  phone: 24,
  lid: 32,
  pushName: 120,
  // `qr_code` é TEXT e o QR real tem alguns KB; o teto existe só para que um
  // evento forjado não engorde a linha da conta.
  qr: 100_000,
  // Um `messages.upsert` do Baileys pode trazer um lote. Cinquenta cobre
  // qualquer sincronização real e limita o custo de um lote fabricado.
  lote: 50,
  recibos: 200
});

/**
 * Onde cada sabor põe o texto. O `conversation` cru e o `extendedTextMessage`
 * (que é o que chega quando a mensagem tem link, citação ou menção) cobrem a
 * esmagadora maioria; o resto existe para que um clique em botão não vire uma
 * mensagem vazia no painel.
 */
function textoDaMensagem(mensagem, profundidade = 0) {
  if (!mensagem || typeof mensagem !== 'object' || profundidade > 4) return '';
  if (typeof mensagem.conversation === 'string') return mensagem.conversation;
  if (typeof mensagem.extendedTextMessage?.text === 'string') return mensagem.extendedTextMessage.text;

  for (const envelope of ['ephemeralMessage', 'viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension', 'documentWithCaptionMessage', 'editedMessage']) {
    const dentro = mensagem[envelope];
    if (dentro && typeof dentro === 'object' && dentro.message) {
      const achado = textoDaMensagem(dentro.message, profundidade + 1);
      if (achado) return achado;
    }
  }

  for (const no of ['imageMessage', 'videoMessage', 'documentMessage', 'audioMessage']) {
    if (typeof mensagem[no]?.caption === 'string') return mensagem[no].caption;
  }
  if (typeof mensagem.buttonsResponseMessage?.selectedDisplayText === 'string') {
    return mensagem.buttonsResponseMessage.selectedDisplayText;
  }
  if (typeof mensagem.templateButtonReplyMessage?.selectedDisplayText === 'string') {
    return mensagem.templateButtonReplyMessage.selectedDisplayText;
  }
  if (typeof mensagem.listResponseMessage?.title === 'string') return mensagem.listResponseMessage.title;
  // A resposta de botão no formato da própria Meta, quando o servidor a repassa
  // sem converter: `button.text` no modelo, `interactive.button_reply` no
  // botão interativo.
  if (typeof mensagem.button?.text === 'string') return mensagem.button.text;
  if (typeof mensagem.interactive?.button_reply?.title === 'string') return mensagem.interactive.button_reply.title;
  if (typeof mensagem.interactiveResponseMessage?.body?.text === 'string') return mensagem.interactiveResponseMessage.body.text;
  return '';
}

/**
 * Se a mensagem é o toque num botão — a resposta rápida de um modelo, como o
 * "Parar promoções" que a Meta põe nos modelos de MARKETING.
 *
 * Cada sabor diz isso de um jeito: o Baileys pelo nó da resposta, o Evolution
 * da API oficial pelo `messageType` que ele mesmo escreve ao converter o
 * evento da Meta, e a Meta crua pelo `button`/`interactive`. O texto já foi
 * lido por `textoDaMensagem`; aqui só se pergunta de onde ele veio.
 */
function ehRespostaDeBotao(dados, mensagem) {
  const tipo = String(dados?.messageType ?? '');
  if (['buttonMessage', 'buttonsResponseMessage', 'templateButtonReplyMessage', 'interactiveMessage', 'interactiveResponseMessage'].includes(tipo)) {
    return true;
  }
  if (!mensagem || typeof mensagem !== 'object') return false;
  return Boolean(mensagem.buttonsResponseMessage || mensagem.templateButtonReplyMessage
    || mensagem.interactiveResponseMessage || mensagem.button || mensagem.interactive);
}

function cortar(valor, teto) {
  const texto = typeof valor === 'string' ? valor : String(valor ?? '');
  return texto.slice(0, teto);
}

/**
 * Quando a mensagem ecoada saiu, segundo o servidor: segundos (v2) ou texto ISO (GO).
 * Ilegível vale a hora da chegada. Só a adoção do eco usa isto.
 */
function horaDoEco(carimbo) {
  const numero = Number(carimbo);
  if (Number.isFinite(numero) && numero > 0) return new Date(numero > 1e12 ? numero : numero * 1000);
  const data = new Date(typeof carimbo === 'string' ? carimbo : NaN);
  return Number.isNaN(data.getTime()) ? new Date() : data;
}

/**
 * O que um `protocolMessage` é para o painel.
 *
 * - `null`: não é um (mensagem comum), ou é o "apagou para todos" (`REVOKE`),
 *   que segue como balão.
 * - `{ tipo: 'edit', originalId, novo, timestampMs }`: a edição de uma mensagem
 *   já enviada. Chega como `editedMessage.message.protocolMessage.editedMessage`
 *   ou direto como `protocolMessage { type: MESSAGE_EDIT | 14 }`; `novo` é a
 *   mensagem com o texto novo (ou null quando o servidor não a mandou).
 * - `{ tipo: 'outro' }`: os demais avisos de protocolo (temporárias ligadas,
 *   sincronização de histórico, chaves): não são mensagem de ninguém.
 */
function lerProtocolo(mensagem) {
  const alvo = desembrulhar(mensagem);
  const p = alvo && typeof alvo === 'object' ? alvo.protocolMessage : null;
  if (!p || typeof p !== 'object') return null;
  if (p.type === 0 || p.type === 'REVOKE') return null;
  const novo = p.editedMessage && typeof p.editedMessage === 'object' ? p.editedMessage : null;
  if (p.type === 14 || p.type === 'MESSAGE_EDIT' || novo) {
    return {
      tipo: 'edit',
      originalId: typeof p.key?.id === 'string' ? p.key.id.trim() : '',
      novo,
      timestampMs: p.timestampMs ?? null
    };
  }
  return { tipo: 'outro' };
}

/** 2009-01-01: antes disso não existia WhatsApp, e um carimbo assim é lixo. */
const EDICAO_MIN_MS = Date.UTC(2009, 0, 1);
/** Quanto o relógio de quem editou pode estar adiantado. */
const EDICAO_FOLGA_MS = 5 * 60 * 1000;

/**
 * Quando a edição foi feita, em SEGUNDOS inteiros (o TIMESTAMP do MySQL não
 * guarda milissegundos, e a comparação "mais nova que a última" tem que dar o
 * mesmo nos três bancos). O carimbo é o do evento: `protocolMessage.timestampMs`
 * e, na falta, `messageTimestamp`/`Info.Timestamp`. Ausente, ilegível ou fora
 * de 2009..agora+5 min vale a hora da chegada.
 */
function carimboDaEdicao({ protocolo, dados, info, agora = new Date() }) {
  const emSegundos = (ms) => new Date(Math.floor(ms / 1000) * 1000);
  const ler = (cru) => {
    if (cru && typeof cru === 'object') cru = cru.low ?? cru.toString?.();
    const numero = Number(cru);
    if (Number.isFinite(numero) && numero > 0) return numero > 1e11 ? numero : numero * 1000;
    const data = typeof cru === 'string' ? new Date(cru).getTime() : NaN;
    return Number.isNaN(data) ? null : data;
  };
  for (const cru of [protocolo?.timestampMs, dados?.messageTimestamp, info?.Timestamp]) {
    const ms = ler(cru);
    if (ms !== null && ms >= EDICAO_MIN_MS && ms <= agora.getTime() + EDICAO_FOLGA_MS) return emSegundos(ms);
  }
  return emSegundos(agora.getTime());
}

/**
 * Reação e "apagou a mensagem": viram balão, mas não são o cliente falando.
 * Não reabrem conversa, não somam não lida e não acordam bot, fila nem push.
 */
function ehSoSinal(mensagem) {
  const alvo = desembrulhar(mensagem);
  if (!alvo || typeof alvo !== 'object') return false;
  if (alvo.reactionMessage && typeof alvo.reactionMessage === 'object') return true;
  const p = alvo.protocolMessage;
  return Boolean(p && typeof p === 'object' && (p.type === 0 || p.type === 'REVOKE'));
}

/**
 * A parte que o webhook devolve quando algo dá errado no meio.
 * `skipped` é o único observável desta rota: sem ele, um evento descartado e um
 * evento gravado respondem o mesmo 200 mudo — que foi exatamente como o sistema
 * de origem passou dezesseis dias sem recibo nenhum e ninguém notou.
 */
const pular = (motivo) => ({ handled: false, skipped: motivo });

// ────────────────────────────────────────────────────────────────────
// qrcode_updated
// ────────────────────────────────────────────────────────────────────

async function tratarQr(account, body) {
  const { qr } = readQr(body?.data ?? body);
  if (!qr) return pular('no_qr');
  await WhatsAppAccount.update(account.id, {
    qr_code: cortar(qr, MAX.qr),
    qr_updated_at: new Date(),
    // Ter QR na tela é, por definição, estar no meio do pareamento. Uma
    // instância `pending` que começou a emitir QR já saiu do lugar.
    status: 'connecting'
  });
  return { handled: true };
}

// ────────────────────────────────────────────────────────────────────
// connection_update
// ────────────────────────────────────────────────────────────────────

/**
 * O GO quebra "conexão" em cinco eventos e às vezes manda o `data` vazio —
 * `canonicalizarEvento` colapsa os cinco num nome só, e nesse caso o estado só
 * existe no nome cru. Ler o `data` primeiro e cair para o nome é o que evita
 * um `Connected` de corpo vazio ser lido como `disconnected` por
 * `readStatus('go', {})`, que é o padrão dele.
 */
const ESTADO_POR_NOME = Object.freeze({
  connected: 'connected',
  pairsuccess: 'connected',
  connecting: 'connecting',
  loggedout: 'disconnected',
  disconnected: 'disconnected',
  connectfailure: 'disconnected',
  temporaryban: 'disconnected'
});

function estadoDaConexao(flavor, body) {
  const data = body?.data && typeof body.data === 'object' ? body.data : {};
  const carregaEstado = flavor === 'go'
    ? ['Connected', 'connected', 'LoggedIn', 'loggedIn'].some((k) => k in data)
    : true;
  const lido = carregaEstado ? readStatus(flavor, data) : null;
  if (lido) return lido;
  const cru = String(body?.event ?? body?.Event ?? '').toLowerCase().replace(/[.\s_-]/g, '');
  return ESTADO_POR_NOME[cru] ?? null;
}

/**
 * O número pareado, quando o evento o carrega. Cada servidor o chama de um
 * jeito, e a maioria dos `connection_update` não o traz de jeito nenhum — daí
 * a lista, e daí não ser erro não achar.
 */
function telefonePareado(body) {
  const data = body?.data && typeof body.data === 'object' ? body.data : {};
  const instancia = data.instance && typeof data.instance === 'object' ? data.instance : {};
  const candidatos = [
    data.jid, data.JID, data.wuid, data.owner, data.ownerJid,
    data.me?.id, data.me?.jid, instancia.owner, instancia.ownerJid, instancia.wuid
  ];
  for (const cru of candidatos) {
    if (typeof cru !== 'string' || !cru) continue;
    const fone = telefoneDoJid(cru);
    if (fone && fone.length <= MAX.phone) return fone;
  }
  return '';
}

async function tratarConexao(account, body) {
  const status = estadoDaConexao(account.flavor, body);
  const fone = telefonePareado(body);
  if (!status && !fone) return pular('no_state');

  const patch = {};
  if (status) patch.status = status;
  if (fone) patch.phone_e164 = fone;
  if (status === 'connected') {
    patch.last_seen_at = new Date();
    // O QR de uma sessão já pareada não abre mais nada. Deixá-lo na linha faria
    // a tela oferecer um código morto para ler.
    patch.qr_code = null;
    patch.qr_updated_at = null;
    patch.last_error = null;
  }
  await WhatsAppAccount.update(account.id, patch);
  return { handled: true, status: status ?? account.status };
}

// ────────────────────────────────────────────────────────────────────
// messages_upsert
// ────────────────────────────────────────────────────────────────────

/**
 * Telefone e LID do contato — os dois podem existir, e nenhum é garantido.
 *
 * A ARMADILHA, e a razão de `fromMe` entrar aqui: numa mensagem que o PROVEDOR
 * mandou, `key.senderPn` e `Info.SenderAlt` são o número DELE, não o do
 * cliente. Lê-los sem olhar o `fromMe` grava o telefone do provedor como
 * identidade da conversa do cliente, e a partir daí toda cobrança daquele fio
 * sai para o próprio provedor.
 */
function identidades({ enderecoCru, chave, info, fromMe }) {
  const candidatos = [enderecoCru, chave.remoteJidAlt, info.ChatAlt];
  if (!fromMe) candidatos.push(chave.senderPn, info.SenderAlt);

  let waPhone = '';
  let waLid = '';
  for (const cru of candidatos) {
    if (typeof cru !== 'string' || !cru.trim()) continue;
    const classe = classificarJid(cru);
    if (!classe.valor) continue;
    if (classe.tipo === 'phone' && !waPhone && classe.valor.length <= MAX.phone) waPhone = classe.valor;
    if (classe.tipo === 'lid' && !waLid && classe.valor.length <= MAX.lid) waLid = classe.valor;
  }
  return { waPhone, waLid };
}

/**
 * O pushName só é nome quando é nome.
 *
 * O Evolution GO manda o próprio identificador nesse campo quando o contato não
 * tem nome público. Gravá-lo põe quinze dígitos onde vai o nome do cliente — foi
 * assim que a lista de conversas do sistema de origem virou uma coluna de
 * números em 16 das 50 linhas.
 */
function nomeExibido(bruto, waPhone, waLid) {
  const nome = cortar(String(bruto ?? '').trim(), MAX.pushName);
  if (!nome) return '';
  const digitos = nome.replace(/\D/g, '');
  if (digitos && (digitos === waPhone || digitos === waLid)) return '';
  return nome;
}

/**
 * As mensagens que estão sendo gravadas AGORA, por provedor + direção + id.
 *
 * A reentrega do mesmo evento pode chegar com a primeira ainda em curso — uma
 * mídia grande demora mais para baixar do que o Evolution espera pela resposta.
 * A checagem de duplicata ainda não vê linha nenhuma, e a segunda passagem
 * baixava o mesmo arquivo de novo, em paralelo, para perder no índice único.
 * Com a trava a segunda espera a primeira e responde duplicata sem baixar; se
 * a primeira falhar, a segunda falha junto (500) e o servidor reentrega depois.
 *
 * Em memória, por processo: é uma economia, não a deduplicação — essa continua
 * sendo o índice único.
 */
const emCurso = new Map();

async function gravarMensagem(account, item) {
  const chave = item?.key && typeof item.key === 'object' ? item.key : {};
  const info = item?.Info && typeof item.Info === 'object' ? item.Info : {};
  const id = String(chave.id ?? info.ID ?? '').trim();
  if (!id || id.length > MAX.externalId) return gravarMensagemSemTrava(account, item);
  const direcao = chave.fromMe === true || info.IsFromMe === true ? 'out' : 'in';
  const trava = `${Number(account?.tenant_id) || 0}:${direcao}:${id}`;
  const primeira = emCurso.get(trava);
  if (primeira) {
    // Rejeita se a primeira rejeitou: quem reentregou recebe o mesmo 500.
    const resultado = await primeira;
    return resultado?.handled ? { handled: true, duplicate: true, inProgress: true } : resultado;
  }
  const promessa = gravarMensagemSemTrava(account, item);
  emCurso.set(trava, promessa);
  try {
    return await promessa;
  } finally {
    emCurso.delete(trava);
  }
}

async function gravarMensagemSemTrava(account, item) {
  const dados = item && typeof item === 'object' ? item : {};
  const chave = dados.key && typeof dados.key === 'object' ? dados.key : {};
  const info = dados.Info && typeof dados.Info === 'object' ? dados.Info : {};
  const fromMe = chave.fromMe === true || info.IsFromMe === true;

  // 1. O endereço, e o que fazemos com o que ele não é.
  const enderecoCru = typeof chave.remoteJid === 'string' ? chave.remoteJid : (typeof info.Chat === 'string' ? info.Chat : '');
  const endereco = classificarJid(enderecoCru);
  // Grupo: ignorado, a não ser que o provedor tenha ligado "Mostrar grupos" e o
  // endereço seja mesmo o de um grupo (dígitos e hífen, domínio g.us).
  const grupoJid = String(enderecoCru).trim().toLowerCase();
  const ehGrupo = endereco.tipo === 'grupo' || info.IsGroup === true;
  if (ehGrupo && !(GROUP_JID.test(grupoJid) && (await WhatsAppConfigService.getConfig()).showGroups === true)) return pular('group');
  if (endereco.tipo === 'broadcast') return pular('broadcast');
  // Domínio novo: melhor perder a mensagem do que gravar a parte local como se
  // fosse telefone, que é o defeito que `waJid.js` existe para não repetir.
  if (endereco.tipo === 'desconhecido') return pular('unknown_domain');
  if (!endereco.valor || endereco.valor.length > MAX.lid) return pular('no_address');

  // 2. As duas identidades possíveis.
  const { waPhone, waLid } = ehGrupo ? { waPhone: '', waLid: '' } : identidades({ enderecoCru, chave, info, fromMe });
  if (!ehGrupo && !waPhone && !waLid) return pular('no_identity');

  const externalId = cortar(String(chave.id ?? info.ID ?? '').trim(), MAX.externalId + 1);
  if (!externalId) return pular('no_external_id');
  // Truncar um id externo casaria duas mensagens diferentes na mesma linha, o
  // que é pior que perder uma. Nenhum dos dois servidores emite id tão longo.
  if (externalId.length > MAX.externalId) return pular('external_id_too_long');

  // O fio é identificado pela forma canônica, não pelo JID cru: uma sessão de
  // WhatsApp Web acrescenta sufixo de device (`:22`) e abriria uma segunda
  // conversa com a mesma pessoa.
  const threadId = ehGrupo ? grupoJid : cortar(`${endereco.valor}@${endereco.dominio || 's.whatsapp.net'}`, MAX.threadId);

  let mensagem = dados.message ?? dados.Message ?? null;
  // Sem conteúdo nenhum (o servidor não conseguiu decifrar, ou é só um aviso):
  // não há o que mostrar, e uma linha vazia viraria um balão "Anexo".
  if (!mensagem || typeof mensagem !== 'object') return pular('no_message');
  const direction = fromMe ? 'out' : 'in';

  // Redelivery é rotina nos dois servidores. Sair aqui evita baixar o mesmo
  // anexo de novo; a corrida que escapar é pega pelo índice único, abaixo.
  // Duplicata é a linha com este id numa conversa DESTE número: o id é o mesmo
  // nas duas pontas, e a mensagem que outro número do provedor mandou para este
  // já tem linha lá (de saída) sem ser reentrega daqui.
  if (await WaMessage.getByExternalId(externalId, { accountId: account.id })) return { handled: true, duplicate: true };
  // O mesmo id e a mesma direção em OUTRO número do provedor (os dois no mesmo
  // grupo, por exemplo): o índice único `(tenant_id, external_id, direction)`
  // recusaria o insert. Sai antes de criar conversa e de baixar mídia.
  if (await WaMessage.getByExternalId(externalId, { direction })) {
    console.warn(`[wa] mensagem ${JSON.stringify(externalId)} já está gravada em outro número deste provedor; ignorada na conta ${Number(account.id) || 0}`);
    return pular('external_id_in_other_account');
  }

  // 3. e 4. A conversa.
  // Numa mensagem NOSSA o pushName é o perfil da empresa, nunca o do contato.
  const pushName = fromMe || ehGrupo ? '' : nomeExibido(dados.pushName ?? info.PushName, waPhone, waLid);
  // Em grupo: quem escreveu. O telefone sai do `participant` (ou do alternativo,
  // quando o servidor entrega LID); o nome é o que a pessoa usa no WhatsApp.
  let autor = { nome: null, telefone: null };
  if (ehGrupo) {
    let telefone = '';
    for (const cru of [chave.participantAlt, chave.participantPn, chave.participant, info.SenderAlt, info.Sender]) {
      const classe = classificarJid(typeof cru === 'string' ? cru : '');
      if (classe.tipo === 'phone' && classe.valor && classe.valor.length <= MAX.phone) { telefone = classe.valor; break; }
    }
    autor = {
      nome: fromMe ? null : (nomeExibido(dados.pushName ?? info.PushName, telefone, '') || null),
      telefone: fromMe ? null : (telefone || null)
    };
  }

  // 4a. Avisos de protocolo. A edição troca o corpo da mensagem original, sem
  // balão novo e sem criar conversa; os demais (menos o "apagou", que segue
  // como balão) não são mensagem de ninguém.
  const protocolo = lerProtocolo(mensagem);
  if (protocolo?.tipo === 'outro') return pular('protocol_message');
  if (protocolo?.tipo === 'edit') {
    const idOriginal = protocolo.originalId && protocolo.originalId.length <= MAX.externalId ? protocolo.originalId : '';
    // Só edita quem escreveu: a original tem que ter a MESMA direção do evento.
    const original = idOriginal ? await WaMessage.getByExternalId(idOriginal, { direction }) : null;
    if (original) {
      // E tem que ser da MESMA conversa de onde a edição veio. O id da original
      // vem dentro do evento, e sem isto qualquer contato trocaria o texto de
      // uma mensagem de outro, bastando saber (ou adivinhar) o id.
      const daqui = await WaConversation.find({ accountId: account.id, externalThreadId: threadId, waPhone, waLid, isGroup: ehGrupo });
      if (!daqui || Number(daqui.id) !== Number(original.conversation_id) || original.is_note) return pular('edit_mismatch');
      // Em grupo a conversa é de todos: só o participante que escreveu edita.
      // Quem chega só por LID (sem telefone) não tem como provar que é ele.
      if (ehGrupo && !fromMe && (!autor.telefone || autor.telefone !== original.sender_phone)) return pular('edit_mismatch');
      const novoTexto = cortar(textoDaMensagem(protocolo.novo), MAX.body);
      if (!novoTexto) return { handled: true, edited: false, messageId: original.id };
      const aplicada = await WaMessage.applyEdit(original.id, {
        body: novoTexto,
        editedAt: carimboDaEdicao({ protocolo, dados, info, agora: new Date() })
      });
      return aplicada
        ? { handled: true, edited: true, messageId: original.id }
        // Uma edição mais antiga (ou a mesma) reentregue depois da mais nova.
        : { handled: true, edited: false, stale: true, messageId: original.id };
    }
    // O id existe, mas só na outra direção: alguém "editando" o que não escreveu.
    if (idOriginal && await WaMessage.getByExternalId(idOriginal)) return pular('edit_mismatch');
    // A original não está aqui (chegou antes de o número ser conectado): o
    // texto novo entra como mensagem comum, para o atendente não perdê-lo.
    if (!protocolo.novo) return pular('protocol_message');
    mensagem = protocolo.novo;
  }
  // Reação e "apagou": balão, sem efeito nenhum sobre o estado da conversa.
  const soSinal = ehSoSinal(mensagem);

  const conversation = await WaConversation.ensure({
    accountId: account.id,
    externalThreadId: threadId,
    waPhone,
    waLid,
    pushName,
    isGroup: ehGrupo
  });
  // O nome do grupo vem do servidor, na primeira mensagem, sem esperar.
  if (ehGrupo && !conversation.group_name) void WaGroupService.fetchName(account, conversation);

  const texto = cortar(textoDaMensagem(mensagem), MAX.body);

  // 5a. O eco de uma mensagem que saiu DAQUI adota a linha que já existe.
  //
  // Antes do anexo de propósito: o eco de uma mídia que o painel mandou traria
  // os mesmos bytes de volta, e baixá-los seria uma segunda cópia no disco de
  // um arquivo que já está lá, apontado pela linha que estamos adotando.
  if (fromMe) {
    const midiaDoEco = descreverMidia(mensagem);
    const adotada = await WaMessage.adoptEcho({
      conversationId: conversation.id,
      body: texto || null,
      externalId,
      hasMedia: Boolean(midiaDoEco),
      fileName: midiaDoEco?.fileName || '',
      kind: midiaDoEco?.tipo || '',
      echoedAt: horaDoEco(dados?.messageTimestamp ?? info?.Timestamp)
    });
    if (adotada) return { handled: true, adopted: true, messageId: adotada };
  }

  // 6. O anexo. Nunca levanta: sem bytes a mensagem entra sem anexo.
  const anexo = await WaMediaService.armazenar({
    account,
    conversationId: conversation.id,
    externalId,
    dados,
    mensagem
  });

  // 5. A linha.
  const agora = new Date();
  const linha = {
    conversation_id: conversation.id,
    direction,
    external_id: externalId,
    // Sem texto e sem anexo: reação, localização, contato, enquete ou uma
    // mídia que não deu para baixar. O balão diz o que foi, em vez de "Anexo".
    // Só o balão: bot, opt-out e pesquisa continuam lendo `texto`.
    body: texto || (anexo ? null : resumoSemTexto(desembrulhar(mensagem)) || null),
    is_note: false,
    // Uma mensagem que já saiu do celular do provedor está, no mínimo, enviada.
    // `applyReceipt` nunca anda para trás, então o ✓✓ que vier depois manda.
    delivery_status: fromMe ? 'sent' : null,
    sender_name: autor.nome,
    sender_phone: autor.telefone,
    // A hora é a da CHEGADA, não a `messageTimestamp` do evento. Um servidor que
    // reconecta despeja o histórico com carimbo antigo; ordenar por ele enterra
    // a mensagem nova no meio da conversa, onde ninguém a vê.
    created_at: agora,
    updated_at: agora,
    ...(anexo ?? {})
  };

  let messageId;
  try {

    // `tinsertReturningId`, nunca `insertReturningId`: `wa_messages` é tabela
    // escopada, e só a variante com `t` carimba o `tenant_id` da linha. A crua
    // deixa a coluna cair no DEFAULT que a migração 0012 pôs — o provedor #1 —
    // e o escopo aberto pelo webhook é simplesmente ignorado. Com um provedor
    // só as duas se comportam igual, que é por que isto passou despercebido:
    // com dois, TODA mensagem que chega no Evolution do provedor B é arquivada
    // no provedor A, aparece na caixa de entrada dele e some da do B.
    messageId = await tinsertReturningId('wa_messages', linha);
  } catch (error) {
    // O índice único de `(external_id, direction)` É a deduplicação. Uma
    // violação aqui significa que o evento chegou duas vezes — que é sucesso,
    // não falha: devolver erro faria o servidor reenviar o mesmo evento em laço.
    if (await WaMessage.getByExternalId(externalId, { accountId: account.id })) {
      // O evento chegou duas vezes. Os bytes desta passagem não têm linha que
      // os aponte — a primeira já gravou os dela —, então saem daqui.
      await descartarAnexoOrfao(anexo);
      return { handled: true, duplicate: true };
    }
    // A corrida com OUTRO número do provedor gravando o mesmo id e direção.
    if (isUniqueViolation(error) && await WaMessage.getByExternalId(externalId, { direction })) {
      await descartarAnexoOrfao(anexo);
      console.warn(`[wa] mensagem ${JSON.stringify(externalId)} já está gravada em outro número deste provedor; ignorada na conta ${Number(account.id) || 0}`);
      return pular('external_id_in_other_account');
    }
    // Qualquer outro erro: a linha não existe e o arquivo também não deve
    // existir. Ele foi escrito ANTES do insert porque o caminho dele é uma
    // coluna da linha, e essa ordem deixava bytes sem dono no caminho de erro.
    // Não eram poucos para sempre: o varredor de mídia só apaga o que está
    // ligado a uma linha, e a retenção padrão é 0 — nunca apaga —, então numa
    // instalação padrão esses arquivos ficavam no disco para sempre.
    await descartarAnexoOrfao(anexo);
    throw error;
  }

  // A partir daqui a mensagem EXISTE: o insert acima é a deduplicação, e um
  // reenvio do mesmo evento para na checagem lá em cima. O que falta — pesquisa,
  // bot, distribuição, push, IA — vai para a fila da conversa e roda DEPOIS da
  // resposta ao webhook (ver `waInboundQueue.js`): uma volta lenta do bot não
  // pode mais estourar o prazo do Evolution e provocar reentrega.
  //
  // A vaga na fila é tomada AGORA, antes de qualquer outro await, porque é a
  // ordem do insert que vale como ordem de chegada: dois eventos do mesmo
  // contato processados em paralelo ainda têm o bot respondendo na ordem em
  // que as mensagens foram gravadas. A tarefa espera `gravado` para começar —
  // o passo 7 abaixo roda antes da resposta e antes dela.
  // Se a conversa estava encerrada QUANDO esta mensagem chegou — antes de o
  // passo 8 reabri-la. É o que a pesquisa de satisfação precisa saber.
  if (soSinal) {
    // Reação ou "apagou a mensagem": o balão sobe a conversa na lista e mais
    // nada. Não é o cliente pedindo atendimento: não reabre a conversa
    // encerrada, não soma não lida, não mexe em `last_inbound_at`/`engaged_at`,
    // não libera o "sem enviar nada" e não acorda bot, distribuição, push ou IA.
    await WaConversation.update(conversation.id, { last_message_at: agora });
    return { handled: true, conversationId: conversation.id, direction: linha.direction };
  }

  const encerradaNaChegada = Boolean(conversation.closed_at);
  let liberar;
  const gravado = new Promise((resolve) => { liberar = resolve; });
  let seguir = false;
  WaInboundQueue.enqueue(account.tenant_id, conversation.id, async () => {
    await gravado;
    if (!seguir) return;
    // A linha de novo, e não a lida no `ensure`: a tarefa anterior da mesma
    // conversa pode ter acabado de vincular o contrato.
    const atual = (await WaConversation.getById(conversation.id)) ?? conversation;
    await depoisDeGravar({
      conversation: atual, encerradaNaChegada, dados, mensagem, texto, fromMe, anexo, messageId, direction: linha.direction, agora
    });
  });

  try {
    // 7. O pedido de saída, SÓ na entrada.
    // Um eco de saída com "sair" é o operador digitando no próprio celular; tratá-lo
    // como opt-out descadastraria o cliente por uma palavra que o provedor escreveu.
    if (!ehGrupo && !fromMe && pedeSaida(texto)) {
      await WaOptOut.record({
        waPhone,
        waLid,
        conversationId: conversation.id,
        origin: 'customer',
        reasonText: texto
      });
    }

    // O passo 8 vem para antes da resposta porque é só uma escrita e é o que
    // põe a conversa no topo da caixa de entrada: o operador vê a mensagem na
    // hora, mesmo com o bot de uma mensagem anterior ainda trabalhando.
    // 8. O topo da lista de conversas.
    const patch = { last_message_at: agora };
    // Gente dos dois lados: o cliente escreveu, ou o provedor respondeu pelo
    // próprio celular (o eco `fromMe`). Qualquer um dos dois tira a conversa de
    // "Sem resposta" e a põe em "Abertas".
    if (!conversation.engaged_at) patch.engaged_at = agora;
    if (!fromMe) {
      patch.last_inbound_at = agora;
      // Quem escreveu de novo reabre o próprio fio. Encerrar é arquivar, e um
      // arquivo não responde ninguém: sem isto, o cliente que volta a falar cai
      // fora da lista padrão do operador e vira invisível — que é exatamente o
      // contrário do que a lista existe para fazer. Só na ENTRADA: um eco de
      // saída é o operador digitando, e não é notícia do cliente.
      if (conversation.closed_at) patch.closed_at = null;
      // Quem escreve libera a conversa encerrada "sem enviar nada".
      if (conversation.no_contact_at) { patch.no_contact_at = null; patch.no_contact_by = null; }
      // Incremento no banco, não `lido + 1` em memória: dois eventos do mesmo
      // contato chegam concorrentes e um leria o contador antes do outro escrever.
      patch.unread_count = getDb().raw('unread_count + 1');
    }
    await WaConversation.update(conversation.id, patch);
    seguir = true;
  } finally {
    // Sempre: uma vaga presa travaria a conversa inteira para sempre. Se o
    // passo 7 falhou, a tarefa não faz nada e o erro sobe como antes (500).
    liberar();
  }

  return { handled: true, conversationId: conversation.id, direction: linha.direction };
}

/**
 * Tudo o que vem depois de a mensagem estar gravada, na ordem de sempre.
 *
 * Roda na fila da conversa, já fora do pedido: nada aqui altera a resposta do
 * webhook, e uma falha cai no `catch` da fila em vez de virar 500 — que, de
 * qualquer forma, só traria uma reentrega que a deduplicação descartaria.
 */
async function depoisDeGravar({ conversation, encerradaNaChegada, dados, mensagem, texto, fromMe, anexo, messageId, direction, agora }) {
  // Grupo: nada automático (promoção, pesquisa, vínculo, comprovante, bot, IA,
  // distribuição, push). Só um atendente escreve.
  if (conversation.is_group) return;
  // 7a. O pedido de não receber PROMOÇÃO ("parar", o botão "Parar promoções"
  // da Meta) e a volta ("VOLTAR"). Grava, responde uma vez e consome a
  // mensagem: o bot não a responde de novo e ela não vai para a fila. Nunca
  // lança. Vale para número por QR e oficial — os dois chegam aqui.
  const promocao = await WaMarketingOptOutService.handleInbound({
    conversation,
    text: texto,
    button: ehRespostaDeBotao(dados, mensagem),
    fromMe
  });

  // 7b. A resposta da pesquisa de satisfação, numa conversa encerrada. Uma
  // nota não reabre o fio nem cai no bot; outro assunto segue o fluxo normal.
  // Também numa conversa já reaberta pela nota baixa: o comentário que ela
  // pede chega com a conversa aberta, e `captureReply` só o aceita nesse caso.
  const pesquisa = !fromMe && !promocao?.consumed
    ? await WaSatisfactionService.captureReply({ conversation, text: texto, closed: encerradaNaChegada })
    : null;
  // A nota é gravada, mas NÃO deixa a conversa arquivada: um "1" do cliente
  // pode ser a escolha do menu e não a nota, e quem atende precisa ver que ele
  // falou. Qualquer mensagem do cliente numa conversa encerrada a reabre.


  // 8b. Quem é o assinante do outro lado.
  //
  // Aqui, e não só dentro do bot: o vínculo era feito apenas quando o bot
  // chegava a responder, então um provedor com o autoatendimento desligado — ou
  // um fio com operador presente — nunca via o contrato ao lado da conversa, e
  // a caixa inteira dizia "número não vinculado". `bindSubscriber` escreve uma
  // vez e nunca sobrescreve o vínculo que um operador corrigiu à mão.
  //
  // Só na entrada, e sem deixar uma falha virar 500: o evento já está gravado,
  // e um erro aqui faria o servidor reenviá-lo para sempre.
  if (!fromMe && !conversation.contract) {
    try {
      await WaConversationService.bindSubscriber(conversation);
    } catch (error) {
      console.error('waInbound bindSubscriber:', error?.message || error);
    }
  }

  // 8c. Imagem ou PDF do cliente numa conversa com contrato: pode ser o
  // comprovante. A régua para esse contrato por uns dias, e a conversa ganha
  // nota e etiqueta para alguém conferir no SGP. Nunca lança.
  if (!fromMe && pareceComprovante(anexo?.attachment_type)) {
    const atual = conversation.contract ? conversation : await WaConversation.getById(conversation.id);
    // Vínculo que não vale como o de quem escreve (só o CPF/CNPJ digitado, ou
    // um vínculo antigo num contrato que não é o do telefone): essa pessoa não
    // suspende a cobrança de outra mandando uma imagem. Sem pausa, sem nota,
    // sem etiqueta.
    let naoConfiavel = false;
    try {
      naoConfiavel = Boolean(atual?.contract) && await WaConversationService.isUntrustedBinding(atual);
    } catch (error) {
      // Na dúvida, não pausa a régua.
      naoConfiavel = true;
      console.warn(`[wa] comprovante: checagem do vínculo falhou: ${error?.message || error}`);
    }
    if (!naoConfiavel) {
      await WaDunningService.pauseForReceipt({ conversation: atual, messageId, mime: anexo.attachment_type });
    }
  }

  // 9. O bot de autoatendimento.
  // Depois de gravar e depois do opt-out, de propósito: o bot decide sobre uma
  // mensagem que já existe, e uma que pediu saída ele não responde. Não protege
  // com try: `responder` engole tudo por contrato (ver `waBotService.js`), e
  // tem que engolir — uma falha dele virando 500 aqui faria o servidor reenviar
  // este evento para sempre.
  let resultadoDoBot = null;
  if (promocao?.consumed) {
    // Já respondido acima. O motivo é o mesmo do "SAIR": quem pediu para
    // receber menos não precisa de atendente por isso.
    resultadoDoBot = { replied: false, reason: 'opt_out_request' };
  } else if (!pesquisa?.consumed) {
    resultadoDoBot = await WaBotService.responder({
      conversation,
      messageId,
      body: texto,
      direction
    });
  }

  // 10. A distribuição: a conversa que precisa de gente ganha um atendente
  // (ou entra na fila). Só na entrada.
  if (!fromMe) {
    await WaAssignmentService.afterInbound({ conversation, botResult: resultadoDoBot });
    // 11. O push do app (0130), depois da distribuição — é ela que diz se a
    // conversa tem atendente. Solto de propósito: o webhook não espera o
    // serviço de push de ninguém, e `avisarPorPush` nunca lança.
    void avisarPorPush(conversation.id);
    // 12. A classificação por IA (opt-in), solta: nunca atrasa nem derruba o webhook.
    if (String(texto ?? '').trim()) void WaAiService.classificar(conversation);
  }

}

/**
 * A mensagem nova vira push para quem atende — a mesma regra do sino do
 * painel (`waNotificationService`): a conversa com atendente avisa só ele, a
 * sem atendente avisa quando espera gente (bot desligado, pausado ou fila), e
 * a que o bot está levando não avisa ninguém.
 */
async function avisarPorPush(conversationId) {
  try {
    const atual = await WaConversation.getById(conversationId);
    if (!atual) return;
    let needsHuman = Boolean(atual.waiting_since);
    if (!atual.assigned_user_id && !needsHuman) {
      const pausado = atual.bot_paused_until && new Date(atual.bot_paused_until).getTime() > Date.now();
      const { botEnabled } = await WhatsAppConfigService.getConfig();
      needsHuman = botEnabled === false || Boolean(pausado);
    }
    await PushService.notifyInboundMessage({ conversation: atual, needsHuman });
  } catch (error) {
    console.warn(`push inbound: ${String(error?.message || error).replace(/[\r\n\u2028\u2029]+/g, ' ').slice(0, 200)}`);
  }
}

/**
 * Quanto tempo o lote inteiro pode levar.
 *
 * O teto de CINQUENTA itens limita o tamanho, não o tempo — são coisas
 * diferentes e cada uma precisa do seu limite, exatamente como `ssrfGuard` já
 * diz sobre o prazo de um salto contra o teto de bytes.
 *
 * Cada item pode baixar mídia: `safeFetch` com 90 s, e se ele falhar ainda há
 * uma segunda tentativa pelo servidor, com 15 s. Cinquenta itens em série, no
 * pior caso, são cerca de 87 minutos com o handler do Express preso. E
 * `waWebhookLimiter` conta CHEGADAS, não requisições simultâneas: nada limitava
 * quantos handlers ficavam presos ao mesmo tempo.
 *
 * O desfecho é pior que lento. O Evolution estoura o prazo dele, lê a não
 * resposta como falha e REENTREGA o mesmo lote — multiplicando os handlers
 * presos até acabarem os sockets. Um storage lento do outro lado, ou um payload
 * forjado com cinquenta mídias apontando para um host que arrasta, chegam lá.
 *
 * Dois minutos é folgado para um lote honesto — a sincronização real do Baileys
 * traz texto, e mídia é a exceção — e curto o bastante para a reentrega do
 * Evolution encontrar o handler livre em vez de somar outro.
 */
const ORCAMENTO_LOTE_MS = 120_000;

/**
 * Apaga os bytes de um anexo que não chegou a ter linha.
 *
 * Nunca lança e nunca altera o desfecho de quem chama: isto é limpeza pendurada
 * num caminho que já deu errado, e uma falha aqui não pode virar o motivo de um
 * 500 — nem esconder o erro de verdade que está subindo.
 */
async function descartarAnexoOrfao(anexo) {
  const relativo = anexo?.attachment_path;
  if (!relativo) return;
  try {
    await fs.unlink(path.join(DATA_DIR, relativo));
  } catch (error) {
    // ENOENT é o caso comum e não é problema: significa que não havia nada.
    if (error?.code !== 'ENOENT') {
      console.warn(`[wa] anexo órfão ficou no disco (${relativo}): ${error.message}`);
    }
  }
}

async function tratarMensagens(account, body) {
  const data = body?.data;
  // O v2 manda um objeto; algumas versões mandam o lote do Baileys.
  let itens;
  if (Array.isArray(data)) itens = data;
  else if (Array.isArray(data?.messages)) itens = data.messages;
  else if (data && typeof data === 'object') itens = [data];
  else return pular('no_data');

  itens = itens.slice(0, MAX.lote);
  if (itens.length === 1) return gravarMensagem(account, itens[0]);

  let gravadas = 0;
  let abandonados = 0;
  const pulados = [];
  const prazo = Date.now() + ORCAMENTO_LOTE_MS;
  for (const item of itens) {
    // O orçamento é conferido ANTES de cada item, não durante: interromper uma
    // gravação pela metade deixaria arquivo sem linha. Parar na borda entre
    // dois itens é o único ponto em que abandonar não custa nada.
    if (Date.now() >= prazo) {
      abandonados = itens.length - (gravadas + pulados.length);
      console.warn(
        `[wa] lote de ${itens.length} passou de ${ORCAMENTO_LOTE_MS}ms; `
        + `${abandonados} item(ns) não processado(s)`
      );
      break;
    }
    // Sequencial de propósito: `WaConversation.ensure` é um get-or-create sem
    // transação, e um lote do mesmo contato em paralelo criaria duas conversas.
    // eslint-disable-next-line no-await-in-loop
    const r = await gravarMensagem(account, item);
    if (r.handled) gravadas += 1;
    else pulados.push(r.skipped);
  }
  return {
    handled: gravadas > 0,
    stored: gravadas,
    skipped: pulados.length ? pulados.join(',') : undefined,
    // Sai no corpo da resposta porque é a única observabilidade deste caminho:
    // sem isto, um lote cortado pela metade e um lote inteiro respondem igual.
    ...(abandonados > 0 ? { dropped: abandonados } : {})
  };
}

// ────────────────────────────────────────────────────────────────────
// messages_update
// ────────────────────────────────────────────────────────────────────

async function tratarRecibo(account, body) {
  const falha = lerFalhaDeEnvio(body);
  if (falha) {
    const ids = falha.ids
      .filter((id) => typeof id === 'string' && id && id.length <= MAX.externalId)
      .slice(0, MAX.recibos);
    if (!ids.length) return pular('no_receipt');
    const janela = readMetaError(falha.errorText).windowClosed;
    const motivo = janela ? 'meta_window_closed' : `meta_failed ${falha.errorText}`.trim();
    const atualizadas = await WaMessage.markFailedByExternalId(ids, motivo);
    return { handled: true, status: 'failed', updated: atualizadas };
  }
  const recibo = lerRecibo(body);
  // `null` é legítimo: um `messages.update` de edição de texto não carrega
  // estado nenhum. Não é o mesmo que formato desconhecido, mas os dois viram um
  // 200 — o que os separa é o `skipped` no corpo da resposta.
  if (!recibo) return pular('no_receipt');

  const ids = recibo.ids
    .filter((id) => typeof id === 'string' && id && id.length <= MAX.externalId)
    .slice(0, MAX.recibos);
  if (!ids.length) return pular('no_receipt');

  const atualizadas = await WaMessage.applyReceipt(ids, recibo.status);
  return { handled: true, status: recibo.status, updated: atualizadas };
}

// ────────────────────────────────────────────────────────────────────

class WaInboundService {
  /**
   * Despacha um evento já autenticado e já canonicalizado.
   *
   * @param {object} account linha de `whatsapp_accounts`
   * @param {string} evento nome canônico de `utils/wa/waEventos.js`
   * @param {object} body corpo cru do webhook
   * @returns {Promise<{handled: boolean, skipped?: string}>}
   */
  static async handle(account, evento, body) {
    // Mensagem ou recibo chegando por um número é prova de sessão viva. Um
    // número preso em "conectando" (o aviso de reconexão se perdeu) volta a
    // "conectado" aqui — sem isso o painel recusava responder um cliente que
    // acabara de escrever. "Desconectado" não sobe por este caminho: um evento
    // atrasado não pode desfazer um logout; o envio confere ao vivo.
    if ((evento === EVENTOS.MENSAGEM || evento === EVENTOS.RECIBO) && account.status === 'connecting' && !account.qr_code) {
      try {
        await WhatsAppAccount.update(account.id, { status: 'connected', last_seen_at: new Date(), last_error: null });
      } catch (error) {
        console.warn(`[wa] could not mark account ${account.id} connected: ${error?.message || error}`);
      }
    }
    switch (evento) {
      case EVENTOS.QR: return tratarQr(account, body);
      case EVENTOS.CONEXAO: return tratarConexao(account, body);
      case EVENTOS.MENSAGEM: return tratarMensagens(account, body);
      case EVENTOS.RECIBO: return tratarRecibo(account, body);
      // Um evento que não conhecemos ainda é 200 com motivo. Os dois servidores
      // publicam eventos que não assinamos, e recusá-los os traria de volta.
      default: return pular('unsupported_event');
    }
  }
}

export { textoDaMensagem, ehRespostaDeBotao, nomeExibido, identidades, estadoDaConexao, telefonePareado };
export default WaInboundService;
