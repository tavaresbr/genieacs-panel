import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { asTenant, authHeaders, call, getDb, insertReturningId, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';
import { rotearBase } from './helpers/evolutionRoute.js';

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

const SUPPORT = 'painel-ambigua';
const SUPPORT_TOKEN = 'token-ambigua-111';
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
          ? send(200, accepted())
          : send(stub.textStatus, stub.textBody ?? { message: 'numero invalido' });
      }
      if (path.startsWith('/message/sendWhatsAppAudio/')) {
        return stub.audioStatus === 200
          ? send(200, accepted())
          : send(stub.audioStatus, { message: 'ptt route unavailable' });
      }
      if (path.startsWith('/message/sendMedia/')) {
        return stub.mediaStatus === 200
          ? send(200, accepted())
          : send(stub.mediaStatus, { message: 'media recusada' });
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
  desfazerRota = rotearBase(EVO_BASE, evoLocalUrl);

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


const { AMBIGUOUS_RETRY_MS, retryDelayMs } = await import('../src/services/waOutboxWorker.js');
const { isAmbiguousFailure } = await import('../src/services/waSendFailure.js');
const { WaError } = await import('../src/services/whatsappConfigService.js');

const pdf = () => anexoDeSaida('ordem.pdf', 'application/pdf');
const linha = (id) => getDb()('wa_messages').where({ id }).first();

describe('falha ambígua: o servidor pode ter enviado', () => {
  it('um 504 do Evolution espera o eco (no mínimo 120 s), em vez de reenviar em 30 s', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'trocar roteador', attachment: pdf() });
    stub.mediaStatus = 504;
    try {
      await WaOutboxWorker.tick();
    } finally {
      stub.mediaStatus = 200;
    }
    const depois = await linha(body.data.id);
    assert.equal(depois.delivery_status, 'queued');
    assert.equal(Number(depois.attempts), 1);
    assert.match(depois.delivery_error, /^maybe_sent \| /);
    const espera = new Date(depois.next_attempt_at).getTime() - Date.now();
    assert.ok(espera > AMBIGUOUS_RETRY_MS - 10_000, `esperou só ${espera} ms`);
  });

  it('uma recusa comum (4xx) segue no recuo normal de 30 s', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'sem prazo longo', attachment: pdf() });
    stub.mediaStatus = 400;
    try {
      await WaOutboxWorker.tick();
    } finally {
      stub.mediaStatus = 200;
    }
    const espera = new Date((await linha(body.data.id)).next_attempt_at).getTime() - Date.now();
    assert.ok(espera <= retryDelayMs(1) + 2_000, `esperou ${espera} ms`);
  });

  it('o eco que chega durante a espera adota a linha: nenhum reenvio', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'trocar roteador e ativar acesso remoto', attachment: pdf() });
    stub.mediaStatus = 504;
    try {
      await WaOutboxWorker.tick();
    } finally {
      stub.mediaStatus = 200;
    }
    // O servidor tinha enviado: o eco chega com a mesma legenda.
    const adotada = await asTenant(() => WaMessage.adoptEcho({
      conversationId: conversa.id, body: 'trocar roteador e ativar acesso remoto', externalId: 'ECO-PDF-1'
    }));
    assert.equal(adotada, body.data.id);
    const adotadaLinha = await linha(body.data.id);
    assert.equal(adotadaLinha.delivery_status, 'sent');
    assert.equal(adotadaLinha.external_id, 'ECO-PDF-1');
    assert.equal(adotadaLinha.delivery_error, null);
    assert.equal(adotadaLinha.next_attempt_at, null);

    // Mesmo vencida a espera, a fila não a pega de novo.
    await getDb()('wa_messages').where({ id: body.data.id }).update({ next_attempt_at: new Date(Date.now() - 1000) });
    requests.length = 0;
    await WaOutboxWorker.tick();
    assert.equal(mediaCalls().length, 0, 'o arquivo não pode sair outra vez');
  });

  it('o eco não adota linha com falha definitiva, de outra conversa, sem tentativa ou com tentativa velha', async () => {
    const conversa = await newConversation();
    const outra = await newConversation();
    const agora = new Date();
    const base = (extra) => ({
      conversation_id: conversa.id, direction: 'out', body: 'mesmo texto', is_note: false, source: 'operator',
      external_id: null, created_at: agora, updated_at: agora, ...extra
    });
    const falhou = await insertReturningId('wa_messages', base({ delivery_status: 'failed', attempts: 7, claimed_at: agora }));
    const semTentativa = await insertReturningId('wa_messages', base({ delivery_status: 'queued', attempts: 0, claimed_at: null }));
    const velha = await insertReturningId('wa_messages', base({ delivery_status: 'queued', attempts: 2, claimed_at: new Date(Date.now() - 60 * 60 * 1000) }));
    assert.equal(await asTenant(() => WaMessage.adoptEcho({ conversationId: outra.id, body: 'mesmo texto', externalId: 'ECO-X1' })), null);
    assert.equal(await asTenant(() => WaMessage.adoptEcho({ conversationId: conversa.id, body: 'mesmo texto', externalId: 'ECO-X2' })), null);
    // Uma recusa de verdade que voltou à fila (sem a marca) também não é adotada.
    const recusada = await insertReturningId('wa_messages', base({ delivery_status: 'queued', attempts: 1, claimed_at: agora, delivery_error: 'http_error | recusada' }));
    assert.equal(await asTenant(() => WaMessage.adoptEcho({ conversationId: conversa.id, body: 'mesmo texto', externalId: 'ECO-X3' })), null);
    for (const id of [falhou, semTentativa, velha, recusada]) assert.equal((await linha(id)).external_id, null);
  });

  it('áudio: um 504 da rota de voz não cai para o sendMedia (duplicaria) e espera o eco', async () => {
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: '', attachment: anexoDeSaida('recado.ogg', 'audio/ogg; codecs=opus') });
    stub.audioStatus = 504;
    try {
      await WaOutboxWorker.tick();
    } finally {
      stub.audioStatus = 200;
    }
    assert.equal(audioCalls().length, 1);
    assert.equal(mediaCalls().length, 0, 'o áudio não pode sair de novo como mídia');
    const depois = await linha(body.data.id);
    assert.equal(depois.delivery_status, 'queued');
    assert.match(depois.delivery_error, /^maybe_sent \| /);
  });

  it('a classificação: prazo, conexão cortada e 5xx são ambíguos; recusa e número inválido, não', () => {
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'timeout', status: 504 })), true);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'unreachable', status: 502, vars: { reason: 'read ECONNRESET' } })), true);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'unreachable', status: 502, vars: { reason: 'connect ECONNREFUSED 10.0.0.1:8080' } })), false);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'unreachable', status: 502, vars: { reason: 'getaddrinfo ENOTFOUND evo' } })), false);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'http_error', status: 502, vars: { status: 500, body: '{}' } })), true);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'http_error', status: 502, vars: { status: 504, body: '' } })), true);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'http_error', status: 502, vars: { status: 503, body: 'service unavailable' } })), false);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'http_error', status: 502, vars: { status: 502, body: '' } })), false);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'http_error', status: 502, vars: { status: 400, body: 'Timed Out' } })), true);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'http_error', status: 502, vars: { status: 400, body: 'numero invalido' } })), false);
    assert.equal(isAmbiguousFailure(new WaError('x', { code: 'no_destination', status: 409 })), false);
    assert.equal(isAmbiguousFailure(new Error('bug')), false);
  });
});
