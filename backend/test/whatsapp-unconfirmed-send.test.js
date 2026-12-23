import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { asTenant, authHeaders, call, getDb, insertReturningId, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';
import { rotearBaseReal } from './helpers/evolutionRoute.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage, RECLAIM_MS } = await import('../src/models/WaMessage.js');
const { currentTenantId } = await import('../src/config/tenantContext.js');
const { default: WaOptOut } = await import('../src/models/WaOptOut.js');
const { default: WaOutboxWorker } = await import('../src/services/waOutboxWorker.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');
const { default: AppState } = await import('../src/models/AppState.js');
const { whatsappBulkRequeueLimiter, whatsappSendLimiter } = await import('../src/middleware/rateLimit.js');
const { outDir } = await import('../src/services/waAttachmentService.js');

const SUPPORT = 'painel-confirma';
const SUPPORT_TOKEN = 'token-confirma-111';
const BACKUP = 'painel-reserva';
const BACKUP_TOKEN = 'token-reserva-222';

/**
 * The Evolution server has to look public.
 *
 * `evolutionClient` runs every target through the SSRF guard, which blocks
 * loopback by literal — so a stub on 127.0.0.1 can never be reached by its own
 * address, and turning that check off for tests would be testing a different
 * program. Instead the account points at a name that resolves nowhere (so the
 * guard's DNS check passes it as "not internal") and `fetch` is rewritten onto
 * the stub. Everything past that line is real: a real socket, real status
 * codes, real bodies.
 */
const EVO_BASE = 'https://evo.provedor.test';

let panelUrl;
let token;
let userId;
let supportId;
let backupId;
let evoServer;
let evoLocalUrl;
let desfazerRota;
/**
 * A pasta de saída do provedor, preenchida no `before`.
 *
 * O envio só aceita caminho debaixo dela: o valor vem do navegador, e sem
 * confinar isso qualquer arquivo em `DATA_DIR` virava anexo enviável. Estes
 * testes escolhem endpoint pelo TIPO do anexo, então o arquivo não precisa
 * existir — o caminho é que precisa ser um que a rota de upload emitiria.
 */
let saida;
const anexoDeSaida = (nome, type) => ({ url: `${saida}/${nome}`, type, name: nome });

/** What the stub answers with, per test. */
const stub = {
  /** O que o `connectionState` responde; `null` = rota inexistente (404). */
  connectionState: null,
  textStatus: 200,
  textBody: null,
  audioStatus: 200,
  mediaStatus: 200,
  /** Bytes de base64 devolvidos em `message.base64` (o que o Evolution faz com o webhook em base64). */
  mediaEchoBytes: 0,
  /** Corta a conexão depois de receber o pedido, sem responder. */
  mediaCut: false,
  /** Roda antes de responder ao sendMedia (o eco que chega no meio do envio). */
  beforeMediaReply: null,
  /** Bytes extras na resposta do sendText. */
  textPadBytes: 0,
  nextId: 0
};

/** Every request the stub saw: `{ path, apikey, payload }`. */
const requests = [];

function startEvolutionStub() {
  evoServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
      const path = req.url.split('?')[0];
      requests.push({ path, apikey: req.headers.apikey || null, payload });

      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      const accepted = () => {
        stub.nextId += 1;
        return { key: { id: `EVO-${stub.nextId}`, remoteJid: payload.number }, status: 'PENDING' };
      };

      if (path.startsWith('/instance/connectionState/')) {
        return stub.connectionState
          ? send(200, { instance: { instanceName: path.split('/').pop(), state: stub.connectionState } })
          : send(404, { message: 'unknown route' });
      }
      if (path.startsWith('/message/sendText/')) {
        return stub.textStatus === 200
          ? send(200, { ...accepted(), pad: stub.textPadBytes ? 'x'.repeat(stub.textPadBytes) : undefined })
          : send(stub.textStatus, stub.textBody ?? { message: 'numero invalido' });
      }
      if (path.startsWith('/message/sendWhatsAppAudio/')) {
        return stub.audioStatus === 200
          ? send(200, accepted())
          : send(stub.audioStatus, { message: 'ptt route unavailable' });
      }
      if (path.startsWith('/message/sendMedia/')) {
        if (stub.mediaCut) return req.socket.destroy();
        const responder = () => {
          if (stub.mediaStatus !== 200) return send(stub.mediaStatus, { message: 'media recusada' });
          const corpo = accepted();
          if (stub.mediaEchoBytes) corpo.message = { documentMessage: { fileName: payload.fileName }, base64: Buffer.alloc(stub.mediaEchoBytes, 1).toString('base64') };
          return send(201, corpo);
        };
        return stub.beforeMediaReply ? Promise.resolve(stub.beforeMediaReply(payload)).then(responder) : responder();
      }
      if (path.startsWith('/message/sendReaction/') || path.startsWith('/chat/deleteMessageForEveryone/')) {
        return send(200, { status: 'SUCCESS' });
      }
      return send(404, { message: 'unknown route' });
    });
  });
  return new Promise((resolve) => {
    evoServer.listen(0, '127.0.0.1', () => {
      resolve(`http://127.0.0.1:${evoServer.address().port}`);
    });
  });
}

/** A fresh thread per test, so no test depends on another one's leftovers. */
let threadSeq = 0;
async function newConversation({ accountId = supportId, phone = null, lid = null, thread } = {}) {
  threadSeq += 1;
  // The worker opens its own scope now; a fixture reached directly does not.
  return asTenant(() => WaConversation.ensure({
    accountId,
    externalThreadId: thread || `55939811104${String(threadSeq).padStart(2, '0')}@s.whatsapp.net`,
    waPhone: phone === null && lid === null ? `55939811104${String(threadSeq).padStart(2, '0')}` : phone,
    waLid: lid,
    pushName: 'Cliente'
  }));
}

/**
 * Empties the outbox before a test that counts requests.
 *
 * `node:test` runs the file in order and the tests above leave queued rows
 * behind on purpose (the send route is supposed to enqueue and stop there), so
 * without this a pass would drain someone else's message and the count would
 * measure the wrong thing.
 */
/**
 * Zera a fila E o minuto gasto — os dois, agora que o minuto é gravado.
 *
 * `WaOutboxWorker.stop()` sozinho já não devolve o minuto: ele larga a cópia em
 * memória, e a primeira passagem seguinte lê de volta o que ficou no banco. É
 * o ponto desta onda, e é por isso que um teste que quer medir um minuto limpo
 * tem que apagar o que foi gravado.
 */
async function clearOutbox() {
  await getDb()('wa_messages').where({ delivery_status: 'queued' }).del();
  await getDb()('app_state').where({ key: WaOutboxWorker.WINDOW_KEY }).del();
  WaOutboxWorker.stop();
  requests.length = 0;
}

function post(conversationId, body) {
  return call(`${panelUrl}/api/whatsapp/conversations/${conversationId}/messages`, {
    method: 'POST',
    headers: authHeaders(token),
    body
  });
}

const sendTextCalls = () => requests.filter((r) => r.path.startsWith('/message/sendText/'));
const audioCalls = () => requests.filter((r) => r.path.startsWith('/message/sendWhatsAppAudio/'));
const mediaCalls = () => requests.filter((r) => r.path.startsWith('/message/sendMedia/'));

before(async () => {
  ({ panelUrl } = await startTestServers());
  evoLocalUrl = await startEvolutionStub();

  // O cliente Evolution conecta por `PinnedTransport`, não por `fetch`: a rota
  // para o dublê troca os encaixes dele, e a guarda de endereço roda inteira.
  desfazerRota = rotearBaseReal(EVO_BASE, evoLocalUrl);

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;
  userId = setup.body.data.user.id;

  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true,
    webhookBaseUrl: 'https://painel.provedor.test/api/whatsapp-webhook',
    rateLimitPerMin: 60
  }));

  const support = await asTenant(() => WhatsAppAccount.create({
    name: SUPPORT,
    purpose: 'support',
    flavor: 'v2',
    base_url: EVO_BASE,
    status: 'connected',
    is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken(SUPPORT_TOKEN),
    ...WhatsAppConfigService.encryptWebhookToken('webhook-suporte')
  }));
  supportId = support.id;

  const backup = await asTenant(() => WhatsAppAccount.create({
    name: BACKUP,
    purpose: 'support',
    flavor: 'v2',
    base_url: EVO_BASE,
    // Disconnected until the routing test needs it, so the fallback cannot be
    // what every other test was quietly exercising.
    status: 'disconnected',
    ...WhatsAppConfigService.encryptInstanceToken(BACKUP_TOKEN),
    ...WhatsAppConfigService.encryptWebhookToken('webhook-reserva')
  }));
  backupId = backup.id;

  saida = await asTenant(() => outDir());
});

after(async () => {
  desfazerRota?.();
  WaOutboxWorker.stop();
  await new Promise((resolve) => evoServer.close(resolve));
  await stopTestServers();
});


const { retryDelayMs } = await import('../src/services/waOutboxWorker.js');
const { isUnconfirmedFailure, isPermanentFailure } = await import('../src/services/waSendFailure.js');
const { WaError } = await import('../src/services/whatsappConfigService.js');
const { migrations } = await import('../src/config/migrations.js');
const { mediaResponseCap, MEDIA_SEND_MAX_RESPONSE_BYTES } = await import('../src/services/waSendService.js');
const { DATA_DIR } = await import('../src/config/paths.js');

const pdf = (nome = 'ordem.pdf') => anexoDeSaida(nome, 'application/pdf');
const linha = (id) => getDb()('wa_messages').where({ id }).first();
const repor = () => Object.assign(stub, { mediaStatus: 200, mediaEchoBytes: 0, mediaCut: false, beforeMediaReply: null, textPadBytes: 0, textStatus: 200, audioStatus: 200 });
/** Vence qualquer espera e roda a fila de novo: prova que NADA sai outra vez. */
async function semReenvio(id) {
  await getDb()('wa_messages').where({ id }).whereNotNull('next_attempt_at').update({ next_attempt_at: new Date(Date.now() - 1000) });
  requests.length = 0;
  await WaOutboxWorker.tick();
  await WaOutboxWorker.tick();
  assert.equal(requests.filter((r) => r.path.startsWith('/message/')).length, 0, 'a mensagem não pode sair outra vez');
}

describe('a causa: o Evolution devolve a mídia em base64 na resposta do envio', () => {
  it('PDF de 788 KB (resposta de 1,05 MB): uma chamada, linha enviada com o id do servidor', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'Manutenção sinal auto', attachment: pdf() });
    stub.mediaEchoBytes = 788_000;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    assert.equal(mediaCalls().length, 1);
    const depois = await linha(body.data.id);
    assert.equal(depois.delivery_status, 'sent');
    assert.match(String(depois.external_id), /^EVO-/);
    assert.equal(depois.delivery_error, null);
    await semReenvio(body.data.id);
  });

  it('anexo grande (resposta de ~27 MB) também é lido e não repete', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: '', attachment: pdf('grande.pdf') });
    stub.mediaEchoBytes = 20 * 1024 * 1024;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    assert.equal((await linha(body.data.id)).delivery_status, 'sent');
    await semReenvio(body.data.id);
  });
});

describe('envio sem confirmação não é reenviado sozinho', () => {
  it('resposta grande demais para ler (texto, teto de 1 MiB): para em "não confirmado"', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'resposta gigante' });
    stub.textPadBytes = 1_200_000;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    assert.equal(sendTextCalls().length, 1);
    const depois = await linha(body.data.id);
    assert.equal(depois.delivery_status, 'failed');
    assert.match(depois.delivery_error, /^maybe_sent \| /);
    assert.equal(depois.next_attempt_at, null);
    await semReenvio(body.data.id);
  });

  it('conexão cortada depois de o pedido chegar: idem, e a lista diz `unconfirmed`', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'trocar roteador', attachment: pdf() });
    stub.mediaCut = true;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    const depois = await linha(body.data.id);
    assert.equal(depois.delivery_status, 'failed');
    assert.match(depois.delivery_error, /^maybe_sent \| /);
    await semReenvio(body.data.id);
    const lista = (await call(`${panelUrl}/api/whatsapp/conversations/${conversa.id}/messages`, { headers: authHeaders(token) })).body.data.messages;
    assert.equal(lista.find((m) => m.id === body.data.id).unconfirmed, true);
  });

  it('504 do servidor: não confirmado; 503 e 400: recuo normal de 30 s, sem a marca', async () => {
    for (const [status, esperado] of [[504, 'failed'], [503, 'queued'], [400, 'queued']]) {
      // eslint-disable-next-line no-await-in-loop
      await clearOutbox();
      // eslint-disable-next-line no-await-in-loop
      const conversa = await newConversation();
      // eslint-disable-next-line no-await-in-loop
      const { body } = await post(conversa.id, { body: `status ${status}`, attachment: pdf() });
      stub.mediaStatus = status;
      try {
        // eslint-disable-next-line no-await-in-loop
        await WaOutboxWorker.tick();
      } finally { repor(); }
      // eslint-disable-next-line no-await-in-loop
      const depois = await linha(body.data.id);
      assert.equal(depois.delivery_status, esperado, `status ${status}`);
      if (esperado === 'queued') {
        assert.doesNotMatch(depois.delivery_error, /maybe_sent/);
        const espera = new Date(depois.next_attempt_at).getTime() - Date.now();
        assert.ok(espera <= retryDelayMs(1) + 2_000 && espera > 0, `status ${status}: esperou ${espera} ms`);
      } else {
        assert.match(depois.delivery_error, /^maybe_sent \| /);
      }
    }
  });

  it('áudio: um 504 da rota de voz não cai para o sendMedia na mesma tentativa', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: '', attachment: anexoDeSaida('recado.ogg', 'audio/ogg; codecs=opus') });
    stub.audioStatus = 504;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    assert.equal(audioCalls().length, 1);
    assert.equal(mediaCalls().length, 0, 'o áudio não pode sair de novo como mídia na mesma tentativa');
    // O dublê responde "ptt route unavailable": o servidor disse que não enviou, então é recuo normal.
    assert.equal((await linha(body.data.id)).delivery_status, 'queued');
  });

  it('o eco chegou durante o envio que falhou: a linha fica enviada, não presa na fila', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'eco no meio', attachment: pdf() });
    stub.mediaStatus = 504;
    stub.beforeMediaReply = () => getDb()('wa_messages').where({ id: body.data.id }).update({ external_id: 'ECO-MEIO-1' });
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    const depois = await linha(body.data.id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.external_id, 'ECO-MEIO-1');
    assert.equal(depois.delivery_error, null);
  });
});

describe('texto automático tenta de novo; o que não pode duplicar espera o eco', () => {
  const vencer = (id) => getDb()('wa_messages').where({ id }).update({ next_attempt_at: new Date(Date.now() - 1000) });
  const falha500 = () => Object.assign(stub, { textStatus: 500, textBody: { message: 'boom' } });
  const sarar = () => { repor(); stub.textBody = null; };

  async function enfileirar(extra = {}) {
    await clearOutbox();
    const conversa = await newConversation();
    const mensagem = await asTenant(() => WaSendService.enqueue({
      conversationId: conversa.id, body: 'sua fatura vence amanhã', source: 'alert', ...extra
    }));
    return { conversa, id: mensagem.id };
  }

  async function primeiraFalha(id) {
    falha500();
    try {
      await WaOutboxWorker.tick();
    } finally { sarar(); }
    return linha(id);
  }

  it('500 no texto automático: volta à fila e sai uma vez', async () => {
    const { id } = await enfileirar();
    const depois = await primeiraFalha(id);
    assert.equal(depois.delivery_status, 'queued');
    assert.match(depois.delivery_error, /^echo_pending \| http_error/);
    requests.length = 0;
    await vencer(id);
    await WaOutboxWorker.tick();
    await WaOutboxWorker.tick();
    assert.equal(sendTextCalls().length, 1);
    const enviada = await linha(id);
    assert.equal(enviada.delivery_status, 'sent');
    assert.equal(enviada.delivery_error, null);
  });

  it('o eco chega antes da nova tentativa: a linha vira enviada e nada sai', async () => {
    const { conversa, id } = await enfileirar();
    assert.equal((await primeiraFalha(id)).delivery_status, 'queued');
    const adotada = await asTenant(() => WaMessage.adoptEcho({
      conversationId: conversa.id, body: 'sua fatura vence amanhã', externalId: 'ECO-FILA-1', hasMedia: false
    }));
    assert.equal(adotada, id);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.delivery_error, null);
    assert.equal(depois.next_attempt_at, null);
    await semReenvio(id);
  });

  it('esgotadas as tentativas, fica em falha sem a marca e entra no "Reenviar falhas"', async () => {
    const { id } = await enfileirar();
    await getDb()('wa_messages').where({ id }).update({ attempts: 6 });
    const depois = await primeiraFalha(id);
    assert.equal(depois.delivery_status, 'failed');
    assert.match(depois.delivery_error, /^http_error/);
  });

  it('500 no texto do atendente e no anexo automático: não confirmado, como antes', async () => {
    const doAtendente = await enfileirar({ source: 'operator', userId });
    assert.match((await primeiraFalha(doAtendente.id)).delivery_error, /^maybe_sent \| /);
    await semReenvio(doAtendente.id);

    const comAnexo = await enfileirar({ attachment: pdf() });
    stub.mediaStatus = 500;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    const depois = await linha(comAnexo.id);
    assert.equal(depois.delivery_status, 'failed');
    assert.match(depois.delivery_error, /^maybe_sent \| /);
    await semReenvio(comAnexo.id);
  });

  it('interrompida no meio: o texto automático é retomado', async () => {
    const { id } = await enfileirar();
    await getDb()('wa_messages').where({ id }).update({
      delivery_status: 'sending', attempts: 1, claimed_at: new Date(Date.now() - RECLAIM_MS - 60_000)
    });
    await WaOutboxWorker.tick();
    assert.equal(sendTextCalls().length, 1);
    assert.equal((await linha(id)).delivery_status, 'sent');
  });
});

describe('o eco não adota a linha errada', () => {
  const linhaNc = (conversationId, extra = {}) => insertReturningId('wa_messages', {
    conversation_id: conversationId, direction: 'out', body: null, is_note: false, source: 'operator',
    external_id: null, delivery_status: 'failed', delivery_error: 'maybe_sent | timeout', attempts: 1,
    claimed_at: new Date(), attachment_path: 'wa-media/t1/out/x.pdf', attachment_name: 'x.pdf',
    attachment_type: 'application/pdf', created_at: new Date(), updated_at: new Date(), ...extra
  });
  const eco = (conversationId, extra) => asTenant(() => WaMessage.adoptEcho({
    conversationId, body: null, externalId: `ECO-${Math.random()}`, hasMedia: true, ...extra
  }));

  it('o tipo de mídia tem de bater', async () => {
    const conversa = await newConversation();
    const id = await linhaNc(conversa.id);
    assert.equal(await eco(conversa.id, { kind: 'image' }), null);
    assert.equal(await eco(conversa.id, { kind: 'document' }), id);
  });

  it('mídia sem nome: só um eco posterior à tentativa', async () => {
    const conversa = await newConversation();
    const foto = { attachment_name: 'foto.jpg', attachment_type: 'image/jpeg' };
    const id = await linhaNc(conversa.id, foto);
    assert.equal(await eco(conversa.id, { kind: 'image', echoedAt: new Date(Date.now() - 5 * 60_000) }), null);
    assert.equal(await eco(conversa.id, { kind: 'image', echoedAt: new Date() }), id);
    const semTentativa = await linhaNc(conversa.id, { ...foto, delivery_status: 'sending', delivery_error: null, claimed_at: null });
    assert.equal(await eco(conversa.id, { kind: 'image' }), null);
    assert.equal((await linha(semTentativa)).external_id, null);
  });

  it('várias candidatas: a mais antiga, uma de cada vez', async () => {
    const conversa = await newConversation();
    const primeira = await linhaNc(conversa.id);
    const segunda = await linhaNc(conversa.id);
    assert.equal(await eco(conversa.id, { kind: 'document' }), primeira);
    assert.equal(await eco(conversa.id, { kind: 'document' }), segunda);
  });
});

describe('o teto da resposta acompanha o anexo', () => {
  it('2× o arquivo mais 64 KiB, entre 1 MiB e 32 MiB', () => {
    const MiB = 1024 * 1024;
    assert.equal(mediaResponseCap(10_000), MiB);
    assert.equal(mediaResponseCap(4 * MiB), 8 * MiB + 64 * 1024);
    assert.equal(mediaResponseCap(16 * MiB), MEDIA_SEND_MAX_RESPONSE_BYTES);
    for (const semTamanho of [null, undefined, 0, NaN]) assert.equal(mediaResponseCap(semTamanho), MEDIA_SEND_MAX_RESPONSE_BYTES);
  });

  it('o envio usa o teto do arquivo: uma resposta muito maior que ele não é lida', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const pasta = path.resolve(DATA_DIR, saida);
    await mkdir(pasta, { recursive: true });
    await writeFile(path.join(pasta, 'pequeno.pdf'), Buffer.alloc(1000, 1));
    const { body } = await post(conversa.id, { body: '', attachment: pdf('pequeno.pdf') });
    stub.mediaEchoBytes = 2 * 1024 * 1024;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    assert.match((await linha(body.data.id)).delivery_error, /^maybe_sent \| /);
  });
});

describe('o eco e o reenvio de um envio não confirmado', () => {
  const naoConfirmada = (conversationId, extra = {}) => insertReturningId('wa_messages', {
    conversation_id: conversationId, direction: 'out', body: 'Instalação', is_note: false, source: 'operator',
    external_id: null, delivery_status: 'failed', delivery_error: 'maybe_sent | timeout', attempts: 1,
    claimed_at: new Date(), attachment_path: 'wa-media/t1/out/x.pdf', attachment_name: 'Cliente_ID_261.pdf',
    attachment_type: 'application/pdf', created_at: new Date(), updated_at: new Date(), ...extra
  });

  it('o eco com o mesmo arquivo adota a linha: vira enviada', async () => {
    const conversa = await newConversation();
    const id = await naoConfirmada(conversa.id);
    const adotada = await asTenant(() => WaMessage.adoptEcho({
      conversationId: conversa.id, body: 'Instalação', externalId: 'ECO-NC-1', hasMedia: true, fileName: 'Cliente_ID_261.pdf'
    }));
    assert.equal(adotada, id);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.delivery_error, null);
  });

  it('não adota arquivo de outro nome, texto sem mídia, falha comum nem tentativa velha', async () => {
    const conversa = await newConversation();
    const id = await naoConfirmada(conversa.id);
    const comum = await naoConfirmada(conversa.id, { delivery_error: 'http_error | recusada', attachment_name: 'b.pdf' });
    const velha = await naoConfirmada(conversa.id, { claimed_at: new Date(Date.now() - 3600_000), attachment_name: 'c.pdf' });
    const eco = (extra) => asTenant(() => WaMessage.adoptEcho({ conversationId: conversa.id, body: 'Instalação', externalId: `ECO-${Math.random()}`, ...extra }));
    assert.equal(await eco({ hasMedia: true, fileName: 'LUZIANE.pdf' }), null, 'outro arquivo');
    assert.equal(await eco({ hasMedia: false }), null, 'texto não confirma mídia');
    assert.equal(await eco({ hasMedia: true, fileName: 'b.pdf' }), null, 'falha comum não foi enviada');
    assert.equal(await eco({ hasMedia: true, fileName: 'c.pdf' }), null, 'tentativa velha');
    for (const x of [id, comum, velha]) assert.equal((await linha(x)).external_id, null);
  });

  it('"Reenviar falhas" em massa pula a não confirmada; o reenvio um a um a manda', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'decisão do atendente', attachment: pdf() });
    stub.mediaCut = true;
    try {
      await WaOutboxWorker.tick();
    } finally { repor(); }
    const comum = await insertReturningId('wa_messages', {
      conversation_id: conversa.id, direction: 'out', body: 'falha comum', is_note: false, source: 'operator',
      delivery_status: 'failed', delivery_error: 'http_error | x', attempts: 7, created_at: new Date(), updated_at: new Date()
    });
    await asTenant(() => WaMessage.requeueFailedSince(new Date(Date.now() - 3600_000)));
    assert.equal((await linha(body.data.id)).delivery_status, 'failed', 'a não confirmada não entra no reenvio em massa');
    assert.equal((await linha(comum)).delivery_status, 'queued');
    await getDb()('wa_messages').where({ id: comum }).del();

    // O reenvio em massa pegou também falhas comuns de outros testes: fora da fila, para a conta ser só desta.
    await getDb()('wa_messages').where({ delivery_status: 'queued' }).whereNot({ id: body.data.id }).del();
    assert.ok(await asTenant(() => WaMessage.requeue(body.data.id)), 'um a um, o atendente pode');
    requests.length = 0;
    await WaOutboxWorker.tick();
    assert.equal(mediaCalls().length, 1);
    assert.equal((await linha(body.data.id)).delivery_status, 'sent');
  });
});

describe('migração 0172: as que a fila ainda ia repetir', () => {
  it('a do teto vira enviada, a `maybe_sent` na fila para em falha, e o resto não muda', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const base = (extra) => insertReturningId('wa_messages', {
      conversation_id: conversa.id, direction: 'out', body: 'm', is_note: false, source: 'operator',
      delivery_status: 'queued', attempts: 2, next_attempt_at: new Date(Date.now() + 60_000), created_at: new Date(), updated_at: new Date(), ...extra
    });
    const teto = await base({ delivery_error: 'unreachable | whatsapp.error.unreachable | reason=Response from evo passed the 1048576-byte ceiling and was discarded' });
    const talvez = await base({ delivery_error: 'maybe_sent | timeout' });
    const comum = await base({ delivery_error: 'http_error | x' });
    const esgotada = await base({ delivery_status: 'failed', attempts: 7, next_attempt_at: null, delivery_error: 'unreachable | x | reason=Response from evo passed the 1048576-byte ceiling and was discarded' });
    const nova = await base({ attempts: 0, delivery_error: null, next_attempt_at: null });
    const m = migrations.find((x) => x.id === '0172_wa_unconfirmed_sends');
    const { runUnscoped } = await import('../src/config/tenantContext.js');
    const rodar = (fn) => runUnscoped('teste da migração 0172', fn);
    assert.equal(await rodar(() => m.isApplied(getDb())), false);
    await rodar(() => m.up(getDb()));
    assert.equal(await rodar(() => m.isApplied(getDb())), true);
    assert.equal((await linha(teto)).delivery_status, 'sent');
    assert.equal((await linha(talvez)).delivery_status, 'failed');
    assert.equal((await linha(esgotada)).delivery_status, 'sent', 'a que esgotou as tentativas pelo teto já foi entregue');
    assert.equal((await linha(comum)).delivery_status, 'queued');
    assert.equal((await linha(nova)).delivery_status, 'queued');
    await getDb()('wa_messages').whereIn('id', [teto, talvez, comum, nova, esgotada]).del();
  });
});

describe('a classificação', () => {
  const erro = (code, extra = {}, vars = null) => Object.assign(new WaError('x', { code, status: 502, vars }), extra);
  it('chegou ao servidor e não sabemos: não confirmado', () => {
    assert.equal(isUnconfirmedFailure(erro('unreachable', { responseTooLarge: true, requestSent: true })), true);
    assert.equal(isUnconfirmedFailure(erro('timeout', { requestSent: true })), true);
    assert.equal(isUnconfirmedFailure(erro('timeout')), true, 'sem a marca do transporte, prazo é dúvida');
    assert.equal(isUnconfirmedFailure(erro('unreachable', { requestSent: true })), true);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 500, body: '{}' })), true);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 504, body: '' })), true);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 400, body: 'Timed Out' })), true);
  });
  it('não chegou, ou foi recusado: recuo normal', () => {
    assert.equal(isUnconfirmedFailure(erro('timeout', { requestSent: false })), false);
    assert.equal(isUnconfirmedFailure(erro('unreachable', { requestSent: false })), false);
    assert.equal(isUnconfirmedFailure(erro('unreachable')), false);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 503, body: 'service unavailable' })), false);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 502, body: '' })), false);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 400, body: 'numero invalido' })), false);
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 500, body: '{"response":{"message":"Connection Closed"}}' })), false, 'o servidor disse que não enviou');
    assert.equal(isUnconfirmedFailure(erro('http_error', {}, { status: 500, body: 'instance not connected' })), false);
    assert.equal(isUnconfirmedFailure(erro('no_destination')), false);
    assert.equal(isUnconfirmedFailure(new Error('bug')), false);
    assert.equal(isPermanentFailure(erro('unreachable', { responseTooLarge: true })), false);
  });
});
