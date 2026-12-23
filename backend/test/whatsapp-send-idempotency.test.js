import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { asTenant, authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers } from './helpers/harness.js';
import { rotearBase } from './helpers/evolutionRoute.js';

const { default: WhatsAppConfigService } = await import('../src/services/whatsappConfigService.js');
const { default: WhatsAppAccount } = await import('../src/models/WhatsAppAccount.js');
const { default: WaConversation } = await import('../src/models/WaConversation.js');
const { default: WaMessage } = await import('../src/models/WaMessage.js');
const { default: WaOutboxWorker } = await import('../src/services/waOutboxWorker.js');
const { default: WaSendService } = await import('../src/services/waSendService.js');
const { outDir } = await import('../src/services/waAttachmentService.js');
const { DATA_DIR } = await import('../src/config/paths.js');
const { migrations } = await import('../src/config/migrations.js');
const { runUnscoped } = await import('../src/config/tenantContext.js');
const { tinsertReturningId } = await import('../src/config/database.js');

const SUPPORT = 'painel-suporte';
const SUPPORT_TOKEN = 'token-suporte-111';

/**
 * O Evolution tem de parecer público: o cliente passa todo destino pela guarda
 * de SSRF, então a conta aponta para um nome que não resolve e a rota é trocada
 * para o dublê (mesmo arranjo de `whatsapp-outbox.test.js`).
 */
const EVO_BASE = 'https://evo.provedor.test';

let panelUrl;
let token;
let supportId;
let evoServer;
let evoLocalUrl;
let desfazerRota;

/** Todo pedido que o dublê viu: `{ path, payload }`. */
const requests = [];
let nextId = 0;

function startEvolutionStub() {
  evoServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { payload = {}; }
      const path = req.url.split('?')[0];
      requests.push({ path, payload });
      const send = (status, data) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (path.startsWith('/message/sendText/')) {
        nextId += 1;
        return send(200, { key: { id: `EVO-IDEM-${nextId}`, remoteJid: payload.number }, status: 'PENDING' });
      }
      return send(404, { message: 'unknown route' });
    });
  });
  return new Promise((resolve) => {
    evoServer.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${evoServer.address().port}`));
  });
}

let threadSeq = 0;
async function newConversation({ accountId = supportId, tenantId = null } = {}) {
  threadSeq += 1;
  const numero = `55939822204${String(threadSeq).padStart(2, '0')}`;
  const criar = () => WaConversation.ensure({
    accountId,
    externalThreadId: `${numero}@s.whatsapp.net`,
    waPhone: numero,
    waLid: null,
    pushName: 'Cliente'
  });
  return tenantId ? runInTenant(tenantId, criar) : asTenant(criar);
}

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
const linhasDe = (conversationId) => getDb()('wa_messages').where({ conversation_id: conversationId }).orderBy('id', 'asc');
const conversa = (id) => getDb()('wa_conversations').where({ id }).first();

let seq = 0;
/** Um token com a forma de UUID, novo a cada chamada. */
const novoToken = () => {
  seq += 1;
  return `3f2b8c1e-7a4d-4e9b-9c55-${String(seq).padStart(12, '0')}`;
};

before(async () => {
  ({ panelUrl } = await startTestServers());
  evoLocalUrl = await startEvolutionStub();
  desfazerRota = rotearBase(EVO_BASE, evoLocalUrl);

  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST',
    body: { username: 'operator', password: 'operator-password-1', email: 'operator@exemplo.test' }
  });
  token = setup.body.data.token;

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
});

after(async () => {
  desfazerRota?.();
  WaOutboxWorker.stop();
  await new Promise((resolve) => evoServer.close(resolve));
  await stopTestServers();
});

describe('o mesmo clientToken não cria duas mensagens', () => {
  it('o segundo POST devolve a mesma linha, com 200, e não mexe na conversa de novo', async () => {
    const c = await newConversation();
    const clientToken = novoToken();

    const primeiro = await post(c.id, { body: 'segue o boleto', clientToken });
    assert.equal(primeiro.status, 201);
    assert.equal(primeiro.body.data.clientToken, clientToken);
    const depoisDoPrimeiro = await conversa(c.id);

    // A marca da conversa recua de propósito: se o segundo POST a escrevesse de novo, ela voltaria.
    // segundo inteiro: o TIMESTAMP do MySQL não guarda os milissegundos
    const antiga = new Date(Math.floor(Date.now() / 1000) * 1000 - 3_600_000);
    await getDb()('wa_conversations').where({ id: c.id }).update({ last_message_at: antiga });

    const segundo = await post(c.id, { body: 'segue o boleto', clientToken });
    assert.equal(segundo.status, 200);
    assert.equal(segundo.body.success, true);
    assert.equal(segundo.body.data.id, primeiro.body.data.id);
    assert.equal(segundo.body.data.clientToken, clientToken);

    const linhas = await linhasDe(c.id);
    assert.equal(linhas.length, 1);
    assert.equal(linhas[0].client_token, clientToken);

    const depoisDoSegundo = await conversa(c.id);
    assert.equal(new Date(depoisDoSegundo.last_message_at).getTime(), antiga.getTime(), 'o pedido repetido não reordena a conversa');
    assert.equal(depoisDoSegundo.assigned_to ?? null, depoisDoPrimeiro.assigned_to ?? null);
  });

  it('o pedido repetido devolve a linha da primeira vez mesmo com outro texto', async () => {
    const c = await newConversation();
    const clientToken = novoToken();
    const primeiro = await post(c.id, { body: 'texto original', clientToken });
    const segundo = await post(c.id, { body: 'texto diferente', clientToken });
    assert.equal(segundo.status, 200);
    assert.equal(segundo.body.data.id, primeiro.body.data.id);
    assert.equal(segundo.body.data.body, 'texto original');
    assert.equal((await linhasDe(c.id)).length, 1);
  });

  it('dois POSTs ao mesmo tempo: uma linha só', async () => {
    const c = await newConversation();
    const clientToken = novoToken();
    const respostas = await Promise.all([
      post(c.id, { body: 'clique duplo', clientToken }),
      post(c.id, { body: 'clique duplo', clientToken })
    ]);
    const status = respostas.map((r) => r.status).sort();
    assert.deepEqual(status, [200, 201]);
    assert.equal(respostas[0].body.data.id, respostas[1].body.data.id);
    assert.equal((await linhasDe(c.id)).length, 1);
  });

  it('a corrida que passa pela busca cai no índice único e devolve a linha de quem ganhou', async () => {
    const c = await newConversation();
    const clientToken = novoToken();
    // A busca responde "não existe" às duas: só o índice único separa os dois envios.
    const real = WaMessage.getByClientToken;
    let cegas = 2;
    WaMessage.getByClientToken = async (...args) => {
      if (cegas > 0) { cegas -= 1; return null; }
      return real.apply(WaMessage, args);
    };
    try {
      const args = { conversationId: c.id, body: 'corrida', clientToken, source: 'operator' };
      const a = await asTenant(() => WaSendService.enqueueOnce(args));
      const b = await asTenant(() => WaSendService.enqueueOnce(args));
      assert.equal(a.created, true);
      assert.equal(b.created, false);
      assert.equal(b.message.id, a.message.id);
    } finally {
      WaMessage.getByClientToken = real;
    }
    assert.equal((await linhasDe(c.id)).length, 1);
  });

  it('a fila envia uma vez só', async () => {
    await clearOutbox();
    const c = await newConversation();
    const clientToken = novoToken();
    await post(c.id, { body: 'uma vez', clientToken });
    await post(c.id, { body: 'uma vez', clientToken });

    const resumo = await WaOutboxWorker.tick();
    assert.equal(resumo.sent, 1);
    assert.equal(sendTextCalls().length, 1);
    assert.equal(sendTextCalls()[0].payload.text, 'uma vez');

    // Depois de enviada, o mesmo token continua devolvendo a mesma linha (agora `sent`).
    const terceiro = await post(c.id, { body: 'uma vez', clientToken });
    assert.equal(terceiro.status, 200);
    assert.equal(terceiro.body.data.deliveryStatus, 'sent');
    await WaOutboxWorker.tick();
    assert.equal(sendTextCalls().length, 1);
  });
});

describe('as recusas e o caminho sem token', () => {
  it('token fora da forma combinada: 400 invalid_client_token, e nada é gravado', async () => {
    const c = await newConversation();
    const ruins = ['curto', 'a'.repeat(49), 'com espaço dentro', 'acentuação-ç-123', '', 12345678, { a: 1 }];
    for (const clientToken of ruins) {
      // eslint-disable-next-line no-await-in-loop
      const { status, body } = await post(c.id, { body: 'oi', clientToken });
      assert.equal(status, 400, `token ${JSON.stringify(clientToken)}`);
      assert.equal(body.code, 'invalid_client_token');
    }
    assert.equal((await linhasDe(c.id)).length, 0);
  });

  it('os limites da forma (8 e 48 caracteres) passam', async () => {
    const c = await newConversation();
    seq += 1;
    const oito = `t${String(seq).padStart(7, '0')}`;
    seq += 1;
    const quarentaEOito = `A_-${String(seq).padStart(45, '0')}`;
    assert.equal((await post(c.id, { body: 'a', clientToken: oito })).status, 201);
    assert.equal((await post(c.id, { body: 'b', clientToken: quarentaEOito })).status, 201);
  });

  it('o mesmo token em outra conversa: 409 client_token_conflict', async () => {
    const a = await newConversation();
    const b = await newConversation();
    const clientToken = novoToken();
    assert.equal((await post(a.id, { body: 'para a', clientToken })).status, 201);
    const outra = await post(b.id, { body: 'para b', clientToken });
    assert.equal(outra.status, 409);
    assert.equal(outra.body.code, 'client_token_conflict');
    assert.equal((await linhasDe(b.id)).length, 0);
  });

  it('sem token, cada POST cria uma linha (como sempre)', async () => {
    const c = await newConversation();
    const um = await post(c.id, { body: 'igual' });
    const dois = await post(c.id, { body: 'igual' });
    const nulo = await post(c.id, { body: 'igual', clientToken: null });
    assert.deepEqual([um.status, dois.status, nulo.status], [201, 201, 201]);
    assert.notEqual(um.body.data.id, dois.body.data.id);
    assert.equal(um.body.data.clientToken, null);
    const linhas = await linhasDe(c.id);
    assert.equal(linhas.length, 3);
    assert.ok(linhas.every((l) => l.client_token === null));
  });

  it('a nota interna com token também não duplica', async () => {
    const c = await newConversation();
    const clientToken = novoToken();
    const um = await post(c.id, { body: 'anotação', isNote: true, clientToken });
    const dois = await post(c.id, { body: 'anotação', isNote: true, clientToken });
    assert.deepEqual([um.status, dois.status], [201, 200]);
    assert.equal((await linhasDe(c.id)).length, 1);
  });
});

describe('o pedido repetido com anexo não deixa arquivo órfão', () => {
  /** Um arquivo como o upload grava; devolve o caminho relativo a DATA_DIR. */
  async function upload(pasta) {
    const relative = path.posix.join(pasta ?? await asTenant(() => outDir()), '2026', '12', `${randomUUID()}.pdf`);
    await mkdir(path.dirname(path.join(DATA_DIR, relative)), { recursive: true });
    await writeFile(path.join(DATA_DIR, relative), '%PDF-1.4');
    return relative;
  }
  const existe = (relative) => existsSync(path.join(DATA_DIR, relative));

  async function primeiroEnvio() {
    const c = await newConversation();
    const clientToken = novoToken();
    const original = await upload();
    const res = await post(c.id, { body: 'boleto', clientToken, attachment: { url: original } });
    assert.equal(res.status, 201);
    const repetir = async (url) => {
      const r = await post(c.id, { body: 'boleto', clientToken, attachment: { url } });
      assert.equal(r.status, 200);
      assert.equal(r.body.data.id, res.body.data.id);
    };
    return { c, clientToken, original, repetir };
  }

  it('apaga o segundo upload e mantém o da mensagem', async () => {
    const { original, repetir } = await primeiroEnvio();
    const novo = await upload();
    await repetir(novo);
    assert.equal(existe(novo), false);
    assert.equal(existe(original), true);
  });

  it('o mesmo caminho, ou outra grafia dele, não apaga nada', async () => {
    const { original, repetir } = await primeiroEnvio();
    await repetir(original);
    await repetir(original.replace('/2026/', '/2026/./'));
    await repetir(original.replace('/2026/', '/2025/../2026/'));
    assert.equal(existe(original), true);
  });

  it('não apaga o que outra mensagem ou campanha aponta', async () => {
    const { repetir } = await primeiroEnvio();
    const deOutra = await primeiroEnvio();
    await repetir(deOutra.original);
    assert.equal(existe(deOutra.original), true);

    const daCampanha = await upload();
    await asTenant(() => tinsertReturningId('wa_broadcasts', { title: 'aviso', body: 'aviso', attachment_path: daCampanha }));
    await repetir(daCampanha);
    assert.equal(existe(daCampanha), true);
  });

  it('caminho fora da pasta de saída do provedor é ignorado', async () => {
    const { repetir } = await primeiroEnvio();
    const fora = await upload('wa-media/t999999/out');
    const solto = await upload('outra-pasta');
    const saida = await asTenant(() => outDir());
    await repetir(fora);
    await repetir(solto);
    await repetir(`${saida}/../../t999999/out/${fora.split('out/')[1]}`);
    assert.equal(existe(fora), true);
    assert.equal(existe(solto), true);
  });

  it('arquivo que já não existe não derruba o pedido repetido', async () => {
    const { repetir } = await primeiroEnvio();
    await repetir(path.posix.join(await asTenant(() => outDir()), '2026', '12', `${randomUUID()}.pdf`));
  });
});

describe('o token é de cada provedor', () => {
  it('o mesmo token em dois provedores dá duas linhas, sem conflito', async () => {
    const db = getDb();
    await db('tenants').insert({ slug: 'beta-idem', name: 'Provedor Beta', status: 'active' });
    const beta = (await db('tenants').where({ slug: 'beta-idem' }).first()).id;
    const contaBeta = await runInTenant(beta, () => WhatsAppAccount.create({
      name: 'painel-beta',
      purpose: 'support',
      flavor: 'v2',
      base_url: EVO_BASE,
      status: 'connected',
      is_default: true,
      ...WhatsAppConfigService.encryptInstanceToken('token-beta-333'),
      ...WhatsAppConfigService.encryptWebhookToken('webhook-beta')
    }));
    const daAlfa = await newConversation();
    const daBeta = await newConversation({ accountId: contaBeta.id, tenantId: beta });
    const clientToken = novoToken();

    const alfa = await post(daAlfa.id, { body: 'alfa', clientToken });
    assert.equal(alfa.status, 201);
    const naBeta = await runInTenant(beta, () => WaSendService.enqueueOnce({
      conversationId: daBeta.id, body: 'beta', clientToken, source: 'operator'
    }));
    assert.equal(naBeta.created, true);
    assert.notEqual(naBeta.message.id, alfa.body.data.id);
    assert.equal(Number(naBeta.message.conversation_id), Number(daBeta.id));

    const linhas = await db('wa_messages').where({ client_token: clientToken });
    assert.equal(linhas.length, 2);
    assert.notEqual(linhas[0].tenant_id, linhas[1].tenant_id);

    // Cada provedor continua vendo só a sua ao repetir.
    const deNovo = await runInTenant(beta, () => WaSendService.enqueueOnce({
      conversationId: daBeta.id, body: 'beta', clientToken, source: 'operator'
    }));
    assert.equal(deNovo.created, false);
    assert.equal(deNovo.message.id, naBeta.message.id);
  });
});

describe('publicMessage e enqueue', () => {
  it('`publicMessage` traz `clientToken` (ou null)', () => {
    assert.equal(WaSendService.publicMessage({ id: 1, client_token: 'abc12345' }).clientToken, 'abc12345');
    assert.equal(WaSendService.publicMessage({ id: 1 }).clientToken, null);
  });

  it('`enqueue` continua devolvendo a linha, e aceita o token', async () => {
    const c = await newConversation();
    const clientToken = novoToken();
    const a = await asTenant(() => WaSendService.enqueue({ conversationId: c.id, body: 'x', clientToken }));
    const b = await asTenant(() => WaSendService.enqueue({ conversationId: c.id, body: 'x', clientToken }));
    assert.equal(a.client_token, clientToken);
    assert.equal(b.id, a.id);
  });
});

describe('migração 0174: a coluna e o índice único', () => {
  it('é idempotente e repõe a coluna e o índice em quem não tem', async () => {
    const m = migrations.find((x) => x.id === '0174_wa_message_client_token');
    assert.ok(m, 'a migração existe');
    assert.ok(migrations.at(-1).id >= m.id, 'nenhuma migração anterior a ela ficou no fim da lista');
    const rodar = (fn) => runUnscoped('teste da migração 0174', fn);
    const db = getDb();

    assert.equal(await rodar(() => m.isApplied(db)), true, 'o esquema novo já nasce com ela');
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);

    // Só o índice faltando (a coluna entrou e o processo caiu antes do índice).
    await rodar(() => db.schema.alterTable('wa_messages', (t) => {
      t.dropUnique(['tenant_id', 'client_token'], 'wa_messages_client_token_uq');
    }));
    assert.equal(await rodar(() => m.isApplied(db)), false);
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);

    // Nada: o banco de antes da 0174.
    await rodar(() => db.schema.alterTable('wa_messages', (t) => {
      t.dropUnique(['tenant_id', 'client_token'], 'wa_messages_client_token_uq');
    }));
    await rodar(() => db.schema.alterTable('wa_messages', (t) => { t.dropColumn('client_token'); }));
    assert.equal(await db.schema.hasColumn('wa_messages', 'client_token'), false);
    assert.equal(await rodar(() => m.isApplied(db)), false);
    await rodar(() => m.up(db));
    assert.equal(await rodar(() => m.isApplied(db)), true);
    assert.equal(await db.schema.hasColumn('wa_messages', 'client_token'), true);

    // E o índice vale: o mesmo token no mesmo provedor é recusado pelo banco.
    const c = await newConversation();
    const clientToken = novoToken();
    const linha = { conversation_id: c.id, direction: 'out', body: 'm', is_note: true, source: 'operator', client_token: clientToken, tenant_id: c.tenant_id };
    await db('wa_messages').insert(linha);
    await assert.rejects(() => db('wa_messages').insert(linha));
    // NULL repetido não colide.
    await db('wa_messages').insert({ ...linha, client_token: null });
    await db('wa_messages').insert({ ...linha, client_token: null });
  });

  it('o token de uma mensagem apagada não é devolvido como "já enviada": é conflito', async () => {
    const conversa = await newConversation();
    const token = 'apagada-token-0001';
    const primeira = await post(conversa.id, { body: 'vai ser apagada', clientToken: token });
    assert.equal(primeira.status, 201);
    await getDb()('wa_messages').where({ id: primeira.body.data.id }).update({ deleted_at: new Date() });
    const repetida = await post(conversa.id, { body: 'vai ser apagada', clientToken: token });
    assert.equal(repetida.status, 409);
    assert.equal(repetida.body.code, 'client_token_conflict');
  });
});
