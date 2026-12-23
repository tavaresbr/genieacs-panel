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

const SUPPORT = 'painel-nome';
const SUPPORT_TOKEN = 'token-nome-111';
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


const { customerName, signatureName, signedText, originOf } = await import('../src/services/waSendService.js');

const setSigning = (on) => asTenant(() => WhatsAppConfigService.saveConfig({ signAgentName: on }));
const textoEnviado = () => sendTextCalls().at(-1)?.payload.text;
const listar = async (conversationId) => (await call(
  `${panelUrl}/api/whatsapp/conversations/${conversationId}/messages`,
  { headers: authHeaders(token) }
)).body.data.messages;

describe('o nome de quem mandou', () => {
  after(async () => { await setSigning(false); });

  it('desligado (padrão): o cliente recebe o texto como sempre, e o painel já sabe quem mandou', async () => {
    await setSigning(false);
    await clearOutbox();
    const conversa = await newConversation();
    await post(conversa.id, { body: 'bom dia' });
    await WaOutboxWorker.tick();
    assert.equal(textoEnviado(), 'bom dia');
    const mensagem = (await listar(conversa.id)).find((m) => m.body === 'bom dia');
    assert.equal(mensagem.sentByName, 'operator');
    assert.equal(mensagem.origin, 'user');
  });

  it('ligado: o texto sai com o nome, e o corpo guardado continua limpo', async () => {
    await setSigning(true);
    await clearOutbox();
    const conversa = await newConversation();
    const { body } = await post(conversa.id, { body: 'bom dia' });
    assert.equal(body.data.body, 'bom dia');
    assert.equal(body.data.sentByName, 'operator');
    await WaOutboxWorker.tick();
    assert.equal(textoEnviado(), '*Operator:*\nbom dia');
    assert.equal((await listar(conversa.id)).find((m) => m.id === body.data.id).body, 'bom dia');
  });

  it('reenviar uma falha não assina duas vezes', async () => {
    await setSigning(true);
    await clearOutbox();
    const conversa = await newConversation();
    stub.textStatus = 400;
    try {
      await post(conversa.id, { body: 'tente de novo' });
      await WaOutboxWorker.tick();
    } finally {
      stub.textStatus = 200;
    }
    requests.length = 0;
    await getDb()('wa_messages').where({ conversation_id: conversa.id }).update({ delivery_status: 'queued', attempts: 0, next_attempt_at: null });
    await WaOutboxWorker.tick();
    assert.equal(textoEnviado(), '*Operator:*\ntente de novo');
  });

  it('bot, campanha e alerta nunca levam nome', async () => {
    await setSigning(true);
    await clearOutbox();
    const conversa = await newConversation();
    for (const source of ['bot', 'campaign', 'alert']) {
      requests.length = 0;
      await asTenant(() => WaSendService.enqueue({ conversationId: conversa.id, body: `auto ${source}`, source, userId: userId }));
      await WaOutboxWorker.tick();
      assert.equal(textoEnviado(), `auto ${source}`, source);
    }
    const origens = (await listar(conversa.id)).map((m) => m.origin);
    assert.ok(origens.includes('bot') && origens.includes('campaign') && origens.includes('alert'));
  });

  it('conversa de grupo e modelo da Meta não levam nome', async () => {
    await setSigning(true);
    await clearOutbox();
    const grupo = await newConversation({ thread: '120363000000000001@g.us', phone: '', lid: '' });
    await getDb()('wa_conversations').where({ id: grupo.id }).update({ is_group: true });
    const conversation = await asTenant(() => WaConversation.getById(grupo.id));
    const assinada = await WaSendService.withSignature(
      { source: 'operator', sent_by: userId, body: 'oi grupo', is_note: false },
      conversation,
      { signAgentName: true }
    );
    assert.equal(assinada.body, 'oi grupo');
    const comModelo = await WaSendService.withSignature(
      { source: 'operator', sent_by: userId, body: 'oi', meta_template: '{}' },
      { is_group: false },
      { signAgentName: true }
    );
    assert.equal(comModelo.body, 'oi');
  });

  it('mídia: a legenda leva o nome; sem legenda ou em áudio, nada é inventado', async () => {
    await setSigning(true);
    await clearOutbox();
    const conversa = await newConversation();
    await post(conversa.id, { body: 'segue o arquivo', attachment: anexoDeSaida('doc.pdf', 'application/pdf') });
    await WaOutboxWorker.tick();
    assert.equal(mediaCalls().at(-1).payload.caption, '*Operator:*\nsegue o arquivo');

    await clearOutbox();
    const outra = await newConversation();
    await post(outra.id, { body: '', attachment: anexoDeSaida('doc2.pdf', 'application/pdf') });
    await WaOutboxWorker.tick();
    assert.ok(!String(mediaCalls().at(-1).payload.caption || '').includes('operator'), 'sem legenda não vira assinatura');

    await clearOutbox();
    const voz = await newConversation();
    await post(voz.id, { body: 'ouça', attachment: anexoDeSaida('recado.ogg', 'audio/ogg; codecs=opus') });
    await WaOutboxWorker.tick();
    assert.equal(audioCalls().length + mediaCalls().length >= 1, true);
    for (const chamada of [...audioCalls(), ...mediaCalls()]) {
      assert.ok(!JSON.stringify(chamada.payload).includes('*operator:*'), 'áudio não leva nome');
    }
  });

  it('o eco do celular da empresa aparece como "phone", sem nome', async () => {
    const conversa = await newConversation();
    const agora = new Date();
    await getDb()('wa_messages').insert({
      conversation_id: conversa.id, direction: 'out', body: 'digitado no celular', is_note: false,
      delivery_status: 'sent', external_id: 'ECO-1', source: 'operator', created_at: agora, updated_at: agora
    });
    const mensagem = (await listar(conversa.id)).find((m) => m.externalId === 'ECO-1');
    assert.equal(mensagem.origin, 'phone');
    assert.equal(mensagem.sentByName, null);
  });

  it('a chave valida o tipo, grava e relê', async () => {
    const put = (value) => call(`${panelUrl}/api/whatsapp/config`, {
      method: 'PUT', headers: authHeaders(token), body: { signAgentName: value }
    });
    assert.equal((await put(true)).status, 200);
    assert.equal((await call(`${panelUrl}/api/whatsapp/config`, { headers: authHeaders(token) })).body.data.signAgentName, true);
    await put(false);
    assert.equal((await call(`${panelUrl}/api/whatsapp/config`, { headers: authHeaders(token) })).body.data.signAgentName, false);
    // Um valor que não é verdadeiro de verdade não liga.
    await put('sim');
    assert.equal((await call(`${panelUrl}/api/whatsapp/config`, { headers: authHeaders(token) })).body.data.signAgentName, false);
  });
});

describe('a assinatura sai do login, nunca é o login', () => {
  const assinar = async (login) => {
    await getDb()('users').where({ id: userId }).update({ username: login });
    try {
      const mensagem = { body: 'oi', source: 'operator', sent_by: userId };
      return (await asTenant(() => WaSendService.withSignature(mensagem, {}, { signAgentName: true }))).body;
    } finally {
      await getDb()('users').where({ id: userId }).update({ username: 'operator' });
    }
  };

  it('login em e-mail ou com ponto manda só o primeiro nome; curto demais sai sem assinatura', async () => {
    assert.equal(await assinar('sabrina.alves@provedor.com.br'), '*Sabrina:*\noi');
    assert.equal(await assinar('s.alves'), 'oi');
  });
});

describe('o eco do servidor com a assinatura', () => {
  it('adota a linha do painel em vez de inserir uma segunda bolha', async () => {
    const conversa = await newConversation();
    const agora = new Date();
    const id = await insertReturningId('wa_messages', {
      conversation_id: conversa.id, direction: 'out', body: 'olá', is_note: false,
      delivery_status: 'sending', external_id: null, source: 'operator', sent_by: userId, created_at: agora, updated_at: agora
    });
    assert.ok(id, 'a linha de partida existe');
    const adotada = await asTenant(() => WaMessage.adoptEcho({ conversationId: conversa.id, body: '*operator:*\nolá', externalId: 'ECO-SIGN-1' }));
    assert.equal(adotada, id);
    const naoAdota = await asTenant(() => WaMessage.adoptEcho({ conversationId: conversa.id, body: '*operator:*\noutro texto', externalId: 'ECO-SIGN-2' }));
    assert.equal(naoAdota, null);
  });
});

describe('o nome na assinatura (funções puras)', () => {
  it('tira as marcas de formatação, quebras e corta no limite', () => {
    assert.equal(signatureName('  *Sa_bri~na*\n`x`  '), 'Sa bri na x');
    assert.equal(signatureName('a'.repeat(80)).length, 40);
    assert.equal(signatureName('***'), '');
    assert.equal(signatureName(null), '');
  });
  it('tira marcas invisíveis e de direção', () => {
    assert.equal(signatureName('An\u200ba\u202e \u2066Lu\u2069\u200f'), 'Ana Lu');
  });
  it('o cliente vê só o primeiro nome tirado do login', () => {
    assert.equal(customerName('joao.silva@provedor.com.br'), 'Joao');
    assert.equal(customerName('joao.silva'), 'Joao');
    assert.equal(customerName('MARIA_souza'), 'Maria');
    assert.equal(customerName('ana-paula'), 'Ana');
    assert.equal(customerName('carlos1987'), 'Carlos');
    assert.equal(customerName('01.pedro'), 'Pedro');
    assert.equal(customerName('\u202ejo\u200bana'), 'Joana');
    // Qualquer coisa que não seja letra separa.
    assert.equal(customerName('DOMINIO\\joao'), 'Dominio');
    assert.equal(customerName('joao/admin'), 'Joao');
    assert.equal(customerName('ana|fin'), 'Ana');
    assert.equal(customerName('ana+bot'), 'Ana');
    assert.equal(customerName('(bia),suporte'), 'Bia');
    assert.equal(customerName('a+b'), '');
    assert.equal(customerName('jose\u0301!x'), 'Jose\u0301');
    assert.equal(customerName('a'.repeat(50)).length, 20);
    for (const curto of ['j.silva', 'x', '42', '@dominio.com', '___', '', null]) assert.equal(customerName(curto), '', String(curto));
  });
  it('assina só se couber e se houver nome e texto', () => {
    assert.equal(signedText('oi', 'Ana', 4096), '*Ana:*\noi');
    assert.equal(signedText('oi', '', 4096), null);
    assert.equal(signedText('', 'Ana', 4096), null);
    assert.equal(signedText('x'.repeat(4096), 'Ana', 4096), null);
  });
  it('a origem de cada saída', () => {
    assert.equal(originOf({ direction: 'in' }), null);
    assert.equal(originOf({ direction: 'out', source: 'operator', sent_by: 3 }), 'user');
    assert.equal(originOf({ direction: 'out', source: 'operator', sent_by: null, external_id: 'X' }), 'phone');
    assert.equal(originOf({ direction: 'out', source: 'operator', sent_by: null, external_id: null }), 'system');
    assert.equal(originOf({ direction: 'out', source: 'bot' }), 'bot');
  });
});
