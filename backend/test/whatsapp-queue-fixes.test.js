import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  asTenant, authHeaders, call, getDb, insertReturningId, startTestServers, stopTestServers, waInboundIdle
} from './helpers/harness.js';
import { rotearBaseReal } from './helpers/evolutionRoute.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage, RECLAIM_MS, ECHO_BAND, ORDERED_SOURCES } = await import('../src/models/WaMessage.js');
const { default: WaOutboxWorker, PASS_BUDGET_MS } = await import('../src/services/waOutboxWorker.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');
const { default: WaHealthService } = await import('../src/services/waHealthService.js');
const { sendMediaRequest } = await import('../src/utils/wa/evolutionApi.js');
const { outDir } = await import('../src/services/waAttachmentService.js');
const { isUniqueViolation } = await import('../src/config/database.js');

/**
 * A fila de saída do WhatsApp: o que a busca por erros do módulo de chat achou em
 * "envio e fila".
 *
 * O servidor Evolution é um dublê em loopback alcançado pelo TRANSPORTE REAL
 * (`rotearBaseReal`), para que prazo, teto de resposta e `agent: false` sejam os de produção.
 *
 * Todo horário gravado aqui é de segundo inteiro: o `TIMESTAMP` do MySQL não guarda
 * milissegundos, e uma comparação de ms passaria no SQLite e falharia lá.
 */
const EVO_BASE = 'https://evo.fila.test';
const INSTANCE = 'painel-fila';
const INSTANCE_TOKEN = 'token-fila-111';
const WEBHOOK_TOKEN = 'webhook-fila-222';

let panelUrl;
let token;
let tenantId;
let accountId;
let evoServer;
let desfazerRota;
let saida;

/** O que o dublê responde, por teste. */
const stub = {
  /** Status do `sendText`; uma função recebe o pedido e devolve o status daquele pedido. */
  textStatus: 200,
  textBody: null,
  /** Espera antes de responder (ms): o servidor lento. */
  delayMs: 0,
  nextId: 0
};
const repor = () => Object.assign(stub, { textStatus: 200, textBody: null, delayMs: 0 });

/** Todo pedido que o dublê viu: `{ path, payload, connection }`. */
const requests = [];
const sendTextCalls = () => requests.filter((r) => r.path.startsWith('/message/sendText/'));
const mediaCalls = () => requests.filter((r) => r.path.startsWith('/message/sendMedia/'));
const envios = () => requests.filter((r) => r.path.startsWith('/message/'));

function startEvolutionStub() {
  evoServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
      const path = req.url.split('?')[0];
      const pedido = { path, payload, connection: String(req.headers.connection || '').toLowerCase() };
      requests.push(pedido);
      const send = (status, data) => setTimeout(() => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      }, stub.delayMs);
      const accepted = () => {
        stub.nextId += 1;
        return { key: { id: `EVO-FILA-${stub.nextId}`, remoteJid: payload.number }, status: 'PENDING' };
      };
      if (path.startsWith('/message/sendText/')) {
        const status = typeof stub.textStatus === 'function' ? stub.textStatus(pedido) : stub.textStatus;
        return status === 200 ? send(200, accepted()) : send(status, stub.textBody ?? { message: 'bad gateway' });
      }
      if (path.startsWith('/message/sendMedia/')) return send(201, accepted());
      return send(404, { message: 'unknown route' });
    });
  });
  return new Promise((resolve) => {
    evoServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${evoServer.address().port}`));
  });
}

/** Agora, em segundo inteiro, mais um deslocamento. */
const seg = (deslocamentoMs = 0) => new Date(Math.floor(Date.now() / 1000) * 1000 + deslocamentoMs);

let threadSeq = 0;
async function novaConversa() {
  threadSeq += 1;
  const numero = `55939822205${String(threadSeq).padStart(2, '0')}`;
  return asTenant(() => WaConversation.ensure({
    accountId,
    externalThreadId: `${numero}@s.whatsapp.net`,
    waPhone: numero,
    waLid: null,
    pushName: 'Cliente'
  }));
}

/** Uma linha de saída escrita direto no estado que o teste precisa. */
async function semear(conversa, extra = {}) {
  const agora = seg();
  return insertReturningId('wa_messages', {
    tenant_id: tenantId,
    conversation_id: conversa.id,
    direction: 'out',
    is_note: false,
    body: 'segue a segunda via',
    source: 'alert',
    delivery_status: 'queued',
    attempts: 0,
    created_at: agora,
    updated_at: agora,
    ...extra
  });
}

const linha = (id) => getDb()('wa_messages').where({ id }).first();
const deSaida = (conversa) => getDb()('wa_messages').where({ conversation_id: conversa.id, direction: 'out' }).orderBy('id');

const eco = (conversa, externalId, extra = {}) => asTenant(() => WaMessage.adoptEcho({
  conversationId: conversa.id, body: 'segue a segunda via', externalId, hasMedia: false, ...extra
}));

/** Fila e minuto zerados: cada teste conta só os próprios pedidos. */
async function limpar() {
  await getDb()('wa_messages').whereIn('delivery_status', ['queued', 'sending']).del();
  await getDb()('app_state').where({ key: WaOutboxWorker.WINDOW_KEY }).del();
  WaOutboxWorker.stop();
  WaOutboxWorker.running = false;
  requests.length = 0;
  repor();
}

/** O eco como o Evolution v2 o manda: pelo webhook, por HTTP. */
async function ecoPeloWebhook(conversa, { id, texto }) {
  const resposta = await call(`${panelUrl}/api/whatsapp-webhook?t=${WEBHOOK_TOKEN}`, {
    method: 'POST',
    body: {
      event: 'messages.upsert',
      instance: INSTANCE,
      data: {
        key: { remoteJid: conversa.external_thread_id, fromMe: true, id },
        pushName: 'Provedor',
        message: { conversation: texto },
        messageType: 'conversation',
        messageTimestamp: Math.floor(Date.now() / 1000)
      }
    }
  });
  await waInboundIdle();
  return resposta;
}

before(async () => {
  ({ panelUrl } = await startTestServers());
  desfazerRota = rotearBaseReal(EVO_BASE, await startEvolutionStub());

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;

  await asTenant(() => WhatsAppConfigService.saveConfig({
    enabled: true,
    webhookBaseUrl: 'https://painel.fila.test/api/whatsapp-webhook',
    rateLimitPerMin: 60
  }));
  const conta = await asTenant(() => WhatsAppAccount.create({
    name: INSTANCE,
    purpose: 'support',
    flavor: 'v2',
    base_url: EVO_BASE,
    status: 'connected',
    is_default: true,
    ...WhatsAppConfigService.encryptInstanceToken(INSTANCE_TOKEN),
    ...WhatsAppConfigService.encryptWebhookToken(WEBHOOK_TOKEN)
  }));
  accountId = conta.id;
  tenantId = conta.tenant_id ?? (await getDb()('tenants').orderBy('id', 'asc').first()).id;
  saida = await asTenant(() => outDir());
});

after(async () => {
  desfazerRota?.();
  WaOutboxWorker.stop();
  await new Promise((resolve) => evoServer.close(resolve));
  await stopTestServers();
});

beforeEach(limpar);

describe('a mensagem apagada não sai', () => {
  it('"Reenviar" recusa a apagada (modelo e rota)', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { delivery_status: 'failed', attempts: 7, deleted_at: seg() });
    assert.equal(await asTenant(() => WaMessage.requeue(id)), null);
    const resposta = await call(`${panelUrl}/api/whatsapp/messages/${id}/requeue`, {
      method: 'POST', headers: authHeaders(token)
    });
    assert.equal(resposta.status, 409);
    assert.equal(resposta.body.code, 'message_not_requeueable');
    assert.equal((await linha(id)).delivery_status, 'failed');
  });

  it('"Reenviar falhas" pula a apagada e leva a vizinha', async () => {
    const conversa = await novaConversa();
    const apagada = await semear(conversa, { delivery_status: 'failed', attempts: 7, deleted_at: seg() });
    const viva = await semear(conversa, { delivery_status: 'failed', attempts: 7 });
    const quantas = await asTenant(() => WaMessage.requeueFailedSince(seg(-60_000)));
    assert.equal(quantas, 1);
    assert.equal((await linha(apagada)).delivery_status, 'failed');
    assert.equal((await linha(viva)).delivery_status, 'queued');
  });

  it('a apagada que ainda esperava na fila é fechada pela passada, e nada vai ao servidor', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { deleted_at: seg() });
    await WaOutboxWorker.tick();
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'failed');
    assert.match(depois.delivery_error, /^deleted \| apagada antes de sair/);
    assert.doesNotMatch(depois.delivery_error, /maybe_sent/);
    assert.equal(depois.next_attempt_at, null);
    assert.equal(envios().length, 0);
    // E não volta: fechada, a passada seguinte não a vê.
    await WaOutboxWorker.tick();
    assert.equal(envios().length, 0);
  });

  it('a apagada em espera de retentativa (ainda não vencida) também é fechada', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { deleted_at: seg(), attempts: 1, next_attempt_at: seg(600_000) });
    assert.equal(await asTenant(() => WaMessage.closeDeletedPending()), 1);
    assert.equal((await linha(id)).delivery_status, 'failed');
  });

  it('o `claim` não toma a apagada: devolve nulo e a fecha', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { deleted_at: seg() });
    assert.equal(await asTenant(() => WaMessage.claim(id)), null);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'failed');
    assert.equal(depois.attempts, 0, 'não contou tentativa');
    assert.deepEqual(await asTenant(() => WaMessage.listSendable(20)), []);
  });

  it('a apagada presa em "enviando" além do prazo não é retomada nem sendo texto automático', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, {
      delivery_status: 'sending', attempts: 1, claimed_at: seg(-RECLAIM_MS - 60_000), deleted_at: seg()
    });
    await WaOutboxWorker.tick();
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'failed');
    assert.match(depois.delivery_error, /^maybe_sent \| interrupted/);
    assert.equal(envios().length, 0);
  });

  it('o eco não adota a apagada', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { delivery_status: 'sent', attempts: 1, claimed_at: seg(), deleted_at: seg() });
    assert.equal(await eco(conversa, 'ECO-APAGADA'), null);
    assert.equal((await linha(id)).external_id, null);
  });

  it('a saúde não conta a apagada como fila nem como falha', async () => {
    const antes = await asTenant(() => WaHealthService.outbox());
    const conversa = await novaConversa();
    await semear(conversa, { deleted_at: seg(), created_at: seg(-3_600_000) });
    await semear(conversa, { delivery_status: 'failed', attempts: 7, deleted_at: seg() });
    const depois = await asTenant(() => WaHealthService.outbox());
    assert.equal(depois.queued, antes.queued);
    assert.equal(depois.failed24h, antes.failed24h);
    assert.equal(depois.oldestQueuedAt, antes.oldestQueuedAt);
  });
});

describe('o eco e a linha que voltou para a fila', () => {
  it('a faixa de escolha é sending > sent > failed > queued', () => {
    assert.ok(ECHO_BAND.sending < ECHO_BAND.sent);
    assert.ok(ECHO_BAND.sent < ECHO_BAND.failed);
    assert.ok(ECHO_BAND.failed < ECHO_BAND.queued);
  });

  it('adota a `queued` que já teve tentativa (502 depois de o servidor enviar), e ela não sai de novo', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, {
      attempts: 1, claimed_at: seg(-5_000), next_attempt_at: seg(-1_000), delivery_error: 'http_error | whatsapp.error.httpError | status=502'
    });
    assert.equal(await eco(conversa, 'ECO-RETENTATIVA'), id);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.external_id, 'ECO-RETENTATIVA');
    assert.equal(depois.delivery_error, null);
    assert.equal(depois.next_attempt_at, null);
    await WaOutboxWorker.tick();
    assert.equal(envios().length, 0);
  });

  it('adota a `queued` marcada `echo_pending` (a regra do envio sem confirmação continua)', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, {
      attempts: 1, claimed_at: seg(-5_000), next_attempt_at: seg(30_000), delivery_error: 'echo_pending | http_error | status=500'
    });
    assert.equal(await eco(conversa, 'ECO-PENDENTE'), id);
    assert.equal((await linha(id)).delivery_status, 'sent');
  });

  it('não adota a `queued` que nunca saiu, nem a que o atendente reenviou', async () => {
    const conversa = await novaConversa();
    const nunca = await semear(conversa);
    // O que `requeue` deixa: tentativas zeradas, sem erro, com o `claimed_at` limpo.
    const reenviada = await semear(conversa, { attempts: 0, claimed_at: null, delivery_error: null });
    assert.equal(await eco(conversa, 'ECO-NUNCA-SAIU'), null);
    assert.equal((await linha(nunca)).external_id, null);
    assert.equal((await linha(reenviada)).external_id, null);
  });

  it('não adota fora da janela: tentativa de 11 minutos atrás, `queued` ou `sent` sem id', async () => {
    const conversa = await novaConversa();
    const velha = seg(-11 * 60_000);
    await semear(conversa, { attempts: 1, claimed_at: velha, next_attempt_at: seg(60_000) });
    await semear(conversa, { delivery_status: 'sent', attempts: 1, claimed_at: velha, created_at: velha });
    assert.equal(await eco(conversa, 'ECO-FORA-DA-JANELA'), null);
  });

  it('com uma `queued` em retentativa ao lado da que ACABOU de sair (ainda sem id), o eco é da que saiu', async () => {
    const conversa = await novaConversa();
    // A mais antiga levou 503 e voltou para a fila; a mais nova saiu e a resposta ainda não gravou o id.
    const naFila = await semear(conversa, { attempts: 1, claimed_at: seg(-8_000), next_attempt_at: seg(20_000) });
    const saiu = await semear(conversa, { delivery_status: 'sent', attempts: 1, claimed_at: seg(-2_000) });
    assert.equal(await eco(conversa, 'ECO-DA-QUE-SAIU'), saiu);
    const fila = await linha(naFila);
    assert.equal(fila.delivery_status, 'queued', 'a que nunca saiu continua na fila');
    assert.equal(fila.external_id, null);
    assert.equal((await linha(saiu)).external_id, 'ECO-DA-QUE-SAIU');
  });

  it('a faixa inteira, em ordem: enviando, enviada sem id, não confirmada, na fila', async () => {
    const conversa = await novaConversa();
    // Semeadas na ordem INVERSA da faixa: o id mais antigo é o da fila.
    const naFila = await semear(conversa, { attempts: 1, claimed_at: seg(-9_000), next_attempt_at: seg(20_000) });
    const duvidosa = await semear(conversa, {
      source: 'operator', delivery_status: 'failed', attempts: 1, claimed_at: seg(-8_000), delivery_error: 'maybe_sent | timeout'
    });
    const recusada = await semear(conversa, {
      source: 'operator', delivery_status: 'failed', attempts: 1, claimed_at: seg(-8_000), delivery_error: 'http_error | numero invalido'
    });
    const enviada = await semear(conversa, { delivery_status: 'sent', attempts: 1, claimed_at: seg(-7_000) });
    const saindo = await semear(conversa, { delivery_status: 'sending', attempts: 1, claimed_at: seg(-1_000) });

    assert.equal(await eco(conversa, 'FAIXA-1'), saindo);
    assert.equal((await linha(saindo)).delivery_status, 'sending', 'quem fecha a linha em envio é o próprio envio');
    assert.equal(await eco(conversa, 'FAIXA-2'), enviada);
    assert.equal(await eco(conversa, 'FAIXA-3'), duvidosa);
    assert.equal((await linha(duvidosa)).delivery_status, 'sent');
    assert.equal(await eco(conversa, 'FAIXA-4'), naFila);
    assert.equal((await linha(naFila)).delivery_status, 'sent');
    // A recusa de verdade não saiu: nenhum eco a confirma.
    assert.equal(await eco(conversa, 'FAIXA-5'), null);
    const fim = await linha(recusada);
    assert.equal(fim.delivery_status, 'failed');
    assert.equal(fim.external_id, null);
  });

  it('dentro da mesma faixa, a mais antiga primeiro', async () => {
    const conversa = await novaConversa();
    const primeira = await semear(conversa, { delivery_status: 'sent', attempts: 1, claimed_at: seg(-4_000) });
    const segunda = await semear(conversa, { delivery_status: 'sent', attempts: 1, claimed_at: seg(-3_000) });
    assert.equal(await eco(conversa, 'ORDEM-1'), primeira);
    assert.equal(await eco(conversa, 'ORDEM-2'), segunda);
  });
});

describe('o eco perdendo a corrida para a fila', () => {
  /** Roda `mexer` entre a leitura das candidatas e a escrita do eco, só na primeira leitura. */
  async function comCorrida(mexer, fn) {
    const original = WaMessage.echoCandidates;
    let leituras = 0;
    WaMessage.echoCandidates = async function candidatas(args) {
      const rows = await original.call(this, args);
      leituras += 1;
      if (leituras === 1) await mexer();
      return rows;
    };
    try {
      return { resultado: await fn(), leituras };
    } finally {
      WaMessage.echoCandidates = original;
    }
  }

  it('a fila pega a linha (tentativa 2) antes da escrita: o id entra assim mesmo e o pedido não parte', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { attempts: 1, claimed_at: seg(-40_000), next_attempt_at: seg(-1_000) });
    let tomada;
    const { resultado, leituras } = await comCorrida(
      async () => { tomada = await asTenant(() => WaMessage.claim(id)); },
      () => eco(conversa, 'ECO-CORRIDA-1')
    );
    assert.ok(tomada, 'a fila tomou a linha no meio');
    assert.equal(resultado, id);
    assert.equal(leituras, 2, 'releu depois de perder a escrita');
    const noMeio = await linha(id);
    assert.equal(noMeio.delivery_status, 'sending');
    assert.equal(noMeio.external_id, 'ECO-CORRIDA-1');

    // O que `deliver` faz a partir daqui: relê antes de despachar e não envia.
    const original = WaMessage.claim;
    WaMessage.claim = async () => tomada;
    try {
      assert.equal(await asTenant(() => WaOutboxWorker.deliver(id)), 'sent');
    } finally {
      WaMessage.claim = original;
    }
    assert.equal(envios().length, 0, 'a tentativa 2 não foi ao servidor');
    assert.equal((await linha(id)).delivery_status, 'sent');
  });

  it('a linha em envio vira "não confirmado" no meio: o eco relê e a confirma', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { source: 'operator', delivery_status: 'sending', attempts: 1, claimed_at: seg(-2_000) });
    const { resultado } = await comCorrida(
      () => getDb()('wa_messages').where({ id }).update({ delivery_status: 'failed', delivery_error: 'maybe_sent | timeout' }),
      () => eco(conversa, 'ECO-CORRIDA-2')
    );
    assert.equal(resultado, id);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.delivery_error, null);
    assert.equal(depois.external_id, 'ECO-CORRIDA-2');
  });

  it('o atendente reenvia a não confirmada no meio: a adoção desiste', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, {
      source: 'operator', delivery_status: 'failed', attempts: 1, claimed_at: seg(-2_000), delivery_error: 'maybe_sent | timeout'
    });
    const { resultado } = await comCorrida(
      () => asTenant(() => WaMessage.requeue(id)),
      () => eco(conversa, 'ECO-CORRIDA-3')
    );
    assert.equal(resultado, null);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'queued');
    assert.equal(depois.external_id, null);
  });

  it('a confirmação de saída grava o id no meio: o eco não escreve por cima', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { delivery_status: 'sending', attempts: 1, claimed_at: seg(-2_000) });
    const { resultado } = await comCorrida(
      () => asTenant(() => WaMessage.recordSent(id, { externalId: 'ID-DA-RESPOSTA' })),
      () => eco(conversa, 'ECO-CORRIDA-4')
    );
    assert.equal(resultado, null);
    assert.equal((await linha(id)).external_id, 'ID-DA-RESPOSTA');
  });
});

describe('o registro do envio (`recordSent`)', () => {
  it('estado e id numa única escrita', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, { delivery_status: 'sending', attempts: 1, claimed_at: seg() });
    const escritas = [];
    const ouvir = (consulta) => {
      if (/^\s*update\b/i.test(consulta.sql) && /wa_messages/.test(consulta.sql)) escritas.push(consulta.sql);
    };
    const db = getDb();
    db.on('query', ouvir);
    try {
      await asTenant(() => WaMessage.recordSent(id, { externalId: 'UMA-ESCRITA', sentAs: null }));
    } finally {
      db.removeListener('query', ouvir);
    }
    assert.equal(escritas.length, 1, escritas.join('\n'));
    assert.match(escritas[0], /delivery_status/);
    assert.match(escritas[0], /external_id/);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.external_id, 'UMA-ESCRITA');
    assert.equal(depois.delivery_error, null);
  });

  it('promove a que voltou para a fila e a não confirmada; a recusa de verdade fica; o recibo não regride', async () => {
    const conversa = await novaConversa();
    const naFila = await semear(conversa, { attempts: 1, claimed_at: seg(), next_attempt_at: seg(30_000), delivery_error: 'echo_pending | x' });
    const duvidosa = await semear(conversa, { delivery_status: 'failed', attempts: 1, delivery_error: 'maybe_sent | interrupted' });
    const recusada = await semear(conversa, { delivery_status: 'failed', attempts: 1, delivery_error: 'http_error | numero invalido' });
    const entregue = await semear(conversa, { delivery_status: 'delivered', attempts: 1, external_id: 'JA-ENTREGUE' });

    await asTenant(() => WaMessage.recordSent(naFila, { externalId: 'PROMOVE-1' }));
    await asTenant(() => WaMessage.recordSent(duvidosa, { externalId: 'PROMOVE-2' }));
    await asTenant(() => WaMessage.recordSent(recusada, { externalId: 'PROMOVE-3' }));
    await asTenant(() => WaMessage.recordSent(entregue, { externalId: 'JA-ENTREGUE' }));

    const a = await linha(naFila);
    assert.equal(a.delivery_status, 'sent');
    assert.equal(a.delivery_error, null);
    assert.equal(a.next_attempt_at, null);
    assert.equal((await linha(duvidosa)).delivery_status, 'sent');
    const c = await linha(recusada);
    assert.equal(c.delivery_status, 'failed', 'sem a marca, a falha fica');
    assert.equal(c.external_id, 'PROMOVE-3', 'mas ela saiu: ganha o id e deixa de ser reenviável');
    assert.equal(await asTenant(() => WaMessage.requeue(recusada)), null);
    assert.equal((await linha(entregue)).delivery_status, 'delivered');
  });

  it('o id da resposta substitui o que o eco gravou; resposta sem id não apaga o do eco', async () => {
    const conversa = await novaConversa();
    const trocada = await semear(conversa, { delivery_status: 'sending', attempts: 1, claimed_at: seg(), external_id: 'ID-DO-ECO-VIZINHO' });
    const mantida = await semear(conversa, { delivery_status: 'sending', attempts: 1, claimed_at: seg(), external_id: 'ID-DO-ECO' });
    await asTenant(() => WaMessage.recordSent(trocada, { externalId: 'ID-DA-RESPOSTA-2' }));
    await asTenant(() => WaMessage.recordSent(mantida, { externalId: null }));
    const a = await linha(trocada);
    assert.equal(a.external_id, 'ID-DA-RESPOSTA-2');
    assert.equal(a.delivery_status, 'sent');
    const b = await linha(mantida);
    assert.equal(b.external_id, 'ID-DO-ECO');
    assert.equal(b.delivery_status, 'sent');
  });

  it('id que já está em outra linha: a violação sobe do `recordSent` real, e `gravarEnvio` fecha a linha sem reenviar', async () => {
    const conversa = await novaConversa();
    // O eco chegou primeiro e INSERIU a bolha com o id (não havia linha para adotar).
    await semear(conversa, { delivery_status: 'sent', attempts: 0, external_id: 'ID-REPETIDO' });
    const id = await semear(conversa, { delivery_status: 'sending', attempts: 1, claimed_at: seg() });

    await assert.rejects(
      () => asTenant(() => WaMessage.recordSent(id, { externalId: 'ID-REPETIDO' })),
      (error) => isUniqueViolation(error)
    );
    assert.equal((await linha(id)).delivery_status, 'sending', 'a escrita recusada não deixou a linha pela metade');

    await asTenant(() => WaOutboxWorker.gravarEnvio({ id }, 'ID-REPETIDO', null, [0, 0, 0]));
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.external_id, null);
    await WaOutboxWorker.tick();
    assert.equal(envios().length, 0);
  });
});

describe('a passada da fila', () => {
  it('uma passada de um provedor em andamento não segura a dos outros', async () => {
    const db = getDb();
    const outro = await insertReturningId('tenants', { slug: `fila-${Date.now()}`, name: 'Outro provedor', status: 'active' });
    const originais = { p: WaMessage.providersWithSendable, t: WaOutboxWorker.tickForTenant };
    const { currentTenantId } = await import('../src/config/tenantContext.js');
    const visitas = [];
    let soltar;
    const trava = new Promise((resolve) => { soltar = resolve; });
    WaMessage.providersWithSendable = async () => [tenantId, outro];
    WaOutboxWorker.tickForTenant = async () => {
      const quem = currentTenantId();
      visitas.push(quem);
      // Só o primeiro provedor tem o servidor lento.
      if (quem === tenantId) await trava;
      return { sent: 1, failed: 0, skipped: null };
    };
    try {
      const primeira = WaOutboxWorker.tick();
      await new Promise((resolve) => { setTimeout(resolve, 50); });
      assert.equal(WaOutboxWorker.busy.has(tenantId), true);
      const segunda = await WaOutboxWorker.tick();
      // O provedor preso foi pulado; o outro foi servido de novo.
      assert.equal(visitas.filter((quem) => quem === tenantId).length, 1);
      assert.equal(visitas.filter((quem) => quem === outro).length, 2);
      assert.equal(segunda.sent, 1);
      assert.equal(segunda.skipped, 'busy');
      soltar();
      await primeira;
      assert.equal(WaOutboxWorker.busy.size, 0);
      assert.equal(WaOutboxWorker.running, false);
    } finally {
      soltar();
      WaMessage.providersWithSendable = originais.p;
      WaOutboxWorker.tickForTenant = originais.t;
      WaOutboxWorker.running = false;
      await db('tenants').where({ id: outro }).del();
    }
  });

  it('a trava é solta mesmo quando a passada lança', async () => {
    const original = WaOutboxWorker.tickForTenant;
    WaOutboxWorker.tickForTenant = async () => { throw new Error('falha inesperada'); };
    try {
      await assert.rejects(() => asTenant(() => WaOutboxWorker.lockedPass()), /falha inesperada/);
    } finally {
      WaOutboxWorker.tickForTenant = original;
    }
    assert.equal(WaOutboxWorker.busy.size, 0);
  });

  it('duas passadas de verdade sobrepostas, com o servidor lento: um pedido, uma linha enviada', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa);
    stub.delayMs = 300;
    const resultados = await Promise.all([WaOutboxWorker.tick(), WaOutboxWorker.tick()]);
    assert.equal(sendTextCalls().length, 1);
    assert.equal(resultados.reduce((soma, r) => soma + r.sent, 0), 1);
    const depois = await linha(id);
    assert.equal(depois.delivery_status, 'sent');
    assert.equal(depois.attempts, 1);
    assert.equal(WaOutboxWorker.busy.size, 0);
  });

  it('passado o orçamento de tempo, a passada para entre mensagens e não deixa nada em "enviando"', async () => {
    const conversa = await novaConversa();
    const ids = [await semear(conversa, { source: 'operator' }), await semear(conversa, { source: 'operator' }), await semear(conversa, { source: 'operator' })];
    const relogio = Date.now;
    const entregar = WaOutboxWorker.deliver;
    let adiantado = 0;
    Date.now = () => relogio() + adiantado;
    // Cada envio "demora" o orçamento inteiro.
    WaOutboxWorker.deliver = async function lento(id) {
      const resultado = await entregar.call(this, id);
      adiantado += PASS_BUDGET_MS;
      return resultado;
    };
    let resumo;
    try {
      resumo = await asTenant(() => WaOutboxWorker.tickForTenant());
    } finally {
      Date.now = relogio;
      WaOutboxWorker.deliver = entregar;
    }
    assert.equal(resumo.sent, 1);
    assert.equal(resumo.skipped, 'pass_budget');
    assert.equal(sendTextCalls().length, 1);
    const estados = (await getDb()('wa_messages').whereIn('id', ids).orderBy('id')).map((row) => row.delivery_status);
    assert.deepEqual(estados, ['sent', 'queued', 'queued']);
    // A passada seguinte leva o resto.
    await WaOutboxWorker.tick();
    assert.equal(sendTextCalls().length, 3);
  });

  it('a parte que falha agora segura as irmãs da mesma resposta nesta passada; outra conversa sai', async () => {
    assert.ok(ORDERED_SOURCES.includes('bot'));
    const conversa = await novaConversa();
    const outra = await novaConversa();
    const criada = seg(-3_000);
    const parte1 = await semear(conversa, { source: 'bot', body: 'parte 1', created_at: criada });
    const parte2 = await semear(conversa, { source: 'bot', body: 'parte 2', created_at: criada });
    const vizinha = await semear(outra, { source: 'bot', body: 'outra conversa', created_at: criada });
    // 503: o servidor não enviou; a linha volta para a fila com recuo.
    stub.textStatus = (pedido) => (pedido.payload.text === 'parte 1' ? 503 : 200);
    stub.textBody = { message: 'service unavailable' };
    await WaOutboxWorker.tick();
    assert.deepEqual(sendTextCalls().map((r) => r.payload.text), ['parte 1', 'outra conversa']);
    assert.equal((await linha(parte1)).delivery_status, 'queued');
    const segunda = await linha(parte2);
    assert.equal(segunda.delivery_status, 'queued');
    assert.equal(segunda.attempts, 0, 'a irmã nem foi tomada');
    assert.equal((await linha(vizinha)).delivery_status, 'sent');
  });

  it('a linha presa em "enviando" já com id é solta, mesmo sendo a única pendência e com o WhatsApp desligado', async () => {
    const conversa = await novaConversa();
    const id = await semear(conversa, {
      delivery_status: 'sending', attempts: 1, claimed_at: seg(-RECLAIM_MS - 60_000), external_id: 'PRESA-COM-ID'
    });
    const recente = await semear(conversa, {
      delivery_status: 'sending', attempts: 1, claimed_at: seg(-1_000), external_id: 'AINDA-SAINDO'
    });
    assert.ok((await WaMessage.providersWithSendable()).includes(tenantId), 'o provedor é visitado só por causa dela');
    await asTenant(() => WhatsAppConfigService.saveConfig({ enabled: false }));
    try {
      const resumo = await WaOutboxWorker.tick();
      assert.equal(resumo.skipped, 'disabled');
    } finally {
      await asTenant(() => WhatsAppConfigService.saveConfig({ enabled: true }));
    }
    assert.equal((await linha(id)).delivery_status, 'sent');
    assert.equal((await linha(recente)).delivery_status, 'sending', 'dentro do prazo, o envio ainda é dono da linha');
    assert.equal(envios().length, 0);
  });

  it('ponta a ponta: 502 do servidor, linha na fila, eco pelo webhook, nova passada — um pedido, uma bolha', async () => {
    const conversa = await novaConversa();
    const mensagem = await asTenant(() => WaSendService.enqueue({
      conversationId: conversa.id, body: 'sua fatura vence amanhã', source: 'alert'
    }));
    stub.textStatus = 502;
    await WaOutboxWorker.tick();
    repor();
    const naFila = await linha(mensagem.id);
    assert.equal(naFila.delivery_status, 'queued');
    assert.equal(naFila.attempts, 1);
    assert.equal(sendTextCalls().length, 1);

    // O servidor tinha enviado: o eco chega antes da nova tentativa.
    const resposta = await ecoPeloWebhook(conversa, { id: 'ECO-PONTA-A-PONTA', texto: 'sua fatura vence amanhã' });
    assert.equal(resposta.status, 200);
    const adotada = await linha(mensagem.id);
    assert.equal(adotada.delivery_status, 'sent');
    assert.equal(adotada.external_id, 'ECO-PONTA-A-PONTA');

    // Vencida a espera, a fila não tem mais o que mandar.
    await getDb()('wa_messages').where({ id: mensagem.id }).update({ next_attempt_at: seg(-1_000) });
    await WaOutboxWorker.tick();
    await WaOutboxWorker.tick();
    assert.equal(sendTextCalls().length, 1, 'o cliente recebeu uma vez');
    assert.equal((await deSaida(conversa)).length, 1, 'uma bolha só na conversa');
  });
});

describe('o pedido de envio', () => {
  it('a mídia em resposta leva a citação (Evolution v2); o GO fica como estava', () => {
    const base = { number: '5593', type: 'document', url: 'https://x/y', caption: '', fileName: 'a.pdf' };
    assert.deepEqual(sendMediaRequest('v2', 'inst', { ...base, quotedId: 'CITADA-1' }).body.quoted, { key: { id: 'CITADA-1' } });
    assert.equal('quoted' in sendMediaRequest('v2', 'inst', base).body, false);
    assert.equal('quoted' in sendMediaRequest('go', 'inst', { ...base, quotedId: 'CITADA-1' }).body, false);
  });

  it('anexo enviado em resposta a uma mensagem: o `sendMedia` cita o id dela', async () => {
    const conversa = await novaConversa();
    const citada = await semear(conversa, { direction: 'in', delivery_status: null, source: 'customer', external_id: 'MSG-DO-CLIENTE', body: 'manda o boleto' });
    const resposta = await call(`${panelUrl}/api/whatsapp/conversations/${conversa.id}/messages`, {
      method: 'POST',
      headers: authHeaders(token),
      body: { body: 'segue', replyToId: citada, attachment: { url: `${saida}/boleto.pdf`, type: 'application/pdf', name: 'boleto.pdf' } }
    });
    assert.equal(resposta.status, 201, JSON.stringify(resposta.body));
    await WaOutboxWorker.tick();
    assert.equal(mediaCalls().length, 1);
    assert.deepEqual(mediaCalls()[0].payload.quoted, { key: { id: 'MSG-DO-CLIENTE' } });
    assert.equal((await linha(resposta.body.data.id)).delivery_status, 'sent');
  });

  it('todo envio abre a própria conexão (`agent: false`): o servidor vê `Connection: close`', async () => {
    const conversa = await novaConversa();
    await semear(conversa, { source: 'operator' });
    await semear(conversa, { source: 'operator', body: null, attachment_path: `${saida}/foto.pdf`, attachment_type: 'application/pdf', attachment_name: 'foto.pdf' });
    await WaOutboxWorker.tick();
    assert.equal(sendTextCalls().length, 1);
    assert.equal(mediaCalls().length, 1);
    for (const pedido of envios()) assert.equal(pedido.connection, 'close', pedido.path);
  });
});
