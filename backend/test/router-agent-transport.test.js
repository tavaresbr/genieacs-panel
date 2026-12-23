import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import bcrypt from 'bcryptjs';

/**
 * RB em rede privada, alcançada PELO AGENTE do provedor (transporte `agent`).
 *
 * O "agente" é um cliente mínimo (o `WebSocket` global do Node) que responde aos
 * frames `target:'router'` com um RouterOS 7 simulado. O que se prova é o que o
 * PAINEL garante: o frame que desce (alvo, destino, caminho, cabeçalhos), a
 * conferência de versão ANTES de mandar a credencial, o mapa de erros, quem o
 * hub deixa entrar e quando a conexão cai.
 */

const {
  authHeaders, call, getDb, runInTenant, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { default: User } = await import('../src/models/User.js');
const { default: TenantUser } = await import('../src/models/TenantUser.js');
const { default: GenieAcsConnection } = await import('../src/models/GenieAcsConnection.js');
const { default: RouterModel } = await import('../src/models/Router.js');
const { default: RouterService, clearRouterCaches, parseRouterInput } = await import('../src/services/routerService.js');
const { agentHub, hashAgentToken, AGENT_CONNECT_PATH } = await import('../src/services/genieacs/agentHub.js');
const { issueAgentToken, versaoAoMenos } = await import('../src/services/genieacs/agent.js');

const RB_USER = 'painel-tr69';
const RB_PASS = 'senha-da-rb-1';
const RB_HOST = '10.20.30.40';

let panelUrl;
let wsUrl;
let alfa;
let beta;
const tokens = {};
const chavesGeradas = [];
const abertos = [];

let secrets;
let active;

function resetRb() {
  secrets = [
    { '.id': '*1', name: 'm100.001', password: 'segredo-1', service: 'pppoe', profile: 'profile1', disabled: 'false' },
    { '.id': '*2', name: 'm100.002', password: 'segredo-2', service: 'pppoe', profile: 'profile1', disabled: 'true' }
  ];
  active = [{ '.id': '*A1', name: 'm100.001', service: 'pppoe', 'caller-id': 'D8:77', address: '172.16.0.10', uptime: '3d' }];
}

/** O RouterOS 7 de mentira: `{ status, data }` para um pedido `/rest/...`. */
function routerOs(msg) {
  const url = new URL(msg.path, 'http://rb');
  const corpo = msg.body ? JSON.parse(Buffer.from(msg.body, 'base64').toString('utf8')) : null;
  const esperado = `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`;
  if (msg.headers?.authorization !== esperado) return { status: 401, data: { error: 401, message: 'Unauthorized' } };
  const proplist = url.searchParams.get('.proplist');
  const so = (row) => (proplist ? Object.fromEntries(proplist.split(',').filter((k) => k in row).map((k) => [k, row[k]])) : row);
  const p = url.pathname;
  if (p === '/rest/system/resource') return { status: 200, data: { version: '7.16 (stable)', 'board-name': 'RB4011', uptime: '5d' } };
  if (p === '/rest/ppp/profile') return { status: 200, data: [{ '.id': '*0', name: 'default' }, { '.id': '*1', name: 'profile1' }] };
  if (p === '/rest/ppp/secret' && msg.method === 'GET') return { status: 200, data: secrets.map(so) };
  if (p === '/rest/ppp/active' && msg.method === 'GET') return { status: 200, data: active.map(so) };
  if (p === '/rest/ppp/secret' && msg.method === 'PUT') {
    const novo = { '.id': `*${secrets.length + 10}`, disabled: 'false', ...corpo };
    secrets.push(novo);
    return { status: 200, data: novo };
  }
  const m = p.match(/^\/rest\/ppp\/(secret|active)\/(\*[0-9A-Fa-f]+)$/);
  if (m) {
    const lista = m[1] === 'secret' ? secrets : active;
    const i = lista.findIndex((r) => r['.id'] === m[2]);
    if (i < 0) return { status: 404, data: { error: 404, message: 'Not Found', detail: 'no such item' } };
    if (msg.method === 'PATCH') { Object.assign(lista[i], corpo); return { status: 200, data: lista[i] }; }
    if (msg.method === 'DELETE') { lista.splice(i, 1); return { status: 204, data: null }; }
  }
  return { status: 404, data: { error: 404, message: 'Not Found', detail: 'no such command' } };
}

const api = (papel, path, options = {}) => call(`${panelUrl}/api${path}`, {
  ...options,
  headers: { ...authHeaders(tokens[papel]), ...(options.headers || {}) }
});

async function gerarChave(tenantId) {
  const { token } = await runInTenant(tenantId, () => issueAgentToken());
  chavesGeradas.push(token);
  return token;
}

/** Uma RB pelo agente direto no banco (sem teste): é o que deixa o agente entrar. */
function semearRb(tenantId, extra = {}) {
  return runInTenant(tenantId, () => RouterModel.create({
    name: 'RB-Privada', host: RB_HOST, port: 443, use_tls: true, verify_tls: false, transport: 'agent',
    username: RB_USER,
    password: JSON.stringify({ v: 1, ...{ iv: '', tag: '', data: '' } }),
    ...extra
  }));
}

/** A RB com a senha de verdade cifrada, criada pela API (o agente já conectado). */
const corpoRb = (extra = {}) => ({
  name: 'RB-Privada', host: RB_HOST, port: 443, useTls: true, verifyTls: false,
  username: RB_USER, password: RB_PASS, transport: 'agent', ...extra
});

/**
 * O agente de mentira. `aoPedir(msg, ws)` troca o atendimento; o padrão é o
 * RouterOS simulado. `pedidos` guarda todo frame de pedido que chegou.
 */
async function ligarAgente(token, { versao = '1.2.0', aoPedir = null } = {}) {
  const ws = new WebSocket(wsUrl, { headers: { Authorization: `Bearer ${token}` } });
  const agente = { ws, pedidos: [], codigo: null };
  abertos.push(agente);
  agente.fechado = new Promise((resolve) => {
    ws.addEventListener('close', (evento) => { agente.codigo = evento.code; resolve(evento.code); });
  });
  ws.addEventListener('message', (evento) => {
    const msg = JSON.parse(evento.data);
    if (msg.type !== 'request') return;
    agente.pedidos.push(msg);
    if (aoPedir) { aoPedir(msg, ws); return; }
    const { status, data } = routerOs(msg);
    ws.send(JSON.stringify({
      type: 'response',
      id: msg.id,
      status,
      headers: { 'content-type': 'application/json' },
      body: data === null ? null : Buffer.from(JSON.stringify(data)).toString('base64')
    }));
  });
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', () => reject(new Error('o agente não conectou')), { once: true });
  });
  ws.send(JSON.stringify({ type: 'hello', version: versao }));
  await ate(() => agentHub.versionOf(alfa) === versao || agentHub.versionOf(beta) === versao, 'o hello chegar');
  return agente;
}

function statusDoUpgrade(token) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${panelUrl}${AGENT_CONNECT_PATH}`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      }
    });
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('destruido'));
    req.on('timeout', () => reject(new Error('upgrade sem resposta')));
    req.setTimeout(5_000);
    req.end();
  });
}

async function ate(condicao, rotulo, prazoMs = 3_000) {
  const limite = Date.now() + prazoMs;
  while (Date.now() < limite) {
    if (await condicao()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`esperando: ${rotulo}`);
}

/** Um agente conectado do alfa com uma RB pelo agente já cadastrada pela API. */
async function cenario(opcoes = {}) {
  const token = await gerarChave(alfa);
  await semearRb(alfa, { name: 'semente' });
  const agente = await ligarAgente(token, opcoes);
  const criada = await api('owner', '/routers', { method: 'POST', body: corpoRb() });
  assert.equal(criada.status, 201, JSON.stringify(criada.body));
  const semente = await getDb()('routers').where({ tenant_id: alfa, name: 'semente' }).first();
  await runInTenant(alfa, () => RouterModel.remove(semente.id));
  agente.pedidos.length = 0;
  return { token, agente, rb: criada.body.data.router };
}

before(async () => {
  resetRb();
  ({ panelUrl } = await startTestServers());
  wsUrl = `${panelUrl.replace(/^http/, 'ws')}${AGENT_CONNECT_PATH}`;
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dono-rb-agente', password: 'senha-do-dono-1', email: 'dono-agente@rb.test' }
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  tokens.owner = setup.body.data.token;

  const db = getDb();
  alfa = (await db('tenants').orderBy('id', 'asc').first()).id;
  await db('tenants').insert({ slug: 'beta', name: 'Provedor Beta', status: 'active' });
  beta = (await db('tenants').where({ slug: 'beta' }).first()).id;

  for (const papel of ['viewer', 'tech']) {
    const senha = `senha-do-${papel}-1`;
    const userId = await runInTenant(alfa, () => User.create({ username: `op-${papel}`, password: bcrypt.hashSync(senha, 10), role: papel }));
    await runInTenant(alfa, () => TenantUser.create({ tenantId: alfa, userId, role: papel }));
    const login = await call(`${panelUrl}/api/auth/login`, { method: 'POST', body: { username: `op-${papel}`, password: senha } });
    assert.ok(login.body?.data?.token, `o ${papel} precisa de um token`);
    tokens[papel] = login.body.data.token;
  }
});

afterEach(async () => {
  for (const agente of abertos.splice(0)) {
    if (agente.ws.readyState !== WebSocket.CLOSED) {
      agente.ws.close();
      await agente.fechado;
    }
  }
  await ate(() => !agentHub.isConnected(alfa) && !agentHub.isConnected(beta), 'o hub soltar as conexões');
  agentHub.forgetFailures();
  for (const id of [alfa, beta]) {
    await runInTenant(id, async () => {
      await GenieAcsConnection.setMode('direct');
      await getDb()('routers').where({ tenant_id: id }).del();
    });
  }
  clearRouterCaches();
  resetRb();
});

after(async () => {
  await stopTestServers();
});

describe('cadastro e validação', () => {
  it('transport: só direct|agent, string estrita; herda o default na edição', () => {
    assert.equal(parseRouterInput({ name: 'a', host: 'h', username: 'u', password: 'p' }).transport, 'direct');
    assert.equal(parseRouterInput({ name: 'a', host: 'h', username: 'u', password: 'p', transport: 'agent' }).transport, 'agent');
    for (const ruim of ['tunnel', '', 1, true, null, ['agent']]) {
      assert.throws(() => parseRouterInput({ name: 'a', host: 'h', username: 'u', password: 'p', transport: ruim }), (e) => e.code === 'router_invalid_input', String(ruim));
    }
    const herdado = parseRouterInput({ name: 'a', host: 'h', username: 'u' }, { partial: true, defaults: { transport: 'agent' } });
    assert.equal(herdado.transport, 'agent');
  });

  it('transport inválido na API: 400 router_invalid_input', async () => {
    const r = await api('owner', '/routers', { method: 'POST', body: corpoRb({ transport: 'vpn' }) });
    assert.equal(r.status, 400);
    assert.equal(r.body.code, 'router_invalid_input');
  });

  it('versaoAoMenos compara x.y.z', () => {
    assert.equal(versaoAoMenos('1.2.0', '1.2.0'), true);
    assert.equal(versaoAoMenos('1.10.0', '1.2.0'), true);
    assert.equal(versaoAoMenos('1.1.9', '1.2.0'), false);
    assert.equal(versaoAoMenos(null, '1.2.0'), false);
    assert.equal(versaoAoMenos('dev', '1.2.0'), false);
  });
});

describe('RB pelo agente: o frame e as operações', () => {
  it('criar a RB testa pelo agente: o frame traz alvo, destino, caminho e cabeçalhos', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa, { name: 'semente' });
    const agente = await ligarAgente(token);
    const criada = await api('owner', '/routers', { method: 'POST', body: corpoRb() });
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    assert.equal(criada.body.data.router.transport, 'agent');
    assert.equal(criada.body.data.router.version, '7.16 (stable)');

    assert.equal(agente.pedidos.length, 1);
    const frame = agente.pedidos[0];
    assert.equal(frame.type, 'request');
    assert.equal(frame.target, 'router');
    assert.deepEqual(frame.router, { host: RB_HOST, port: 443, tls: true, verifyTls: false });
    assert.equal(frame.method, 'GET');
    const url = new URL(frame.path, 'http://x');
    assert.equal(url.pathname, '/rest/system/resource');
    assert.equal(url.searchParams.get('.proplist'), 'version,board-name,uptime');
    assert.equal(frame.headers.authorization, `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`);
    assert.equal(frame.headers.accept, 'application/json');
    assert.equal(frame.body, null);

    // A senha da RB cifrada no banco, e nada dela em resposta.
    const linha = await getDb()('routers').where({ name: 'RB-Privada' }).first();
    assert.equal(linha.transport, 'agent');
    assert.ok(!String(linha.password).includes(RB_PASS));
    assert.ok(!JSON.stringify(criada.body).includes(RB_PASS));
  });

  it('lista os clientes pelo agente, sempre com `.proplist` e sem a senha', async () => {
    const { agente, rb } = await cenario();
    const r = await api('owner', `/routers/${rb.id}/clients`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.clients.length, 2);
    assert.equal(r.body.data.clients[0].online, true);
    assert.ok(!JSON.stringify(r.body).includes('segredo-1'));
    for (const pedido of agente.pedidos) {
      assert.equal(pedido.target, 'router');
      assert.ok(pedido.path.startsWith('/rest/'), pedido.path);
      if (pedido.path.startsWith('/rest/ppp/secret')) {
        const props = new URL(pedido.path, 'http://x').searchParams.get('.proplist');
        assert.ok(props && !props.split(',').includes('password'));
      }
    }
  });

  it('suspender (PATCH) e derrubar a sessão (DELETE active) pelo agente', async () => {
    const { agente, rb } = await cenario();
    const r = await api('tech', `/routers/${rb.id}/clients/*1/disabled`, { method: 'POST', body: { disabled: true } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.data.kicked, 1);
    const patch = agente.pedidos.find((p) => p.method === 'PATCH');
    assert.equal(patch.path, '/rest/ppp/secret/*1');
    assert.equal(patch.headers['content-type'], 'application/json');
    assert.deepEqual(JSON.parse(Buffer.from(patch.body, 'base64').toString('utf8')), { disabled: 'true' });
    assert.ok(agente.pedidos.some((p) => p.method === 'DELETE' && p.path === '/rest/ppp/active/*A1'));
    assert.equal(secrets.find((s) => s['.id'] === '*1').disabled, 'true');
    assert.equal(active.length, 0);
  });

  it('criar (PUT) e remover cliente pelo agente', async () => {
    const { agente, rb } = await cenario();
    const criado = await api('owner', `/routers/${rb.id}/clients`, { method: 'POST', body: { name: 'novo.cli', password: 'senha-nova', profile: 'profile1' } });
    assert.equal(criado.status, 201, JSON.stringify(criado.body));
    const put = agente.pedidos.find((p) => p.method === 'PUT');
    assert.equal(put.path, '/rest/ppp/secret');
    assert.equal(put.target, 'router');
    assert.ok(secrets.some((s) => s.name === 'novo.cli'));

    const removido = await api('owner', `/routers/${rb.id}/clients/${criado.body.data.id}`, { method: 'DELETE' });
    assert.equal(removido.status, 200, JSON.stringify(removido.body));
    assert.ok(!secrets.some((s) => s.name === 'novo.cli'));
  });

  it('testar a conexão da RB salva e um formulário não salvo, pelo agente', async () => {
    const { rb } = await cenario();
    const salvo = await api('owner', `/routers/${rb.id}/test`, { method: 'POST' });
    assert.equal(salvo.status, 200, JSON.stringify(salvo.body));
    assert.equal(salvo.body.data.version, '7.16 (stable)');
    const form = await api('owner', '/routers/test', { method: 'POST', body: corpoRb() });
    assert.equal(form.status, 200, JSON.stringify(form.body));
    // O mesmo formulário em modo direct não alcançaria 10.x.x.x: o transporte decide.
  });

  it('a lista traz o transporte e o resumo da RB pelo agente', async () => {
    const { rb } = await cenario();
    const r = await api('tech', '/routers');
    assert.equal(r.status, 200);
    const achada = r.body.data.routers.find((x) => x.id === rb.id);
    assert.equal(achada.transport, 'agent');
    assert.equal(achada.summary.status, 'online');
    assert.equal(achada.summary.total, 2);
  });
});

describe('erros do agente', () => {
  it('agente offline: 503 router_agent_offline, sem tocar na rede', async () => {
    await semearRb(alfa, { name: 'RB-Offline' });
    const row = await getDb()('routers').where({ name: 'RB-Offline' }).first();
    const r = await api('owner', `/routers/${row.id}/clients`);
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'router_agent_offline');
    const teste = await api('owner', `/routers/${row.id}/test`, { method: 'POST' });
    assert.equal(teste.status, 503);
  });

  it('criar RB pelo agente com o agente offline grava sem testar (senão o agente nunca entraria)', async () => {
    const r = await api('owner', '/routers', { method: 'POST', body: corpoRb() });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(r.body.data.router.version, null);
    // Agora há uma RB pelo agente, e a chave entra.
    const token = await gerarChave(alfa);
    assert.equal(await statusDoUpgrade(token), 101);
  });

  it('agente 1.1.0: 409 router_agent_outdated e NENHUM frame de RB enviado', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa);
    const agente = await ligarAgente(token, { versao: '1.1.0' });
    const row = await getDb()('routers').where({ name: 'RB-Privada' }).first();
    const r = await api('owner', `/routers/${row.id}/clients`);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'router_agent_outdated');
    assert.ok(r.body.message.includes('1.1.0'), r.body.message);
    const criar = await api('owner', '/routers', { method: 'POST', body: corpoRb({ name: 'outra' }) });
    assert.equal(criar.status, 409);
    const suspender = await api('owner', `/routers/${row.id}/clients/*1/disabled`, { method: 'POST', body: { disabled: true } });
    assert.equal(suspender.status, 409);
    assert.equal(agente.pedidos.length, 0, 'a credencial da RB desceu a um agente que não a entende');
  });

  it('recusa do agente (bad_request): 502 router_agent_refused, mensagem cortada em 160 e sem quebra de linha', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa);
    const longa = `host não permitido\n${'x'.repeat(400)} ${RB_PASS}`;
    await ligarAgente(token, {
      aoPedir: (msg, ws) => ws.send(JSON.stringify({ type: 'error', id: msg.id, code: 'bad_request', message: longa }))
    });
    const row = await getDb()('routers').where({ name: 'RB-Privada' }).first();
    const r = await api('owner', `/routers/${row.id}/test`, { method: 'POST' });
    assert.equal(r.status, 502, JSON.stringify(r.body));
    assert.equal(r.body.code, 'router_agent_refused');
    const detalhe = r.body.message.split(': ').slice(1).join(': ');
    assert.ok(detalhe.length <= 160, String(detalhe.length));
    assert.ok(!/[\r\n]/.test(r.body.message));
    assert.ok(detalhe.startsWith('host não permitido x'));
  });

  it('a recusa nunca carrega a senha da RB', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa);
    await ligarAgente(token, {
      aoPedir: (msg, ws) => ws.send(JSON.stringify({ type: 'error', id: msg.id, code: 'bad_request', message: `falhou com ${RB_PASS}` }))
    });
    const r = await api('owner', '/routers/test', { method: 'POST', body: corpoRb() });
    assert.equal(r.status, 502);
    assert.ok(!JSON.stringify(r.body).includes(RB_PASS), JSON.stringify(r.body));
  });

  it('timeout, upstream_unreachable e too_large: router_unreachable como no direct', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa);
    let codigo = 'timeout';
    await ligarAgente(token, {
      aoPedir: (msg, ws) => ws.send(JSON.stringify({ type: 'error', id: msg.id, code: codigo }))
    });
    const row = await getDb()('routers').where({ name: 'RB-Privada' }).first();
    for (const c of ['timeout', 'upstream_unreachable', 'too_large']) {
      codigo = c;
      const r = await api('owner', `/routers/${row.id}/test`, { method: 'POST' });
      assert.equal(r.status, 502, c);
      assert.equal(r.body.code, 'router_unreachable', c);
      assert.ok(r.body.message.includes(c), r.body.message);
    }
  });

  it('a RB que recusa a senha por trás do agente é router_auth, como no direct', async () => {
    const { rb } = await cenario();
    const r = await api('owner', '/routers/test', { method: 'POST', body: corpoRb({ password: 'errada' }) });
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'router_auth');
    assert.ok(rb.id);
  });
});

describe('quem o hub deixa entrar', () => {
  it('provedor em modo direct COM RB pelo agente entra; sem RB pelo agente, 401', async () => {
    const token = await gerarChave(alfa);
    assert.equal(await statusDoUpgrade(token), 401);
    await semearRb(alfa);
    assert.equal(await statusDoUpgrade(token), 101);
    await runInTenant(alfa, () => getDb()('routers').where({ tenant_id: alfa }).del());
    assert.equal(await statusDoUpgrade(token), 401);
  });

  it('RB em modo direct não conta: continua 401', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa, { transport: 'direct' });
    assert.equal(await statusDoUpgrade(token), 401);
  });

  it('chave errada continua 401 mesmo com RB pelo agente', async () => {
    await gerarChave(alfa);
    await semearRb(alfa);
    assert.equal(await statusDoUpgrade(`sgpa_${'A'.repeat(43)}`), 401);
  });

  it('a RB pelo agente de um provedor não abre a chave do outro', async () => {
    const doBeta = await gerarChave(beta);
    await semearRb(alfa);
    assert.equal(await statusDoUpgrade(doBeta), 401);
  });

  it('isolamento: a RB do alfa não usa a conexão do beta, e o frame do beta não é do alfa', async () => {
    const tokenBeta = await gerarChave(beta);
    await semearRb(beta, { name: 'RB-Beta' });
    const agenteBeta = await ligarAgente(tokenBeta);
    assert.equal(agentHub.isConnected(beta), true);
    assert.equal(agentHub.isConnected(alfa), false);

    await semearRb(alfa, { name: 'RB-Alfa' });
    const linha = await getDb()('routers').where({ name: 'RB-Alfa' }).first();
    const r = await api('owner', `/routers/${linha.id}/test`, { method: 'POST' });
    assert.equal(r.status, 503);
    assert.equal(r.body.code, 'router_agent_offline');
    assert.equal(agenteBeta.pedidos.length, 0, 'o agente do beta recebeu pedido do alfa');

    const linhaBeta = await getDb()('routers').where({ name: 'RB-Beta' }).first();
    // A semente tem senha vazia: o RouterOS falso responde 401 e o painel diz `router_auth`.
    // O que importa é que o pedido desceu pelo agente DO BETA.
    await assert.rejects(runInTenant(beta, () => RouterService.testStored(linhaBeta.id)), (e) => e.code === 'router_auth');
    assert.equal(agenteBeta.pedidos.length, 1);
  });
});

describe('quando a conexão cai', () => {
  it('remover a última RB pelo agente derruba a conexão (4003)', async () => {
    const { agente, rb } = await cenario();
    const r = await api('owner', `/routers/${rb.id}`, { method: 'DELETE' });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await agente.fechado, 4003);
  });

  it('remover uma RB quando ainda há outra pelo agente NÃO derruba', async () => {
    const { agente, rb } = await cenario();
    await semearRb(alfa, { name: 'outra-privada' });
    const r = await api('owner', `/routers/${rb.id}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(agentHub.isConnected(alfa), true);
    assert.equal(agente.codigo, null);
  });

  it('mudar a RB de agent para direct derruba a conexão (4003)', async () => {
    const { agente, rb } = await cenario();
    const rbDireta = await new Promise((resolve) => {
      const server = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ version: '7.16 (stable)', 'board-name': 'RB4011' }));
      });
      server.listen(0, '127.0.0.1', () => resolve(server));
    });
    try {
      const r = await api('owner', `/routers/${rb.id}`, {
        method: 'PUT',
        body: { name: 'RB-Privada', host: '127.0.0.1', port: rbDireta.address().port, useTls: false, username: RB_USER, password: RB_PASS, transport: 'direct' }
      });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.data.router.transport, 'direct');
      assert.equal(await agente.fechado, 4003);
    } finally {
      await new Promise((resolve) => rbDireta.close(resolve));
    }
  });

  it('com o provedor em modo agent, remover a RB NÃO derruba; sair do modo com RB pelo agente também não', async () => {
    const { agente, rb } = await cenario();
    await runInTenant(alfa, () => GenieAcsConnection.setMode('agent'));
    const r = await api('owner', `/routers/${rb.id}`, { method: 'DELETE' });
    assert.equal(r.status, 200);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(agente.codigo, null, 'em modo agent a conexão serve ao GenieACS');

    await semearRb(alfa, { name: 'ainda-privada' });
    const volta = await api('owner', '/settings/genieacs-connection', { method: 'PUT', body: { mode: 'direct' } });
    assert.equal(volta.status, 200, JSON.stringify(volta.body));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(agente.codigo, null, 'ainda há RB pelo agente');

    await runInTenant(alfa, () => getDb()('routers').where({ tenant_id: alfa }).del());
    const ultima = await api('owner', '/settings/genieacs-connection', { method: 'PUT', body: { mode: 'agent' } });
    assert.equal(ultima.status, 200);
    const sai = await api('owner', '/settings/genieacs-connection', { method: 'PUT', body: { mode: 'direct' } });
    assert.equal(sai.status, 200);
    assert.equal(await agente.fechado, 4003);
  });
});

describe('endpoints /api/routers/agent', () => {
  it('papéis: tech e viewer 403; owner 200', async () => {
    for (const papel of ['tech', 'viewer']) {
      assert.equal((await api(papel, '/routers/agent')).status, 403, papel);
      assert.equal((await api(papel, '/routers/agent/token', { method: 'POST' })).status, 403, papel);
    }
    const r = await api('owner', '/routers/agent');
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(Object.keys(r.body.data).sort(), ['connected', 'connectedAt', 'lastSeenAt', 'supportsRouters', 'tokenCreatedAt', 'tokenHint', 'version']);
    assert.equal(r.body.data.connected, false);
  });

  it('a chave aparece só no POST, vai hasheada ao banco e não entra na trilha', async () => {
    const gerada = await api('owner', '/routers/agent/token', { method: 'POST' });
    assert.equal(gerada.status, 201, JSON.stringify(gerada.body));
    const { token, agent } = gerada.body.data;
    chavesGeradas.push(token);
    assert.match(token, /^sgpa_[A-Za-z0-9_-]{43}$/);
    assert.equal(agent.tokenHint, token.slice(-4));

    const linha = await getDb()('tenant_genieacs_connections').where({ tenant_id: alfa }).first();
    assert.equal(linha.agent_token_hash, hashAgentToken(token));
    assert.equal(linha.agent_token_hint, token.slice(-4));

    const status = await api('owner', '/routers/agent');
    assert.ok(!JSON.stringify(status.body).includes(token));
    assert.equal(status.body.data.tokenHint, token.slice(-4));

    const trilha = await getDb()('audit_log').where({ tenant_id: alfa, action: 'router.agent_token_generated' });
    assert.equal(trilha.length >= 1, true);
    const tudo = JSON.stringify(await getDb()('audit_log').select('*'));
    for (const chave of chavesGeradas) assert.ok(!tudo.includes(chave), 'chave na trilha');
    assert.equal(trilha.at(-1).subject_type, 'router');
    assert.ok(JSON.stringify(trilha.at(-1)).includes(token.slice(-4)));
  });

  it('gerar chave nova derruba o agente (4001) e não exige modo agent', async () => {
    const { agente } = await cenario();
    const r = await api('owner', '/routers/agent/token', { method: 'POST' });
    assert.equal(r.status, 201);
    chavesGeradas.push(r.body.data.token);
    assert.equal(await agente.fechado, 4001);
  });

  it('o status mostra a conexão e a versão, e supportsRouters conforme a versão', async () => {
    const token = await gerarChave(alfa);
    await semearRb(alfa);
    await ligarAgente(token, { versao: '1.1.0' });
    await ate(async () => (await api('owner', '/routers/agent')).body.data.version === '1.1.0', 'a versão gravada');
    let r = await api('owner', '/routers/agent');
    assert.equal(r.body.data.connected, true);
    assert.equal(r.body.data.supportsRouters, false);
    assert.ok(r.body.data.connectedAt);

    for (const a of abertos.splice(0)) { a.ws.close(); await a.fechado; }
    await ate(() => !agentHub.isConnected(alfa), 'o hub soltar');
    await ligarAgente(token, { versao: '1.2.0' });
    await ate(async () => (await api('owner', '/routers/agent')).body.data.version === '1.2.0', 'a versão nova');
    r = await api('owner', '/routers/agent');
    assert.equal(r.body.data.supportsRouters, true);
  });
});

describe('o hub', () => {
  it('PATCH só no alvo router; no alvo router o caminho começa em /rest/', async () => {
    const { agente } = await cenario();
    await assert.rejects(agentHub.request(alfa, { method: 'PATCH', path: '/devices/x' }), /Unsupported method/);
    await assert.rejects(
      agentHub.request(alfa, { method: 'PATCH', path: '/devices/x', target: 'acs' }),
      /Unsupported method/
    );
    const router = { host: RB_HOST, port: 443, tls: true, verifyTls: false };
    await assert.rejects(
      agentHub.request(alfa, { method: 'GET', path: '/devices/', target: 'router', router }),
      /must start with \/rest\//
    );
    await assert.rejects(
      agentHub.request(alfa, { method: 'GET', path: '/rest/system/resource', target: 'router' }),
      /needs host and port/
    );
    await assert.rejects(agentHub.request(alfa, { method: 'POST', path: '/rest/x', target: 'router', router }), /Unsupported method/);
    assert.equal(agente.pedidos.length, 0);
    const ok = await agentHub.request(alfa, {
      method: 'PATCH',
      path: '/rest/ppp/secret/*1',
      headers: { authorization: `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}` },
      body: Buffer.from('{"disabled":"false"}'),
      target: 'router',
      router
    });
    assert.equal(ok.status, 200);
  });

  it('versionOf: a versão do hello da conexão viva, ou nulo', async () => {
    assert.equal(agentHub.versionOf(alfa), null);
    await cenario({ versao: '1.2.3' });
    assert.equal(agentHub.versionOf(alfa), '1.2.3');
  });
});
