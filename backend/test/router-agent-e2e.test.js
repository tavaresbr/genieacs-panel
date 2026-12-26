import { after, afterEach, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

/**
 * As duas pontas do acesso à RB pelo agente, juntas: o painel de verdade (hub,
 * rotas, cliente RouterOS) e o PROGRAMA de verdade do agente
 * (`agent/skygenpanel-agent.mjs`, v1.2.0), falando com uma RB RouterOS 7 falsa.
 *
 * Os testes de cada ponta provam contra um dublê da outra. Este prova que as
 * duas, como foram escritas, se entendem — e que a barreira de segurança vale
 * de ponta a ponta:
 *
 * - o provedor NÃO está em modo `agent` (o GenieACS dele é direto) e mesmo
 *   assim o agente conecta, porque tem uma RB cadastrada "pelo agente";
 * - listar, suspender, derrubar, criar e remover cliente passam pelo agente, e a
 *   credencial da RB chega a ela;
 * - uma RB que não está na lista `ROUTER_HOSTS` do agente é recusada por ele;
 * - agente desligado: 503 `router_agent_offline`, e nada chega à RB.
 */
const RB_USER = 'painel-tr69';
const RB_PASS = 'senha-da-rb-e2e-1';

const {
  authHeaders, call, getDb, startTestServers, stopTestServers
} = await import('./helpers/harness.js');
const { agentHub } = await import('../src/services/genieacs/agentHub.js');
const { clearRouterCaches } = await import('../src/services/routerService.js');
const { startAgent } = await import('../agent/skygenpanel-agent.mjs');

let panelUrl;
let ownerToken;
let tenantId;
let token;
let rb;
let rbPort;
let pedidos = [];
let secrets;
let active;
const ligados = [];

function resetRb() {
  pedidos = [];
  secrets = [
    { '.id': '*1', name: 'm100.001', password: 'segredo-1', service: 'pppoe', profile: 'profile1', disabled: 'false' },
    { '.id': '*3', name: 'm100.003', password: 'segredo-3', service: 'pppoe', profile: 'profile1', disabled: 'false' }
  ];
  active = [{ '.id': '*A1', name: 'm100.001', service: 'pppoe', 'caller-id': 'D8:77:8B:A2:15:1C', address: '172.16.0.10', uptime: '3d4h' }];
}

function subirRb() {
  return new Promise((resolve) => {
    rb = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://rb');
      let corpo = '';
      req.on('data', (c) => { corpo += c; });
      req.on('end', () => {
        const json = (status, data) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
        pedidos.push({ method: req.method, path: url.pathname, body: corpo ? JSON.parse(corpo) : null, authorization: req.headers.authorization });
        const esperado = `Basic ${Buffer.from(`${RB_USER}:${RB_PASS}`).toString('base64')}`;
        if (req.headers.authorization !== esperado) return json(401, { error: 401, message: 'Unauthorized' });
        const proplist = url.searchParams.get('.proplist');
        const so = (row) => (proplist ? Object.fromEntries(proplist.split(',').filter((k) => k in row).map((k) => [k, row[k]])) : row);
        const p = url.pathname;
        if (p === '/rest/system/resource') return json(200, { version: '7.16 (stable)', 'board-name': 'RB4011', uptime: '5d' });
        if (p === '/rest/ppp/profile') return json(200, [{ '.id': '*0', name: 'default' }, { '.id': '*1', name: 'profile1' }]);
        if (p === '/rest/ppp/secret' && req.method === 'GET') return json(200, secrets.map(so));
        if (p === '/rest/ppp/active' && req.method === 'GET') return json(200, active.map(so));
        if (p === '/rest/ppp/secret' && req.method === 'PUT') {
          const novo = { '.id': `*${secrets.length + 10}`, disabled: 'false', ...JSON.parse(corpo) };
          secrets.push(novo);
          return json(200, novo);
        }
        const m = p.match(/^\/rest\/ppp\/(secret|active)\/(\*[0-9A-Fa-f]+)$/);
        if (m) {
          const lista = m[1] === 'secret' ? secrets : active;
          const i = lista.findIndex((r) => r['.id'] === m[2]);
          if (i < 0) return json(404, { error: 404, message: 'Not Found', detail: 'no such item' });
          if (req.method === 'PATCH') { Object.assign(lista[i], JSON.parse(corpo)); return json(200, lista[i]); }
          if (req.method === 'DELETE') { lista.splice(i, 1); res.writeHead(204); return res.end(); }
        }
        return json(404, { error: 404, message: 'Not Found', detail: 'no such command' });
      });
    });
    rb.listen(0, '127.0.0.1', () => { rbPort = rb.address().port; resolve(); });
  });
}

const api = (path, options = {}) => call(`${panelUrl}/api/routers${path}`, { ...options, headers: authHeaders(ownerToken) });

async function ate(condicao, rotulo, prazoMs = 5_000) {
  const limite = Date.now() + prazoMs;
  while (Date.now() < limite) {
    if (await condicao()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(`esperando: ${rotulo}`);
}

function ligar({ routerHosts = [`127.0.0.1:${rbPort}`] } = {}) {
  const linhas = [];
  const guarda = (nivel) => (...args) => linhas.push(`${nivel} ${args.join(' ')}`);
  const agente = startAgent({
    panelUrl,
    token,
    routerHosts,
    logger: { info: guarda('info'), warn: guarda('warn'), error: guarda('error') },
    backoff: { minMs: 20, maxMs: 200 }
  });
  const ligado = { agente, log: () => linhas.join('\n') };
  ligados.push(ligado);
  return ligado;
}

const corpoRb = (extra = {}) => ({
  name: 'RB-Privada', host: '127.0.0.1', port: rbPort, useTls: false, username: RB_USER, password: RB_PASS, transport: 'agent', ...extra
});

before(async () => {
  resetRb();
  await subirRb();
  ({ panelUrl } = await startTestServers());
  const setup = await call(`${panelUrl}/api/auth/setup`, {
    method: 'POST', body: { username: 'dono-rba', password: 'senha-do-dono-rba-1', email: 'dono@rba.test' }
  });
  assert.equal(setup.status, 201, JSON.stringify(setup.body));
  ownerToken = setup.body.data.token;
  tenantId = (await getDb()('tenants').orderBy('id', 'asc').first()).id;
});

afterEach(async () => {
  for (const { agente } of ligados.splice(0)) await agente.stop();
  await ate(() => !agentHub.isConnected(tenantId), 'o hub soltar a conexão');
  // Uma reconexão que o agente já tinha começado (ele tenta de novo ao ser derrubado
  // pelo painel) ainda consulta o banco no `autenticar`: sem esperar, o `after` fecha
  // o pool no meio dela e o pool renasce, prendendo o processo.
  await new Promise((resolve) => { setTimeout(resolve, 300); });
});

after(async () => {
  await new Promise((resolve) => rb.close(resolve));
  await stopTestServers();
});

describe('o painel e o programa do agente, juntos, com a RB', () => {
  let routerId;

  it('cadastra a primeira RB pelo agente com o agente ainda desligado e gera a chave', async () => {
    const criada = await api('', { method: 'POST', body: corpoRb() });
    assert.equal(criada.status, 201, JSON.stringify(criada.body));
    routerId = criada.body.data.router.id;
    assert.equal(criada.body.data.router.transport, 'agent');
    assert.equal(pedidos.length, 0, 'sem agente, nada chegou à RB');

    const gerada = await api('/agent/token', { method: 'POST' });
    assert.equal(gerada.status, 201, JSON.stringify(gerada.body));
    token = gerada.body.data.token;
    assert.match(token, /^sgpa_/);
  });

  it('o agente conecta mesmo com o GenieACS do provedor em modo direto', async () => {
    ligar();
    await ate(() => agentHub.isConnected(tenantId), 'o agente conectar');
    // O socket abre antes de o agente dizer a versão, e o hub grava a versão no
    // banco sem esperar: ler o estado logo após conectar pode vir sem ela.
    await ate(async () => (await api('/agent')).body?.data?.supportsRouters === true, 'a versão do agente chegar ao banco');
    const estado = await api('/agent');
    assert.equal(estado.status, 200);
    assert.equal(estado.body.data.connected, true);
    assert.equal(estado.body.data.supportsRouters, true);
  });

  it('lista, suspende, derruba, cria e remove cliente pelo agente, com a credencial da RB', async () => {
    ligar();
    await ate(() => agentHub.isConnected(tenantId), 'o agente conectar');
    pedidos = [];

    const lista = await api(`/${routerId}/clients`);
    assert.equal(lista.status, 200, JSON.stringify(lista.body));
    const nomes = lista.body.data.clients.map((c) => c.name);
    assert.deepEqual(nomes.sort(), ['m100.001', 'm100.003']);
    assert.ok(pedidos.length > 0 && pedidos.every((p) => p.authorization?.startsWith('Basic ')), 'a credencial não chegou à RB');
    assert.equal(JSON.stringify(lista.body).includes('segredo-1'), false, 'a senha PPPoE vazou');

    const corte = await api(`/${routerId}/clients/*1/disabled`, { method: 'POST', body: { disabled: true } });
    assert.equal(corte.status, 200, JSON.stringify(corte.body));
    assert.equal(secrets.find((s) => s['.id'] === '*1').disabled, 'true');
    assert.equal(active.length, 0, 'a sessão ativa não foi derrubada');

    const novo = await api(`/${routerId}/clients`, { method: 'POST', body: { name: 'm100.050', password: 'abc123', profile: 'profile1' } });
    assert.equal(novo.status, 201, JSON.stringify(novo.body));
    assert.ok(secrets.some((s) => s.name === 'm100.050'));

    const id = secrets.find((s) => s.name === 'm100.050')['.id'];
    const fora = await api(`/${routerId}/clients/${encodeURIComponent(id)}`, { method: 'DELETE' });
    assert.equal(fora.status, 200, JSON.stringify(fora.body));
    assert.ok(!secrets.some((s) => s.name === 'm100.050'));
  });

  it('o teste de conexão pelo agente devolve a versão do RouterOS', async () => {
    ligar();
    await ate(() => agentHub.isConnected(tenantId), 'o agente conectar');
    const r = await api(`/${routerId}/test`, { method: 'POST', body: {} });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(JSON.stringify(r.body.data), /7\.16/);
  });

  it('uma RB fora da lista ROUTER_HOSTS do agente é recusada por ele e nada chega à RB', async () => {
    const outra = await api('', { method: 'POST', body: corpoRb({ name: 'RB-Nao-Liberada', port: rbPort + 1 }) });
    assert.equal(outra.status, 201, JSON.stringify(outra.body));
    ligar();
    await ate(() => agentHub.isConnected(tenantId), 'o agente conectar');
    pedidos = [];
    const r = await api(`/${outra.body.data.router.id}/clients`);
    assert.equal(r.status, 502, JSON.stringify(r.body));
    assert.equal(r.body.code, 'router_agent_refused');
    assert.equal(pedidos.length, 0);
    await api(`/${outra.body.data.router.id}`, { method: 'DELETE' });
  });

  it('um agente sem RB nenhuma liberada recusa tudo', async () => {
    ligar({ routerHosts: ['10.255.255.1:443'] });
    await ate(() => agentHub.isConnected(tenantId), 'o agente conectar');
    pedidos = [];
    const r = await api(`/${routerId}/clients`);
    assert.equal(r.status, 502);
    assert.equal(r.body.code, 'router_agent_refused');
    assert.equal(pedidos.length, 0);
  });

  it('agente desligado: 503 router_agent_offline', async () => {
    clearRouterCaches();
    const r = await api(`/${routerId}/clients`);
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.code, 'router_agent_offline');
  });

  it('remover a última RB pelo agente derruba a conexão do agente', async () => {
    const { agente } = ligar();
    await ate(() => agentHub.isConnected(tenantId), 'o agente conectar');
    const fora = await api(`/${routerId}`, { method: 'DELETE' });
    assert.equal(fora.status, 200, JSON.stringify(fora.body));
    await ate(() => !agentHub.isConnected(tenantId), 'o painel derrubar o agente sem uso');
    await agente.stop();
  });
});
